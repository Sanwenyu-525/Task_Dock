//! 应用名称的拼音检索键：首字母串（微信 → wx）与全拼串（微信 → weixin）。

use pinyin::ToPinyin;

/// 拼音首字母串：中文取首字母，ASCII 字母数字保留小写，空格与符号跳过。
pub fn pinyin_initials(input: &str) -> String {
    let mut out = String::new();
    for ch in input.chars() {
        if let Some(py) = ch.to_pinyin() {
            out.push_str(py.first_letter());
        } else if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        }
    }
    out
}

/// 全拼串：中文取完整拼音，ASCII 字母数字保留小写。
pub fn pinyin_full(input: &str) -> String {
    let mut out = String::new();
    for ch in input.chars() {
        if let Some(py) = ch.to_pinyin() {
            out.push_str(py.plain());
        } else if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initials_for_common_names() {
        assert_eq!(pinyin_initials("微信"), "wx");
        assert_eq!(pinyin_initials("网易云音乐"), "wyyyy");
        assert_eq!(pinyin_initials("终端"), "zd");
        assert_eq!(pinyin_initials("资源管理器"), "zyglq");
    }

    #[test]
    fn ascii_is_preserved_lowercase() {
        assert_eq!(pinyin_initials("VS Code"), "vscode");
        assert_eq!(pinyin_initials("QQ音乐"), "qqyy");
        assert_eq!(pinyin_full("Chrome"), "chrome");
    }

    #[test]
    fn full_pinyin_for_chinese() {
        assert_eq!(pinyin_full("微信"), "weixin");
        assert_eq!(pinyin_full("飞书"), "feishu");
    }
}