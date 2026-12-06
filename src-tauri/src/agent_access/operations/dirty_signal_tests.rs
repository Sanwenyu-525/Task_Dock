use super::windows::{name, notify, Listener};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;
use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::Threading::{
    OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE, SYNCHRONIZATION_SYNCHRONIZE,
};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "taskdock-operation-signal-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir(&path).unwrap();
        std::fs::write(path.join("first.db"), []).unwrap();
        std::fs::write(path.join("second.db"), []).unwrap();
        Self(path)
    }

    fn first(&self) -> PathBuf {
        self.0.join("first.db")
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn event_identity_normalizes_real_database_path_and_isolates_databases() {
    let fixture = Fixture::new();
    assert_eq!(
        name(&fixture.first()).unwrap(),
        name(&fixture.0.join(".\\FIRST.DB")).unwrap()
    );
    assert_ne!(
        name(&fixture.first()).unwrap(),
        name(&fixture.0.join("second.db")).unwrap()
    );
    let encoded = String::from_utf16_lossy(&name(&fixture.first()).unwrap());
    assert!(encoded.starts_with("Local\\TaskDock.AgentOperations."));
    assert!(!encoded.contains("first.db"));
}

#[test]
fn no_desktop_notification_does_not_create_a_kernel_object() {
    let fixture = Fixture::new();
    notify(&fixture.first());
    let event = unsafe {
        OpenEventW(
            EVENT_MODIFY_STATE,
            0,
            name(&fixture.first()).unwrap().as_ptr(),
        )
    };
    assert!(event.is_null());
}

#[test]
fn listener_receives_committed_hints_and_stops_without_another_write() {
    let fixture = Fixture::new();
    let (tx, rx) = mpsc::channel();
    let listener = Listener::start(&fixture.first(), move || {
        let _ = tx.send(());
    })
    .unwrap();
    // 另一个数据库的 CLI 不应误唤醒当前桌面。
    notify(&fixture.0.join("second.db"));
    assert!(rx.try_recv().is_err());
    notify(&fixture.first());
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    notify(&fixture.first());
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    listener.stop();
    assert!(matches!(
        rx.recv_timeout(Duration::from_secs(1)),
        Err(mpsc::RecvTimeoutError::Disconnected)
    ));
    listener.stop(); // 显式停止和 Drop 可重复进入，不重复 join/关闭句柄。
}

#[test]
fn operation_start_and_real_terminal_commits_wake_the_database_listener() {
    use super::super::{
        complete, fail_with, start, OperationInput, OperationResult, OperationStatus,
    };
    use crate::agent_access::{Principal, Source};
    use crate::db::Db;

    let fixture = Fixture::new();
    let db = Db::open(&fixture.first()).unwrap();
    let (tx, rx) = mpsc::channel();
    let listener = Listener::start(&fixture.first(), move || {
        let _ = tx.send(());
    })
    .unwrap();
    let input = OperationInput {
        action: "test.cli.signal",
        resource_kind: "task",
        resource_id: "signal-task",
        project_id: "",
        request_id: "signal-request",
        ..Default::default()
    };
    let op = start(&db, &Principal::local(Source::Cli), &input).unwrap();
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(
        super::super::get(&db, &op.id).unwrap().unwrap().status,
        OperationStatus::Running
    );
    complete(&db, &op.id, &OperationResult::new()).unwrap();
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(
        super::super::get(&db, &op.id).unwrap().unwrap().status,
        OperationStatus::Committed
    );
    let op = start(&db, &Principal::local(Source::Cli), &input).unwrap();
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    fail_with(
        &db,
        &op.id,
        OperationStatus::Failed,
        "TEST",
        "expected failure",
    )
    .unwrap();
    rx.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(
        super::super::get(&db, &op.id).unwrap().unwrap().status,
        OperationStatus::Failed
    );
    listener.stop();
}

#[test]
fn listeners_sharing_a_database_stop_independently() {
    let fixture = Fixture::new();
    let first = Listener::start(&fixture.first(), || {}).unwrap();
    let second = Listener::start(&fixture.first(), || {}).unwrap();
    let (tx, rx) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        first.stop();
        tx.send(()).unwrap();
    });
    // 另一个等待者存在时，停止不能依赖具名 dirty 事件会唤醒哪一个。
    let stopped = rx.recv_timeout(Duration::from_secs(2));
    second.stop();
    worker.join().unwrap();
    stopped.unwrap();
}

#[test]
fn auto_reset_event_coalesces_start_and_terminal_before_next_read() {
    let fixture = Fixture::new();
    // 回调先占用工作线程，确定性地验证紧邻 start/end 只需一轮新的读库。
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let listener = Listener::start(&fixture.first(), move || {
        let _ = entered_tx.send(());
        let _ = release_rx.recv_timeout(Duration::from_secs(2));
    })
    .unwrap();
    notify(&fixture.first());
    entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    let event = unsafe {
        OpenEventW(
            EVENT_MODIFY_STATE | SYNCHRONIZATION_SYNCHRONIZE,
            0,
            name(&fixture.first()).unwrap().as_ptr(),
        )
    };
    assert!(!event.is_null());
    unsafe {
        SetEvent(event);
        SetEvent(event);
        assert_eq!(WaitForSingleObject(event, 0), WAIT_OBJECT_0);
        assert_eq!(WaitForSingleObject(event, 0), WAIT_TIMEOUT);
        CloseHandle(event);
    }
    release_tx.send(()).unwrap();
    listener.stop();
}
