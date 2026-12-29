//! Legacy PID-only marker cannot prove original flags. Never call Explorer.
//! Explicit confirmation archives the *same locked file* with original bytes.
use super::super::icons_recovery::{Lease, Store};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::os::windows::{ffi::OsStrExt, fs::{MetadataExt, OpenOptionsExt}, io::AsRawHandle};
use std::path::{Path, PathBuf};
use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, GENERIC_READ, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle, SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_RENAME_INFO, FILE_SHARE_READ, FileRenameInfo};
use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE};

const MAX_BYTES: u64 = 4096;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Presence { Absent, Alive, Unknown }
fn process_presence(pid: u32) -> Presence {
    if pid == 0 { return Presence::Unknown; }
    // A live reused PID is not distinguishable from a live legacy owner.
    // Never accept access denial, failed query or a guessed creation time.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, 0, pid);
        if handle.is_null() {
            return if GetLastError() == ERROR_INVALID_PARAMETER { Presence::Absent } else { Presence::Unknown };
        }
        let result = match WaitForSingleObject(handle, 0) {
            WAIT_OBJECT_0 => Presence::Absent,
            WAIT_TIMEOUT => Presence::Alive,
            _ => Presence::Unknown,
        };
        CloseHandle(handle);
        result
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyMarker { pid: u32 }
struct LegacyFile { file: File, path: PathBuf, bytes: Vec<u8>, pid: u32, fingerprint: String }
impl LegacyFile {
    fn open(path: &Path, scope: &str) -> Result<Self, String> {
        // The only name is the server-selected legacy filename within current
        // app data. Canonicalize its parent, never follow a file reparse point.
        let parent = path.parent().ok_or("旧图标记录目录无效")?.canonicalize().map_err(|_| "无法核验旧图标记录目录")?;
        let name = path.file_name().ok_or("旧图标记录名称无效")?;
        if name != super::MARKER_FILE { return Err("旧图标记录名称无效".into()); }
        let path = parent.join(name);
        let mut file = OpenOptions::new().read(true).access_mode(GENERIC_READ | DELETE)
            .share_mode(FILE_SHARE_READ).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&path).map_err(|_| "旧图标记录暂不可安全读取或归档")?;
        let metadata = file.metadata().map_err(|_| "无法核验旧图标记录")?;
        if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || metadata.len() > MAX_BYTES {
            return Err("旧图标记录不是受控普通文件".into());
        }
        let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::zeroed();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
            return Err("无法核验旧图标记录文件身份".into());
        }
        let info = unsafe { info.assume_init() };
        if info.nNumberOfLinks != 1 { return Err("旧图标记录具有多个链接，已保留".into()); }
        let mut bytes = Vec::new();
        (&mut file).take(MAX_BYTES+1).read_to_end(&mut bytes).map_err(|_| "无法读取旧图标记录")?;
        if bytes.len() as u64 > MAX_BYTES { return Err("旧图标记录超限".into()); }
        let marker: LegacyMarker = serde_json::from_slice(&bytes).map_err(|_| "旧图标记录格式无法核验，已保留")?;
        if marker.pid == 0 { return Err("旧图标记录进程标识无效".into()); }
        let mut hash = Sha256::new();
        hash.update(b"taskdock-legacy-icon-archive-v1");
        hash.update(scope.as_bytes());
        for word in path.as_os_str().encode_wide() { hash.update(word.to_le_bytes()); }
        hash.update([0u8;2]);
        for word in [info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow,
            info.ftCreationTime.dwHighDateTime, info.ftCreationTime.dwLowDateTime,
            info.ftLastWriteTime.dwHighDateTime, info.ftLastWriteTime.dwLowDateTime] { hash.update(word.to_le_bytes()); }
        hash.update(&bytes);
        Ok(Self { file, path, bytes, pid: marker.pid, fingerprint: format!("{:x}",hash.finalize()) })
    }
    fn require_absent(&self, presence: impl Fn(u32) -> Presence) -> Result<(), String> {
        if presence(self.pid) != Presence::Absent { return Err("旧图标记录所属进程仍存在或身份未知，已保留".into()); }
        Ok(())
    }
    fn archive(self, lease: &Lease<'_>, ack: &str, presence: impl Fn(u32) -> Presence) -> Result<PathBuf, String> {
        if lease.read()?.is_some() { return Err("存在未完成的新版恢复记录，禁止归档旧记录".into()); }
        if ack != self.fingerprint { return Err("旧图标记录已变化，请重新核对".into()); }
        self.require_absent(presence)?;
        let target = self.path.with_file_name(format!("desktop-layer-icons.legacy-{}.session",uuid::Uuid::new_v4()));
        // Rename by the verified handle with no replacement. Sharing excludes
        // write/delete, so a non-cooperating process cannot substitute the file
        // between fingerprint read and the rename. Destination is same parent.
        rename_handle(&self.file, &target)?;
        drop(self.file);
        if fs::read(&target).ok().as_deref() != Some(self.bytes.as_slice()) || !matches!(self.path.try_exists(), Ok(false)) {
            return Err("旧图标记录归档结果待核对，未修改原生图标".into());
        }
        Ok(target)
    }
}
fn rename_handle(file: &File, target: &Path) -> Result<(), String> {
    let name: Vec<u16> = target.as_os_str().encode_wide().collect();
    if name.is_empty() || name.contains(&0) || !target.is_absolute() { return Err("归档目标无效".into()); }
    let len = name.len().checked_mul(2).ok_or("归档名称过长")?;
    let offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let size = (offset + len + 2).max(std::mem::size_of::<FILE_RENAME_INFO>());
    let mut buffer = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    unsafe {
        (*info).Anonymous.ReplaceIfExists = false;
        (*info).RootDirectory = std::ptr::null_mut();
        (*info).FileNameLength = u32::try_from(len).map_err(|_| "归档名称过长")?;
        std::ptr::copy_nonoverlapping(name.as_ptr(), buffer.as_mut_ptr().cast::<u8>().add(offset).cast::<u16>(), name.len());
        if SetFileInformationByHandle(file.as_raw_handle(), FileRenameInfo, info.cast(), u32::try_from(size).map_err(|_| "归档名称过长")?) == 0 {
            return Err("无法安全归档旧图标记录，已保留".into());
        }
    }
    Ok(())
}

