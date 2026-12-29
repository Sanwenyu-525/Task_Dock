//! Pure data-root selection and same-directory identity. Not yet wired into startup.
//! No environment mutation, implicit directory creation, process locking or DB open.
//! Missing directories require deliberate creation by the authorized caller, then
//! resolution again. Identity is separate from the ordinary path handed to SQLite.
use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::path::Component;

use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DataDirectorySelection {
    pub(crate) requested: PathBuf,
    pub(crate) formal_default: PathBuf,
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

/// Inputs are explicit: caller supplies actual OS roaming data directory and
/// the original app identifier, before Tauri derives instance identity.
pub(crate) fn select_data_directory(
    base: &str,
    roaming: &Path,
    dev: bool,
    override_dir: Option<&OsStr>,
) -> io::Result<DataDirectorySelection> {
    if base.is_empty()
        || !base.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_')
        || base == "." || base == ".." || base.ends_with('.')
    {
        return Err(invalid("invalid base application identifier"));
    }
    if !roaming.is_absolute() {
        return Err(invalid("OS roaming data directory must be absolute"));
    }
    let formal_default = roaming.join(base);
    let requested = match override_dir {
        Some(value) => {
            let path = PathBuf::from(value);
            if value.is_empty() || !path.is_absolute() {
                return Err(invalid("explicit data directory must be absolute and nonempty"));
            }
            path
        }
        None if dev => formal_default.join("dev-instance"),
        None => formal_default.clone(),
    };
    Ok(DataDirectorySelection { requested, formal_default })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DirectoryKey {
    volume: u64,
    object: [u8; 16],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedDirectory {
    pub(crate) io_path: PathBuf,
    pub(crate) key: DirectoryKey,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedDataDirectory {
    pub(crate) directory: ResolvedDirectory,
    pub(crate) instance_id: String,
}

fn isolated_instance_identifier(base: &str, key: &DirectoryKey) -> String {
    let mut digest = Sha256::new();
    digest.update(b"taskdock-data-directory-v1");
    digest.update(key.volume.to_le_bytes());
    digest.update(key.object);
    let token = digest.finalize()[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    format!("{base}.iso.{token}")
}

/// Explicit override of the actual formal default gets the original base
/// identity, rather than a second mutex/AUMID. A genuinely absent default
/// cannot denote an existing requested directory; every other error propagates.
pub(crate) fn resolve_data_directory(
    base: &str,
    selection: &DataDirectorySelection,
) -> io::Result<ResolvedDataDirectory> {
    let directory = resolve_existing_directory(&selection.requested)?;
    let is_formal_default = match resolve_existing_directory(&selection.formal_default) {
        Ok(default) => default.key == directory.key,
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => return Err(error),
    };
    let instance_id = if is_formal_default {
        base.to_string()
    } else {
        isolated_instance_identifier(base, &directory.key)
    };
    Ok(ResolvedDataDirectory { directory, instance_id })
}

#[cfg(windows)]
fn ordinary_dos_path(path: &Path) -> io::Result<PathBuf> {
    use std::path::Prefix;
    let mut parts = path.components();
    let drive = match parts.next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => drive,
            _ => return Err(invalid("data directory requires a local DOS drive")),
        },
        _ => return Err(invalid("data directory requires a local DOS drive")),
    };
    if !matches!(parts.next(), Some(Component::RootDir)) {
        return Err(invalid("data directory requires an absolute DOS path"));
    }
    let mut ordinary = PathBuf::from(format!("{}:\\", char::from(drive)));
    for part in parts {
        ordinary.push(part.as_os_str());
    }
    Ok(ordinary)
}

#[cfg(windows)]
fn require_fixed_drive(path: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    // Win32 DRIVE_FIXED = 3; no additional WindowsProgramming feature needed.
    let root: PathBuf = path.components().take(2).collect();
    let wide: Vec<u16> = root.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe { GetDriveTypeW(wide.as_ptr()) } != 3 {
        return Err(invalid("data directory requires a fixed local drive"));
    }
    Ok(())
}

#[cfg(windows)]
fn directory_key(path: &Path) -> io::Result<DirectoryKey> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileIdInfo, GetFileInformationByHandleEx, FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_INFO,
        FILE_READ_ATTRIBUTES,
    };
    let file = std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    if !file.metadata()?.is_dir() {
        return Err(invalid("data directory target is not a directory"));
    }
    let mut id = std::mem::MaybeUninit::<FILE_ID_INFO>::zeroed();
    let result = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            id.as_mut_ptr().cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32,
        )
    };
    if result == 0 {
        return Err(io::Error::last_os_error());
    }
    let id = unsafe { id.assume_init() };
    if id.FileId.Identifier == [0; 16] {
        return Err(io::Error::new(io::ErrorKind::Unsupported, "directory identity unavailable"));
    }
    Ok(DirectoryKey { volume: id.VolumeSerialNumber, object: id.FileId.Identifier })
}

