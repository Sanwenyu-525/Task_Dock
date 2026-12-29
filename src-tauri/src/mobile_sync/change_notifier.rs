//! Desktop DB invalidation hints for authenticated mobile sync waiters.
//! A wake contains no record data and never proves a committed cursor change.
//! The receiver must subscribe before reading the durable cursor, then re-read
//! after a wake. Windows named events cover our own cross-process CLI commits;
//! exact main DB/WAL notifications cover ordinary filesystem-side changes.
use std::{path::Path, sync::{Arc, atomic::{AtomicBool, Ordering}}, thread, time::Duration};
use tokio::sync::watch;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ChangeSignal {
    pub available: bool,
    pub generation: u64,
}

pub(crate) struct ChangeNotifier {
    tx: watch::Sender<ChangeSignal>,
    stop: Arc<AtomicBool>,
    worker: Option<thread::JoinHandle<()>>,
}

impl ChangeNotifier {
    pub(crate) fn start(db_path: Option<&Path>) -> Arc<Self> {
        let (tx, _) = watch::channel(ChangeSignal { available: false, generation: 0 });
        let stop = Arc::new(AtomicBool::new(false));
        #[cfg(windows)]
        let worker = db_path.and_then(|path| {
            let canonical = path.canonicalize().ok()?;
            let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel(1);
            let signal = tx.clone();
            let worker_stop = stop.clone();
            let worker = thread::Builder::new().name("mobile-sync-db-change".into())
                .spawn(move || windows::run(canonical, signal, worker_stop, ready_tx)).ok()?;
            // The first waiter can subscribe only once file watching has been
            // armed, or availability has explicitly failed. No SQL is involved.
            if ready_rx.recv_timeout(Duration::from_secs(2)).is_err() {
                stop.store(true, Ordering::Release);
                tx.send_modify(|state| state.available = false);
            }
            Some(worker)
        });
        #[cfg(not(windows))]
        let worker = { let _ = db_path; None };
        Arc::new(Self { tx, stop, worker })
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<ChangeSignal> { self.tx.subscribe() }
}

impl Drop for ChangeNotifier {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        self.tx.send_modify(|state| state.available = false);
        // The worker's bounded native wait is only a shutdown check; there is
        // no timer-driven DB read. Ordinarily cancellation completes at once.
        if let Some(worker) = self.worker.take() { let _ = worker.join(); }
    }
}

/// Process-local code computes the same opaque event name from the actual
/// canonical DB path. No file name or user data is transmitted by the event.
pub(crate) fn commit_event_name(db_path: &Path) -> Option<String> {
    #[cfg(windows)]
    { windows::event_name(&db_path.canonicalize().ok()?) }
    #[cfg(not(windows))]
    { let _ = db_path; None }
}

/// Best effort, used only after our writer has finished an autocommit/COMMIT.
/// Missing listener is normal (mobile service disabled), not a write failure.
pub(crate) fn signal_commit(name: Option<&str>) {
    #[cfg(windows)]
    if let Some(name) = name { windows::signal_commit(name); }
    #[cfg(not(windows))]
    let _ = name;
}

fn signal_changed(tx: &watch::Sender<ChangeSignal>) {
    tx.send_modify(|state| { state.generation = state.generation.wrapping_add(1); });
}

