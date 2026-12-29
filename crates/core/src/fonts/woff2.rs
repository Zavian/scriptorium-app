//! WOFF2, the web's own font format. The browser reads it by itself; this only has to find out
//! what a font is called and what it looks like. So it gives back a font file with the tables
//! that WOFF2 keeps as they are, which has the names and leaves out the letters.

use super::sfnt::Numbers;
use std::io::Read;

/// A tag in the file is a number in this list.
const TAGS: &[u8; 63 * 4] = b"cmapheadhheahmtxmaxpnameOS/2postcvt fpgmglyflocaprepCFF VORGEBDTEBLCgasphdmxkernLTSHPCLTVDMXvheavmtxBASEGDEFGPOSGSUBEBSCJSTFMATHCBDTCBLCCOLRCPALSVG sbixacntavarbdatblocbslncvarfdscfeatfmtxfvargvarhstyjustlcarmortmorxopbdproptrakZapfSilfGlatGlocFeatSill";
/// Much more than any font is, and a stop for a file made to fill the memory.
const MOST: u64 = 200 * 1024 * 1024;

pub fn is_woff2(bytes: &[u8]) -> bool {
    bytes.starts_with(b"wOF2")
}

/// A number in as few bytes as it needs, seven bits in each.
fn number(rest: &mut &[u8]) -> Option<u32> {
    let mut value = 0u32;
    for _ in 0..5 {
        let (byte, after) = rest.split_first()?;
        *rest = after;
        value = value.checked_mul(128)? | u32::from(byte & 127);
        if byte & 128 == 0 {
            return Some(value);
        }
    }
    None
}

/// The font without the tables that were rewritten to make it smaller.
pub fn plain_tables(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.len() < 48 || !is_woff2(bytes) || &bytes[4..8] == b"ttcf" {
        return Err("Not a WOFF2 file of one font".into());
    }
    let mut rest = &bytes[48..];
    let mut tables = Vec::new();
    let mut total = 0u64;
    for _ in 0..bytes.u16_at(12) {
        let (tag, changed, length) = record(&mut rest).ok_or("Truncated WOFF2 table list")?;
        tables.push((tag, changed, total, length));
        total += u64::from(length);
    }
    if total > MOST {
        return Err("Implausible WOFF2 size".into());
    }
    let packed = &rest[..rest.len().min(bytes.u32_at(20) as usize)];
    let mut data = Vec::new();
    brotli_decompressor::Decompressor::new(packed, 4096).take(total).read_to_end(&mut data).map_err(|error| error.to_string())?;
    if data.len() as u64 != total {
        return Err("Truncated WOFF2 data".into());
    }

    tables.retain(|(_, changed, ..)| !changed);
    let start = 12 + tables.len() * 16;
    let mut out = bytes[4..8].to_vec();
    out.extend((tables.len() as u16).to_be_bytes());
    out.extend([0; 6]);
    for (tag, _, at, length) in &tables {
        out.extend(tag);
        for number in [0, (start as u64 + at) as u32, *length] {
            out.extend(number.to_be_bytes());
        }
    }
    out.extend(data);
    Ok(out)
}

/// Its tag, whether it was rewritten, and its length in the file.
fn record(rest: &mut &[u8]) -> Option<([u8; 4], bool, u32)> {
    let (flags, after) = rest.split_first()?;
    *rest = after;
    let known = usize::from(flags & 63);
    let tag: [u8; 4] = if known == 63 {
        let (tag, after) = rest.split_at_checked(4)?;
        *rest = after;
        tag.try_into().ok()?
    } else {
        TAGS[known * 4..known * 4 + 4].try_into().ok()?
    };
    let version = flags >> 6;
    // For the letters 3 is "as it was", for everything else 0.
    let changed = version != if &tag == b"glyf" || &tag == b"loca" { 3 } else { 0 };
    let length = number(rest)?;
    Some((tag, changed, if changed { number(rest)? } else { length }))
}
