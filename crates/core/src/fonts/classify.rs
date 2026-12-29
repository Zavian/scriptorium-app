//! What kind of font a font is: serif, script, blackletter and so on.
//!
//! Font files say so themselves, in PANOSE (ten bytes describing the design) and in the older
//! family class. PANOSE leads. A name is only used when both are silent, and is marked as a guess:
//! "Gothic" in a name nearly always means a sans serif, not blackletter.

use regex::Regex;
use serde_json::{json, Value};
use std::sync::LazyLock;

/// In the order the font browser shows them. Saved documents use the ids.
pub const CATEGORIES: [(&str, &str, &str); 10] = [
    ("serif", "Serif", "Text faces with finishing strokes."),
    ("sans", "Sans Serif", "Text faces without serifs."),
    ("slab", "Slab Serif", "Heavy, squared-off serifs (Egyptian, Clarendon)."),
    ("script", "Script", "Joined, flowing faces: calligraphy, copperplate, brush."),
    ("handwritten", "Handwritten", "Unjoined hand lettering: print hands, markers, scrawls."),
    ("blackletter", "Blackletter (Gothic)", "Fraktur, Textura, Schwabacher, Old English."),
    ("mono", "Monospaced", "Fixed-pitch faces."),
    ("decorative", "Decorative & Display", "Ornamental, novelty and display faces."),
    ("symbol", "Symbol & Pictorial", "Dingbats, icons and non-text glyph sets."),
    ("unknown", "Unclassified", "No usable metadata and no confident name match."),
];

pub fn category_index(id: &str) -> Option<usize> {
    CATEGORIES.iter().position(|(other, ..)| *other == id)
}

pub struct Kind {
    pub category: &'static str,
    pub source: &'static str,
    pub confidence: &'static str,
    pub guessed: bool,
    pub conflicted: bool,
    pub hand_split_guessed: bool,
    pub json: Value,
}

#[derive(Default)]
struct Panose {
    category: Option<&'static str>,
    monospaced: bool,
    /// "Flared" can be a serif or a sans, so the family class decides.
    ambiguous: bool,
    /// "Decorative" is a catch-all, so a script class beats it.
    weak: bool,
    /// It is handwriting, but not said whether joined or not.
    hand_unknown: bool,
    note: String,
}

fn from_panose(bytes: &[u8; 10]) -> Option<Panose> {
    if bytes.iter().all(|byte| *byte == 0) {
        return None;
    }
    let style = bytes[1];
    let topology = bytes[6];
    Some(match bytes[0] {
        2 => {
            let category = match style {
                2..=5 | 8..=10 | 14 => "serif",
                6 | 7 => "slab",
                11..=13 | 15 => "sans",
                _ => return Some(Panose { note: format!("PANOSE says Latin Text but serif style is {style} (unset)"), ..Panose::default() }),
            };
            Panose { category: Some(category), monospaced: bytes[3] == 9, ambiguous: style == 14, note: format!("PANOSE Latin Text, serif style {style}"), ..Panose::default() }
        }
        3 => {
            let known = match topology {
                2..=4 => Some("handwritten"),
                5..=7 => Some("script"),
                8..=10 => Some("blackletter"),
                _ => None,
            };
            let note = match known {
                Some(kind) => format!("PANOSE Latin Hand Written, topology {topology} ({kind})"),
                None => format!("PANOSE Latin Hand Written, topology {topology} (unset) -- script/handwritten undecided"),
            };
            Panose { category: known.or(Some("script")), monospaced: bytes[3] == 3, hand_unknown: known.is_none(), note, ..Panose::default() }
        }
        4 => Panose { category: Some("decorative"), weak: true, note: "PANOSE Latin Decorative (catch-all)".into(), ..Panose::default() },
        5 => Panose { category: Some("symbol"), note: "PANOSE Latin Symbol/Pictorial".into(), ..Panose::default() },
        _ => return None,
    })
}

fn from_class(class: u8) -> Option<&'static str> {
    Some(match class {
        1..=3 | 7 => "serif",
        4 | 5 => "slab",
        8 => "sans",
        9 => "decorative",
        10 => "script",
        12 => "symbol",
        _ => return None,
    })
}

/// The first match wins, so the more exact ones come first.
const NAMES: [(&str, &str); 9] = [
    (r"\b(wingding|webding|dingbat|symbol|emoji|icons?|glyphs?|ornament)", "symbol"),
    (r"\b(fraktur|blackletter|black\s?letter|textura|schwabacher|old\s?english|gotisch|canterbury)", "blackletter"),
    (r"\b(mono(space[d]?)?|consol|courier|code|terminal|typewriter)\b", "mono"),
    (r"\b(script|calligraph|cursive|copperplate|brush|signature|quill|italic\s?hand)\b", "script"),
    (r"\b(hand(writ|written|writing|drawn|made)?|marker|sharpie|crayon|pencil|chalk|scrawl|scribble|note[sd]?|print(ed)?\s?hand|doodle)\b", "handwritten"),
    (r"\b(slab|egyptienne|egyptian|clarendon|rockwell)\b", "slab"),
    (r"\b(sans|grotesk|grotesque|gothic)\b", "sans"),
    (r"\b(serif|roman|antiqua|garamond|times)\b", "serif"),
    (r"\b(display|decor|fancy|novelty|poster|stencil|graffiti|rune|runic|elvish|tengwar|dwarvish|alien)\b", "decorative"),
];

