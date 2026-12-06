use super::*;

pub(super) struct TestDir(pub(super) PathBuf);

impl TestDir {
    pub(super) fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("taskdock-editor-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    pub(super) fn file(&self, name: &str, bytes: &[u8]) -> String {
        let path = self.0.join(name);
        fs::write(&path, bytes).unwrap();
        path.to_string_lossy().into_owned()
    }

    pub(super) fn assert_only(&self, name: &str) {
        let entries: Vec<_> = fs::read_dir(&self.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(entries, vec![std::ffi::OsString::from(name)]);
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn complete_bytes_larger_than_preview_limit_round_trip() {
    let root = TestDir::new();
    let mut original = vec![b'x'; 600 * 1024];
    original.extend_from_slice("尾部不会被截断\r\n".as_bytes());
    let path = root.file("chapter.md", &original);
    let opened = read_file(&path, &[]).unwrap();
    assert!(!opened.readonly);
    assert_eq!(STANDARD.decode(&opened.base64).unwrap(), original);
    let replacement = b"new\r\nbytes\n";
    let saved = save_file(&path, &STANDARD.encode(replacement), &opened.revision, &[]).unwrap();
    assert_eq!(fs::read(&path).unwrap(), replacement);
    assert_eq!(
        Some(read_file(&path, &[]).unwrap().revision),
        saved.revision
    );
    assert_ne!(saved.revision, Some(opened.revision));
    root.assert_only("chapter.md");
}

#[test]
fn same_length_external_change_is_not_overwritten() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"old text");
    let opened = read_file(&path, &[]).unwrap();
    fs::write(&path, b"new text").unwrap();
    let error = save_file(&path, &STANDARD.encode("editor"), &opened.revision, &[]).unwrap_err();
    assert_eq!(error.code(), "CONFLICT");
    assert_eq!(fs::read(&path).unwrap(), b"new text");
    root.assert_only("chapter.txt");
}

#[test]
fn identical_bytes_at_replaced_path_are_a_different_revision() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"same");
    let opened = read_file(&path, &[]).unwrap();
    fs::rename(&path, root.0.join("previous.txt")).unwrap();
    fs::write(&path, b"same").unwrap();
    let error = save_file(&path, &STANDARD.encode("mine"), &opened.revision, &[]).unwrap_err();
    assert_eq!(error.code(), "CONFLICT");
    assert_eq!(fs::read(&path).unwrap(), b"same");
}

#[test]
fn replace_failure_preserves_original_and_removes_temp() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"original");
    let opened = read_file(&path, &[]).unwrap();
    let error = save_with_replace(
        &path,
        &STANDARD.encode("new"),
        &opened.revision,
        &[],
        |_, _| {
            Err(AppError::Io(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "test",
            )))
        },
    )
    .unwrap_err();
    assert_eq!(error.code(), "PERMISSION_DENIED");
    assert_eq!(fs::read(&path).unwrap(), b"original");
    root.assert_only("chapter.txt");
}

#[test]
fn readonly_save_is_denied_without_changing_bytes() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"original");
    let mut permissions = fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&path, permissions.clone()).unwrap();
    let opened = read_file(&path, &[]).unwrap();
    assert!(opened.readonly);
    let result = save_file(&path, &STANDARD.encode("new"), &opened.revision, &[]);
    assert!(result.is_err());
    assert_eq!(fs::read(&path).unwrap(), b"original");
    permissions.set_readonly(false);
    fs::set_permissions(&path, permissions).unwrap();
    root.assert_only("chapter.txt");
}

#[test]
fn protected_unknown_binary_and_oversize_files_are_rejected() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"original");
    assert!(read_file(&path, std::slice::from_ref(&root.0)).is_err());
    assert!(read_file(&root.file("unknown.bin", b"text"), &[]).is_err());
    assert!(read_file(&root.file("binary.txt", &[0, 1]), &[]).is_err());
    let huge = root.file("huge.txt", &vec![b'a'; EditorFileKind::Text.limit() + 1]);
    assert!(read_file(&huge, &[]).is_err());
}

