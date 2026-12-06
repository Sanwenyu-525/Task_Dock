//! Shared scalar extraction for the two SKILL.md readers; source text stays untouched.

pub(crate) fn parse_fields(header: &str) -> Vec<(String, String)> {
    let mut fields = Vec::new();
    let mut lines = header
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .peekable();
    while let Some(line) = lines.next() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() {
            continue;
        }
        let value = value.trim();
        let marker = value
            .split_once(" #")
            .map_or(value, |(value, _)| value.trim());
        let block = match marker {
            ">" | ">-" | ">+" | "|" | "|-" | "|+" => Some(marker),
            _ => None,
        };
        let value = if let Some(marker) = block {
            let parent_indent = indent(line);
            let mut content = Vec::new();
            while let Some(next) = lines.peek() {
                if !next.trim().is_empty() && indent(next) <= parent_indent {
                    break;
                }
                content.push(lines.next().unwrap_or_default());
            }
            let content_indent = content
                .iter()
                .filter(|line| !line.trim().is_empty())
                .map(|line| indent(line))
                .min()
                .unwrap_or(0);
            let content: Vec<_> = content
                .iter()
                .map(|line| {
                    if line.trim().is_empty() {
                        ""
                    } else {
                        &line[content_indent..]
                    }
                })
                .collect();
            block_value(&content, marker)
        } else {
            value.trim_matches('"').trim_matches('\'').to_string()
        };
        fields.push((key.to_string(), value));
    }
    fields
}

fn indent(line: &str) -> usize {
    line.bytes()
        .take_while(|byte| matches!(*byte, b' ' | b'\t'))
        .count()
}

fn block_value(lines: &[&str], marker: &str) -> String {
    if lines.is_empty() {
        return String::new();
    }
    let mut value = String::new();
    let last_text = lines.iter().rposition(|line| !line.is_empty());
    for (index, line) in lines.iter().enumerate() {
        value.push_str(line);
        let Some(next) = lines.get(index + 1) else {
            break;
        };
        if marker.starts_with('|')
            || line.is_empty()
            || line.starts_with([' ', '\t'])
            || next.starts_with([' ', '\t'])
            || (next.is_empty() && Some(index) == last_text)
        {
            value.push('\n');
        } else if !next.is_empty() {
            value.push(' ');
        }
    }
    value.push('\n');
    if marker.ends_with('-') {
        value.truncate(value.trim_end_matches('\n').len());
    } else if !marker.ends_with('+') {
        value.truncate(value.trim_end_matches('\n').len());
        if !value.is_empty() {
            value.push('\n');
        }
    }
    value
}

#[cfg(test)]
mod tests {
    use super::parse_fields;
    use crate::capability::skill_files::parse_document;
    use crate::capability::skills::parse_skill_md;

    fn assert_descriptions(raw: &str, expected: &str) {
        let (name, description, _, body, ok) = parse_skill_md(raw);
        assert_eq!(name, "Keep");
        assert_eq!(description, expected);
        assert!(ok);
        assert!(body.starts_with("# Body"));
        let document = parse_document(raw);
        assert!(document.has_frontmatter);
        assert!(document.parse_error.is_empty());
        assert_eq!(
            document
                .fields
                .iter()
                .find(|field| field.key == "description")
                .unwrap()
                .value,
            expected
        );
        assert!(document.body.starts_with("# Body"));
    }

    #[test]
    fn both_readers_fold_description_without_consuming_following_metadata() {
        let raw = "---\nname: Keep\ndescription: >-\n  First line\n  scope: app screens\n\n  Next paragraph\nmetadata:\n  version: 4.7.1\n---\n\n# Body\n正文";
        assert_descriptions(raw, "First line scope: app screens\nNext paragraph");
        assert_eq!(parse_skill_md(raw).2, "4.7.1");
        let doc = parse_document(raw);
        assert!(doc.fields.iter().any(|field| field.key == "metadata"));
        assert!(doc
            .fields
            .iter()
            .any(|field| field.key == "version" && field.value == "4.7.1"));
        assert!(!doc.fields.iter().any(|field| field.key == "scope"));
    }

    #[test]
    fn both_readers_preserve_literal_crlf_text_and_source_header() {
        let header = "name: Keep\r\ndescription: |-\r\n  第一行\r\n    缩进内容\r\n  第三行\r\nmetadata:\r\n  version: 2";
        let raw = format!("\u{FEFF}---\r\n{header}\r\n---\r\n\r\n# Body\r\n正文\r\n");
        assert_descriptions(&raw, "第一行\n  缩进内容\n第三行");
        let doc = parse_document(&raw);
        assert_eq!(doc.frontmatter, header);
        assert_eq!(doc.body, "# Body\r\n正文\r\n");
        assert_eq!(parse_skill_md(&raw).3, doc.body);
        assert!(raw.starts_with('\u{FEFF}'));
    }

    #[test]
    fn both_readers_apply_clip_strip_and_keep_chomping() {
        for (marker, expected) in [
            (">", "one two\n"),
            (">-", "one two"),
            (">+", "one two\n\n"),
            ("|", "one\ntwo\n"),
            ("|-", "one\ntwo"),
            ("|+", "one\ntwo\n\n"),
        ] {
            let raw =
                format!("---\nname: Keep\ndescription: {marker}\n  one\n  two\n\n---\n# Body");
            assert_descriptions(&raw, expected);
        }
    }

    #[test]
    fn single_line_quotes_duplicates_case_and_nested_fields_stay_unchanged() {
        let header = "name: Keep\nDescription: 'quoted: text'\nversion: 1\nmetadata:\n  version: 2\nmetadata.version: 3\ncustom: \"a:b\"\ndescription: \" >- \"";
        let fields = parse_fields(header);
        assert_eq!(fields[1], ("Description".into(), "quoted: text".into()));
        assert!(fields.contains(&("custom".into(), "a:b".into())));
        let raw = format!("---\n{header}\n---\n# Body");
        assert_eq!(parse_skill_md(&raw).1, " >- ");
        assert_eq!(parse_skill_md(&raw).2, "2");
        let doc = parse_document(&raw);
        assert!(doc.fields.iter().any(|field| field.key == "Description"));
        assert_eq!(doc.frontmatter, header);
    }

    #[test]
    fn folded_more_indented_lines_and_empty_blocks_are_not_markers() {
        let fields = parse_fields("description: >-\n  before\n    code\n  after\nother: yes");
        assert_eq!(fields[0].1, "before\n  code\nafter");
        assert_eq!(fields[1], ("other".into(), "yes".into()));
        assert_eq!(parse_fields("description: |-\nname: Keep")[0].1, "");
        assert_eq!(
            parse_fields("description: >- # folded\n  text")[0].1,
            "text"
        );
    }
}