/// ReadDirectoryChangesW reports relative UTF-16 names. Ignore sibling files
/// and the -shm lock file, which may change even on a pure read. An overflow or
/// malformed native buffer means the exact changes are unknown: wake once and
/// let the caller's durable cursor establish whether any change exists.
fn relevant_notifications(buffer: &[u8], transferred: usize, db_name: &str) -> bool {
    if transferred == 0 || transferred > buffer.len() { return true; }
    let bytes = &buffer[..transferred];
    let wal_name = format!("{db_name}-wal");
    let mut offset = 0usize;
    loop {
        let Some(header) = bytes.get(offset..offset.saturating_add(12)) else { return true };
        let next = u32::from_le_bytes(header[..4].try_into().expect("fixed header")) as usize;
        let name_len = u32::from_le_bytes(header[8..12].try_into().expect("fixed header")) as usize;
        let name_start = offset + 12;
        if name_len == 0 || name_len % 2 != 0 { return true; }
        let Some(name_end) = name_start.checked_add(name_len) else { return true };
        let Some(name_bytes) = bytes.get(name_start..name_end) else { return true };
        let name_units = name_bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0],pair[1]])).collect::<Vec<_>>();
        let Ok(name) = String::from_utf16(&name_units) else { return true };
        if name.eq_ignore_ascii_case(db_name) || name.eq_ignore_ascii_case(&wal_name) { return true; }
        if next == 0 { return false; }
        let Some(end) = offset.checked_add(next) else { return true };
        if next % 4 != 0 || end < name_end || end >= bytes.len() { return true; }
        offset = end;
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::{ffi::{c_void, OsStr}, os::windows::ffi::OsStrExt, path::PathBuf};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_NOTIFY_ENUM_DIR, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT},
        Storage::FileSystem::{CreateFileW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
            FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING},
        System::{IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED},
            Threading::{CreateEventW, OpenEventW, ResetEvent, SetEvent, WaitForMultipleObjects, EVENT_MODIFY_STATE}},
    };
    struct OwnedHandle(HANDLE);
    impl OwnedHandle {
        fn new(handle: HANDLE) -> Option<Self> {
            if handle.is_null() || handle == INVALID_HANDLE_VALUE { None } else { Some(Self(handle)) }
        }
    }
    impl Drop for OwnedHandle { fn drop(&mut self) { unsafe { CloseHandle(self.0); } } }
    fn wide(s: &OsStr) -> Vec<u16> { s.encode_wide().chain(std::iter::once(0)).collect() }

    pub(super) fn event_name(canonical: &Path) -> Option<String> {
        if !canonical.is_absolute() { return None; }
        // Canonical path removes alternate spellings/junction aliases. Windows
        // file names in our installation are case insensitive; case-fold the
        // key. A spurious signal can at most trigger a durable cursor check.
        let hash = Sha256::digest(canonical.to_string_lossy().to_lowercase().as_bytes());
        Some(format!("Local\\TaskDock.MobileSync.Change.v1.{hash:x}"))
    }
    pub(super) fn signal_commit(name: &str) {
        let name = wide(OsStr::new(name));
        if let Some(event) = OwnedHandle::new(unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, name.as_ptr()) }) {
            unsafe { SetEvent(event.0); }
        }
    }

    fn arm(dir: HANDLE, event: HANDLE, buffer: &mut [u8], overlapped: &mut OVERLAPPED) -> bool {
        // Previous overlapped operation has completed or been drained.
        *overlapped = unsafe { std::mem::zeroed() };
        overlapped.hEvent = event;
        unsafe { ResetEvent(event); }
        unsafe { ReadDirectoryChangesW(dir, buffer.as_mut_ptr().cast::<c_void>(), buffer.len() as u32,
            0, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_SIZE,
            std::ptr::null_mut(), overlapped, None) != 0 }
    }

    pub(super) fn run(canonical: PathBuf, tx: watch::Sender<ChangeSignal>, stop: Arc<AtomicBool>, ready: std::sync::mpsc::SyncSender<()>) {
        // Always signal readiness/failure through the returned channel. No path
        // or file contents appear in diagnostics or invalidation signals.
        (|| {
            let Some(parent) = canonical.parent() else { return };
            let Some(db_name) = canonical.file_name().and_then(|name| name.to_str()) else { return };
            let Some(name) = event_name(&canonical) else { return };
            let dir_path = wide(parent.as_os_str());
            let name = wide(OsStr::new(&name));
            let Some(dir) = OwnedHandle::new(unsafe { CreateFileW(dir_path.as_ptr(), FILE_LIST_DIRECTORY,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, std::ptr::null(), OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, std::ptr::null_mut()) }) else { return };
            let Some(file_event) = OwnedHandle::new(unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) }) else { return };
            let Some(commit_event) = OwnedHandle::new(unsafe { CreateEventW(std::ptr::null(), 0, 0, name.as_ptr()) }) else { return };
            let handles = [commit_event.0, file_event.0];
            let mut buffer = vec![0u8; 16*1024];
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            if stop.load(Ordering::Acquire) || !arm(dir.0, file_event.0, &mut buffer, &mut overlapped) { return; }
            let mut pending = true;
            if !stop.load(Ordering::Acquire) { tx.send_modify(|state| state.available = true); }
            let _ = ready.try_send(());
            while !stop.load(Ordering::Acquire) {
                let wait = unsafe { WaitForMultipleObjects(handles.len() as u32, handles.as_ptr(), 0, 200) };
                if wait == WAIT_TIMEOUT { continue; } // bounded shutdown only
                if wait == WAIT_OBJECT_0 { signal_changed(&tx); continue; }
                if wait != WAIT_OBJECT_0 + 1 { break; }
                let mut transferred = 0u32;
                let ok = unsafe { GetOverlappedResult(dir.0, &overlapped, &mut transferred, 1) };
                pending = false; // completion consumed; safe to rearm or free buffer
                let relevant = if ok != 0 { relevant_notifications(&buffer, transferred as usize, db_name) }
                    else if unsafe { GetLastError() } == ERROR_NOTIFY_ENUM_DIR { true }
                    else { break; };
                if stop.load(Ordering::Acquire) { break; }
                // Rearm before notification. Durable cursor check handles writes
                // during coalescing, and a native overflow becomes one wake.
                pending = arm(dir.0, file_event.0, &mut buffer, &mut overlapped);
                if relevant { signal_changed(&tx); }
                if !pending { break; }
            }
            if pending {
                unsafe { CancelIoEx(dir.0, &overlapped); }
                let mut transferred = 0;
                // OVERLAPPED and its buffer must remain alive until cancellation
                // or completion is confirmed (even when the service is stopped).
                unsafe { GetOverlappedResult(dir.0, &overlapped, &mut transferred, 1); }
            }
        })();
        tx.send_modify(|state| { state.available = false; state.generation = state.generation.wrapping_add(1); });
        let _ = ready.try_send(());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn notification(name:&str)->Vec<u8>{
        let units=name.encode_utf16().collect::<Vec<_>>();
        let mut out=Vec::new();out.extend_from_slice(&0u32.to_le_bytes());out.extend_from_slice(&1u32.to_le_bytes());
        out.extend_from_slice(&((units.len()*2) as u32).to_le_bytes());
        for unit in units {out.extend_from_slice(&unit.to_le_bytes());}out
    }
    #[test]
    fn only_main_database_and_wal_names_or_unknown_overflow_invalidate() {
        for (name,expected) in [("task-dock.db",true),("TASK-DOCK.DB-WAL",true),("task-dock.db-shm",false),
            ("task-dock.db.bak",false),("other.db-wal",false),("folder\\task-dock.db",false)] {
            let bytes=notification(name);assert_eq!(relevant_notifications(&bytes,bytes.len(),"task-dock.db"),expected);
        }
        assert!(relevant_notifications(&[],0,"task-dock.db"));assert!(relevant_notifications(&[1],1,"task-dock.db"));
    }
    #[test]
    fn unavailable_without_actual_file_and_watch_generation_is_coalesced() {
        let notifier=ChangeNotifier::start(None);let mut watcher=notifier.subscribe();assert!(!watcher.borrow().available);
        signal_changed(&notifier.tx);signal_changed(&notifier.tx);
        assert!(watcher.has_changed().unwrap());assert_eq!(watcher.borrow_and_update().generation,2);
        assert!(!watcher.has_changed().unwrap());
    }
    #[cfg(windows)]
    #[test]
    fn separate_db_writer_commit_wakes_and_rollback_cannot_advance_durable_cursor() {
        use crate::{db::Db, error::AppError};
        let dir=std::env::temp_dir().join(format!("taskdock-sync-notifier-db-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let path=dir.join("synthetic.db");
        let reader=Db::open(&path).unwrap();let writer=Db::open(&path).unwrap();
        let cursor=||reader.with_read(|c|Ok(c.query_row("SELECT COALESCE(MAX(seq),0) FROM sync_changes",[],|r|r.get::<_,i64>(0))?)).unwrap();
        let baseline=cursor();
        let notifier=ChangeNotifier::start(reader.path());let mut watch=notifier.subscribe();
        assert!(watch.borrow().available);let generation=watch.borrow_and_update().generation;
        writer.with_transaction(|c|{
            c.execute("INSERT INTO sync_changes(entity,id,deleted,changed_at) VALUES('novel_chapter','synthetic-chapter',0,'now')",[])?;
            Ok(())
        }).unwrap();
        let end=std::time::Instant::now()+Duration::from_secs(3);
        while !watch.has_changed().unwrap()&&std::time::Instant::now()<end {thread::sleep(Duration::from_millis(10));}
        assert_ne!(watch.borrow_and_update().generation,generation);
        let committed=cursor();assert!(committed>baseline);
        let result=writer.with_transaction::<()>(|c|{
            c.execute("INSERT INTO sync_changes(entity,id,deleted,changed_at) VALUES('novel_chapter','rolled-back',0,'now')",[])?;
            Err(AppError::Conflict("synthetic rollback".into()))
        });
        assert!(result.is_err());assert_eq!(cursor(),committed);
        // WAL file-level notifications may be conservative even for rollback;
        // the durable cursor, never the signal, proves a committed change.
        drop(watch);drop(notifier);drop(writer);drop(reader);
        for name in ["synthetic.db-wal","synthetic.db-shm","synthetic.db"] {let _=std::fs::remove_file(dir.join(name));}
        std::fs::remove_dir(dir).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn exact_db_named_commit_event_wakes_without_sql_or_content() {
        let dir=std::env::temp_dir().join(format!("taskdock-sync-notifier-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let path=dir.join("synthetic.db");std::fs::write(&path,b"synthetic").unwrap();
        let notifier=ChangeNotifier::start(Some(&path));let mut watcher=notifier.subscribe();
        assert!(watcher.borrow().available);let initial=watcher.borrow_and_update().generation;
        signal_commit(commit_event_name(&path).as_deref());
        let end=std::time::Instant::now()+Duration::from_secs(3);
        while !watcher.has_changed().unwrap() && std::time::Instant::now()<end { thread::sleep(Duration::from_millis(10)); }
        assert_ne!(watcher.borrow_and_update().generation,initial);assert!(watcher.borrow().available);
        drop(watcher);drop(notifier);std::fs::remove_file(path).unwrap();std::fs::remove_dir(dir).unwrap();
    }
}
