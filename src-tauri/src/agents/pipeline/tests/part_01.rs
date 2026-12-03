//! Agent 接入流水线单元测试分片 01/02。

use super::*;

#[tokio::test]
async fn repeated_running_events_are_coalesced_per_run() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    for _ in 0..50 {
        p.submit(
            vec![ev("s1", "r1", "running")],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    }
    p.flush().await.unwrap();
    let got = sink.events.lock().unwrap().len();
    assert!(got <= 2, "50 条重复 running 应合并为少量事件，实际 {}", got);
    assert!(p.stats().events_merged > 0);
    p.shutdown().await;
}

#[tokio::test]
async fn critical_events_are_never_coalesced() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    for _ in 0..10 {
        let r = p
            .submit(
                vec![ev("s1", "r1", "waiting")],
                Transport::Http,
                "test",
                false,
            )
            .await
            .unwrap();
        assert_eq!(r.accepted, 1);
    }
    p.flush().await.unwrap();
    let got = sink.events.lock().unwrap().len();
    assert_eq!(got, 10, "waiting 关键状态不得合并");
    p.shutdown().await;
}

#[tokio::test]
async fn same_run_events_never_merge_across_sessions() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    p.submit(
        vec![ev("s1", "r1", "running")],
        Transport::Http,
        "test",
        false,
    )
    .await
    .unwrap();
    p.submit(
        vec![ev("s2", "r1", "running")],
        Transport::Http,
        "test",
        false,
    )
    .await
    .unwrap();
    p.flush().await.unwrap();
    assert_eq!(sink.events.lock().unwrap().len(), 2);
    p.shutdown().await;
}

#[tokio::test]
async fn full_queue_rejects_critical_and_samples_noncritical() {
    let sink = FakeSink::new();
    let mut cfg = config();
    cfg.queue_capacity = 1;
    cfg.merge_buffer_capacity = 1;
    cfg.enqueue_timeout = Duration::from_millis(30);
    let p = IngestPipeline::new(sink.clone(), cfg);
    // 不启动消费者：占满队列
    p.submit(
        vec![ev("s1", "r1", "waiting")],
        Transport::Http,
        "test",
        false,
    )
    .await
    .unwrap();
    let err = p
        .submit(
            vec![ev("s2", "r1", "failed")],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap_err();
    assert!(
        matches!(err, AppError::Overloaded(_)),
        "关键事件应返回可重试错误"
    );
    // 非关键：第一次进入合并缓冲，第二个不同键被显式采样
    let r1 = p
        .submit(
            vec![ev("s3", "r1", "running")],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    assert!(r1.merged);
    let r2 = p
        .submit(
            vec![ev("s4", "r1", "running")],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    assert!(r2.sampled, "合并缓冲满时必须显式报告采样");
    assert!(p.stats().events_sampled >= 1);
    assert!(p.stats().overload_rejects >= 1);
}

#[tokio::test]
async fn batch_failure_falls_back_per_job() {
    let sink = FakeSink::new();
    sink.fail_next_multi.store(true, Ordering::SeqCst);
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    // 并发提交 → 两个作业进入同一批；批量事务失败后应按作业回退成功
    let (a, b) = tokio::join!(
        p.submit(
            vec![ev("s1", "r1", "waiting")],
            Transport::Http,
            "test",
            true
        ),
        p.submit(
            vec![ev("s2", "r2", "failed")],
            Transport::Http,
            "test",
            true
        )
    );
    assert!(a.is_ok(), "{:?}", a.err());
    assert!(b.is_ok(), "{:?}", b.err());
    assert!(p.stats().fallback_jobs >= 2);
    p.shutdown().await;
}

#[tokio::test]
async fn process_sorts_main_queue_and_merge_buffer_by_ingest_seq() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    let newer = job_of(vec![(seq_ev("s1", "rA", "running", 500), Transport::Http)]);
    let buffered = vec![
        (seq_ev("s1", "rC", "waiting", 300), Transport::File),
        (seq_ev("s1", "rB", "running", 100), Transport::Http),
    ];
    assert!(p.process(vec![newer], buffered).await);
    assert_eq!(
        recorded_seqs(&sink),
        vec![100, 300, 500],
        "主队列与合并缓冲必须按受理序号统一排序，而非先清缓冲"
    );
}

#[tokio::test]
async fn critical_state_is_a_coalescing_barrier() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    let jobs = vec![
        job_of(vec![(seq_ev("s1", "r1", "running", 100), Transport::Http)]),
        job_of(vec![(seq_ev("s1", "r1", "waiting", 200), Transport::Http)]),
        job_of(vec![(seq_ev("s1", "r1", "running", 300), Transport::Http)]),
    ];
    assert!(p.process(jobs, Vec::new()).await);
    let states: Vec<String> = sink
        .events
        .lock()
        .unwrap()
        .iter()
        .map(|e| e.state.clone())
        .collect();
    assert_eq!(states, vec!["running", "waiting", "running"]);
    assert_eq!(
        p.stats().events_merged,
        0,
        "关键状态前后不得跨屏障合并进度事件"
    );
}

#[tokio::test]
async fn thousand_running_burst_keeps_waiting_and_respects_barrier() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    let mut jobs = Vec::new();
    for i in 1..=500u64 {
        jobs.push(job_of(vec![(
            seq_ev("s1", "r1", "running", i),
            Transport::Http,
        )]));
    }
    jobs.push(job_of(vec![(
        seq_ev("s1", "r1", "waiting", 501),
        Transport::Http,
    )]));
    for i in 502..=1001u64 {
        jobs.push(job_of(vec![(
            seq_ev("s1", "r1", "running", i),
            Transport::Http,
        )]));
    }
    assert!(p.process(jobs, Vec::new()).await);
    let got = sink.events.lock().unwrap().clone();
    assert_eq!(got.len(), 3, "两侧进度各收敛为 1 条，waiting 必须保留");
    assert_eq!(got[0].state, "running");
    assert_eq!(got[0].ingest_seq, Some(500));
    assert_eq!(got[1].state, "waiting");
    assert_eq!(got[1].ingest_seq, Some(501));
    assert_eq!(got[2].state, "running");
    assert_eq!(got[2].ingest_seq, Some(1001));
}

