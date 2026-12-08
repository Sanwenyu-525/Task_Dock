use super::*;
use std::{fs, path::PathBuf};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("td-novel-guarded-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(path.join("source/sub")).unwrap();
        fs::create_dir(path.join("outside")).unwrap();
        Self(fs::canonicalize(path).unwrap())
    }
    fn root(&self) -> PathBuf {
        self.0.join("source")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn link_directory(link: &Path, target: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    {
        let output = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(super::super::scan::display_path(link))
            .arg(super::super::scan::display_path(target))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "junction fixture failed: {} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn validates_components_and_strict_decoding_and_hash_before_returning_text() {
    let f = Fixture::new();
    fs::write(f.root().join("sub/a.md"), "沈砚😀\r\n原件").unwrap();
    let opened = open_source(&f.root(), "sub/a.md").unwrap();
    assert!(!opened.identity.is_empty());
    assert_eq!(
        read_opened(opened, Some(&content_sha256("沈砚😀\r\n原件")))
            .unwrap()
            .text,
        "沈砚😀\r\n原件"
    );
    for relative in [
        "",
        "../outside/a.md",
        "/a.md",
        "sub/../a.md",
        "sub\\a.md",
        "a.md:stream",
        "sub//a.md",
        "./a.md",
        "sub/a.md.",
    ] {
        assert!(open_source(&f.root(), relative).is_err(), "{relative}");
    }
    fs::write(f.root().join("a.txt"), [0xFFu8, 0x61]).unwrap();
    assert!(read_opened(open_source(&f.root(), "a.txt").unwrap(), None).is_err());
    fs::write(f.root().join("a.txt"), "安全正文").unwrap();
    assert!(read_opened(open_source(&f.root(), "a.txt").unwrap(), Some("stale-hash")).is_err());
    fs::File::create(f.root().join("large.txt"))
        .unwrap()
        .set_len(MAX_SOURCE_FILE_BYTES + 1)
        .unwrap();
    assert!(read_opened(open_source(&f.root(), "large.txt").unwrap(), None).is_err());
}

#[test]
fn boundary_root_and_each_internal_directory_reject_links_or_reparse_points() {
    let f = Fixture::new();
    fs::write(f.0.join("outside/a.txt"), "不应读取的原文").unwrap();
    fs::create_dir(f.0.join("outside/nested")).unwrap();
    fs::write(f.0.join("outside/nested/a.txt"), "不应越过边界祖先读取").unwrap();
    fs::remove_dir(f.root().join("sub")).unwrap();
    link_directory(&f.root().join("sub"), &f.0.join("outside"));
    assert!(open_source(&f.root(), "sub/a.txt").is_err());
    let linked_root = f.0.join("linked-source");
    link_directory(&linked_root, &f.0.join("outside"));
    assert!(open_source(&linked_root, "a.txt").is_err());
    // A link in an ancestor above the registered boundary is also rejected.
    assert!(open_source(&linked_root.join("nested"), "a.txt").is_err());
}

#[test]
fn opened_object_is_not_reopened_after_namespace_substitution() {
    let f = Fixture::new();
    fs::write(f.root().join("sub/a.txt"), "原始安全正文").unwrap();
    let opened = open_source(&f.root(), "sub/a.txt").unwrap();
    let moved = f.0.join("moved");
    #[cfg(windows)]
    {
        assert!(
            fs::rename(f.root().join("sub"), &moved).is_err(),
            "directory lock must deny replacement"
        );
        assert!(fs::rename(f.root(), f.0.join("moved-root")).is_err());
        assert!(fs::write(f.root().join("sub/a.txt"), "替换原文").is_err());
        assert_eq!(read_opened(opened, None).unwrap().text, "原始安全正文");
    }
    #[cfg(unix)]
    {
        fs::rename(f.root().join("sub"), &moved).unwrap();
        link_directory(&f.root().join("sub"), &f.0.join("outside"));
        assert!(
            read_opened(opened, None).is_err(),
            "changed binding is rejected before reading"
        );
    }
}

#[cfg(unix)]
#[test]
fn leaf_symbolic_link_is_never_read() {
    let f = Fixture::new();
    let target = f.0.join("outside/a.txt");
    fs::write(&target, "不应读取").unwrap();
    std::os::unix::fs::symlink(target, f.root().join("a.txt")).unwrap();
    assert!(open_source(&f.root(), "a.txt").is_err());
}