#[cfg(windows)]
pub(crate) fn resolve_existing_directory(path: &Path) -> io::Result<ResolvedDirectory> {
    // Reject direct UNC or remote mapped drives. Local aliases are permitted
    // only if their resolved target is also on a fixed local drive.
    if !path.is_absolute() {
        return Err(invalid("data directory must be absolute"));
    }
    let requested = ordinary_dos_path(path)?;
    require_fixed_drive(&requested)?;
    let canonical = ordinary_dos_path(&std::fs::canonicalize(path)?)?;
    require_fixed_drive(&canonical)?;
    // The ordinary path retained for SQLite must refer to the same object
    // as the original input. This check alone is not a lifetime lease.
    let key = directory_key(path)?;
    if directory_key(&requested)? != key || directory_key(&canonical)? != key {
        return Err(io::Error::new(io::ErrorKind::Other, "data directory changed during resolution"));
    }
    Ok(ResolvedDirectory { io_path: canonical, key })
}


/// Only the primary managed SQLite family. This is a read-only, point-in-time
/// check, not a directory lease or a guarantee against subsequent replacement.
#[cfg(windows)]
pub(crate) fn validate_managed_sqlite_files(root: &ResolvedDirectory) -> io::Result<()> {
    const NAMES: [&str; 4] = ["task-dock.db", "task-dock.db-wal", "task-dock.db-shm", "task-dock.db-journal"];

    fn observe(root: &ResolvedDirectory) -> io::Result<Vec<Option<DirectoryKey>>> {
        if resolve_existing_directory(&root.io_path)? != *root {
            return Err(invalid("managed SQLite directory identity changed"));
        }
        let mut identities: Vec<Option<DirectoryKey>> = Vec::with_capacity(NAMES.len());
        for name in NAMES {
            let identity = managed_sqlite_file_identity(&root.io_path.join(name))?;
            if let Some(key) = &identity {
                if key.volume != root.key.volume || identities.iter().any(|other| other.as_ref() == Some(key)) {
                    return Err(invalid("managed SQLite file identity escapes or aliases its directory"));
                }
            }
            identities.push(identity);
        }
        if resolve_existing_directory(&root.io_path)? != *root {
            return Err(invalid("managed SQLite directory identity changed"));
        }
        Ok(identities)
    }

    let before = observe(root)?;
    let after = observe(root)?;
    if before != after {
        return Err(invalid("managed SQLite files changed during validation"));
    }
    if before[0].is_none() && before[1..].iter().any(Option::is_some) {
        return Err(invalid("managed SQLite sidecar exists without main database"));
    }
    Ok(())
}