#[test]
fn malformed_or_oversize_save_payload_preserves_file() {
    let root = TestDir::new();
    let path = root.file("chapter.txt", b"original");
    let opened = read_file(&path, &[]).unwrap();
    for encoded in [
        "invalid!".to_string(),
        STANDARD.encode([0xff]),
        STANDARD.encode([0xff, 0xfe, 0x00]),
        STANDARD.encode([0xff, 0xfe, 0x00, 0xd8]),
        "A".repeat(EditorFileKind::Text.limit().div_ceil(3) * 4 + 4),
    ] {
        assert!(save_file(&path, &encoded, &opened.revision, &[]).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }
    root.assert_only("chapter.txt");
}

#[test]
fn utf16_bom_and_mixed_line_endings_are_preserved_as_bytes() {
    let root = TestDir::new();
    for (name, little) in [("le.txt", true), ("be.txt", false)] {
        let mut bytes = if little {
            vec![0xff, 0xfe]
        } else {
            vec![0xfe, 0xff]
        };
        for unit in "正文\r\n下一行\n末尾\r".encode_utf16() {
            bytes.extend_from_slice(&if little {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
        let path = root.file(name, &bytes);
        let opened = read_file(&path, &[]).unwrap();
        save_file(&path, &opened.base64, &opened.revision, &[]).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}

#[test]
fn explicit_text_names_only_and_no_category_fallback() {
    for name in [
        "README",
        "LICENSE",
        "Makefile",
        ".env",
        ".gitignore",
        "x.TSX",
    ] {
        assert_eq!(
            format::kind_for_path(Path::new(name)).unwrap(),
            EditorFileKind::Text
        );
    }
    for name in ["file.doc", "file.pdf", "file.png", "unknown", "README.bin"] {
        assert!(format::kind_for_path(Path::new(name)).is_err());
    }
}

#[test]
fn docx_requires_complete_zip_directory_and_document_entries() {
    fn archive(names: &[&str]) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut entries = Vec::new();
        for name in names {
            let local = bytes.len();
            bytes.extend_from_slice(b"PK\x03\x04");
            bytes.extend_from_slice(&[0; 26]);
            bytes[local + 26..local + 28].copy_from_slice(&(name.len() as u16).to_le_bytes());
            bytes.extend_from_slice(name.as_bytes());
            entries.push((local, *name));
        }
        let start = bytes.len();
        for (local, name) in &entries {
            let offset = bytes.len();
            bytes.extend_from_slice(b"PK\x01\x02");
            bytes.extend_from_slice(&[0; 42]);
            bytes[offset + 28..offset + 30].copy_from_slice(&(name.len() as u16).to_le_bytes());
            bytes[offset + 42..offset + 46].copy_from_slice(&(*local as u32).to_le_bytes());
            bytes.extend_from_slice(name.as_bytes());
        }
        let size = bytes.len() - start;
        bytes.extend_from_slice(b"PK\x05\x06");
        bytes.extend_from_slice(&[0; 4]);
        bytes.extend_from_slice(&(names.len() as u16).to_le_bytes());
        bytes.extend_from_slice(&(names.len() as u16).to_le_bytes());
        bytes.extend_from_slice(&(size as u32).to_le_bytes());
        bytes.extend_from_slice(&(start as u32).to_le_bytes());
        bytes.extend_from_slice(&[0; 2]);
        bytes
    }
    let root = TestDir::new();
    let good = archive(&["[Content_Types].xml", "word/document.xml"]);
    let path = root.file("document.docx", &good);
    let opened = read_file(&path, &[]).unwrap();
    assert_eq!(opened.kind, EditorFileKind::Docx);
    save_file(&path, &opened.base64, &opened.revision, &[]).unwrap();
    assert_eq!(fs::read(&path).unwrap(), good);
    for bad in [
        b"not docx".to_vec(),
        archive(&["random.xml"]),
        good[..good.len() - 1].to_vec(),
    ] {
        assert!(save_file(
            &path,
            &STANDARD.encode(bad),
            &read_file(&path, &[]).unwrap().revision,
            &[]
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), good);
    }
}
