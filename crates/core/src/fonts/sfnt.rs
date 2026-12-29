//! Reading font files: which fonts are in one, where their tables are, and the few tables that
//! say what a font is. Browsers cannot load one font out of a .ttc collection, so `extract`
//! writes it out as a file of its own.

use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub struct Member {
    pub offset: u64,
    pub format: &'static str,
}

#[derive(Clone, Copy)]
pub struct Table {
    checksum: u32,
    offset: u32,
    length: u32,
}

/// A font file, or one that was unpacked in memory.
pub trait Source: Read + Seek {}
impl<T: Read + Seek> Source for T {}

pub type Tables = BTreeMap<[u8; 4], Table>;

/// Big-endian numbers. Past the end reads as 0; every caller checks the length first.
pub trait Numbers {
    fn u16_at(&self, at: usize) -> u16;
    fn u32_at(&self, at: usize) -> u32;
    fn i16_at(&self, at: usize) -> i16 {
        self.u16_at(at) as i16
    }
    /// A 16.16 fixed-point number.
    fn fixed_at(&self, at: usize) -> f64 {
        f64::from(self.u32_at(at) as i32) / 65536.0
    }
}

impl Numbers for [u8] {
    fn u16_at(&self, at: usize) -> u16 {
        self.get(at..at + 2).map_or(0, |b| u16::from_be_bytes([b[0], b[1]]))
    }
    fn u32_at(&self, at: usize) -> u32 {
        self.get(at..at + 4).map_or(0, |b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
}

pub fn read_at(file: &mut impl Source, at: u64, length: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    file.seek(SeekFrom::Start(at)).map_err(|e| e.to_string())?;
    file.take(length as u64).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

fn format(version: u32) -> Option<&'static str> {
    match version {
        0x0001_0000 | 0x7472_7565 => Some("truetype"),
        0x4f54_544f => Some("opentype"),
        _ => None,
    }
}

pub fn members(file: &mut impl Source) -> Result<Vec<Member>, String> {
    let header = read_at(file, 0, 12)?;
    if header.len() < 12 {
        return Err("File is too short to be an SFNT font".into());
    }
    let tag = header.u32_at(0);
    if &header[..4] != b"ttcf" {
        let format = format(tag).ok_or_else(|| format!("Unsupported sfntVersion 0x{tag:x}"))?;
        return Ok(vec![Member { offset: 0, format }]);
    }
    let count = header.u32_at(8);
    if count == 0 || count > 1000 {
        return Err(format!("Implausible TTC font count: {count}"));
    }
    let offsets = read_at(file, 12, count as usize * 4)?;
    let mut found = Vec::new();
    for i in 0..offsets.len() / 4 {
        let offset = u64::from(offsets.u32_at(i * 4));
        if let Some(format) = format(read_at(file, offset, 4)?.u32_at(0)) {
            found.push(Member { offset, format });
        }
    }
    if found.is_empty() { Err("TTC contained no readable fonts".into()) } else { Ok(found) }
}

pub fn tables(file: &mut impl Source, offset: u64) -> Result<Tables, String> {
    let header = read_at(file, offset, 12)?;
    if header.len() < 12 {
        return Err("Truncated sfnt header".into());
    }
    let count = usize::from(header.u16_at(4));
    if count == 0 || count > 512 {
        return Err(format!("Implausible table count: {count}"));
    }
    let records = read_at(file, offset + 12, count * 16)?;
    Ok(records.chunks_exact(16).map(|r| ([r[0], r[1], r[2], r[3]], Table { checksum: r.u32_at(4), offset: r.u32_at(8), length: r.u32_at(12) })).collect())
}

pub fn table(file: &mut impl Source, tables: &Tables, tag: &[u8; 4]) -> Result<Vec<u8>, String> {
    tables.get(tag).map_or(Ok(Vec::new()), |table| read_at(file, table.offset.into(), table.length as usize))
}

/// One font out of a collection, as a file of its own.
pub fn extract(path: &Path, member: usize) -> Result<Vec<u8>, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let offset = members(&mut file)?.get(member).ok_or("Collection member missing")?.offset;
    let tables = tables(&mut file, offset)?;
    let count = tables.len() as u16;
    let selector = count.ilog2() as u16;
    let range = 16u16 << selector;
    let mut out = read_at(&mut file, offset, 4)?;
    for number in [count, range, selector, count * 16 - range] {
        out.extend(number.to_be_bytes());
    }
    let mut data = Vec::new();
    let start = 12 + tables.len() * 16;
    for (tag, table) in &tables {
        out.extend(tag);
        for number in [table.checksum, (start + data.len()) as u32, table.length] {
            out.extend(number.to_be_bytes());
        }
        let end = data.len() + table.length as usize;
        data.extend(read_at(&mut file, table.offset.into(), table.length as usize)?);
        data.resize(end.next_multiple_of(4), 0);
    }
    out.extend(data);
    Ok(out)
}

/// The name table, with the best translation of each name: Windows English first.
pub fn names(table: &[u8]) -> Option<HashMap<u16, String>> {
    if table.len() < 6 {
        return None;
    }
    let storage = usize::from(table.u16_at(4));
    let mut best: HashMap<u16, (u8, String)> = HashMap::new();
    for i in 0..usize::from(table.u16_at(2)) {
        let Some(record) = table.get(6 + i * 12..18 + i * 12) else { break };
        let (platform, language, id) = (record.u16_at(0), record.u16_at(4), record.u16_at(6));
        let start = storage + usize::from(record.u16_at(10));
        let Some(bytes) = table.get(start..start + usize::from(record.u16_at(8))) else { continue };
        let score = match (platform, language) {
            (3, 0x0409) => 100,
            (3, ..0x8000) => 80,
            (0, _) => 60,
            (1, 0) => 50,
            _ => 10,
        };
        if best.get(&id).is_some_and(|(other, _)| *other >= score) {
            continue;
        }
        let text = if platform == 3 || platform == 0 {
            String::from_utf16_lossy(&bytes.chunks_exact(2).map(|b| u16::from_be_bytes([b[0], b[1]])).collect::<Vec<_>>())
        } else {
            bytes.iter().map(|b| char::from(*b)).collect()
        };
        let text = text.trim_end_matches('\0').trim();
        if !text.is_empty() {
            best.insert(id, (score, text.to_string()));
        }
    }
    Some(best.into_iter().map(|(id, (_, text))| (id, text)).collect())
}
