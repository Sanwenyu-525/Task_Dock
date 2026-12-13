//! 只删除由知识库导入生成的托管副本，不接受任意相对文件路径。

use std::io::{self, ErrorKind};
use std::path::{Component, Path};

/// `true` 表示副本已删除；`false` 仅表示副本或其托管父目录已经不存在。
/// 不删除空目录，避免在文件删除后重新解析路径并引入新的目录竞态。
/// `data_dir` 是调用方提供的可信锚点，其内部目录和叶子均拒绝链接/重解析点。
pub(super) fn remove_managed_copy(data_dir: &Path, kb_id: &str, rel: &str) -> io::Result<bool> {
    let name = managed_name(kb_id, rel)?;
    if !data_dir.is_absolute()
        || data_dir
            .components()
            .any(|part| part == Component::ParentDir)
    {
        return Err(invalid_path());
    }
    match remove_copy(data_dir, kb_id, name) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn invalid_path() -> io::Error {
    io::Error::new(ErrorKind::InvalidInput, "非法知识库托管副本路径")
}

pub(super) fn managed_name<'a>(kb_id: &str, rel: &'a str) -> io::Result<&'a str> {
    if kb_id.is_empty()
        || kb_id.chars().count() > 64
        || kb_id == "."
        || kb_id.contains("..")
        || kb_id.ends_with(['.', ' '])
        || kb_id
            .chars()
            .any(|ch| ch.is_control() || "/\\:<>\"|?*".contains(ch))
    {
        return Err(invalid_path());
    }
    let Some((owner, name)) = rel.split_once('/') else {
        return Err(invalid_path());
    };
    if owner != kb_id {
        return Err(invalid_path());
    }
    let (stem, ext) = name.split_once('.').unwrap_or((name, ""));
    let id = uuid::Uuid::parse_str(stem).map_err(|_| invalid_path())?;
    if id.get_version_num() != 4
        || id.get_variant() != uuid::Variant::RFC4122
        || id.to_string() != stem
        || (name.contains('.') && ext.is_empty())
        || ext.len() > 12
        || !ext
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    {
        return Err(invalid_path());
    }
    Ok(name)
}

#[cfg(windows)]
fn open_directory(path: &Path) -> io::Result<std::fs::File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
    };

    let directory = std::fs::OpenOptions::new()
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = directory.metadata()?;
    if !metadata.is_dir() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(invalid_path());
    }
    Ok(directory)
}

#[cfg(windows)]
fn opened_path(file: &std::fs::File) -> io::Result<std::path::PathBuf> {
    use std::os::windows::io::AsRawHandle;
    crate::fs_safety::final_path_for_handle(file.as_raw_handle() as _).ok_or_else(invalid_path)
}

#[cfg(windows)]
fn verify_opened_path(file: &std::fs::File, expected: &Path) -> io::Result<()> {
    if crate::fs_safety::normalized_windows_path(&opened_path(file)?)
        != crate::fs_safety::normalized_windows_path(expected)
    {
        return Err(invalid_path());
    }
    Ok(())
}

#[cfg(windows)]
fn lock_directories(
    data_dir: &Path,
    kb_id: &str,
) -> io::Result<(std::path::PathBuf, Vec<std::fs::File>)> {
    // data_dir 是调用方的可信锚点。只锁应用目录，避免卷根/系统目录的常驻
    // 写句柄导致正常删除被阻塞；其 canonical 路径由固定句柄获取。
    let anchor = open_directory(data_dir)?;
    let mut current = opened_path(&anchor)?;
    let mut locks = vec![anchor];
    for part in ["knowledge", kb_id] {
        current.push(part);
        let directory = open_directory(&current)?;
        verify_opened_path(&directory, &current)?;
        locks.push(directory);
    }
    Ok((current, locks))
}

#[cfg(windows)]
fn remove_copy(data_dir: &Path, kb_id: &str, name: &str) -> io::Result<()> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, DELETE, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_DISPOSITION_INFO, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_READ_ATTRIBUTES,
    };

    let (directory, locks) = lock_directories(data_dir, kb_id)?;
    let file = std::fs::OpenOptions::new()
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .share_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(directory.join(name))?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(invalid_path());
    }
    for (path, handle) in directory.ancestors().take(3).zip(locks.iter().rev()) {
        verify_opened_path(handle, path)?;
    }
    verify_opened_path(&file, &directory.join(name))?;
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: File 独占持有有效句柄，结构体布局和大小由 windows-sys 提供。
    // 校验和删除都使用同一文件句柄，不重新解析叶子路径。
    let deleted = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle() as _,
            FileDispositionInfo,
            &disposition as *const _ as *const _,
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    };
    if deleted == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(unix)]
