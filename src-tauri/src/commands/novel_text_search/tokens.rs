//! FTS only recalls candidates; exact evidence is found in the current source.
use std::collections::BTreeSet;

pub(super) const TABLES: [&str; 5] = ["fts_tri", "fts_bi", "fts_uni", "fts_word", "fts_cp"];

pub(super) fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xf900..=0xfaff
        | 0x20000..=0x323af | 0x3040..=0x30ff | 0xac00..=0xd7af)
}

fn ascii_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn join(tokens: BTreeSet<String>) -> String {
    tokens.into_iter().collect::<Vec<_>>().join(" ")
}

pub(super) fn bodies(content: &str) -> [String; 5] {
    let mut bi = BTreeSet::new();
    let mut uni = BTreeSet::new();
    let mut cp = BTreeSet::new();
    let mut previous = None;
    for c in content.chars() {
        cp.insert(format!("cp{:x}", c as u32));
        if is_cjk(c) {
            uni.insert(c.to_string());
            if let Some(p) = previous.filter(|p| is_cjk(*p)) {
                bi.insert(format!("{p}{c}"));
            }
        }
        previous = Some(c);
    }
    let word = content
        .split(|c: char| !ascii_word(c))
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    [content.into(), join(bi), join(uni), join(word), join(cp)]
}

pub(super) fn route(query: &str) -> (&'static str, String, bool) {
    let chars: Vec<char> = query.chars().collect();
    let short_ascii = chars.len() <= 2 && chars.iter().all(char::is_ascii_alphanumeric);
    let (table, token) = if short_ascii {
        ("fts_word", query.to_ascii_lowercase())
    } else if chars.len() == 1 && is_cjk(chars[0]) && chars[0] <= '\u{ffff}' {
        ("fts_uni", query.into())
    } else if chars.len() == 2 && chars.iter().all(|c| is_cjk(*c) && *c <= '\u{ffff}') {
        ("fts_bi", query.into())
    } else if chars.len() >= 3 {
        ("fts_tri", query.into())
    } else {
        ("fts_cp", format!("cp{:x}", chars[0] as u32))
    };
    (
        table,
        format!("\"{}\"", token.replace('"', "\"\"")),
        short_ascii,
    )
}

pub(super) fn word_boundary(content: &str, start: usize, end: usize) -> bool {
    !content[..start].chars().next_back().is_some_and(ascii_word)
        && !content[end..].chars().next().is_some_and(ascii_word)
}
