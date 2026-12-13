use std::cell::Cell;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use super::*;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "taskdock-archive-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
    fn zip(&self, name: &str, entries: &[(&str, &[u8])]) -> PathBuf {
        let path = self.path(name);
        let mut writer = ZipWriter::new(File::create_new(&path).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap();
        path
    }
    fn names(&self) -> Vec<String> {
        let mut names = fs::read_dir(&self.0)
            .unwrap()
            .map(|item| item.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        names.sort();
        names
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn version(path: &Path) -> String {
    preview_zip(path, &[], &|| false).unwrap().source_version
}

#[test]
fn unsafe_archive_components_and_paths_are_rejected() {
    for name in [
        "",
        ".",
        "..",
        "/absolute",
        "C:/drive",
        "../escape",
        "a/../../b",
        "a//b",
        "a\\b",
        "file:stream",
        "NUL.txt",
        "COM¹.log",
        "LPT9",
        "CONOUT$",
        "space ",
        "trailing.",
        " padded",
        "a/\0b",
    ] {
        assert!(validation::entry_path(name, false).is_err(), "{name:?}");
    }
    assert!(validation::entry_path(&vec!["a"; MAX_DEPTH + 1].join("/"), false).is_err());
    assert!(validation::entry_path("资料/说明.txt", false).is_ok());
    assert!(validation::entry_path("empty/", true).is_ok());
}

#[test]
fn duplicate_case_aliases_and_file_directory_conflicts_are_rejected() {
    for (first, second) in [
        ("a.txt", "a.txt"),
        ("a.txt", "A.TXT"),
        ("folder", "folder/child"),
        ("Folder/a", "folder/b"),
        ("I/a", "ı/b"),
        ("a/child", "a"),
    ] {
        let mut index = validation::EntryIndex::default();
        index.add(first, false, 1).unwrap();
        assert!(index.add(second, false, 1).is_err(), "{first}, {second}");
    }
    let mut index = validation::EntryIndex::default();
    index.add("folder/child", false, 1).unwrap();
    index.add("folder/", true, 0).unwrap();
    assert!(index.add("folder/", true, 0).is_err());
}

#[test]
fn declared_size_and_entry_budgets_are_enforced() {
    let mut index = validation::EntryIndex::default();
    assert!(index.add("huge", false, MAX_FILE_BYTES + 1).is_err());
    for number in 0..4 {
        index
            .add(&format!("file{number}"), false, MAX_FILE_BYTES)
            .unwrap();
    }
    assert!(index.add("overflow", false, 1).is_err());
    let mut index = validation::EntryIndex::default();
    for number in 0..MAX_ENTRIES {
        index.add(&format!("file{number}"), false, 0).unwrap();
    }
    assert!(index.add("overflow", false, 0).is_err());
}

#[test]
fn footer_preflight_rejects_oversized_metadata_before_archive_allocation() {
    let fixture = Fixture::new();
    let path = fixture.zip("large.zip", &[("item", b"x")]);
    let mut bytes = fs::read(&path).unwrap();
    let end = bytes.len() - 22;
    bytes[end + 8..end + 12].copy_from_slice(&[0xff, 0xff, 0xff, 0xff]);
    fs::write(&path, bytes).unwrap();
    assert!(preflight::check(&mut File::open(path).unwrap()).is_err());
}

#[test]
fn ordinary_zip64_footer_and_empty_archives_can_be_previewed() {
    let fixture = Fixture::new();
    let empty = fixture.zip("empty.zip", &[]);
    assert_eq!(preview_zip(&empty, &[], &|| false).unwrap().entry_count, 0);
    let path = fixture.zip("zip64.zip", &[("item.txt", b"x")]);
    let mut bytes = fs::read(&path).unwrap();
    let end = bytes.len() - 22;
    let mut eocd = bytes.split_off(end);
    let size = u32::from_le_bytes(eocd[12..16].try_into().unwrap()) as u64;
    let start = u32::from_le_bytes(eocd[16..20].try_into().unwrap()) as u64;
    bytes.extend_from_slice(b"PK\x06\x06");
    bytes.extend_from_slice(&44u64.to_le_bytes());
    bytes.extend_from_slice(&45u16.to_le_bytes());
    bytes.extend_from_slice(&45u16.to_le_bytes());
    bytes.extend_from_slice(&0u64.to_le_bytes());
    bytes.extend_from_slice(&1u64.to_le_bytes());
    bytes.extend_from_slice(&1u64.to_le_bytes());
    bytes.extend_from_slice(&size.to_le_bytes());
    bytes.extend_from_slice(&start.to_le_bytes());
    bytes.extend_from_slice(b"PK\x06\x07");
    bytes.extend_from_slice(&0u32.to_le_bytes());
    bytes.extend_from_slice(&(end as u64).to_le_bytes());
    bytes.extend_from_slice(&1u32.to_le_bytes());
    eocd[8..12].fill(0xff);
    eocd[12..20].fill(0xff);
    bytes.extend_from_slice(&eocd);
    fs::write(&path, bytes).unwrap();
    let preview = preview_zip(&path, &[], &|| false).unwrap();
    assert_eq!(preview.entry_count, 1);
    assert_eq!(preview.total_bytes, 1);
}

#[test]
fn exact_duplicate_central_directory_names_are_not_silently_folded() {
    let fixture = Fixture::new();
    let path = fixture.zip("duplicate.zip", &[("one.txt", b"one"), ("two.txt", b"two")]);
    let mut bytes = fs::read(&path).unwrap();
    for offset in 0..bytes.len() - 7 {
        if &bytes[offset..offset + 7] == b"two.txt" {
            bytes[offset..offset + 7].copy_from_slice(b"one.txt");
        }
    }
    fs::write(&path, bytes).unwrap();
    assert!(preview_zip(&path, &[], &|| false).is_err());
    assert_eq!(fixture.names(), vec!["duplicate.zip"]);
}

#[test]
fn local_and_central_header_name_mismatch_is_rejected() {
    let fixture = Fixture::new();
    let path = fixture.zip("mismatch.zip", &[("safe.txt", b"x")]);
    let mut bytes = fs::read(&path).unwrap();
    bytes[30..38].copy_from_slice(b"../x.txt");
    fs::write(&path, bytes).unwrap();
    assert!(preview_zip(&path, &[], &|| false).is_err());
}

#[test]
fn preview_lists_at_most_one_hundred_entries_with_full_totals() {
    let fixture = Fixture::new();
    let values: Vec<_> = (0..105).map(|index| format!("file-{index}.txt")).collect();
    let entries = values
        .iter()
        .map(|name| (name.as_str(), b"x".as_slice()))
        .collect::<Vec<_>>();
    let path = fixture.zip("preview.zip", &entries);
    let preview = preview_zip(&path, &[], &|| false).unwrap();
    assert_eq!(preview.entries.len(), PREVIEW_ENTRIES);
    assert_eq!(preview.entry_count, 105);
    assert_eq!(preview.total_bytes, 105);
    assert_eq!(fixture.names(), vec!["preview.zip"]);
}

#[test]
fn encrypted_and_symlink_archives_are_rejected() {
    let fixture = Fixture::new();
    let encrypted = fixture.zip("encrypted.zip", &[("item.txt", b"x")]);
    let mut bytes = fs::read(&encrypted).unwrap();
    bytes[6] |= 1;
    let central = bytes
        .windows(4)
        .position(|value| value == b"PK\x01\x02")
        .unwrap();
    bytes[central + 8] |= 1;
    fs::write(&encrypted, bytes).unwrap();
    assert!(preview_zip(&encrypted, &[], &|| false).is_err());
    let link = fixture.path("link.zip");
    let mut writer = ZipWriter::new(File::create_new(&link).unwrap());
    writer
        .add_symlink("link", "outside", SimpleFileOptions::default())
        .unwrap();
    writer.finish().unwrap();
    assert!(preview_zip(&link, &[], &|| false).is_err());
}

#[test]
fn protected_paths_and_relative_inputs_are_rejected_without_output() {
    let fixture = Fixture::new();
    let source = fixture.path("source.txt");
    fs::write(&source, "source").unwrap();
    assert!(compress_paths(&[source.clone()], &[fixture.0.clone()], &|| false).is_err());
    assert!(compress_paths(&[PathBuf::from("relative.txt")], &[], &|| false).is_err());
    let archive = fixture.zip("target.zip", &[("item.txt", b"data")]);
    let target = fixture.path("protected");
    fs::create_dir(&target).unwrap();
    assert!(extract_zip(
        &archive,
        Some(&target),
        &[target.clone()],
        &version(&archive),
        &|| false
    )
    .is_err());
    assert_eq!(fs::read_dir(target).unwrap().count(), 0);
}

#[test]
fn corrupted_content_is_checked_during_extraction_and_cleaned() {
    let fixture = Fixture::new();
    let archive = fixture.zip("broken.zip", &[("item.txt", b"unique-payload")]);
    let mut bytes = fs::read(&archive).unwrap();
    let offset = bytes
        .windows(14)
        .position(|value| value == b"unique-payload")
        .unwrap();
    bytes[offset] ^= 1;
    fs::write(&archive, bytes).unwrap();
    assert!(
        preview_zip(&archive, &[], &|| false).is_ok(),
        "预览只读取目录元数据"
    );
    assert!(extract_zip(&archive, None, &[], &version(&archive), &|| false).is_err());
    assert_eq!(fixture.names(), vec!["broken.zip"]);
}

#[test]
fn cancellation_during_streaming_removes_all_staging_artifacts() {
    let fixture = Fixture::new();
    let source = fixture.path("large.bin");
    fs::write(&source, vec![0u8; 2 * 1024 * 1024]).unwrap();
    let calls = Cell::new(0usize);
    let cancelled = || {
        calls.set(calls.get() + 1);
        calls.get() > 10
    };
    assert!(matches!(
        compress_paths(&[source], &[], &cancelled),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(fixture.names(), vec!["large.bin"]);
    let archive = fixture.zip("cancel.zip", &[("large.bin", &vec![1u8; 2 * 1024 * 1024])]);
    let calls = Cell::new(0usize);
    let cancelled = || {
        calls.set(calls.get() + 1);
        calls.get() > 8
    };
    assert!(matches!(
        extract_zip(&archive, None, &[], &version(&archive), &cancelled),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(fixture.names(), vec!["cancel.zip", "large.bin"]);
}

#[cfg(windows)]
#[test]
fn round_trip_preserves_unicode_empty_directories_and_keeps_both_names() {
    let fixture = Fixture::new();
    let folder = fixture.path("资料.v1");
    fs::create_dir(&folder).unwrap();
    fs::create_dir(folder.join("空目录")).unwrap();
    fs::write(folder.join("说明.txt"), "示例正文").unwrap();
    let first = compress_paths(&[folder.clone()], &[], &|| false).unwrap();
    assert!(first.path.ends_with("资料.v1.zip"));
    let second = compress_paths(&[folder.clone()], &[], &|| false).unwrap();
    assert!(second.path.ends_with("资料.v1 (2).zip"));
    let extracted = extract_zip(
        Path::new(&first.path),
        None,
        &[],
        &version(Path::new(&first.path)),
        &|| false,
    )
    .unwrap();
    assert!(extracted.path.ends_with("资料.v1 (2)"));
    let output = Path::new(&extracted.path).join("资料.v1");
    assert!(output.join("空目录").is_dir());
    assert_eq!(
        fs::read_to_string(output.join("说明.txt")).unwrap(),
        "示例正文"
    );
    assert_eq!(extracted.entry_count, 3);
    assert_eq!(extracted.total_bytes, "示例正文".len() as u64);
    assert_eq!(
        fs::read_to_string(folder.join("说明.txt")).unwrap(),
        "示例正文"
    );
}

#[cfg(windows)]
#[test]
fn multiple_files_and_highly_compressible_output_can_be_read_back() {
    let fixture = Fixture::new();
    let zeros = fixture.path("zeros.bin");
    let text = fixture.path("readme.txt");
    fs::write(&zeros, vec![0u8; 2 * 1024 * 1024]).unwrap();
    fs::write(&text, "readme").unwrap();
    let result = compress_paths(&[zeros, text], &[], &|| false).unwrap();
    assert!(result.path.ends_with("压缩文件.zip"));
    assert_eq!(
        preview_zip(Path::new(&result.path), &[], &|| false)
            .unwrap()
            .total_bytes,
        2 * 1024 * 1024 + 6
    );
    let target = fixture.path("output");
    fs::create_dir(&target).unwrap();
    let extracted = extract_zip(
        Path::new(&result.path),
        Some(&target),
        &[],
        &version(Path::new(&result.path)),
        &|| false,
    )
    .unwrap();
    assert_eq!(
        fs::read(Path::new(&extracted.path).join("zeros.bin")).unwrap(),
        vec![0u8; 2 * 1024 * 1024]
    );
    assert_eq!(
        fs::read_to_string(Path::new(&extracted.path).join("readme.txt")).unwrap(),
        "readme"
    );
}

#[cfg(windows)]
#[test]
fn source_junctions_are_rejected_and_their_targets_remain_untouched() {
    use std::os::windows::process::CommandExt;
    let fixture = Fixture::new();
    let folder = fixture.path("folder");
    let outside = fixture.path("outside");
    fs::create_dir(&folder).unwrap();
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("keep.txt"), "keep").unwrap();
    let link = folder.join("linked");
    let output = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&link)
        .arg(&outside)
        .creation_flags(0x08000000)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(compress_paths(&[folder], &[], &|| false).is_err());
    fs::remove_dir(link).unwrap();
    assert_eq!(
        fs::read_to_string(outside.join("keep.txt")).unwrap(),
        "keep"
    );
    assert_eq!(fixture.names(), vec!["folder", "outside"]);
}
