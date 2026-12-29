//! One font of a file, with everything the pages want to know about it.

use super::classify::{self, Kind};
use super::sfnt::{self, Numbers};
use super::{woff2, FontFile};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::fs::File;
use std::io::Cursor;
use std::path::PathBuf;

pub struct Face {
    pub id: String,
    pub path: PathBuf,
    pub ext: String,
    pub source: &'static str,
    pub modified_ms: i64,
    pub collection_index: Option<usize>,
    pub family: String,
    pub subfamily: String,
    pub weight: u16,
    pub width: u16,
    pub italic: bool,
    pub variable: bool,
    pub kind: Kind,
    /// As the pages get it.
    pub json: Value,
}

pub fn read_file(info: &FontFile) -> (Vec<Face>, Vec<String>) {
    let read = if info.ext == ".woff2" {
        std::fs::read(&info.path).map_err(|error| error.to_string()).and_then(|bytes| woff2::plain_tables(&bytes)).map(|font| read_from(&mut Cursor::new(font), info))
    } else {
        File::open(&info.path).map_err(|error| error.to_string()).map(|mut file| read_from(&mut file, info))
    };
    read.unwrap_or_else(|why| (Vec::new(), vec![why]))
}

fn read_from(file: &mut impl sfnt::Source, info: &FontFile) -> (Vec<Face>, Vec<String>) {
    let members = match sfnt::members(file) {
        Ok(members) => members,
        Err(why) => return (Vec::new(), vec![why]),
    };
    let collection = members.len() > 1 || info.ext == ".ttc" || info.ext == ".otc";
    let (mut faces, mut errors) = (Vec::new(), Vec::new());
    for (index, member) in members.iter().enumerate() {
        match read_face(file, info, member, collection.then_some(index)) {
            Ok(face) => faces.push(face),
            Err(why) => errors.push(why),
        }
    }
    (faces, errors)
}

fn weight_name(weight: u16) -> String {
    const NAMES: [&str; 9] = ["Thin", "Extra Light", "Light", "Regular", "Medium", "Semi Bold", "Bold", "Extra Bold", "Black"];
    if weight == 0 {
        return "Regular".into();
    }
    // Variable fonts and careless ones have values like 350 or 1000.
    let nearest = (1..=9u16).min_by_key(|step| (step * 100).abs_diff(weight)).unwrap_or(4);
    let name = NAMES[usize::from(nearest) - 1];
    if nearest * 100 == weight { name.into() } else { format!("{name} ({weight})") }
}

fn read_face(file: &mut impl sfnt::Source, info: &FontFile, member: &sfnt::Member, collection_index: Option<usize>) -> Result<Face, String> {
    const WIDTHS: [&str; 9] = ["Ultra Condensed", "Extra Condensed", "Condensed", "Semi Condensed", "Normal", "Semi Expanded", "Expanded", "Extra Expanded", "Ultra Expanded"];
    let tables = sfnt::tables(file, member.offset)?;
    let mut table = |tag, least| sfnt::table(file, &tables, tag).map(|bytes| Some(bytes).filter(|bytes| bytes.len() >= least));
    let names = table(b"name", 6)?.and_then(|bytes| sfnt::names(&bytes)).ok_or("No readable name table")?;
    let os2 = table(b"OS/2", 64)?;
    let head = table(b"head", 54)?;
    let post = table(b"post", 32)?;
    let fvar = table(b"fvar", 16)?;

    let name = |id: u16| names.get(&id).cloned();
    // Name 16 is the real family when it has more than four styles. Without it "Roboto Condensed
    // Light" would be a family of its own.
    let family = name(16).or_else(|| name(1)).ok_or("Font has no family name")?;
    let subfamily = name(17).or_else(|| name(2)).unwrap_or_else(|| "Regular".into());
    let mac_style = head.as_ref().map_or(0, |head| head.u16_at(44));
    let selection = os2.as_ref().map_or(0, |os2| os2.u16_at(62));
    let italic_angle = post.as_ref().map_or(0.0, |post| post.fixed_at(4));
    let italic = mac_style & 2 != 0 || selection & 1 != 0 || italic_angle != 0.0;
    let fixed_pitch = post.as_ref().is_some_and(|post| post.u32_at(12) != 0);
    let weight = os2.as_ref().map(|os2| os2.u16_at(4)).filter(|weight| *weight != 0).unwrap_or(if mac_style & 1 != 0 { 700 } else { 400 });
    let width = os2.as_ref().map(|os2| os2.u16_at(6)).filter(|width| (1..=9).contains(width)).unwrap_or(5);

    let (full, postscript) = (name(4).unwrap_or_default(), name(6).unwrap_or_default());
    let signals = os2.as_ref().map(|os2| (os2[32..42].try_into().unwrap(), os2[30]));
    let kind = classify::classify(signals, fixed_pitch, &[&family, &full, &postscript]);

    let axes = fvar.and_then(|fvar| {
        let (start, size) = (usize::from(fvar.u16_at(4)), usize::from(fvar.u16_at(10)));
        let axes = (0..usize::from(fvar.u16_at(8))).map_while(|i| fvar.get(start + i * size..start + i * size + 20));
        let axes: Vec<Value> = axes
            .map(|axis| json!({ "tag": axis[..4].iter().map(|b| char::from(*b)).collect::<String>(), "min": axis.fixed_at(4), "default": axis.fixed_at(8), "max": axis.fixed_at(12), "name": names.get(&axis.u16_at(18)) }))
            .collect();
        (size >= 20 && !axes.is_empty()).then(|| json!({ "axes": axes }))
    });
    let metric = |at: usize| os2.as_ref().filter(|os2| os2.len() >= at + 2).map(|os2| os2.i16_at(at));
    let metrics = head.as_ref().map(|head| json!({ "unitsPerEm": head.u16_at(18), "typoAscender": metric(68), "typoDescender": metric(70), "capHeight": metric(88), "xHeight": metric(86) }));
    let vendor = os2.as_ref().map(|os2| os2[58..62].iter().map(|b| char::from(*b)).collect::<String>().trim().to_string()).filter(|vendor| !vendor.is_empty());

    let hash = Sha1::digest(format!("{}#{}", info.path.to_string_lossy().to_lowercase(), collection_index.unwrap_or(0)));
    let id: String = hash[..8].iter().map(|byte| format!("{byte:02x}")).collect();
    let json = json!({
        "id": id,
        "collectionIndex": collection_index,
        "format": member.format,
        "family": family,
        "legacyFamily": name(1).unwrap_or_else(|| family.clone()),
        "typographicFamily": name(16),
        "subfamily": subfamily,
        "fullName": if full.is_empty() { format!("{family} {subfamily}").trim().to_string() } else { full },
        "postScriptName": Some(postscript).filter(|name| !name.is_empty()),
        "style": {
            "weightClass": weight,
            "weightName": weight_name(weight),
            "widthClass": width,
            "widthName": WIDTHS[usize::from(width) - 1],
            "italic": italic,
            "oblique": selection & 0x200 != 0,
            "italicAngle": italic_angle,
            "monospaced": fixed_pitch,
        },
        "metrics": metrics,
        "variable": axes,
        "designer": name(9),
        "vendorId": vendor,
        "classification": kind.json,
        "file": { "name": info.name, "ext": info.ext, "source": info.source, "size": info.size },
    });
    Ok(Face { id, path: info.path.clone(), ext: info.ext.clone(), source: info.source, modified_ms: info.modified_ms, collection_index, family, subfamily, weight, width, italic, variable: !json["variable"].is_null(), kind, json })
}