#[cfg(windows)]
fn managed_sqlite_file_identity(path: &Path) -> io::Result<Option<DirectoryKey>> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileIdInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO, FILE_READ_ATTRIBUTES,
    };
    let validate_metadata = |metadata: &std::fs::Metadata| {
        if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            Err(invalid("managed SQLite path is not an ordinary file"))
        } else {
            Ok(())
        }
    };
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => validate_metadata(&metadata)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            // Non-followed probe again; dangling links must not be treated as absent.
            // The caller separately checks the resolved root before and after.
            return match std::fs::symlink_metadata(path) {
                Err(second) if second.kind() == io::ErrorKind::NotFound => Ok(None),
                Err(second) => Err(second),
                Ok(_) => Err(invalid("managed SQLite file appeared during validation")),
            };
        }
        Err(error) => return Err(error),
    }
    let file = std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    validate_metadata(&file.metadata()?)?;
    let handle = file.as_raw_handle();
    let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::zeroed();
    if unsafe { GetFileInformationByHandle(handle, info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 || info.nNumberOfLinks != 1 {
        return Err(invalid("managed SQLite file is reparse-backed or has unexpected link count"));
    }
    let mut id = std::mem::MaybeUninit::<FILE_ID_INFO>::zeroed();
    if unsafe {
        GetFileInformationByHandleEx(handle, FileIdInfo, id.as_mut_ptr().cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32)
    } == 0 {
        return Err(io::Error::last_os_error());
    }
    let id = unsafe { id.assume_init() };
    if id.FileId.Identifier == [0; 16] {
        return Err(io::Error::new(io::ErrorKind::Unsupported, "managed SQLite file identity unavailable"));
    }
    // A vanished or replaced leaf is not first-run absence.
    validate_metadata(&std::fs::symlink_metadata(path)?)?;
    Ok(Some(DirectoryKey { volume: id.VolumeSerialNumber, object: id.FileId.Identifier }))
}

#[cfg(unix)]
pub(crate) fn resolve_existing_directory(path: &Path) -> io::Result<ResolvedDirectory> {
    use std::os::unix::fs::MetadataExt;
    if !path.is_absolute() {
        return Err(invalid("data directory must be absolute"));
    }
    // Unix identity support is useful to pure tests; platform-specific
    // filesystem policy belongs in any future live integration.
    fn key(path: &Path) -> io::Result<DirectoryKey> {
        let file = std::fs::File::open(path)?;
        let info = file.metadata()?;
        if !info.is_dir() {
            return Err(invalid("data directory target is not a directory"));
        }
        let mut object = [0u8; 16];
        object[..8].copy_from_slice(&info.ino().to_le_bytes());
        Ok(DirectoryKey { volume: info.dev(), object })
    }
    let canonical = std::fs::canonicalize(path)?;
    let original = key(path)?;
    if key(&canonical)? != original {
        return Err(io::Error::new(io::ErrorKind::Other, "data directory changed during resolution"));
    }
    Ok(ResolvedDirectory { io_path: canonical, key: original })
}

#[cfg(not(any(windows, unix)))]
pub(crate) fn resolve_existing_directory(_path: &Path) -> io::Result<ResolvedDirectory> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "directory identity unsupported on this platform"))
}

#[cfg(test)]
mod tests {
    use super::*;
    const BASE: &str = "com.taskdock.desktop";

    struct Fixture {
        path: PathBuf,
        canonical: PathBuf,
        key: DirectoryKey,
    }

