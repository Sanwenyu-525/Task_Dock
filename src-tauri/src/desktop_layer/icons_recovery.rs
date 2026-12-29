//! Durable desktop icon recovery lease and decision protocol (node 1).
//! This module never reads, hides, shows or restores Explorer windows. Native
//! wiring/guardian handshake are separate. A process-local app-data override is
//! deliberately not part of the shared desktop scope.
#![allow(dead_code)] // consumed by the next recovery-wiring node

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

const SCHEMA: u8 = 2;
const MAX_RECORD_BYTES: u64 = 16 * 1024;
const LEASE_FILE: &str = "lease.lock";
const RECORD_FILE: &str = "session-v2.json";

#[derive(Debug, Clone, Eq, PartialEq)]
pub(super) struct Scope(String);

impl Scope {
    /// Windows desktop/station names are case insensitive. Length-prefix the
    /// normalized components so a separator inside a name cannot alias a scope.
    pub(super) fn from_parts(sid: &str, session: u32, station: &str, desktop: &str) -> Result<Self, String> {
        if !sid.to_lowercase().starts_with("s-1-") { return Err("桌面恢复用户标识无效".into()); }
        let mut hash = Sha256::new();
        hash.update(b"taskdock-native-desktop-icons-v2");
        hash.update(session.to_le_bytes());
        for part in [sid, station, desktop] {
            let value = part.to_lowercase();
            if value.is_empty() || value.len() > 1024 || value.contains('\0') {
                return Err("无法核验桌面恢复作用域".into());
            }
            hash.update((value.len() as u32).to_le_bytes());
            hash.update(value.as_bytes());
        }
        Ok(Self(format!("{:x}", hash.finalize())))
    }

    pub(super) fn id(&self) -> &str { &self.0 }

    #[cfg(windows)]
    pub(super) fn current() -> Result<Self, String> {
        use windows_sys::Win32::System::{
            RemoteDesktop::ProcessIdToSessionId,
            StationsAndDesktops::{GetProcessWindowStation, GetThreadDesktop, GetUserObjectInformationW, UOI_NAME},
            Threading::GetCurrentThreadId,
        };
        fn name(handle: windows_sys::Win32::Foundation::HANDLE) -> Result<String, String> {
            let mut buffer = [0u16; 256];
            let mut needed = 0;
            if handle.is_null() || unsafe {
                GetUserObjectInformationW(handle, UOI_NAME, buffer.as_mut_ptr().cast(),
                    std::mem::size_of_val(&buffer) as u32, &mut needed)
            } == 0 {
                return Err("无法核验 Windows 桌面名称".into());
            }
            let end = buffer.iter().position(|c| *c == 0).ok_or("桌面名称未终止")?;
            String::from_utf16(&buffer[..end]).map_err(|_| "桌面名称无效".into())
        }
        let sid = crate::recycle::volume::current_user_sid().ok_or("无法核验桌面恢复用户")?;
        let mut session = 0;
        if unsafe { ProcessIdToSessionId(std::process::id(), &mut session) } == 0 {
            return Err("无法核验 Windows 会话".into());
        }
        let station = name(unsafe { GetProcessWindowStation() })?;
        let desktop = name(unsafe { GetThreadDesktop(GetCurrentThreadId()) })?;
        Self::from_parts(&sid, session, &station, &desktop)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Owner {
    pub pid: u32,
    pub birth: u64,
}

impl Owner {
    fn valid(self) -> bool { self.pid != 0 && self.birth != 0 }

    #[cfg(windows)]
    pub(super) fn current() -> Result<Self, String> {
        use windows_sys::Win32::System::Threading::GetCurrentProcess;
        let owner = Self { pid: std::process::id(), birth: birth(unsafe { GetCurrentProcess() })? };
        if !owner.valid() { return Err("恢复进程身份无效".into()); }
        Ok(owner)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum OwnerPresence {
    AliveSame,
    AbsentOrReused,
    Unknown,
}

#[cfg(windows)]
pub(super) fn birth(handle: windows_sys::Win32::Foundation::HANDLE) -> Result<u64, String> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::GetProcessTimes;
    unsafe {
        let mut created: FILETIME = std::mem::zeroed();
        let mut exited: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        if GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) == 0 {
            return Err("无法核验恢复进程创建时间".into());
        }
        Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }
}

#[cfg(windows)]
pub(super) fn inspect_owner(owner: Owner) -> OwnerPresence {
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
    };
    if !owner.valid() { return OwnerPresence::Unknown; }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, 0, owner.pid);
        if handle.is_null() {
            return if GetLastError() == ERROR_INVALID_PARAMETER {
                OwnerPresence::AbsentOrReused
            } else { OwnerPresence::Unknown };
        }
        // Never interpret access denial, query failure or failed wait as owner death.
        let observed = match birth(handle) {
            Ok(value) if value != owner.birth => OwnerPresence::AbsentOrReused,
            Ok(_) => match WaitForSingleObject(handle, 0) {
                WAIT_OBJECT_0 => OwnerPresence::AbsentOrReused,
                WAIT_TIMEOUT => OwnerPresence::AliveSame,
                _ => OwnerPresence::Unknown,
            },
            Err(_) => OwnerPresence::Unknown,
        };
        CloseHandle(handle);
        observed
    }
}

