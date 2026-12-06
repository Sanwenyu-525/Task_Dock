//! 仅检验扩展名展示分类；分类不代表内容预览能力。

use super::*;

#[test]
fn office_preview_families_have_consistent_listing_categories() {
    let groups: &[(&[&str], &str)] = &[
        (&["doc", "dot", "docx", "docm", "dotx", "dotm", "odt", "ott", "rtf"], "doc"),
        (&["xls", "xlt", "xlsx", "xlsm", "xltx", "xltm", "ods", "ots"], "sheet"),
        (&["ppt", "pot", "pps", "pptx", "pptm", "potx", "potm", "ppsx", "ppsm", "odp", "otp"], "slide"),
    ];
    for (extensions, category) in groups {
        for extension in *extensions {
            assert_eq!(category_of(false, false, extension), *category, "{extension}");
        }
    }
}

#[test]
fn existing_categories_and_unsupported_formats_are_preserved() {
    for (extension, category) in [
        ("pdf", "doc"), ("csv", "sheet"), ("tsv", "sheet"), ("key", "slide"),
        ("zip", "archive"), ("png", "image"), ("rs", "code"), ("sql", "data"),
        ("exe", "program"), ("md", "text"), ("unknown", "other"),
    ] {
        assert_eq!(category_of(false, false, extension), category, "{extension}");
    }
    for extension in ["wps", "wpt", "et", "ett", "dps", "dpt", "pages", "numbers", "xlsb"] {
        assert_eq!(category_of(false, false, extension), "other", "{extension}");
    }
    assert_eq!(category_of(true, false, "docx"), "folder");
    assert_eq!(category_of(false, true, "docx"), "link");
}
