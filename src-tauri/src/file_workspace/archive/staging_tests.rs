use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;

use super::*;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "taskdock-archive-owner-test-{}",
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

#[test]
fn held_staging_cannot_be_rebound_and_success_does_not_clean_reused_old_names() {
    let fixture = Fixture::new();
    let (mut staging, mut output) = Staging::file(&fixture.0).unwrap();
    output.write_all(b"ours").unwrap();
    drop(output);
    let old = staging.path.clone();
    assert!(fs::rename(&old, fixture.0.join("hijack")).is_err());
    let published = staging.publish(&fixture.0, "result.zip").unwrap();
    fs::write(&old, "foreign").unwrap();
    staging.finish(Ok(())).unwrap();
    assert_eq!(fs::read_to_string(old).unwrap(), "foreign");
    assert_eq!(fs::read_to_string(published).unwrap(), "ours");
}

#[test]
fn failed_staging_deletes_only_the_held_object() {
    let fixture = Fixture::new();
    let foreign = fixture.0.join("foreign.txt");
    fs::write(&foreign, "foreign").unwrap();
    let (staging, output) = Staging::file(&fixture.0).unwrap();
    drop(output);
    let old = staging.path.clone();
    assert!(staging.finish(Err::<(), _>(invalid("模拟失败"))).is_err());
    assert!(!old.exists());
    assert_eq!(fs::read_to_string(foreign).unwrap(), "foreign");
}

#[test]
fn confirmed_source_version_rejects_same_length_archive_replacement_without_output() {
    let fixture = Fixture::new();
    let path = fixture.0.join("input.zip");
    let create = |payload: &[u8]| {
        let mut writer = zip::ZipWriter::new(File::create_new(&path).unwrap());
        writer
            .start_file(
                "item.txt",
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(payload).unwrap();
        writer.finish().unwrap();
    };
    create(b"old");
    let preview = preview_zip(&path, &[], &|| false).unwrap();
    assert!(!preview.source_version.is_empty());
    fs::rename(&path, fixture.0.join("previous.zip")).unwrap();
    create(b"new");
    assert!(matches!(
        extract_zip(&path, None, &[], &preview.source_version, &|| false),
        Err(AppError::Validation(_))
    ));
    assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 2);
}

#[test]
fn handle_rename_keeps_existing_targets_at_exact_usize_boundaries() {
    use std::os::windows::ffi::OsStrExt;
    for directory in [false, true] {
        let fixture = Fixture::new();
        let mut name = "collision".to_string();
        let offset = std::mem::offset_of!(
            windows_sys::Win32::Storage::FileSystem::FILE_RENAME_INFO,
            FileName
        );
        while (offset + fixture.0.join(&name).as_os_str().encode_wide().count() * 2)
            % std::mem::size_of::<usize>()
            != 0
        {
            name.push('x');
        }
        let target = fixture.0.join(&name);
        if directory {
            fs::create_dir(&target).unwrap();
            fs::write(target.join("foreign.txt"), "foreign").unwrap();
        } else {
            fs::write(&target, "foreign").unwrap();
        }
        let (mut staging, mut output) = Staging::file(&fixture.0).unwrap();
        output.write_all(b"ours").unwrap();
        drop(output);
        let published = staging.publish(&fixture.0, &name).unwrap();
        staging.finish(Ok(())).unwrap();
        assert_eq!(published, fixture.0.join(format!("{name} (2)")));
        let foreign = if directory {
            target.join("foreign.txt")
        } else {
            target
        };
        assert_eq!(fs::read_to_string(foreign).unwrap(), "foreign");
    }
}

#[test]
fn handle_rename_skips_occupied_nonempty_targets() {
    use std::fs::OpenOptions;
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    for directory in [false, true] {
        let fixture = Fixture::new();
        let target = fixture.0.join("occupied");
        if directory {
            fs::create_dir(&target).unwrap();
            fs::write(target.join("foreign.txt"), "foreign").unwrap();
        } else {
            fs::write(&target, "foreign").unwrap();
        }
        let _held_target = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&target)
            .unwrap();
        let (mut staging, mut output) = Staging::file(&fixture.0).unwrap();
        output.write_all(b"ours").unwrap();
        drop(output);
        let published = staging.publish(&fixture.0, "occupied").unwrap();
        staging.finish(Ok(())).unwrap();
        assert_eq!(published, fixture.0.join("occupied (2)"));
        let foreign = if directory {
            target.join("foreign.txt")
        } else {
            target
        };
        assert_eq!(fs::read_to_string(foreign).unwrap(), "foreign");
    }
}

#[test]
fn access_and_sharing_errors_are_collisions_only_when_target_now_exists() {
    let fixture = Fixture::new();
    let target = fixture.0.join("candidate");
    for code in [5, 32] {
        let error = std::io::Error::from_raw_os_error(code);
        assert!(!staging::target_collision(&target, &error));
        fs::create_dir(&target).unwrap();
        fs::write(target.join("foreign.txt"), "foreign").unwrap();
        assert!(staging::target_collision(&target, &error));
        assert!(!staging::target_collision(
            &target,
            &std::io::Error::from_raw_os_error(87)
        ));
        fs::remove_file(target.join("foreign.txt")).unwrap();
        fs::remove_dir(&target).unwrap();
    }
}

#[test]
fn io_context_preserves_permission_category_and_adds_no_paths() {
    let error = io_at(
        "extract.create-output-file",
        std::io::Error::from_raw_os_error(5),
    );
    let AppError::Io(error) = error else {
        panic!("必须保留 IO 错误类型")
    };
    assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
    assert!(error.to_string().contains("extract.create-output-file"));
    assert!(error.to_string().contains("os error 5"));
    assert!(!error
        .to_string()
        .contains(std::env::temp_dir().to_string_lossy().as_ref()));
}