/// Read-only review: no V2 marker may be present. It must be resolved separately.
pub(super) fn review(store: &Store, lease: &Lease<'_>, path: &Path) -> Result<String, String> {
    let file = LegacyFile::open(path, store.scope_id())?;
    file.require_absent(process_presence)?;
    if lease.read()?.is_some() { return Err("新版桌面图标恢复尚未完成，请先重试恢复".into()); }
    Ok(file.fingerprint)
}
pub(super) fn archive(store: &Store, lease: &Lease<'_>, path: &Path, ack: &str) -> Result<(), String> {
    let file = LegacyFile::open(path, store.scope_id())?;
    file.archive(lease, ack, process_presence).map(|_| ())
}
/// Explicit retry may resolve V2 first only when legacy owner is proven absent.
/// Keep the exact legacy file locked throughout that proof; never restore using
/// the legacy data, which lacks original flags.
pub(super) fn retry_review(store: &Store, lease: &Lease<'_>, path: &Path, recover_v2: impl FnOnce() -> Result<(), String>) -> Result<String, String> {
    let file = LegacyFile::open(path, store.scope_id())?;
    file.require_absent(process_presence)?;
    recover_v2()?;
    if lease.read()?.is_some() { return Err("新版桌面图标恢复尚未完成".into()); }
    Ok(file.fingerprint)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::super::icons_recovery::Scope;
    struct Fixture { root: PathBuf, base: PathBuf, nonce: String }
    impl Fixture {
        fn new() -> Self {
            let base=std::env::temp_dir().canonicalize().unwrap(); let nonce=uuid::Uuid::new_v4().to_string();
            let root=base.join(format!("taskdock-legacy-icon-fixture-{nonce}"));
            fs::create_dir(&root).unwrap(); fs::write(root.join("fixture-owner"), &nonce).unwrap();
            Self { root, base, nonce }
        }
        fn store(&self, desktop: &str) -> Store { Store::new(self.root.clone(), Scope::from_parts("S-1-5-21-123", 1, "WinSta0", desktop).unwrap()).unwrap() }
        fn path(&self) -> PathBuf { self.root.join(super::super::MARKER_FILE) }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            if self.root.parent()==Some(self.base.as_path()) && fs::read_to_string(self.root.join("fixture-owner")).ok().as_deref()==Some(self.nonce.as_str()) {
                let _=fs::remove_dir_all(&self.root);
            }
        }
    }
    #[test]
    fn exact_confirmation_archives_original_bytes_no_overwrite_and_scope_bound() {
        let f=Fixture::new(); let store=f.store("fixture"); let other=f.store("other"); let lease=store.try_lease().unwrap();
        let raw=br#"{"pid":1234}"#; fs::write(f.path(),raw).unwrap();
        let first=LegacyFile::open(&f.path(),store.scope_id()).unwrap(); let ack=first.fingerprint.clone(); drop(first);
        let foreign=LegacyFile::open(&f.path(),other.scope_id()).unwrap(); assert_ne!(foreign.fingerprint,ack); drop(foreign);
        let file=LegacyFile::open(&f.path(),store.scope_id()).unwrap();
        assert!(file.archive(&lease,"wrong", |_| Presence::Absent).is_err()); assert_eq!(fs::read(f.path()).unwrap(),raw);
        let file=LegacyFile::open(&f.path(),store.scope_id()).unwrap();
        assert!(file.archive(&lease,&ack, |_| Presence::Alive).is_err());
        let file=LegacyFile::open(&f.path(),store.scope_id()).unwrap();
        assert!(file.archive(&lease,&ack, |_| Presence::Unknown).is_err());
        let file=LegacyFile::open(&f.path(),store.scope_id()).unwrap();
        let target=file.archive(&lease,&ack, |_| Presence::Absent).unwrap();
        assert_eq!(fs::read(target).unwrap(),raw); assert!(!f.path().exists());
    }
    #[test]
    fn handle_rename_never_replaces_existing_destination_or_same_bytes_new_file() {
        let f=Fixture::new(); let store=f.store("fixture"); let lease=store.try_lease().unwrap();
        let raw=br#"{"pid":1234}"#; fs::write(f.path(),raw).unwrap();
        let file=LegacyFile::open(&f.path(),store.scope_id()).unwrap(); let ack=file.fingerprint.clone();
        let occupied=f.root.join("occupied.session"); fs::write(&occupied,b"do not replace").unwrap();
        assert!(rename_handle(&file.file,&occupied).is_err()); drop(file);
        assert_eq!(fs::read(&occupied).unwrap(),b"do not replace"); assert_eq!(fs::read(f.path()).unwrap(),raw);
        // Keep old inode allocated while publishing another file with the same raw JSON.
        fs::rename(f.path(),f.root.join("old.session")).unwrap(); fs::write(f.path(),raw).unwrap();
        let file=LegacyFile::open(&f.path(),store.scope_id()).unwrap(); assert_ne!(file.fingerprint,ack);
        assert!(file.archive(&lease,&ack, |_| Presence::Absent).is_err()); assert_eq!(fs::read(f.path()).unwrap(),raw);
        assert_eq!(process_presence(std::process::id()), Presence::Alive);
    }

    #[test]
    fn changed_or_malformed_and_live_v2_are_never_archived() {
        let f=Fixture::new(); let store=f.store("fixture"); let lease=store.try_lease().unwrap();
        fs::write(f.path(),br#"{"pid":1234}"#).unwrap();
        let file=LegacyFile::open(&f.path(),store.scope_id()).unwrap(); let ack=file.fingerprint.clone(); drop(file);
        fs::write(f.path(),br#"{"pid":1235}"#).unwrap();
        let file=LegacyFile::open(&f.path(),store.scope_id()).unwrap();
        assert!(file.archive(&lease,&ack, |_| Presence::Absent).is_err());
        fs::write(f.path(),br#"{"pid":1234,"pid":1235}"#).unwrap(); assert!(LegacyFile::open(&f.path(),store.scope_id()).is_err());
        fs::write(f.path(),br#"{"pid":1234}"#).unwrap();
        use super::super::super::icons_recovery::{Owner, OriginalView, ViewIdentity};
        let owner=Owner{pid:111,birth:222}; let view=OriginalView{identity:ViewIdentity{worker:1,def_view:2,list_view:3,explorer:owner},def_was_enabled:true,list_was_visible:true};
        let _=lease.claim(owner,view).unwrap();
        let file=LegacyFile::open(&f.path(),store.scope_id()).unwrap(); let ack=file.fingerprint.clone();
        assert!(file.archive(&lease,&ack, |_| panic!("v2 evidence blocks archive before probing legacy")).is_err());
        assert_eq!(fs::read(f.path()).unwrap(),br#"{"pid":1234}"#);
    }
}
