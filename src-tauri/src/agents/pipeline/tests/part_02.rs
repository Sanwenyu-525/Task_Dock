//! Agent 接入流水线单元测试分片 02/02。

use super::*;

#[tokio::test]
async fn submit_after_shutdown_is_rejected() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    p.shutdown().await;
    let err = p
        .submit(
            vec![seq_ev("s1", "r1", "waiting", 1)],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap_err();
    assert!(matches!(err, AppError::Unavailable(_)));
}

#[tokio::test]
async fn shutdown_waits_for_inflight_critical_submission() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    let p2 = p.clone();
    let submit = tokio::spawn(async move {
        p2.submit(
            vec![seq_ev("s1", "r1", "waiting", 1)],
            Transport::Http,
            "test",
            true,
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    let report = p.shutdown().await;
    let result = submit.await.unwrap();
    assert!(result.is_ok(), "在途关键提交必须完成: {:?}", result.err());
    assert_eq!(report.lifecycle, "stopped");
    assert_eq!(report.unfinished_events, 0);
    assert_eq!(sink.events.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn shutdown_timeout_reports_unfinished_without_cancelling_write() {
    let sink = SlowSink::new(Duration::from_millis(400));
    let mut cfg = config();
    cfg.shutdown_timeout = Duration::from_millis(100);
    cfg.coalesce_window = Duration::from_millis(10);
    let p = IngestPipeline::new(sink.clone(), cfg);
    p.start_tokio();
    p.submit(
        vec![seq_ev("s1", "r1", "waiting", 1)],
        Transport::Http,
        "test",
        false,
    )
    .await
    .unwrap();
    let first = p.shutdown().await;
    assert!(first.timed_out, "慢写入应触发超时报告: {:?}", first);
    assert!(first.unfinished_events >= 1, "超时必须报告未完成数量");
    assert_eq!(first.lifecycle, "draining");

    // 超时不代表取消：写入继续完成，后续调用能看到 stopped 且未完成归零
    let mut last = first.clone();
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        last = p.shutdown().await;
        if last.lifecycle == "stopped" {
            break;
        }
    }
    assert_eq!(last.lifecycle, "stopped");
    assert_eq!(last.unfinished_events, 0);
    assert_eq!(sink.events.lock().unwrap().len(), 1, "写入不得被取消");
}

#[tokio::test]
async fn shutdown_with_no_events_finishes_quickly() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    let started = Instant::now();
    let report = p.shutdown().await;
    assert_eq!(report.lifecycle, "stopped");
    assert_eq!(report.events_processed, 0);
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "空管线退出不得耗时 {:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn shutdown_drains_queued_jobs_before_merge() {
    // 关闭时通道里仍有 12 个已受理作业：必须全部写入，而不是只处理一批。
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    for i in 0..12u64 {
        p.submit(
            vec![seq_ev("s1", &format!("r{}", i), "waiting", i + 1)],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    }
    p.start_tokio();
    let report = p.shutdown().await;
    assert_eq!(report.lifecycle, "stopped");
    assert_eq!(report.unfinished_events, 0);
    assert_eq!(sink.events.lock().unwrap().len(), 12);
}

#[tokio::test]
async fn lifecycle_moves_from_running_to_stopped() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    assert_eq!(p.stats().lifecycle, "running");
    p.start_tokio();
    assert_eq!(p.stats().lifecycle, "running");
    let report = p.shutdown().await;
    assert_eq!(report.lifecycle, "stopped");
    assert_eq!(p.stats().lifecycle, "stopped");
    assert!(!p.stats().running);
}

#[tokio::test]
async fn shutdown_drains_500_queued_events() {
    let sink = FakeSink::new();
    let mut cfg = config();
    cfg.queue_capacity = 512;
    cfg.batch_size = 100;
    let p = IngestPipeline::new(sink.clone(), cfg);
    for i in 0..500u64 {
        p.submit(
            vec![seq_ev("s1", &format!("r{}", i), "waiting", i + 1)],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    }
    p.start_tokio();
    let report = p.shutdown().await;
    assert_eq!(report.lifecycle, "stopped");
    assert_eq!(report.unfinished_events, 0);
    assert!(report.queued_events_at_start >= 500);
    assert_eq!(sink.events.lock().unwrap().len(), 500);
}

#[tokio::test]
async fn submissions_racing_shutdown_are_committed_or_cleanly_rejected() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    let mut handles = Vec::new();
    for i in 0..20u64 {
        let p2 = p.clone();
        handles.push(tokio::spawn(async move {
            p2.submit(
                vec![seq_ev("s1", &format!("r{}", i), "waiting", i + 1)],
                Transport::Http,
                "race",
                false,
            )
            .await
            .is_ok()
        }));
    }
    tokio::time::sleep(Duration::from_millis(5)).await;
    let report = p.shutdown().await;
    let mut accepted = 0usize;
    for h in handles {
        if h.await.unwrap() {
            accepted += 1;
        }
    }
    let committed = sink.events.lock().unwrap().len();
    assert_eq!(
        committed, accepted,
        "被接受的提交必须全部落库，被拒绝的不得伪造成功"
    );
    assert_eq!(report.unfinished_events, 0);
}

// ── P1-03 退出超时事件可靠恢复 ─────────────────────────────

#[tokio::test]
async fn exit_with_spool_configured_and_healthy_sink_does_not_spool() {
    let sink = FakeSink::new();
    let dir = temp_spool_dir("healthy");
    let mut cfg = config();
    cfg.queue_capacity = 512;
    cfg.spool_dir = Some(dir.clone());
    let p = IngestPipeline::new(sink.clone(), cfg);
    p.start_tokio();
    for i in 0..500u64 {
        p.submit(
            vec![seq_ev("s1", &format!("r{}", i), "waiting", i + 1)],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    }
    let report = p.shutdown().await;
    assert_eq!(report.lifecycle, "stopped");
    assert!(!report.timed_out, "正常退出不应误报超时");
    assert_eq!(report.spooled_events, 0, "正常排空不得写暂存文件");
    assert_eq!(report.unsaved_events, 0);
    assert_eq!(report.spool_files, 0);
    assert_eq!(sink.events.lock().unwrap().len(), 500);
    assert!(crate::agents::spool::Spool::new(dir.clone())
        .pending_files()
        .is_empty());
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test]
async fn exit_timeout_spools_unwritten_events_atomically() {
    // 慢写入（模拟延迟 SQLite）+ 极短退出时限：当前事务写完即停，剩余事件必须原子暂存。
    let sink = SlowSink::new(Duration::from_millis(400));
    let dir = temp_spool_dir("timeout");
    let mut cfg = config();
    cfg.queue_capacity = 64;
    cfg.batch_size = 1;
    cfg.coalesce_window = Duration::from_millis(5);
    cfg.shutdown_timeout = Duration::from_millis(80);
    cfg.spool_timeout = Duration::from_secs(5);
    cfg.spool_dir = Some(dir.clone());
    let p = IngestPipeline::new(sink.clone(), cfg);
    p.start_tokio();
    for i in 0..20u64 {
        p.submit(
            vec![seq_ev("s1", &format!("r{}", i), "waiting", i + 1)],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    }
    let started = Instant::now();
    let report = p.shutdown().await;
    assert_eq!(report.lifecycle, "stopped");
    assert!(
        report.timed_out,
        "超过退出时限必须如实标记超时: {:?}",
        report
    );
    assert!(
        report.spooled_events > 0,
        "未写入事件必须暂存: {:?}",
        report
    );
    assert_eq!(report.unsaved_events, 0);
    assert_eq!(report.unfinished_events, 0);
    assert!(report.recovery.contains("暂存"), "{}", report.recovery);
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "退出必须受硬时限约束，实际 {:?}",
        started.elapsed()
    );

    let spool = crate::agents::spool::Spool::new(dir.clone());
    let files = spool.pending_files();
    assert_eq!(files.len(), report.spool_files);
    let mut read = Vec::new();
    for f in &files {
        read.extend(crate::agents::spool::Spool::read_file(f).unwrap());
    }
    assert_eq!(read.len(), report.spooled_events);
    assert!(
        read.iter().all(|(e, _)| e.ingest_seq.is_none()),
        "暂存重放必须重新分配受理序号"
    );
    let committed = sink.events.lock().unwrap().len();
    assert_eq!(
        committed + read.len(),
        20,
        "已写入 + 已暂存必须覆盖全部被受理事件"
    );

    let second = p.shutdown().await;
    assert!(second.already_stopped);
    assert_eq!(second.spooled_events, report.spooled_events);
    assert_eq!(second.spool_files, report.spool_files);
    assert_eq!(second.unsaved_events, 0);
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test]
async fn spool_write_failure_reports_unsaved_events_honestly() {
    // 暂存目录被普通文件占用 → 写盘必然失败：绝不把未落盘事件谎报为已保存。
    let sink = SlowSink::new(Duration::from_millis(400));
    let dir = temp_spool_dir("unsaved");
    let blocker = dir.join("blocked");
    std::fs::write(&blocker, b"x").unwrap();
    let mut cfg = config();
    cfg.queue_capacity = 64;
    cfg.batch_size = 1;
    cfg.coalesce_window = Duration::from_millis(5);
    cfg.shutdown_timeout = Duration::from_millis(80);
    cfg.spool_timeout = Duration::from_secs(2);
    cfg.spool_dir = Some(blocker.join("spool"));
    let p = IngestPipeline::new(sink.clone(), cfg);
    p.start_tokio();
    for i in 0..10u64 {
        p.submit(
            vec![seq_ev("s1", &format!("r{}", i), "waiting", i + 1)],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    }
    let report = p.shutdown().await;
    assert!(report.timed_out);
    assert_eq!(report.spooled_events, 0, "写盘失败不得计为已暂存");
    assert!(
        report.unsaved_events > 0,
        "未落盘事件必须计入 unsaved: {:?}",
        report
    );
    assert!(report.spool_error.is_some(), "必须暴露暂存失败原因");
    assert!(
        report.recovery.contains("未写入"),
        "恢复说明必须要求调用方重试: {}",
        report.recovery
    );
    assert!(p.stats().spool_failures > 0);
    assert_eq!(p.stats().events_unsaved as usize, report.unsaved_events);
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test]
async fn fallback_failure_spools_events_for_restart_replay() {
    let sink: Arc<FailingSink> = Arc::new(FailingSink);
    let dir = temp_spool_dir("fallback");
    let mut cfg = config();
    cfg.spool_dir = Some(dir.clone());
    let p = IngestPipeline::new(sink.clone(), cfg);
    p.start_tokio();
    let err = p
        .submit(
            vec![seq_ev("s1", "r1", "waiting", 1)],
            Transport::Http,
            "test",
            true,
        )
        .await
        .unwrap_err();
    assert!(
        matches!(err, AppError::Agent(_)),
        "回退失败必须向调用方返回错误: {:?}",
        err
    );
    p.flush().await.ok();
    let files = crate::agents::spool::Spool::new(dir.clone()).pending_files();
    assert_eq!(files.len(), 1, "回退失败事件必须落盘暂存");
    let read = crate::agents::spool::Spool::read_file(&files[0]).unwrap();
    assert_eq!(read.len(), 1);
    assert_eq!(read[0].0.run_id.as_deref(), Some("r1"));
    assert_eq!(p.stats().events_spooled, 1);
    assert_eq!(p.stats().events_unsaved, 0);
    let report = p.shutdown().await;
    assert_eq!(report.spool_files, 1, "退出报告必须披露待重放暂存文件");
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test]
async fn exit_drains_3000_events_spanning_queue_and_merge_buffer() {
    // 消费者未启动：1024 个作业占满主队列，其余 1976 个不同轮次键进入合并缓冲。
    let sink = FakeSink::new();
    let mut cfg = config();
    cfg.queue_capacity = 1024;
    cfg.merge_buffer_capacity = 4096;
    cfg.batch_size = 200;
    let p = IngestPipeline::new(sink.clone(), cfg);
    for i in 0..3000u64 {
        p.submit(
            vec![seq_ev("s1", &format!("r{}", i), "running", i + 1)],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    }
    assert!(p.stats().merge_buffer >= 1000, "合并缓冲应承接超量事件");
    p.start_tokio();
    let report = p.shutdown().await;
    assert_eq!(report.lifecycle, "stopped");
    assert_eq!(report.unfinished_events, 0);
    assert_eq!(report.spooled_events, 0);
    assert_eq!(sink.events.lock().unwrap().len(), 3000);
}

#[tokio::test]
async fn http_submit_in_flight_at_exit_is_committed_or_retryable() {
    // HTTP 请求与退出并发：被接受的事件必须落库，失败必须是可重试错误，不得静默丢弃。
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    let mut handles = Vec::new();
    for i in 0..50u64 {
        let p2 = p.clone();
        handles.push(tokio::spawn(async move {
            p2.submit(
                vec![seq_ev("s1", &format!("r{}", i), "waiting", i + 1)],
                Transport::Http,
                "http",
                true,
            )
            .await
        }));
    }
    tokio::time::sleep(Duration::from_millis(5)).await;
    let report = p.shutdown().await;
    let mut accepted = 0usize;
    let mut retryable = 0usize;
    for h in handles {
        match h.await.unwrap() {
            Ok(_) => accepted += 1,
            Err(e) => {
                assert!(
                    matches!(e, AppError::Unavailable(_) | AppError::Overloaded(_)),
                    "退出期间的 HTTP 失败必须可重试: {:?}",
                    e
                );
                retryable += 1;
            }
        }
    }
    let committed = sink.events.lock().unwrap().len();
    assert_eq!(committed, accepted, "已确认的 HTTP 提交必须全部落库");
    assert_eq!(report.unfinished_events, 0);
    assert_eq!(accepted + retryable, 50);
}

#[tokio::test]
async fn both_http_and_file_transports_stop_with_pipeline() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    p.shutdown().await;
    for transport in [Transport::Http, Transport::File] {
        let err = p
            .submit(
                vec![seq_ev("s1", "r1", "waiting", 1)],
                transport,
                "adapter",
                false,
            )
            .await
            .unwrap_err();
        assert!(
            matches!(err, AppError::Unavailable(_)),
            "{:?} 通道关闭后必须拒绝新事件: {:?}",
            transport,
            err
        );
    }
    assert!(sink.events.lock().unwrap().is_empty());
}
