//! 写线程生命周期回归：连续消息、满队列退出、并发投递与真实刷盘 IO 失败。

use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::Barrier;

use super::*;
use crate::diagnostics::tests::{event, read_events, temp_dir};
use crate::diagnostics::{query, DiagnosticQuery, CHANNEL_CAPACITY};

fn queue_pause(diag: &Diagnostics) -> (Receiver<()>, SyncSender<()>) {
    let (entered_tx, entered_rx) = sync_channel(1);
    let (resume_tx, resume_rx) = sync_channel(1);
    assert!(diag
        .send_bounded(
            Msg::Pause {
                entered: entered_tx,
                resume: resume_rx,
            },
            Duration::from_millis(300),
        )
        .is_ok());
    (entered_rx, resume_tx)
}

fn wait_for_writer_stop(diag: &Arc<Diagnostics>) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Arc::strong_count(diag) > 1 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(Arc::strong_count(diag), 1, "写线程必须完成并释放诊断句柄");
}

#[test]
fn continuous_messages_do_not_starve_periodic_flush() {
    let dir = temp_dir("continuous-flush");
    let diag = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    let (entered, resume) = queue_pause(&diag);
    entered.recv_timeout(Duration::from_secs(2)).unwrap();

    // 始终预存下一条消息：recv_timeout 从不等到空闲，缓冲总量又远小于 64 KiB。
    let mut pauses = Vec::new();
    for _ in 0..20 {
        assert!(diag.record(event(DiagLevel::Info, "timer", "write", "持续入队")));
        pauses.push(queue_pause(&diag));
    }
    resume.send(()).unwrap();
    let mut flushed_while_busy = false;
    for (entered, resume) in pauses {
        entered.recv_timeout(Duration::from_secs(2)).unwrap();
        flushed_while_busy |= !read_events(&dir).is_empty();
        std::thread::sleep(Duration::from_millis(25));
        resume.send(()).unwrap();
    }
    diag.shutdown();
    assert!(flushed_while_busy, "连续消息期间也必须按 200ms 批次刷盘");
    assert_eq!(read_events(&dir).len(), 20);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn shutdown_is_bounded_when_writer_is_blocked_and_queue_is_full() {
    let dir = temp_dir("full-queue-shutdown");
    let diag = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    let (entered, resume) = queue_pause(&diag);
    entered.recv_timeout(Duration::from_secs(2)).unwrap();
    for _ in 0..CHANNEL_CAPACITY {
        assert!(diag.record(event(DiagLevel::Info, "exit", "queued", "已接收")));
    }
    assert!(!diag.record(event(DiagLevel::Info, "exit", "overflow", "队列已满")));

    // 暂停写线程等效于 IO 阻塞；退出必须在期限内返回，不能无界 join。
    let started = Instant::now();
    diag.shutdown_with_timeout(Duration::from_millis(80));
    let elapsed = started.elapsed();
    let rejected_after_close = !diag.record(event(DiagLevel::Info, "exit", "late", "关闭后拒收"));
    resume.send(()).unwrap();
    wait_for_writer_stop(&diag);

    assert!(
        elapsed < Duration::from_millis(600),
        "退出等待无界: {elapsed:?}"
    );
    assert!(rejected_after_close);
    assert!(diag.last_writer_error().is_some(), "收尾超时必须可观察");
    assert_eq!(
        read_events(&dir).len(),
        CHANNEL_CAPACITY,
        "已接收事件必须全部收尾"
    );
    diag.shutdown();
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn shutdown_drains_senders_cloned_before_close() {
    let dir = temp_dir("inflight-shutdown");
    let diag = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    // 精确覆盖 record 取得 sender 后，退出线程关闭主 sender 的交错。
    let inflight = diag.sender().unwrap();
    diag.shutdown_with_timeout(Duration::from_millis(30));
    let mut accepted = event(DiagLevel::Info, "exit", "inflight", "在途投递");
    assert!(accepted.normalize(diag.session_id(), false));
    assert!(inflight.try_send(Msg::Event(Box::new(accepted))).is_ok());
    drop(inflight);
    wait_for_writer_stop(&diag);

    assert_eq!(
        read_events(&dir).len(),
        1,
        "已取得 sender 的在途事件不能漏掉"
    );
    assert!(!diag.record(event(DiagLevel::Info, "exit", "late", "关闭后拒收")));
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn shutdown_preserves_every_event_accepted_by_concurrent_record() {
    let dir = temp_dir("concurrent-shutdown");
    let diag = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    let barrier = Arc::new(Barrier::new(3));
    let (ready_tx, ready_rx) = sync_channel(2);
    let producers: Vec<_> = (0..2)
        .map(|_| {
            let diag = diag.clone();
            let barrier = barrier.clone();
            let ready = ready_tx.clone();
            std::thread::spawn(move || {
                let mut accepted = usize::from(diag.record(event(
                    DiagLevel::Info,
                    "exit",
                    "concurrent",
                    "并发投递",
                )));
                ready.send(()).unwrap();
                barrier.wait();
                for _ in 0..512 {
                    accepted += usize::from(diag.record(event(
                        DiagLevel::Info,
                        "exit",
                        "concurrent",
                        "并发投递",
                    )));
                }
                accepted
            })
        })
        .collect();
    for _ in 0..2 {
        ready_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    }
    barrier.wait();
    diag.shutdown();
    let accepted: usize = producers
        .into_iter()
        .map(|thread| thread.join().unwrap())
        .sum();
    wait_for_writer_stop(&diag);
    assert_eq!(
        read_events(&dir).len(),
        accepted,
        "record 返回 true 的事件必须全部保留"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn flush_reports_real_io_failure_until_successful_clear() {
    let dir = temp_dir("flush-io-error");
    let diag = Diagnostics::init_at(dir.join("callback"), WriterConfig::default());
    let counters = Arc::new(Counters::default());
    let mut writer = Writer::new(
        dir.clone(),
        WriterConfig::default(),
        counters.clone(),
        diag.clone(),
    );
    writer.startup();
    // 文件系统真实拒绝只读句柄的写入；先缓存在 BufWriter，flush 才触发错误。
    writer.out = Some(BufWriter::new(File::open(dir.join(ACTIVE_FILE)).unwrap()));
    writer.push(event(DiagLevel::Info, "flush", "write", "实际 IO 错误"));
    assert!(!writer.flush_file(), "实际刷盘失败不得回成功");
    assert!(!writer.flush_file(), "丢失内容后不能因缓冲为空重新声称完整");
    assert!(counters.failures.load(Ordering::Relaxed) > 0);
    assert!(diag.last_writer_error().is_some());

    writer.clear(None).unwrap();
    writer.push(event(DiagLevel::Info, "flush", "recovered", "清理后恢复"));
    assert!(writer.flush_file(), "成功清理后新内容应恢复可信刷盘");
    drop(writer);
    diag.shutdown();
    assert_eq!(read_events(&dir).len(), 1);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn identical_errors_with_distinct_trace_ids_remain_queryable() {
    let dir = temp_dir("trace-no-aggregate");
    let diag = Diagnostics::init_at(dir.clone(), WriterConfig::default());
    for trace_id in ["0000000000000001", "0000000000000002"] {
        let mut failure = event(DiagLevel::Error, "trace", "same", "相同错误");
        failure.trace_id = Some(trace_id.to_string());
        assert!(diag.record(failure));
    }
    assert!(diag.flush_blocking().flushed);
    for trace_id in ["0000000000000001", "0000000000000002"] {
        let page = query::query(
            &dir,
            &DiagnosticQuery {
                trace_id: Some(trace_id.to_string()),
                ..DiagnosticQuery::default()
            },
            diag.counters(),
        );
        assert_eq!(
            page.items.len(),
            1,
            "每条 trace 都必须能找回原始错误: {trace_id}"
        );
        assert_eq!(page.items[0].event, "failed");
        assert_eq!(page.items[0].trace_id.as_deref(), Some(trace_id));
    }
    diag.shutdown();
    std::fs::remove_dir_all(&dir).ok();
}