#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ViewIdentity {
    pub worker: i64,
    pub def_view: i64,
    pub list_view: i64,
    pub explorer: Owner,
}
impl ViewIdentity {
    fn valid(self) -> bool {
        self.worker != 0 && self.def_view != 0 && self.list_view != 0
            && self.worker != self.def_view && self.worker != self.list_view
            && self.def_view != self.list_view && self.explorer.valid()
    }
}

#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct OriginalView {
    pub identity: ViewIdentity,
    pub def_was_enabled: bool,
    pub list_was_visible: bool,
}

#[derive(Debug, Clone, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Token {
    pub owner: Owner,
    pub nonce: String,
}
impl Token {
    fn valid(&self) -> bool {
        self.owner.valid() && Uuid::parse_str(&self.nonce).ok().is_some_and(|id| {
            id.get_version_num() == 4 && id.get_variant() == uuid::Variant::RFC4122
                && id.to_string() == self.nonce
        })
    }
}

#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Completion {
    PreparedNoMutation,
    ArmedNoMutation,
    VerifiedChangedBits,
    RetiredView,
}

#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Phase { Prepared, Armed, Restored }

#[derive(Debug, Clone, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Record {
    schema: u8,
    scope: String,
    token: Token,
    revision: u64,
    original: OriginalView,
    phase: Phase,
    completion: Option<Completion>,
}

impl Record {
    fn validate(&self, scope: &Scope) -> Result<(), String> {
        if self.schema != SCHEMA || self.scope != scope.id() || !self.token.valid()
            || self.revision == 0 || !self.original.identity.valid()
            || (self.phase == Phase::Restored) != self.completion.is_some()
            || (self.phase == Phase::Prepared && self.revision != 1)
            || (self.phase == Phase::Armed && self.revision < 2)
            || (self.completion == Some(Completion::PreparedNoMutation) && self.revision != 2)
            || (matches!(self.completion, Some(Completion::ArmedNoMutation | Completion::VerifiedChangedBits | Completion::RetiredView)) && self.revision < 3)
        {
            return Err("桌面图标恢复记录格式或作用域无效，已保留".into());
        }
        Ok(())
    }

    pub(super) fn token(&self) -> &Token { &self.token }
    pub(super) fn revision(&self) -> u64 { self.revision }
    pub(super) fn original(&self) -> OriginalView { self.original }
    pub(super) fn phase(&self) -> Phase { self.phase }
    pub(super) fn completion(&self) -> Option<Completion> { self.completion }
    fn advanced(&self) -> Result<Self, String> {
        let mut next = self.clone();
        next.revision = next.revision.checked_add(1).ok_or("恢复记录版本溢出")?;
        Ok(next)
    }
}