#[tokio::test]
async fn newest_waiting_wins_after_progress_burst() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    let mut jobs = Vec::new();
    for i in 1..=1000u64 {
        jobs.push(job_of(vec![(
            seq_ev("s1", "r1", "running", i),
            Transport::Http,
        )]));
    }
    jobs.push(job_of(vec![(
        seq_ev("s1", "r1", "waiting", 2000),
        Transport::Http,
    )]));
    assert!(p.process(jobs, Vec::new()).await);
    let got = sink.events.lock().unwrap().clone();
    assert_eq!(got.len(), 2);
    assert_eq!(
        got.last().unwrap().state,
        "waiting",
        "受理序号最新的关键状态必须最后落库"
    );
}

#[tokio::test]
async fn drain_merged_handles_all_batches_in_seq_order() {
    let sink = FakeSink::new();
    let mut cfg = config();
    cfg.batch_size = 2;
    let p = IngestPipeline::new(sink.clone(), cfg);
    {
        let mut map = p.shared.merge.lock().unwrap();
        for i in 1..=7u64 {
            let run = format!("r{}", i);
            let e = seq_ev("s1", &run, "running", i);
            map.insert(coalesce_key(&e, Transport::Http), (e, Transport::Http));
        }
    }
    let batches = p.drain_merged(usize::MAX).await;
    assert_eq!(batches, 4, "7 条缓冲按每批 2 条应分 4 批全部排空");
    assert_eq!(recorded_seqs(&sink), (1..=7).collect::<Vec<_>>());
    assert_eq!(p.shared.merge_len(), 0);
}

#[tokio::test]
async fn shutdown_drains_every_merge_batch() {
    let sink = FakeSink::new();
    let mut cfg = config();
    cfg.batch_size = 100;
    let p = IngestPipeline::new(sink.clone(), cfg);
    {
        let mut map = p.shared.merge.lock().unwrap();
        for i in 1..=450u64 {
            let run = format!("r{}", i);
            let e = seq_ev("s1", &run, "running", i);
            map.insert(coalesce_key(&e, Transport::Http), (e, Transport::Http));
        }
    }
    p.start_tokio();
    let report = p.shutdown().await;
    assert_eq!(p.shared.merge_len(), 0, "退出时必须排空全部合并批次");
    assert_eq!(
        sink.events.lock().unwrap().len(),
        450,
        "450 条缓冲（超过 3 个 batch）必须全部写入"
    );
    assert!(!p.stats().running);
    assert_eq!(report.lifecycle, "stopped");
    assert_eq!(report.merge_events_at_start, 450);
    assert_eq!(report.unfinished_events, 0);
}

