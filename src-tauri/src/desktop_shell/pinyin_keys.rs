//! 应用名称的拼音检索键：首字母串（微信 → wx）与全拼串（微信 → weixin）。

use pinyin::ToPinyin;

/// 精确词组消歧：音乐/音樂中的乐读 yue；其它乐保持字库默认发音。
/// 不枚举无上限多音字组合，也不把错误词义当成额外检索键。
fn contextual_pinyin(input: &str, initials: bool) -> String {
    let mut out = String::new();
    let mut previous = None;
    for ch in input.chars() {
        let reading = if previous == Some('音') && matches!(ch, '乐' | '樂') {
            Some("yue")
        } else {
            ch.to_pinyin().map(|py| py.plain())
        };
        previous = Some(ch);
        if let Some(reading) = reading {
            if initials {
                if let Some(first) = reading.chars().next() {
                    out.push(first);
                }
            } else {
                out.push_str(reading);
            }
        } else if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        }
    }
    out
}

/// 拼音首字母串：中文取上下文读音首字母，ASCII 字母数字保留小写。
pub fn pinyin_initials(input: &str) -> String {
    contextual_pinyin(input, true)
}

/// 全拼串：中文取上下文完整拼音，ASCII 字母数字保留小写。
pub fn pinyin_full(input: &str) -> String {
    contextual_pinyin(input, false)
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

    #[test]
    fn music_phrase_has_correct_initials_and_full_for_simplified_and_traditional() {
        for name in ["QQ音乐", "QQ音樂"] {
            assert_eq!(pinyin_initials(name), "qqyy");
            assert_eq!(pinyin_full(name), "qqyinyue");
        }
        assert_eq!(pinyin_full("网易云音乐"), "wangyiyunyinyue");
        assert_eq!(pinyin_initials("网易云音乐"), "wyyyy");
    }

    #[test]
    fn other_le_readings_preserved_and_repeated_phrase_disambiguated() {
        assert_eq!(pinyin_initials("快乐"), "kl");
        assert_eq!(pinyin_full("快乐"), "kuaile");
        assert_eq!(pinyin_full("欢乐"), "huanle");
        assert_eq!(pinyin_initials("快乐音乐"), "klyy");
        assert_eq!(pinyin_full("快乐音乐"), "kuaileyinyue");
        assert_eq!(pinyin_full("音乐音乐"), "yinyueyinyue");
    }

    #[test]
    fn ascii_symbols_and_unambiguous_pinyin_unchanged() {
        assert_eq!(pinyin_initials("VS Code 2.0 - 微信🙂"), "vscode20wx");
        assert_eq!(pinyin_full("VS Code 2.0 - 微信🙂"), "vscode20weixin");
        assert_eq!(pinyin_initials("微信"), "wx");
        assert_eq!(pinyin_full("飞书"), "feishu");
    }
}