#[derive(Clone, Copy)]
pub(super) enum Actor<'a> {
    Startup,
    Guardian(&'a Token),
    Owner(&'a Token),
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub(super) enum Decision {
    WaitForLiveOwner,
    UnknownOwner,
    StaleActor,
    CompletePreparedWithoutMutation,
    VerifyArmedRecovery,
    CleanRestored,
}

/// Decision only; never treats a marker as permission to mutate a native window.
pub(super) fn decide(record: &Record, presence: OwnerPresence, actor: Actor<'_>) -> Decision {
    match actor {
        Actor::Guardian(token) | Actor::Owner(token) if token != record.token() => return Decision::StaleActor,
        _ => {}
    }
    if presence == OwnerPresence::Unknown { return Decision::UnknownOwner; }
    match actor {
        Actor::Startup | Actor::Guardian(_) if presence == OwnerPresence::AliveSame => return Decision::WaitForLiveOwner,
        Actor::Owner(_) if presence != OwnerPresence::AliveSame => return Decision::StaleActor,
        _ => {}
    }
    match record.phase {
        Phase::Prepared => Decision::CompletePreparedWithoutMutation,
        Phase::Armed => Decision::VerifyArmedRecovery,
        Phase::Restored => Decision::CleanRestored,
    }
}

/// One store per actual Windows user/session/station/desktop, shared across
/// all cooperating application binaries and data directory choices.
pub(super) struct Store {
    root: PathBuf,
    scope: Scope,
}

impl Store {
    #[cfg(windows)]
    pub(super) fn current() -> Result<Self, String> {
        let root = crate::file_workspace::known_folders::local_app_data_path()?;
        Self::new(root, Scope::current()?)
    }

    pub(super) fn new(root: PathBuf, scope: Scope) -> Result<Self, String> {
        if !root.is_absolute() || !root.is_dir() {
            return Err("桌面恢复根目录不可用".into());
        }
        let root = root.canonicalize().map_err(|e| format!("核验桌面恢复根目录失败：{e}"))?;
        Ok(Self { root, scope })
    }

    pub(super) fn scope_id(&self) -> &str { self.scope.id() }

    fn directory(&self) -> PathBuf {
        self.root.join("TaskDock").join("native-recovery").join("desktop-icons-v2").join(self.scope.id())
    }

    /// Read-only guardian handshake while parent holds the lease. No mutation.
    pub(super) fn read_for_ready(&self, token: &Token) -> Result<Record, String> {
        let mut directory = self.root.clone();
        for name in ["TaskDock", "native-recovery", "desktop-icons-v2", self.scope.id()] {
            directory.push(name);
            let metadata = fs::symlink_metadata(&directory).map_err(|_| "恢复目录尚未准备")?;
            if !metadata.is_dir() || is_reparse(&metadata) { return Err("恢复目录不受控".into()); }
        }
        let record = read_record(self)?.ok_or("未找到Prepared恢复记录")?;
        if record.phase() != Phase::Prepared || record.token() != token {
            return Err("看护令牌或准备状态不匹配".into());
        }
        Ok(record)
    }

    /// Lock only during a marker transaction. Windows closes this handle when
    /// a process exits. Never delete the lease file (would create split locks).
    pub(super) fn try_lease(&self) -> Result<Lease<'_>, String> {
        let mut directory = self.root.clone();
        for name in ["TaskDock", "native-recovery", "desktop-icons-v2", self.scope.id()] {
            directory.push(name);
            match fs::create_dir(&directory) {
                Ok(()) => {},
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {},
                Err(e) => return Err(format!("创建桌面恢复目录失败：{e}")),
            }
            let metadata = fs::symlink_metadata(&directory).map_err(|e| format!("核验桌面恢复目录失败：{e}"))?;
            if !metadata.is_dir() || is_reparse(&metadata) {
                return Err("桌面恢复目录不是受控普通目录".into());
            }
        }
        let file_path = directory.join(LEASE_FILE);
        let lock = open_lease(&file_path).map_err(|e| format!("桌面恢复租约暂不可用：{e}"))?;
        let metadata = lock.metadata().map_err(|e| format!("核验恢复租约失败：{e}"))?;
        if !metadata.is_file() || is_reparse(&metadata) { return Err("恢复租约不是普通文件".into()); }
        Ok(Lease { store: self, _lock: lock })
    }
}

fn is_reparse(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    { metadata.file_type().is_symlink() }
}

fn open_lease(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.share_mode(0).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        options.open(path)
    }
    #[cfg(not(windows))]
    {
        let file = options.open(path)?;
        file.try_lock().map_err(|e| io::Error::other(e.to_string()))?;
        Ok(file)
    }
}

fn open_record(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    options.open(path)
}

pub(super) struct Lease<'a> {
    store: &'a Store,
    _lock: File,
}