#[tokio::test]
async fn full_queue_alternating_critical_events_are_not_lost() {
    let sink = FakeSink::new();
    let mut cfg = config();
    cfg.queue_capacity = 1;
    cfg.merge_buffer_capacity = 8;
    cfg.coalesce_window = Duration::from_millis(20);
    cfg.enqueue_timeout = Duration::from_secs(2);
    cfg.ack_timeout = Duration::from_secs(5);
    let p = IngestPipeline::new(sink.clone(), cfg);
    p.start_tokio();
    for i in 0..10 {
        p.submit(
            vec![seq_ev("s1", "r1", "running", 100 + i as u64)],
            Transport::Http,
            "test",
            false,
        )
        .await
        .expect("非关键进度可入队或显式合并");
        let receipt = p
            .submit(
                vec![seq_ev("s1", "r1", "waiting", 200 + i as u64)],
                Transport::Http,
                "test",
                true,
            )
            .await
            .unwrap_or_else(|e| panic!("第 {} 次关键事件不得丢失: {:?}", i, e));
        assert_eq!(receipt.accepted, 1);
    }
    p.flush().await.unwrap();
    let waiting = sink
        .events
        .lock()
        .unwrap()
        .iter()
        .filter(|e| e.state == "waiting")
        .count();
    assert_eq!(waiting, 10, "队列满交替场景下关键事件必须全部落库");
    p.shutdown().await;
}

#[tokio::test]
async fn http_and_file_progress_keep_global_order() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    let job = job_of(vec![(seq_ev("s1", "r2", "running", 200), Transport::Http)]);
    let buffered = vec![
        (seq_ev("s1", "r1", "running", 100), Transport::File),
        (seq_ev("s1", "r3", "running", 300), Transport::Http),
    ];
    assert!(p.process(vec![job], buffered).await);
    let got = sink.events.lock().unwrap().clone();
    let seqs: Vec<u64> = got.iter().map(|e| e.ingest_seq.unwrap()).collect();
    assert_eq!(seqs, vec![100, 200, 300]);
    let runs: Vec<Option<String>> = got.iter().map(|e| e.run_id.clone()).collect();
    assert_eq!(
        runs,
        vec![
            Some("r1".to_string()),
            Some("r2".to_string()),
            Some("r3".to_string())
        ],
        "跨通道进度必须按受理序号保持全局顺序"
    );
}

#[tokio::test]
async fn merge_buffer_full_samples_only_noncritical_and_keeps_critical() {
    let sink = FakeSink::new();
    let mut cfg = config();
    cfg.queue_capacity = 1;
    cfg.merge_buffer_capacity = 4;
    cfg.enqueue_timeout = Duration::from_secs(2);
    let p = IngestPipeline::new(sink.clone(), cfg);
    // 不启动消费者：队列占满后，进度事件进入合并缓冲，超出容量显式采样
    let _ = p
        .submit(
            vec![seq_ev("s1", "r0", "waiting", 1)],
            Transport::Http,
            "test",
            false,
        )
        .await;
    for i in 0..5u64 {
        let _ = p
            .submit(
                vec![seq_ev("s1", &format!("r{}", i + 1), "running", i + 2)],
                Transport::Http,
                "test",
                false,
            )
            .await;
    }
    assert!(p.stats().events_sampled >= 1, "超出合并容量必须显式采样");
    p.start_tokio();
    let receipt = p
        .submit(
            vec![seq_ev("s1", "r9", "waiting", 99)],
            Transport::Http,
            "test",
            true,
        )
        .await
        .expect("关键事件不得因采样被丢弃");
    assert_eq!(receipt.accepted, 1);
    p.flush().await.unwrap();
    let waiting = sink
        .events
        .lock()
        .unwrap()
        .iter()
        .filter(|e| e.state == "waiting")
        .count();
    assert_eq!(waiting, 2, "关键事件必须全部保留");
    p.shutdown().await;
}

// ── P0-02 退出排空生命周期 ────────────────────────────────

#[tokio::test]
async fn shutdown_reports_stopped_and_drains_queued_jobs() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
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
    assert_eq!(report.lifecycle, "stopped");
    assert!(!report.timed_out);
    assert_eq!(report.unfinished_events, 0);
    assert!(report.drained_events >= 10);
    assert_eq!(sink.events.lock().unwrap().len(), 10);
    assert_eq!(p.stats().lifecycle, "stopped");
}

#[tokio::test]
async fn double_shutdown_is_safe_and_idempotent() {
    let sink = FakeSink::new();
    let p = IngestPipeline::new(sink.clone(), config());
    p.start_tokio();
    for i in 0..5u64 {
        p.submit(
            vec![seq_ev("s1", &format!("r{}", i), "waiting", i + 1)],
            Transport::Http,
            "test",
            false,
        )
        .await
        .unwrap();
    }
    let first = p.shutdown().await;
    assert_eq!(first.lifecycle, "stopped");
    assert!(!first.already_stopped);
    let second = p.shutdown().await;
    assert!(second.already_stopped);
    assert_eq!(second.lifecycle, "stopped");
    assert_eq!(second.unfinished_events, 0);
    assert_eq!(sink.events.lock().unwrap().len(), 5);
}