fn remove_copy(data_dir: &Path, kb_id: &str, name: &str) -> io::Result<()> {
    use rustix::fs::{open, openat, statat, unlinkat, AtFlags, Mode, OFlags};
    use std::os::unix::fs::MetadataExt;

    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    // 允许可信锚点祖先的系统路径别名（如 macOS 的 /var -> /private/var），
    // 锚点自身与其内部目录逐级使用 NOFOLLOW，后续操作只相对于固定描述符。
    let mut directory = open(data_dir, flags, Mode::empty())?;
    for name in ["knowledge", kb_id] {
        directory = openat(&directory, name, flags, Mode::empty())?;
    }
    let leaf_flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let file = std::fs::File::from(openat(&directory, name, leaf_flags, Mode::empty())?);
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(invalid_path());
    }
    let current = statat(&directory, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if current.st_dev as u64 != metadata.dev() || current.st_ino as u64 != metadata.ino() {
        return Err(io::Error::new(ErrorKind::Other, "托管副本已被替换"));
    }
    // 固定的目录描述符保证父目录被换成链接也不会越界。POSIX 没有按文件句柄
    // unlink 的接口，比对与 unlinkat 间仍可能被替换；unlinkat 不跟随叶子链接。
    unlinkat(&directory, name, AtFlags::empty())?;
    Ok(())
}

#[cfg(not(any(windows, unix)))]
fn remove_copy(_: &Path, _: &str, _: &str) -> io::Result<()> {
    Err(io::Error::new(
        ErrorKind::Unsupported,
        "当前平台不支持安全删除托管副本",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const KB: &str = "test-kb";
    const NAME: &str = "550e8400-e29b-41d4-a716-446655440000.md";

    #[cfg(windows)]
    struct Fixture(std::path::PathBuf);

    #[cfg(windows)]
    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("td-managed-copy-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(root.join("knowledge").join(KB)).unwrap();
            Self(root)
        }

        fn path(&self) -> std::path::PathBuf {
            self.0.join("knowledge").join(KB).join(NAME)
        }

        fn remove(&self) -> io::Result<bool> {
            remove_managed_copy(&self.0, KB, &format!("{KB}/{NAME}"))
        }
    }

    #[cfg(windows)]
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn rejects_uuid_names_that_the_importer_cannot_generate() {
        for name in [
            NAME.to_uppercase(),
            "550e8400-e29b-11d4-a716-446655440000.md".into(),
            "550e8400-e29b-41d4-c716-446655440000.md".into(),
            "550e8400e29b41d4a716446655440000.md".into(),
        ] {
            assert!(managed_name(KB, &format!("{KB}/{name}")).is_err(), "{name}");
        }
    }

    #[test]
    fn accepts_generated_extensionless_and_normalized_extension_names() {
        let id = "550e8400-e29b-41d4-a716-446655440000";
        for name in [
            id.to_string(),
            format!("{id}.md"),
            format!("{id}.a12345678901"),
        ] {
            assert_eq!(managed_name(KB, &format!("{KB}/{name}")).unwrap(), name);
        }
        for name in [
            format!("{id}."),
            format!("{id}.a123456789012"),
            format!("{id}.m.d"),
        ] {
            assert!(managed_name(KB, &format!("{KB}/{name}")).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn directory_locks_prevent_parent_replacement_until_released() {
        let fixture = Fixture::new();
        let directory = fixture.path().parent().unwrap().to_path_buf();
        let (_, locks) = lock_directories(&fixture.0, KB).unwrap();
        assert!(std::fs::rename(&directory, directory.with_extension("moved")).is_err());
        assert!(std::fs::rename(&fixture.0, fixture.0.with_extension("moved")).is_err());
        drop(locks);
        let moved = directory.with_extension("moved");
        std::fs::rename(&directory, &moved).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn an_open_copy_is_an_error_and_can_be_removed_after_release() {
        use std::os::windows::fs::OpenOptionsExt;

        let fixture = Fixture::new();
        std::fs::write(fixture.path(), "copy").unwrap();
        let open = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(fixture.path())
            .unwrap();
        assert!(fixture.remove().is_err());
        assert!(fixture.path().exists());
        drop(open);
        assert!(fixture.remove().unwrap());
    }
}
