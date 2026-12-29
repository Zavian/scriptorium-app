//! Fonts gathered into families, the way a menu shows them.

use super::classify;
use super::face::Face;
use super::family_key;
use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::{Collator, CollatorBorrowed};
use serde_json::{json, Map, Value};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

/// Sorting as people expect it, not by character code. `loose` ignores capitals and accents.
pub fn collator(loose: bool) -> CollatorBorrowed<'static> {
    let mut options = CollatorOptions::default();
    options.strength = Some(if loose { Strength::Primary } else { Strength::Tertiary });
    Collator::try_new(icu_locale_core::locale!("en").into(), options).expect("sorting data is built in")
}

/// How far a font is from the plain one of its family.
fn distance(face: &Face) -> u32 {
    u32::from(face.weight.abs_diff(400)) + u32::from(face.width.abs_diff(5)) * 100 + if face.italic { 50 } else { 0 }
}

/// The families, and how many fonts were left out because the same one is installed twice.
pub fn group(faces: &[Face]) -> (Vec<Value>, usize) {
    let mut order: Vec<String> = Vec::new();
    let mut buckets: HashMap<String, Vec<&Face>> = HashMap::new();
    for face in faces {
        let key = family_key(&face.family);
        buckets.entry(key.clone()).or_insert_with(|| { order.push(key); Vec::new() }).push(face);
    }
    let (exact, loose) = (collator(false), collator(true));
    let mut dropped = 0;
    let mut families = Vec::with_capacity(order.len());
    for key in order {
        let mut all = buckets.remove(&key).unwrap_or_default();
        let name = all[0].family.trim().to_string();
        // Of two copies, the one the user installed is usually the newer one they meant.
        all.sort_by_key(|face| (face.source != "user", Reverse(face.modified_ms)));
        let mut seen = HashSet::new();
        let before = all.len();
        all.retain(|face| seen.insert((face.weight, face.width, face.italic)));
        dropped += before - all.len();
        all.sort_by(|a, b| distance(a).cmp(&distance(b)).then_with(|| exact.compare(&a.subfamily, &b.subfamily)));
        let default = all[0].id.clone();
        let mut family = summary(&all);
        all.sort_by_key(|face| (face.width, face.weight, face.italic));

        let mut weights: Vec<u16> = all.iter().map(|face| face.weight).collect();
        weights.sort_unstable();
        weights.dedup();
        let mut sources: Vec<&str> = Vec::new();
        for face in &all {
            if !sources.contains(&face.source) {
                sources.push(face.source);
            }
        }
        family.extend([
            ("id".to_string(), json!(key)),
            ("name".into(), json!(name)),
            ("conflicted".into(), json!(all.iter().any(|face| face.kind.conflicted))),
            ("defaultFaceId".into(), json!(default)),
            ("faceCount".into(), json!(all.len())),
            ("weights".into(), json!(weights)),
            ("hasItalic".into(), json!(all.iter().any(|face| face.italic))),
            ("isVariable".into(), json!(all.iter().any(|face| face.variable))),
            ("sources".into(), json!(sources)),
            ("faces".into(), all.iter().map(|face| face.json.clone()).collect()),
        ]);
        families.push((name, Value::Object(family)));
    }
    families.sort_by(|a, b| loose.compare(&a.0, &b.0));
    (families.into_iter().map(|(_, family)| family).collect(), dropped)
}

/// One kind for the whole family: the faces vote, the surer ones and the plain one count for more.
/// `faces` has the plain one first.
fn summary(faces: &[&Face]) -> Map<String, Value> {
    let mut votes: Vec<(&str, u32)> = Vec::new();
    for (at, face) in faces.iter().enumerate() {
        let weight = match face.kind.confidence { "high" => 3, "medium" => 2, _ => 1 } + if at == 0 { 2 } else { 0 };
        match votes.iter_mut().find(|(category, _)| *category == face.kind.category) {
            Some((_, total)) => *total += weight,
            None => votes.push((face.kind.category, weight)),
        }
    }
    // Unknown wins only when nobody has an opinion.
    let category = votes.iter().min_by_key(|(category, total)| (*category == "unknown", Reverse(*total), classify::category_index(category))).map_or("unknown", |vote| vote.0);
    let agree = || faces.iter().filter(|face| face.kind.category == category);
    let confidence = ["high", "medium"].into_iter().find(|level| agree().any(|face| face.kind.confidence == *level)).unwrap_or("low");
    let json = json!({
        "category": category,
        "confidence": confidence,
        "categoryVotes": votes.iter().map(|(category, total)| (category.to_string(), json!(total))).collect::<Map<_, _>>(),
        "mixedFaceCategories": votes.len() > 1,
        "guessed": faces.iter().all(|face| face.kind.guessed),
        "partiallyGuessed": faces.iter().any(|face| face.kind.guessed),
        "handSplitGuessed": (category == "script" || category == "handwritten") && faces.iter().any(|face| face.kind.hand_split_guessed),
    });
    match json { Value::Object(map) => map, _ => unreachable!() }
}
