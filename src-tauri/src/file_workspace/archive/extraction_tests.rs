use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

use super::extraction_output::ExtractionOutput;
use super::*;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "taskdock-extract-owner-test-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn write(output: &mut ExtractionOutput, path: &str, bytes: &[u8]) {
    output
        .write_file(Path::new(path), |file| {
            file.write_all(bytes).unwrap();
            Ok(Sha256::digest(bytes).into())
        })
        .unwrap();
}

#[test]
fn completed_output_succeeds_while_child_file_and_directory_deny_delete_sharing() {
    let fixture = Fixture::new();
    let mut output = ExtractionOutput::create(&fixture.0, "payload").unwrap();
    write(&mut output, "folder/file.txt", b"ours");
    let path = output.path.clone();
    let _file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(path.join("folder/file.txt"))
        .unwrap();
    let _directory = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path.join("folder"))
        .unwrap();
    assert_eq!(output.finish(Ok(())).unwrap(), path);
    assert_eq!(
        fs::read_to_string(path.join("folder/file.txt")).unwrap(),
        "ours"
    );
}

#[test]
fn repeated_real_zip_extraction_always_reserves_a_new_final_directory() {
    let fixture = Fixture::new();
    let path = fixture.0.join("payload.zip");
    let mut writer = zip::ZipWriter::new(File::create_new(&path).unwrap());
    writer
        .start_file("folder/data.txt", zip::write::SimpleFileOptions::default())
        .unwrap();
    writer.write_all(b"payload").unwrap();
    writer.finish().unwrap();
    let preview = preview_zip(&path, &[], &|| false).unwrap();
    let mut previous = Vec::new();
    for number in 1..=25 {
        let result = extract_zip(&path, None, &[], &preview.source_version, &|| false).unwrap();
        let expected = if number == 1 {
            "payload".to_string()
        } else {
            format!("payload ({number})")
        };
        assert_eq!(
            Path::new(&result.path).file_name().unwrap(),
            expected.as_str()
        );
        assert_eq!(
            fs::read_to_string(Path::new(&result.path).join("folder/data.txt")).unwrap(),
            "payload"
        );
        previous.push(
            OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .open(Path::new(&result.path).join("folder/data.txt"))
                .unwrap(),
        );
    }
}

#[test]
fn cancellation_rolls_back_completed_files_and_directories_without_residue() {
    let fixture = Fixture::new();
    let mut output = ExtractionOutput::create(&fixture.0, "cancel").unwrap();
    let path = output.path.clone();
    for number in 0..150 {
        write(&mut output, &format!("folder/file-{number}.txt"), b"ours");
    }
    assert!(matches!(
        output.finish(Err(AppError::Conflict("取消".into()))),
        Err(AppError::Conflict(_))
    ));
    assert!(!path.exists());
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 0);
}

#[test]
fn failed_current_write_removes_its_still_held_partial_file() {
    let fixture = Fixture::new();
    let mut output = ExtractionOutput::create(&fixture.0, "partial").unwrap();
    let path = output.path.clone();
    let result = output.write_file(Path::new("folder/broken.txt"), |file| {
        file.write_all(b"partial").unwrap();
        Err(invalid("模拟 CRC 失败"))
    });
    assert!(output.finish(result).is_err());
    assert!(!path.exists());
}

#[test]
fn rollback_preserves_untracked_foreign_content_and_reports_incomplete_cleanup() {
    let fixture = Fixture::new();
    let mut output = ExtractionOutput::create(&fixture.0, "foreign").unwrap();
    let path = output.path.clone();
    write(&mut output, "ours.txt", b"ours");
    fs::write(path.join("foreign.txt"), "foreign").unwrap();
    let error = output.finish(Err(invalid("模拟失败"))).unwrap_err();
    assert!(error.to_string().contains("rollback-incomplete"));
    assert!(!path.join("ours.txt").exists());
    assert_eq!(
        fs::read_to_string(path.join("foreign.txt")).unwrap(),
        "foreign"
    );
}

#[test]
fn rollback_preserves_replaced_and_modified_completed_files() {
    for replaced in [false, true] {
        let fixture = Fixture::new();
        let mut output = ExtractionOutput::create(&fixture.0, "changed").unwrap();
        let path = output.path.clone();
        write(&mut output, "item.txt", b"ours");
        if replaced {
            fs::rename(path.join("item.txt"), path.join("saved.txt")).unwrap();
        }
        fs::write(path.join("item.txt"), "user").unwrap();
        let error = output.finish(Err(invalid("模拟失败"))).unwrap_err();
        assert!(error.to_string().contains("rollback-incomplete"));
        assert_eq!(fs::read_to_string(path.join("item.txt")).unwrap(), "user");
        if replaced {
            assert_eq!(fs::read_to_string(path.join("saved.txt")).unwrap(), "ours");
        }
    }
}

#[test]
fn rollback_preserves_a_replaced_parent_directory() {
    let fixture = Fixture::new();
    let mut output = ExtractionOutput::create(&fixture.0, "changed-parent").unwrap();
    let path = output.path.clone();
    write(&mut output, "folder/item.txt", b"ours");
    fs::rename(path.join("folder"), path.join("saved-folder")).unwrap();
    fs::create_dir(path.join("folder")).unwrap();
    fs::write(path.join("folder/foreign.txt"), "foreign").unwrap();
    assert!(output.finish(Err(invalid("模拟失败"))).is_err());
    assert_eq!(
        fs::read_to_string(path.join("folder/foreign.txt")).unwrap(),
        "foreign"
    );
    assert_eq!(
        fs::read_to_string(path.join("saved-folder/item.txt")).unwrap(),
        "ours"
    );
}

#[test]
fn rollback_hash_preserves_modified_bytes_even_when_identity_size_and_mtime_match() {
    let fixture = Fixture::new();
    let mut output = ExtractionOutput::create(&fixture.0, "same-metadata").unwrap();
    let path = output.path.clone();
    write(&mut output, "item.txt", b"ours");
    let modified = fs::metadata(path.join("item.txt"))
        .unwrap()
        .modified()
        .unwrap();
    let mut changed = OpenOptions::new()
        .write(true)
        .open(path.join("item.txt"))
        .unwrap();
    changed.write_all(b"user").unwrap();
    changed.set_modified(modified).unwrap();
    drop(changed);
    assert_eq!(
        super::super::identity::identity_of_handle(&File::open(path.join("item.txt")).unwrap())
            .unwrap(),
        output.records.last().unwrap().identity
    );
    assert!(output
        .finish(Err(invalid("模拟失败")))
        .unwrap_err()
        .to_string()
        .contains("rollback-incomplete"));
    assert_eq!(fs::read_to_string(path.join("item.txt")).unwrap(), "user");
}