impl Lease<'_> {
    fn marker(&self) -> PathBuf { self.store.directory().join(RECORD_FILE) }

    pub(super) fn read(&self) -> Result<Option<Record>, String> { read_record(self.store) }

    fn compare(&self, expected: &Record) -> Result<(), String> {
        if self.read()?.as_ref() != Some(expected) {
            return Err("桌面恢复令牌或版本已变化，拒绝旧操作".into());
        }
        Ok(())
    }

    fn publish(&self, record: &Record, replace: bool) -> Result<(), String> {
        record.validate(&self.store.scope)?;
        let bytes = serde_json::to_vec(record).map_err(|e| format!("序列化恢复记录失败：{e}"))?;
        let path = self.marker();
        let temp = self.store.directory().join(format!(".record-{}.tmp", Uuid::new_v4()));
        let mut file = OpenOptions::new().write(true).create_new(true).open(&temp)
            .map_err(|e| format!("创建恢复临时记录失败：{e}"))?;
        let result = file.write_all(&bytes).and_then(|_| file.sync_all());
        drop(file);
        let result = result.and_then(|_| commit(&temp, &path, replace));
        if let Err(e) = result {
            // Remove only this operation's unique temp file, never the marker.
            let _ = fs::remove_file(&temp);
            return Err(format!("原子发布恢复记录失败：{e}"));
        }
        if self.read()?.as_ref() != Some(record) {
            return Err("恢复记录写入后核验失败，禁止继续接管".into());
        }
        Ok(())
    }

    pub(super) fn claim(&self, owner: Owner, original: OriginalView) -> Result<Record, String> {
        if self.read()?.is_some() { return Err("此桌面已存在恢复会话，禁止覆盖".into()); }
        let record = Record {
            schema: SCHEMA, scope: self.store.scope.id().into(),
            token: Token { owner, nonce: Uuid::new_v4().to_string() }, revision: 1,
            original, phase: Phase::Prepared, completion: None,
        };
        self.publish(&record, false)?;
        Ok(record)
    }

    pub(super) fn arm(&self, expected: &Record) -> Result<Record, String> {
        self.compare(expected)?;
        if expected.phase != Phase::Prepared { return Err("只有Prepared可进入Armed".into()); }
        let mut next = expected.advanced()?;
        next.phase = Phase::Armed;
        self.publish(&next, true)?;
        Ok(next)
    }

    /// Caller must have established native retirement of this exact previous
    /// identity. This method does not itself infer retirement from HWND changes.
    pub(super) fn replace_armed(&self, expected: &Record, retired: ViewIdentity, original: OriginalView) -> Result<Record, String> {
        self.compare(expected)?;
        if expected.phase != Phase::Armed || retired != expected.original.identity || retired == original.identity {
            return Err("恢复原始视图替换缺少对应退休证明".into());
        }
        let mut next = expected.advanced()?;
        next.original = original;
        self.publish(&next, true)?;
        Ok(next)
    }

    /// Completion is caller-provided evidence. The guardian wiring must obtain
    /// real native readback/retirement proof before using the Armed variants.
    fn complete(&self, expected: &Record, proof: Completion) -> Result<Record, String> {
        self.compare(expected)?;
        let legal = matches!((expected.phase, proof),
            (Phase::Prepared, Completion::PreparedNoMutation) |
            (Phase::Armed, Completion::ArmedNoMutation | Completion::VerifiedChangedBits | Completion::RetiredView));
        if !legal { return Err("恢复状态与完成证据不匹配".into()); }
        let mut next = expected.advanced()?;
        next.phase = Phase::Restored;
        next.completion = Some(proof);
        self.publish(&next, true)?;
        Ok(next)
    }

    /// Only the live exact owner can attest that its Armed attempt never
    /// called native mutation. Avoid restoring a value changed externally
    /// between the durable arm and the native preflight. Guardians cannot use it.
    pub(super) fn complete_unmutated(&self, expected: &Record, token: &Token, presence: OwnerPresence) -> Result<Record, String> {
        if decide(expected, presence, Actor::Owner(token)) != Decision::VerifyArmedRecovery {
            return Err("未修改恢复确认只能由当前Armed所有者提供".into());
        }
        self.complete(expected, Completion::ArmedNoMutation)
    }

    pub(super) fn remove_completed(&self, expected: &Record) -> Result<(), String> {
        self.compare(expected)?;
        if expected.phase != Phase::Restored { return Err("尚未核验恢复，不能清理记录".into()); }
        fs::remove_file(self.marker()).map_err(|e| format!("清理已完成恢复记录失败：{e}"))
    }
}

fn read_record(store: &Store) -> Result<Option<Record>, String> {
    let path = store.directory().join(RECORD_FILE);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if !metadata.is_file() || is_reparse(&metadata) => {
            return Err("桌面恢复记录不是受控普通文件".into());
        }
        Ok(_) => {},
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("核验桌面恢复记录失败：{e}")),
    }
    let file = match open_record(&path) {
        Ok(file) => file,
        Err(e) => return Err(format!("读取桌面恢复记录失败：{e}")),
    };
    let metadata = file.metadata().map_err(|e| format!("核验桌面恢复记录失败：{e}"))?;
    if !metadata.is_file() || is_reparse(&metadata) || metadata.len() > MAX_RECORD_BYTES {
        return Err("桌面恢复记录不是受控普通文件".into());
    }
    let mut raw = Vec::new();
    file.take(MAX_RECORD_BYTES + 1).read_to_end(&mut raw).map_err(|e| format!("读取桌面恢复记录失败：{e}"))?;
    if raw.len() as u64 > MAX_RECORD_BYTES { return Err("桌面恢复记录超限".into()); }
    let record: Record = serde_json::from_slice(&raw).map_err(|_| "桌面恢复记录格式无效，已保留")?;
    record.validate(&store.scope)?;
    Ok(Some(record))
}

/// Readiness/native preflight must succeed while Prepared remains durable.
/// Caller must not mutate until this function returns a verified Armed record.
pub(super) fn arm_after_ready(lease: &Lease<'_>, prepared: &Record,
    verify_ready: impl FnOnce() -> Result<(), String>) -> Result<Record, String> {
    lease.compare(prepared)?;
    if prepared.phase() != Phase::Prepared { return Err("看护握手需要Prepared记录".into()); }
    verify_ready()?;
    lease.arm(prepared)
}