fn pattern(source: &str) -> Regex {
    Regex::new(&format!("(?i){}", source.replace(r"\b", r"(?-u:\b)"))).unwrap()
}

static BY_NAME: LazyLock<Vec<(Regex, &str, &str)>> = LazyLock::new(|| NAMES.iter().map(|(source, category)| (pattern(source), *source, *category)).collect());
/// Symbol fonts often claim to be text. Coding fonts with extra icons are text, so "Nerd Font" is
/// not here.
static SYMBOLS: LazyLock<Regex> = LazyLock::new(|| pattern(r"\b(wingdings?|webdings?|dingbats?|emoji|symbols?|marlett)\b"));

fn from_name(name: &str) -> Option<(&'static str, String)> {
    BY_NAME.iter().find(|(pattern, ..)| pattern.is_match(name)).map(|(_, source, category)| (*category, format!("Name matched /{source}/")))
}

/// `signals` is PANOSE and the family class, when the font has them at all.
pub fn classify(signals: Option<([u8; 10], u8)>, fixed_pitch: bool, names: &[&str]) -> Kind {
    let bytes = signals.map(|(bytes, _)| bytes);
    let class_id = signals.map(|(_, class)| class);
    let panose = bytes.as_ref().and_then(from_panose);
    let class = class_id.and_then(from_class);
    let by_panose = panose.as_ref().and_then(|panose| panose.category);
    let panose = panose.unwrap_or_default();
    let name = names.iter().filter(|name| !name.is_empty()).copied().collect::<Vec<_>>().join(" ");
    let mut notes: Vec<String> = Vec::new();

    match bytes {
        None => notes.push("No OS/2 table -- classification metadata unavailable.".into()),
        Some([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) => notes.push("PANOSE is all zeros (never set by the foundry).".into()),
        _ => {}
    }
    if !panose.note.is_empty() {
        notes.push(panose.note.clone());
    }
    if class.is_some() {
        notes.push(format!("OS/2 sFamilyClass {}", class_id.unwrap_or(0)));
    }

    let conflict = by_panose.zip(class).filter(|(a, b)| a != b);
    let defer = conflict.is_some_and(|(_, class)| panose.ambiguous || (panose.weak && class == "script"));
    let (mut category, mut source) = match (by_panose, class) {
        (_, Some(class)) if defer => (Some(class), "familyClass"),
        (Some(category), _) => (Some(category), "panose"),
        (None, Some(class)) => (Some(class), "familyClass"),
        (None, None) => (None, "none"),
    };
    if let Some((panose, class)) = conflict {
        notes.push(if defer {
            format!("PANOSE ({panose}) is a weak signal here; deferring to sFamilyClass ({class}).")
        } else {
            format!("PANOSE ({panose}) and sFamilyClass ({class}) disagree; PANOSE wins.")
        });
    }

    let mut guessed = false;
    if category.is_none() {
        if let Some((found, note)) = from_name(&name) {
            (category, source, guessed) = (Some(found), "name", true);
            notes.push(format!("{note} -- GUESS, no usable binary metadata."));
        } else {
            notes.push("No metadata and no name match.".into());
        }
    }
    let mut category = category.unwrap_or("unknown");

    // Handwriting for sure, and only the name can say which kind.
    let hand_split_guessed = panose.hand_unknown && category == "script";
    if hand_split_guessed {
        match from_name(&name) {
            Some(("handwritten", note)) => {
                category = "handwritten";
                notes.push(format!("{note} -- PANOSE left the script/handwritten split unset, so the name decided it."));
            }
            _ => notes.push("PANOSE did not say whether this is a script or a hand; filed under Script.".into()),
        }
    }
    if category != "symbol" && SYMBOLS.is_match(&name) {
        notes.push(format!("Name says symbol/pictorial, overriding {category} from {source}."));
        (category, source) = ("symbol", "name-veto");
    }
    // Fixed width is a plain fact, and what someone looking for "mono" wants.
    if (fixed_pitch || panose.monospaced) && ["serif", "sans", "slab", "unknown"].contains(&category) {
        let why = if fixed_pitch { "Fixed pitch (post.isFixedPitch)" } else { "PANOSE proportion says monospaced" };
        notes.push(format!("{why} -- filed under Monospaced instead of {category}."));
        (category, source) = ("mono", "fixedPitch");
    }

    let confidence = match source {
        "name" => "low",
        _ if category == "unknown" => "low",
        "name-veto" => "medium",
        "fixedPitch" => "high",
        _ if by_panose.is_some() && class.is_some() && conflict.is_none() => "high",
        _ => "medium",
    };
    let conflicted = conflict.is_some();
    let json = json!({
        "category": category,
        "source": source,
        "confidence": confidence,
        "signals": { "panose": by_panose, "panoseBytes": bytes, "familyClass": class, "familyClassId": class_id, "fixedPitch": fixed_pitch },
        "notes": notes,
        "guessed": guessed,
        "conflicted": conflicted,
        "handSplitGuessed": hand_split_guessed,
    });
    Kind { category, source, confidence, guessed, conflicted, hand_split_guessed, json }
}
