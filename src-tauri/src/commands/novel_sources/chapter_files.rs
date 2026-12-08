use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;

pub(super) const MODE: &str = "chapter_files";
const KEY_PREFIX: &str = "file:";

pub(super) fn key(root_id: &str) -> String {
    format!("{KEY_PREFIX}{root_id}")
}

pub(super) fn is_key(section_key: &str) -> bool {
    section_key.starts_with(KEY_PREFIX)
}

pub(super) fn title(file_name: &str) -> &str {
    Path::new(file_name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(str::trim)
        .filter(|stem| !stem.is_empty())
        .unwrap_or(file_name)
}

static CHAPTER_NUMBER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"第([0-9]+|[零〇一二两三四五六七八九十百千]+)[章回节]").unwrap());

pub(super) fn order(file_name: &str) -> u32 {
    let name = title(file_name);
    let Some(number) = CHAPTER_NUMBER.captures(name) else {
        let prefix = name.trim_start_matches(|c: char| c.is_ascii_digit());
        return name[..name.len() - prefix.len()]
            .parse()
            .unwrap_or(u32::MAX);
    };
    number[1]
        .parse()
        .ok()
        .or_else(|| chinese_number(&number[1]))
        .unwrap_or(u32::MAX)
}

fn chinese_number(number: &str) -> Option<u32> {
    let mut total = 0u32;
    let mut digits = 0u32;
    for c in number.chars() {
        let digit = match c {
            '零' | '〇' => 0,
            '一' => 1,
            '二' | '两' => 2,
            '三' => 3,
            '四' => 4,
            '五' => 5,
            '六' => 6,
            '七' => 7,
            '八' => 8,
            '九' => 9,
            '十' | '百' | '千' => {
                let unit = match c {
                    '十' => 10,
                    '百' => 100,
                    _ => 1000,
                };
                total = total.checked_add(digits.max(1).checked_mul(unit)?)?;
                digits = 0;
                continue;
            }
            _ => return None,
        };
        digits = digits.checked_mul(10)?.checked_add(digit)?;
    }
    total.checked_add(digits)
}