/// Authorize and CAS before any native proof. Failure retains Armed evidence;
/// removal is separate, so the parent can safely disarm after durable proof.
pub(super) fn complete_authorized(
    lease: &Lease<'_>, record: &Record, presence: OwnerPresence, actor: Actor<'_>,
    prove: impl FnOnce(OriginalView) -> Result<Completion, String>,
) -> Result<Record, String> {
    match decide(record, presence, actor) {
        Decision::CompletePreparedWithoutMutation => lease.complete(record, Completion::PreparedNoMutation),
        Decision::VerifyArmedRecovery => {
            lease.compare(record)?;
            let proof = prove(record.original())?;
            if !matches!(proof, Completion::VerifiedChangedBits | Completion::RetiredView) {
                return Err("需要真实原生恢复或退休证明".into());
            }
            lease.complete(record, proof)
        }
        Decision::CleanRestored => { lease.compare(record)?; Ok(record.clone()) }
        Decision::WaitForLiveOwner => Err("桌面图标仍由活动进程接管".into()),
        Decision::UnknownOwner => Err("无法核验桌面图标恢复进程状态".into()),
        Decision::StaleActor => Err("过期桌面图标看护令牌，拒绝恢复".into()),
    }
}

#[cfg(windows)]
fn commit(temp: &Path, target: &Path, replace: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH};
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<u16>>();
    let flags = MOVEFILE_WRITE_THROUGH | if replace { MOVEFILE_REPLACE_EXISTING } else { 0 };
    if unsafe { MoveFileExW(wide(temp).as_ptr(), wide(target).as_ptr(), flags) } == 0 {
        Err(io::Error::last_os_error())
    } else { Ok(()) }
}