    impl Fixture {
        fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            // Only this uniquely created synthetic fixture directory. Refuse
            // cleanup if the path no longer identifies the original directory.
            if self.path.is_absolute()
                && self.path.file_name().and_then(OsStr::to_str)
                    .is_some_and(|name| name.starts_with("taskdock-data-identity-"))
                && std::fs::canonicalize(&self.path).ok().as_ref() == Some(&self.canonical)
                && resolve_existing_directory(&self.path).is_ok_and(|resolved| resolved.key == self.key)
            {
                let _ = std::fs::remove_dir_all(&self.path);
            }
        }
    }

    fn fixture() -> Fixture {
        let path = std::env::temp_dir().join(format!("taskdock-data-identity-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        let canonical = std::fs::canonicalize(&path).unwrap();
        let key = resolve_existing_directory(&path).unwrap().key;
        Fixture { path, canonical, key }
    }

    #[test]
    fn default_and_dev_selection_remain_separate() {
        let f = fixture();
        let base = select_data_directory(BASE, f.path(), false, None).unwrap();
        let dev = select_data_directory(BASE, f.path(), true, None).unwrap();
        assert_eq!(base.requested, f.path().join(BASE));
        assert_eq!(dev.requested, base.requested.join("dev-instance"));
        assert_eq!(dev.formal_default, base.requested);
        assert!(!base.requested.exists());
        assert!(!dev.requested.exists());
    }

    #[test]
    fn explicit_default_and_distinct_dev_use_expected_instance() {
        let f = fixture();
        let base = select_data_directory(BASE, f.path(), false, None).unwrap();
        let dev = select_data_directory(BASE, f.path(), true, None).unwrap();
        std::fs::create_dir_all(&dev.requested).unwrap();
        let explicit = select_data_directory(BASE, f.path(), true, Some(base.requested.as_os_str())).unwrap();
        let formal = resolve_data_directory(BASE, &base).unwrap();
        assert_eq!(formal.instance_id, BASE);
        assert_eq!(formal, resolve_data_directory(BASE, &explicit).unwrap());
        let dev = resolve_data_directory(BASE, &dev).unwrap();
        assert_ne!(dev.directory.key, formal.directory.key);
        assert!(dev.instance_id.starts_with(&format!("{BASE}.iso.")));
        assert_eq!(dev.instance_id.len(), BASE.len() + 5 + 32);
    }

    #[test]
    fn dot_alias_matches_same_directory_and_stable_identity() {
        let f = fixture();
        let dir = f.path().join("candidate");
        let child = dir.join("child");
        std::fs::create_dir_all(&child).unwrap();
        let a = select_data_directory(BASE, f.path(), false, Some(dir.as_os_str())).unwrap();
        let alias = child.join("..");
        let b = select_data_directory(BASE, f.path(), false, Some(alias.as_os_str())).unwrap();
        let first = resolve_data_directory(BASE, &a).unwrap();
        assert_eq!(first, resolve_data_directory(BASE, &b).unwrap());
        assert_eq!(first, resolve_data_directory(BASE, &a).unwrap());
    }

    #[test]
    fn missing_invalid_and_file_paths_do_not_create_or_fallback() {
        let f = fixture();
        let missing = f.path().join("missing");
        let input = select_data_directory(BASE, f.path(), false, Some(missing.as_os_str())).unwrap();
        assert_eq!(resolve_data_directory(BASE, &input).unwrap_err().kind(), io::ErrorKind::NotFound);
        assert!(!missing.exists());
        assert!(!input.formal_default.exists());
        assert!(select_data_directory(BASE, f.path(), false, Some(OsStr::new(""))).is_err());
        assert!(select_data_directory(BASE, f.path(), false, Some(OsStr::new("relative"))).is_err());
        assert!(select_data_directory("../escape", f.path(), false, None).is_err());
        let file = f.path().join("file");
        std::fs::write(&file, b"fixture").unwrap();
        assert!(resolve_existing_directory(&file).is_err());
        std::fs::create_dir(&missing).unwrap();
        assert!(resolve_data_directory(BASE, &input).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn windows_case_and_verbatim_paths_use_same_key_with_ordinary_io_path() {
        let f = fixture();
        let dir = f.path().join("CaseFixture");
        std::fs::create_dir(&dir).unwrap();
        let alt = f.path().join("casefixture");
        let current = resolve_existing_directory(&dir).unwrap();
        assert_eq!(current.key, resolve_existing_directory(&alt).unwrap().key);
        let verbatim = std::fs::canonicalize(&dir).unwrap();
        assert_eq!(current, resolve_existing_directory(&verbatim).unwrap());
        use std::path::Prefix;
        assert!(matches!(current.io_path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_))));
    }


    #[cfg(windows)]
    #[test]
    fn managed_sqlite_accepts_only_absent_or_ordinary_complete_family() {
        let f = fixture();
        let root = resolve_existing_directory(f.path()).unwrap();
        validate_managed_sqlite_files(&root).unwrap();
        std::fs::write(f.path().join("unrelated.txt"), b"unrelated").unwrap();
        validate_managed_sqlite_files(&root).unwrap();
        for name in ["task-dock.db", "task-dock.db-wal", "task-dock.db-shm", "task-dock.db-journal"] {
            std::fs::write(f.path().join(name), b"synthetic").unwrap();
            validate_managed_sqlite_files(&root).unwrap();
        }
    }

    #[cfg(windows)]
    #[test]
    fn managed_sqlite_rejects_hardlinked_main_and_every_sidecar() {
        for name in ["task-dock.db", "task-dock.db-wal", "task-dock.db-shm", "task-dock.db-journal"] {
            let f = fixture();
            let root = resolve_existing_directory(f.path()).unwrap();
            let peer = f.path().join("peer");
            std::fs::create_dir(&peer).unwrap();
            let actual = f.path().join(name);
            std::fs::write(f.path().join("task-dock.db"), b"synthetic main").unwrap();
            std::fs::write(&actual, b"synthetic managed").unwrap();
            std::fs::hard_link(&actual, peer.join("alias")).unwrap();
            assert!(validate_managed_sqlite_files(&root).is_err(), "{name}");
            assert_eq!(std::fs::read(&actual).unwrap(), b"synthetic managed");
        }
    }

    #[cfg(windows)]
    #[test]
    fn managed_sqlite_rejects_two_names_sharing_one_file() {
        let f = fixture();
        let root = resolve_existing_directory(f.path()).unwrap();
        let main = f.path().join("task-dock.db");
        std::fs::write(&main, b"synthetic").unwrap();
        std::fs::hard_link(&main, f.path().join("task-dock.db-wal")).unwrap();
        assert!(validate_managed_sqlite_files(&root).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn managed_sqlite_rejects_orphan_sidecars_and_directory_impostors() {
        for name in ["task-dock.db-wal", "task-dock.db-shm", "task-dock.db-journal"] {
            let f = fixture();
            let root = resolve_existing_directory(f.path()).unwrap();
            std::fs::write(f.path().join(name), b"synthetic orphan").unwrap();
            assert!(validate_managed_sqlite_files(&root).is_err(), "{name}");
        }
        let f = fixture();
        let root = resolve_existing_directory(f.path()).unwrap();
        std::fs::create_dir(f.path().join("task-dock.db")).unwrap();
        assert!(validate_managed_sqlite_files(&root).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn managed_sqlite_rejects_stale_resolved_root() {
        let f = fixture();
        let dir = f.path().join("root");
        let old = f.path().join("old-root");
        std::fs::create_dir(&dir).unwrap();
        let root = resolve_existing_directory(&dir).unwrap();
        std::fs::rename(&dir, &old).unwrap();
        std::fs::create_dir(&dir).unwrap();
        assert!(validate_managed_sqlite_files(&root).is_err());
        validate_managed_sqlite_files(&resolve_existing_directory(&dir).unwrap()).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn direct_unc_is_rejected_before_io() {
        let input = Path::new(r"\\invalid-taskdock-test.invalid\fixture");
        assert_eq!(resolve_existing_directory(input).unwrap_err().kind(), io::ErrorKind::InvalidInput);
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires local Windows symlink privilege; never change system policy to run"]
    fn windows_symlink_alias_is_same_identity() {
        let f = fixture();
        let target = f.path().join("target");
        let alias = f.path().join("alias");
        std::fs::create_dir(&target).unwrap();
        std::os::windows::fs::symlink_dir(&target, &alias).unwrap();
        assert_eq!(resolve_existing_directory(&target).unwrap(), resolve_existing_directory(&alias).unwrap());
        std::fs::remove_dir(&alias).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn unix_symlink_alias_uses_same_directory_key() {
        let f = fixture();
        let target = f.path().join("target");
        let alias = f.path().join("alias");
        std::fs::create_dir(&target).unwrap();
        std::os::unix::fs::symlink(&target, &alias).unwrap();
        assert_eq!(resolve_existing_directory(&target).unwrap(), resolve_existing_directory(&alias).unwrap());
    }
}