#[cfg(not(windows))]
fn commit(temp: &Path, target: &Path, replace: bool) -> io::Result<()> {
    if !replace && target.try_exists()? { return Err(io::Error::new(io::ErrorKind::AlreadyExists, "marker exists")); }
    fs::rename(temp, target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    struct Fixture {
        root: PathBuf,
        base: PathBuf,
        nonce: String,
    }
    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir().canonicalize().unwrap();
            let nonce = Uuid::new_v4().to_string();
            let root = base.join(format!("taskdock-icon-recovery-fixture-{nonce}"));
            fs::create_dir(&root).unwrap();
            fs::write(root.join("fixture-owner"), &nonce).unwrap();
            Self { root, base, nonce }
        }
        fn store(&self, scope: Scope) -> Store { Store::new(self.root.clone(), scope).unwrap() }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            // Only a uniquely created and still-proven fixture directory is removed.
            let name = format!("taskdock-icon-recovery-fixture-{}", self.nonce);
            if self.root.parent() == Some(self.base.as_path())
                && self.root.file_name().is_some_and(|value| value == name.as_str())
                && self.root.canonicalize().ok().as_ref() == Some(&self.root)
                && fs::read_to_string(self.root.join("fixture-owner")).ok().as_deref() == Some(self.nonce.as_str())
            {
                let _ = fs::remove_dir_all(&self.root);
            }
        }
    }
    fn scope(desktop: &str) -> Scope {
        Scope::from_parts("S-1-5-21-123", 3, "WinSta0", desktop).unwrap()
    }
    fn owner(pid: u32) -> Owner { Owner { pid, birth: 123456 } }
    fn original(offset: i64) -> OriginalView {
        OriginalView {
            identity: ViewIdentity { worker: 1+offset, def_view: 2+offset, list_view: 3+offset, explorer: owner(8) },
            def_was_enabled: true, list_was_visible: false,
        }
    }

    #[cfg(windows)]
    #[test]
    fn owner_birth_probe_checks_only_current_test_process() {
        let exact = Owner::current().unwrap();
        assert_eq!(inspect_owner(exact), OwnerPresence::AliveSame);
        let reused = Owner { birth: exact.birth ^ 1, ..exact };
        assert_eq!(inspect_owner(reused), OwnerPresence::AbsentOrReused);
        assert_eq!(inspect_owner(Owner { pid: 0, birth: 0 }), OwnerPresence::Unknown);
    }

    #[test]
    fn desktop_scope_is_normalized_and_separates_users_sessions_and_desktops() {
        let a = scope("Default");
        assert_eq!(a, Scope::from_parts("s-1-5-21-123", 3, "winsta0", "default").unwrap());
        assert_ne!(a, scope("Acceptance"));
        assert_ne!(a, Scope::from_parts("S-1-5-21-123", 4, "WinSta0", "Default").unwrap());
        assert_ne!(a, Scope::from_parts("S-1-5-21-124", 3, "WinSta0", "Default").unwrap());
        assert_ne!(a, Scope::from_parts("S-1-5-21-123", 3, "OtherStation", "Default").unwrap());
        assert!(Scope::from_parts("S-1-5-21-123", 3, "", "Default").is_err());
    }

    #[test]
    fn different_app_data_dirs_share_one_scope_lease_and_marker() {
        let fixture = Fixture::new();
        let dev_data = fixture.root.join("dev-data");
        let formal_data = fixture.root.join("formal-data");
        fs::create_dir(&dev_data).unwrap();
        fs::create_dir(&formal_data).unwrap();
        // Both independent clients resolve the same OS LocalAppData/scope, not
        // their separate application data directories.
        let dev = fixture.store(scope("Default"));
        let formal = fixture.store(scope("DEFAULT"));
        let isolated = fixture.store(scope("Acceptance"));
        assert_eq!(dev.directory(), formal.directory());
        assert!(!dev.directory().starts_with(&dev_data));
        assert!(!formal.directory().starts_with(&formal_data));
        let first = dev.try_lease().unwrap();
        let claimed = first.claim(owner(1), original(0)).unwrap();
        assert!(formal.try_lease().is_err());
        let separate = isolated.try_lease().unwrap();
        let independent = separate.claim(owner(2), original(0)).unwrap();
        assert_ne!(claimed.scope, independent.scope);
        drop(separate);
        drop(first);
        let second = formal.try_lease().unwrap();
        assert_eq!(second.read().unwrap(), Some(claimed.clone()));
        assert!(second.claim(owner(2), original(0)).is_err());
        let completed = second.complete(&claimed, Completion::PreparedNoMutation).unwrap();
        second.remove_completed(&completed).unwrap();
        assert!(dev.directory().join(LEASE_FILE).is_file());
        assert!(second.read().unwrap().is_none());
    }

    #[test]
    fn prepared_armed_restored_and_exact_cas_keep_original_flags() {
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let lease = store.try_lease().unwrap();
        let prepared = lease.claim(owner(1), original(0)).unwrap();
        assert_eq!(prepared.phase(), Phase::Prepared);
        assert_eq!(prepared.revision(), 1);
        assert!(lease.remove_completed(&prepared).is_err());
        assert!(lease.complete(&prepared, Completion::VerifiedChangedBits).is_err());
        let armed = lease.arm(&prepared).unwrap();
        assert_eq!(armed.revision(), 2);
        assert_eq!(armed.original(), original(0));
        assert!(lease.arm(&prepared).is_err());
        assert!(lease.complete(&armed, Completion::PreparedNoMutation).is_err());
        let restored = lease.complete(&armed, Completion::VerifiedChangedBits).unwrap();
        assert_eq!(restored.completion(), Some(Completion::VerifiedChangedBits));
        assert_eq!(restored.original(), original(0));
        assert!(lease.remove_completed(&armed).is_err());
        lease.remove_completed(&restored).unwrap();
        let next = lease.claim(owner(1), original(10)).unwrap();
        assert_ne!(next.token(), prepared.token());
        assert!(lease.remove_completed(&restored).is_err());
        assert_eq!(lease.read().unwrap(), Some(next));
    }

    #[test]
    fn owner_presence_and_stale_guardian_decision_never_authorize_recovery() {
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let lease = store.try_lease().unwrap();
        let prepared = lease.claim(owner(1), original(0)).unwrap();
        let stale = Token { owner: owner(1), nonce: Uuid::new_v4().to_string() };
        assert_eq!(decide(&prepared, OwnerPresence::AliveSame, Actor::Startup), Decision::WaitForLiveOwner);
        assert_eq!(decide(&prepared, OwnerPresence::Unknown, Actor::Startup), Decision::UnknownOwner);
        assert_eq!(decide(&prepared, OwnerPresence::AbsentOrReused, Actor::Guardian(&stale)), Decision::StaleActor);
        assert_eq!(decide(&prepared, OwnerPresence::AbsentOrReused, Actor::Guardian(prepared.token())), Decision::CompletePreparedWithoutMutation);
        assert_eq!(decide(&prepared, OwnerPresence::AbsentOrReused, Actor::Owner(prepared.token())), Decision::StaleActor);
        let armed = lease.arm(&prepared).unwrap();
        assert_eq!(decide(&armed, OwnerPresence::AliveSame, Actor::Guardian(armed.token())), Decision::WaitForLiveOwner);
        assert_eq!(decide(&armed, OwnerPresence::AliveSame, Actor::Owner(armed.token())), Decision::VerifyArmedRecovery);
        assert_eq!(decide(&armed, OwnerPresence::AbsentOrReused, Actor::Startup), Decision::VerifyArmedRecovery);
        let restored = lease.complete(&armed, Completion::RetiredView).unwrap();
        assert_eq!(decide(&restored, OwnerPresence::AbsentOrReused, Actor::Startup), Decision::CleanRestored);
        assert_eq!(decide(&restored, OwnerPresence::AliveSame, Actor::Startup), Decision::WaitForLiveOwner);
    }

    #[test]
    fn ready_read_does_not_acquire_parent_lease_and_rejects_wrong_token_or_armed() {
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let lease = store.try_lease().unwrap();
        let prepared = lease.claim(owner(1), original(0)).unwrap();
        assert!(store.try_lease().is_err());
        assert_eq!(store.read_for_ready(prepared.token()).unwrap(), prepared);
        let stale = Token { owner: owner(1), nonce: Uuid::new_v4().to_string() };
        assert!(store.read_for_ready(&stale).is_err());
        let armed = lease.arm(&prepared).unwrap();
        assert!(store.read_for_ready(armed.token()).is_err());
        assert_eq!(lease.read().unwrap(), Some(armed));
    }

    #[test]
    fn completion_rejects_live_unknown_stale_and_preserves_failed_armed_proof() {
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let lease = store.try_lease().unwrap();
        let prepared = lease.claim(owner(1), original(0)).unwrap();
        let armed = lease.arm(&prepared).unwrap();
        for presence in [OwnerPresence::AliveSame, OwnerPresence::Unknown] {
            assert!(complete_authorized(&lease, &armed, presence, Actor::Startup,
                |_| panic!("must not restore live or unknown owner")).is_err());
        }
        let stale = Token { owner: owner(1), nonce: Uuid::new_v4().to_string() };
        assert!(complete_authorized(&lease, &armed, OwnerPresence::AbsentOrReused,
            Actor::Guardian(&stale), |_| panic!("stale guardian must not restore")).is_err());
        assert!(complete_authorized(&lease, &prepared, OwnerPresence::AbsentOrReused,
            Actor::Startup, |_| panic!("stale phase must not restore")).is_err());
        assert!(complete_authorized(&lease, &armed, OwnerPresence::AbsentOrReused,
            Actor::Startup, |saved| { assert_eq!(saved, original(0)); Err("fake readback failed".into()) }).is_err());
        assert_eq!(lease.read().unwrap(), Some(armed.clone()));
        let completed = complete_authorized(&lease, &armed, OwnerPresence::AbsentOrReused,
            Actor::Startup, |saved| { assert_eq!(saved, original(0)); Ok(Completion::VerifiedChangedBits) }).unwrap();
        assert_eq!(completed.phase(), Phase::Restored);
        assert_eq!(complete_authorized(&lease, &completed, OwnerPresence::AbsentOrReused,
            Actor::Startup, |_| panic!("already completed must not mutate")).unwrap(), completed);
        lease.remove_completed(&completed).unwrap();
    }

    #[test]
    fn readiness_failure_leaves_prepared_and_only_verified_ready_arms() {
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let lease = store.try_lease().unwrap();
        let prepared = lease.claim(owner(1), original(0)).unwrap();
        assert!(arm_after_ready(&lease, &prepared, || {
            assert_eq!(lease.read().unwrap(), Some(prepared.clone())); Err("fixture handshake failed".into())
        }).is_err());
        assert_eq!(lease.read().unwrap(), Some(prepared.clone()));
        let armed = arm_after_ready(&lease, &prepared, || {
            assert_eq!(store.read_for_ready(prepared.token()).unwrap(), prepared); Ok(())
        }).unwrap();
        assert_eq!(lease.read().unwrap(), Some(armed.clone()));
        assert_eq!(armed.phase(), Phase::Armed);
        assert!(arm_after_ready(&lease, &prepared, || panic!("stale candidate must not handshake")).is_err());
    }

    #[test]
    fn known_no_mutation_after_arm_only_exact_live_owner_can_complete() {
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let lease = store.try_lease().unwrap();
        let prepared = lease.claim(owner(1), original(0)).unwrap();
        let armed = lease.arm(&prepared).unwrap();
        let stale = Token { owner: owner(1), nonce: Uuid::new_v4().to_string() };
        assert!(lease.complete_unmutated(&armed, &stale, OwnerPresence::AliveSame).is_err());
        assert!(lease.complete_unmutated(&armed, armed.token(), OwnerPresence::AbsentOrReused).is_err());
        assert!(complete_authorized(&lease, &armed, OwnerPresence::AbsentOrReused, Actor::Startup,
            |_| Ok(Completion::ArmedNoMutation)).is_err());
        assert_eq!(lease.read().unwrap(), Some(armed.clone()));
        let completed = lease.complete_unmutated(&armed, armed.token(), OwnerPresence::AliveSame).unwrap();
        assert_eq!(completed.completion(), Some(Completion::ArmedNoMutation));
        lease.remove_completed(&completed).unwrap();
    }

    #[test]
    fn reattach_requires_exact_retired_identity_and_persists_new_original() {
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let lease = store.try_lease().unwrap();
        let prepared = lease.claim(owner(1), original(0)).unwrap();
        let armed = lease.arm(&prepared).unwrap();
        assert!(lease.replace_armed(&armed, original(10).identity, original(20)).is_err());
        assert!(lease.replace_armed(&armed, original(0).identity, original(0)).is_err());
        let next = lease.replace_armed(&armed, original(0).identity, original(20)).unwrap();
        assert_eq!(next.token(), armed.token());
        assert_eq!(next.revision(), armed.revision() + 1);
        assert_eq!(lease.read().unwrap().unwrap().original(), original(20));
        assert!(lease.complete(&armed, Completion::VerifiedChangedBits).is_err());
        let restored = lease.complete(&next, Completion::RetiredView).unwrap();
        lease.remove_completed(&restored).unwrap();
    }

    #[test]
    fn malformed_legacy_or_cross_scope_record_is_preserved_without_overwrite() {
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let lease = store.try_lease().unwrap();
        let foreign_store = fixture.store(scope("Acceptance"));
        let foreign_lease = foreign_store.try_lease().unwrap();
        let foreign = foreign_lease.claim(owner(2), original(0)).unwrap();
        let invalid = [br#"{"pid":1}"#.to_vec(), b"{".to_vec(), serde_json::to_vec(&foreign).unwrap()];
        for raw in invalid {
            // Test-only injection into this unique fixture, never a real marker.
            fs::write(lease.marker(), &raw).unwrap();
            assert!(lease.read().is_err());
            assert!(lease.claim(owner(1), original(0)).is_err());
            assert_eq!(fs::read(lease.marker()).unwrap(), raw);
        }
    }

    #[test]
    fn no_replace_publish_preserves_existing_record_and_cleans_own_temp() {
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let lease = store.try_lease().unwrap();
        let record = lease.claim(owner(1), original(0)).unwrap();
        let mut competing = record.clone();
        competing.token.nonce = Uuid::new_v4().to_string();
        assert!(lease.publish(&competing, false).is_err());
        assert_eq!(lease.read().unwrap(), Some(record));
        assert!(fs::read_dir(store.directory()).unwrap().all(|entry| {
            !entry.unwrap().file_name().to_string_lossy().starts_with(".record-")
        }));
    }

    #[test]
    #[ignore = "private child entry; launched only by cross-process lease fixture"]
    fn lease_child_fixture() {
        let root = PathBuf::from(std::env::var_os("TD_ICON_LEASE_FIXTURE_ROOT").expect("fixture root"));
        let nonce = std::env::var("TD_ICON_LEASE_FIXTURE_NONCE").expect("fixture nonce");
        let base = std::env::temp_dir().canonicalize().unwrap();
        let name = format!("taskdock-icon-recovery-fixture-{nonce}");
        assert!(Uuid::parse_str(&nonce).is_ok());
        assert_eq!(root.parent(), Some(base.as_path()));
        assert!(root.file_name().is_some_and(|value| value == name.as_str()));
        assert_eq!(root.canonicalize().unwrap(), root);
        assert_eq!(fs::read_to_string(root.join("fixture-owner")).unwrap(), nonce);
        let store = Store::new(root.clone(), scope("Default")).unwrap();
        let _lease = store.try_lease().unwrap();
        fs::write(root.join("child-ready"), &nonce).unwrap();
        let deadline = Instant::now() + Duration::from_secs(8);
        while Instant::now() < deadline {
            if fs::read_to_string(root.join("child-stop")).ok().as_deref() == Some(nonce.as_str()) {
                // Deliberately skip Rust destructors while holding the private
                // fixture lease. The OS must release it on process exit.
                std::process::exit(0);
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        panic!("fixture parent did not release child");
    }

    #[test]
    fn separate_process_holds_lease_and_os_releases_it_when_fixture_exits() {
        use std::process::{Command, Child, Stdio};
        struct ChildGuard(Child);
        impl Drop for ChildGuard {
            fn drop(&mut self) {
                if self.0.try_wait().ok().flatten().is_none() {
                    let _ = self.0.kill();
                    let _ = self.0.wait();
                }
            }
        }
        let fixture = Fixture::new();
        let store = fixture.store(scope("Default"));
        let module = module_path!().split_once("::").map(|(_, name)| name).unwrap_or(module_path!());
        let test_name = format!("{module}::lease_child_fixture");
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--ignored", "--exact", &test_name, "--test-threads=1"])
            .env("TD_ICON_LEASE_FIXTURE_ROOT", &fixture.root)
            .env("TD_ICON_LEASE_FIXTURE_NONCE", &fixture.nonce)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = ChildGuard(command.spawn().unwrap());
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if fs::read_to_string(fixture.root.join("child-ready")).ok().as_deref() == Some(fixture.nonce.as_str()) { break; }
            assert!(Instant::now() < deadline, "private child ready timeout");
            assert!(child.0.try_wait().unwrap().is_none(), "private child exited before lease");
            std::thread::sleep(Duration::from_millis(15));
        }
        assert!(store.try_lease().is_err());
        fs::write(fixture.root.join("child-stop"), &fixture.nonce).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = child.0.try_wait().unwrap() {
                assert!(status.success(), "private lease child did not exit cleanly");
                break;
            }
            assert!(Instant::now() < deadline, "private child exit timeout");
            std::thread::sleep(Duration::from_millis(15));
        }
        let lease = store.try_lease().unwrap();
        let record = lease.claim(owner(10), original(0)).unwrap();
        assert_eq!(lease.read().unwrap(), Some(record));
    }
}
