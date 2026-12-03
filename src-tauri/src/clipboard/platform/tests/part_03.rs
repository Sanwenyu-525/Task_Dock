//! 剪贴板平台测试分片 03/03。

use super::*;

#[test]
fn oversized_capture_drops_rgba_to_stay_inside_queue_budget() {
    // 记账修正后，一张超大截图的 RGBA 可能比整条队列预算还大。
    // 这时必须释放像素（工作线程按 png 重新解码）而不是丢弃用户的截图，
    // 否则名义 128MB 的预算在实际驻留几倍内存和漏记内容之间二选一。
    let mut big = queue_content(4 * 1024 * 1024, CONTENT_QUEUE_MAX_BYTES + 1);
    let weight = queue_weight_for(&mut big);
    assert!(
        weight <= CONTENT_QUEUE_MAX_BYTES,
        "超预算条目必须收敛到预算内：{weight}"
    );
    let img = big.image.as_ref().unwrap();
    assert!(img.rgba.is_empty(), "只允许释放解码像素");
    assert_eq!(img.png.len(), 4 * 1024 * 1024, "原图字节必须完整保留");
    let q = BoundedQueue::new(CONTENT_QUEUE_CAPACITY, CONTENT_QUEUE_MAX_BYTES);
    assert_eq!(
        q.push(big, weight),
        PushOutcome::Pushed,
        "超大截图仍需入库，不得因预算被拒"
    );

    let mut normal = queue_content(2 * 1024 * 1024, 8 * 1024 * 1024);
    assert_eq!(
        queue_weight_for(&mut normal),
        10 * 1024 * 1024 + "snippingtool.exe".len()
    );
    assert_eq!(
        normal.image.as_ref().unwrap().rgba.len(),
        8 * 1024 * 1024,
        "预算内的常规截图不得被动过"
    );
}

#[test]
fn event_burst_is_bounded_and_keeps_latest_sequence() {
    let q = BoundedQueue::new(EVENT_QUEUE_CAPACITY, usize::MAX);
    let mut dropped = 0;
    for seq in 1..=100u32 {
        if q.push(seq, 1) == PushOutcome::DroppedOldest {
            dropped += 1;
        }
        assert!(q.len() <= EVENT_QUEUE_CAPACITY);
    }
    assert_eq!(dropped, 100 - EVENT_QUEUE_CAPACITY);
    let mut latest = q.try_pop().expect("队列应有事件");
    while let Some(next) = q.try_pop() {
        latest = next;
    }
    assert_eq!(latest, 100, "积压时只保留最新序列，不能伪造中间历史");
}

#[test]
fn mixed_content_backlog_respects_count_and_byte_budgets() {
    let q = BoundedQueue::new(CONTENT_QUEUE_CAPACITY, 8 * 1024 * 1024);
    let mut dropped = 0;
    for i in 0..100 {
        let weight = if i % 5 == 0 {
            2 * 1024 * 1024
        } else {
            64 * 1024
        };
        if q.push(i, weight) == PushOutcome::DroppedOldest {
            dropped += 1;
        }
        assert!(q.len() <= CONTENT_QUEUE_CAPACITY);
    }
    assert!(dropped > 0, "超出容量必须丢弃最旧内容");
    let mut latest = None;
    while let Some(item) = q.try_pop() {
        latest = Some(item);
    }
    assert_eq!(latest, Some(99));
}

#[test]
fn monitor_queue_stress_keeps_backlog_bounded() {
    let q = BoundedQueue::new(EVENT_QUEUE_CAPACITY, usize::MAX);
    let mut push_us = Vec::with_capacity(1000);
    let mut dropped = 0u64;
    let mut peak = 0usize;
    // 消费者故意落后：模拟截图/编码导致工作线程繁忙时的 1000 次快速复制事件
    for seq in 1..=1000u32 {
        let t = Instant::now();
        if q.push(seq, 1) == PushOutcome::DroppedOldest {
            dropped += 1;
        }
        push_us.push(t.elapsed().as_nanos() as f64 / 1000.0);
        peak = peak.max(q.len());
    }
    assert_eq!(peak, EVENT_QUEUE_CAPACITY);
    assert_eq!(dropped, 1000 - EVENT_QUEUE_CAPACITY as u64);
    let mut latest = q.try_pop().unwrap();
    while let Some(next) = q.try_pop() {
        latest = next;
    }
    assert_eq!(
        latest, 1000,
        "只保留最新序列，符合 Windows 剪贴板不可回放语义"
    );

    push_us.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let p50 = push_us[push_us.len() / 2];
    let p95 = push_us[(push_us.len() as f64 * 0.95) as usize];
    println!(
            "monitor_queue_stress events=1000 peak={peak} dropped={dropped} push_p50_us={p50:.3} push_p95_us={p95:.3}"
        );

    let cq = BoundedQueue::new(CONTENT_QUEUE_CAPACITY, 128 * 1024 * 1024);
    let mut content_dropped = 0u64;
    for i in 0..100 {
        let weight = if i % 5 == 0 {
            2 * 1024 * 1024
        } else {
            64 * 1024
        };
        if cq.push(i, weight) == PushOutcome::DroppedOldest {
            content_dropped += 1;
        }
    }
    assert_eq!(content_dropped, 100 - CONTENT_QUEUE_CAPACITY as u64);
    println!(
        "monitor_content_stress items=100 peak={} dropped={content_dropped}",
        cq.len()
    );
}

fn captured(kind: &str, text: &str, source: &str) -> CapturedContent {
    CapturedContent {
        kind: kind.into(),
        text: text.into(),
        html: String::new(),
        preview: text.chars().take(20).collect(),
        file_paths: Vec::new(),
        image: None,
        source_app: source.into(),
        source_title: String::new(),
        source_kind: "owner".into(),
        byte_size: 0,
    }
}

#[test]
fn capture_filter_honors_pause_and_kind_toggles() {
    let paused = Settings {
        clipboard_paused: true,
        ..Default::default()
    };
    assert_eq!(
        filter_capture(&mut captured("text", "hello", "notepad.exe"), &paused),
        CaptureDecision::Skip("监听已暂停")
    );

    let no_images = Settings {
        clipboard_capture_images: false,
        ..Default::default()
    };
    assert_eq!(
        filter_capture(&mut captured("image", "", "mspaint.exe"), &no_images),
        CaptureDecision::Skip("未开启图片采集")
    );

    let no_files = Settings {
        clipboard_capture_files: false,
        ..Default::default()
    };
    assert_eq!(
        filter_capture(&mut captured("files", "", "explorer.exe"), &no_files),
        CaptureDecision::Skip("未开启文件采集")
    );

    let no_html = Settings {
        clipboard_capture_html: false,
        ..Default::default()
    };
    let mut html_with_text = captured("html", "纯文本兜底", "chrome.exe");
    html_with_text.html = "<b>纯文本兜底</b>".into();
    assert_eq!(
        filter_capture(&mut html_with_text, &no_html),
        CaptureDecision::Accept
    );
    assert_eq!(html_with_text.kind, "text");
    assert!(html_with_text.html.is_empty());

    let mut html_only = captured("html", "", "chrome.exe");
    html_only.html = "<b>只有富文本</b>".into();
    assert_eq!(
        filter_capture(&mut html_only, &no_html),
        CaptureDecision::Skip("未开启富文本采集且无纯文本")
    );
}

#[test]
fn capture_filter_excludes_configured_apps() {
    let settings = Settings {
        clipboard_exclude_apps: "keepass.exe, 1password.exe".into(),
        ..Default::default()
    };
    let mut content = captured("text", "secret", "C:\\Tools\\KeePass.exe");
    assert_eq!(
        filter_capture(&mut content, &settings),
        CaptureDecision::Skip("来源应用在排除名单")
    );
}

/// 回归：Snipaste 等截图工具复制后立即关闭覆盖层，采集线程读取时前台
/// 已切回 Task Dock，前台推断出的 source_app 会等于本进程 exe 名。
/// 自身写入由自写序列号水位识别，过滤层不得再按前台推断丢弃外部内容。
#[test]
fn capture_filter_accepts_external_content_even_if_source_infers_own_app() {
    let own = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        .unwrap_or_else(|| "task-dock.exe".into());
    let settings = Settings::default();
    let mut image = captured("image", "", &own);
    assert_eq!(
        filter_capture(&mut image, &settings),
        CaptureDecision::Accept,
        "前台推断为本进程不能作为丢弃外部内容的依据"
    );
    let mut text = captured("text", "截图说明文字", "task-dock.exe");
    assert_eq!(
        filter_capture(&mut text, &settings),
        CaptureDecision::Accept,
    );
}

#[test]
fn capture_filter_uses_conservative_sensitive_policy_for_unknown_source() {
    let settings = Settings::default();
    let mut unknown = captured("text", "password = hunter2xx", "unknown");
    assert_eq!(
        filter_capture(&mut unknown, &settings),
        CaptureDecision::Skip("来源未知且命中保守敏感模式")
    );

    let mut known = captured("text", "password = hunter2xx", "notepad.exe");
    assert_eq!(
        filter_capture(&mut known, &settings),
        CaptureDecision::Accept,
        "保守凭据策略只用于来源未知，避免误伤已知应用的正常文本"
    );

    let mut key = captured("text", "AKIAABCDEFGHIJKLMNOP", "notepad.exe");
    assert_eq!(
        filter_capture(&mut key, &settings),
        CaptureDecision::Skip("命中高置信敏感特征"),
        "高置信密钥格式无论来源都应过滤"
    );
}

#[test]
fn process_catching_panic_converts_panic_to_failed() {
    let outcome = process_catching_panic(|| panic!("模拟工作线程异常"));
    assert_eq!(outcome, ProcessOutcome::Failed);
}

/// `EmptyClipboard` 之后写入失败时，只有可完整比较的形态才谈得上「放回原内容」。
///
/// 判错方向的代价不对称：拿残缺内容猜写会伪造用户剪贴板，留空只是丢一次内容。
/// 所以这里既断言「可恢复的要能恢复」，也断言「不可恢复的必须判 None」。
#[cfg(windows)]
#[test]
fn only_comparable_forms_can_be_put_back_after_failed_write() {
    use super::imp::payload_from_read;
    use ClipboardPayload as P;

    let text = payload_from_read(ClipboardRead::Content {
        sequence: 0,
        content: Box::new(captured("text", "原文", "notepad.exe")),
    });
    assert!(
        matches!(text, Some(P::Text { ref text, html: None }) if text == "原文"),
        "纯文本必须可回写"
    );

    let mut rich = captured("html", "", "chrome.exe");
    rich.html = "<b>hi</b>".into();
    assert!(
        matches!(
            payload_from_read(ClipboardRead::Content {
                sequence: 0,
                content: Box::new(rich)
            }),
            Some(P::Text { html: Some(_), .. })
        ),
        "只有 HTML 时也必须能按原样回写"
    );

    let mut image = captured("image", "", "snipping.exe");
    image.image = Some(CapturedImage {
        png: vec![1, 2, 3],
        width: 4,
        height: 2,
        rgba: vec![0u8; 4 * 2 * 4],
    });
    assert!(
        matches!(
            payload_from_read(ClipboardRead::Content {
                sequence: 0,
                content: Box::new(image)
            }),
            Some(P::Image {
                width: 4,
                height: 2,
                ..
            })
        ),
        "图片必须带回 PNG 与 RGBA，重贴才不丢像素"
    );

    // 以下形态无法重建为等价内容：必须判为不可恢复，绝不猜写。
    let mut kind_says_image = captured("image", "", "snipping.exe");
    kind_says_image.image = None;
    assert_eq!(
        payload_from_read(ClipboardRead::Content {
            sequence: 0,
            content: Box::new(kind_says_image)
        }),
        None,
        "声称是图片却没解出像素时不能假装可恢复"
    );

    let mut no_paths = captured("files", "", "explorer.exe");
    no_paths.file_paths.clear();
    assert_eq!(
        payload_from_read(ClipboardRead::Content {
            sequence: 0,
            content: Box::new(no_paths)
        }),
        None,
        "文件列表为空时没有任何可回写的信息"
    );

    let mut empty_text = captured("text", "", "unknown");
    empty_text.text.clear();
    assert_eq!(
        payload_from_read(ClipboardRead::Content {
            sequence: 0,
            content: Box::new(empty_text)
        }),
        None,
        "空文本不是用户的原内容"
    );

    assert_eq!(payload_from_read(ClipboardRead::Empty("剪贴板为空")), None);
    assert_eq!(payload_from_read(ClipboardRead::Skip("格式不支持")), None);
}

/// 复现 P2-1（2026-11-03 评审）：恢复写入不得吞掉恢复出来的用户内容。
///
/// 时序：用户复制 X（seq 1000，事件可能还在队列）→ 逐项粘贴写入 P
/// （seq 1001，自写水位 1001）→ 粘贴结束恢复 X（seq 1002）。采集线程会把
/// 积压事件合并成最新一条（seq 1002）；若恢复也把水位推到 1002，这条事件
/// 会被判成 SelfWrite 跳过，X 就再没有入库机会。
///
/// 期望：恢复不推进水位（仍为 1001）、恢复事件 1002 必须放行；当前实现会失败。
#[test]
fn restore_must_not_swallow_restored_content_event() {
    let self_write = AtomicU32::new(0);
    note_self_write_watermark(&self_write, 1001);
    assert!(finish_restore(Ok(())).is_ok(), "恢复收尾不应失败");

    let watermark = self_write.load(Ordering::SeqCst);
    assert_eq!(
        watermark, 1001,
        "恢复写入不得推进自写水位（推进后恢复事件会被当成自写）"
    );
    assert_eq!(
        classify_event(1002, 999, watermark),
        EventDisposition::Read,
        "恢复后的内容事件被判成自写：用户这次复制的唯一补偿事件被丢弃"
    );
}

/// 复现 P2-2（2026-11-03 评审）：清空后，清空前的内容不得凭新代数复活。
///
/// 代数只在消息派发时盖章：清空前入队的事件会拿到清空后的新代数，
/// 只靠代数门拦不住。序列号不晚于清空水位才是「清空前内容」的证据。
#[test]
fn clear_watermark_drops_events_from_before_the_clear() {
    let clear_sequence = 500u32;
    assert!(
        clear_supersedes(clear_sequence, clear_sequence),
        "清空前的最后一份内容必须丢弃"
    );
    assert!(clear_supersedes(499, clear_sequence));
    assert!(
        !clear_supersedes(501, clear_sequence),
        "清空后的新复制必须放行"
    );
    assert!(!clear_supersedes(500, 0), "从未清空历史时不得丢弃任何事件");
}

/// P2-7（2026-11-03 评审）：写入失败兜底只搬运原始格式字节，
/// 不再为了「可能用不到」的恢复现场解码 PNG（4K 图 RGBA 约 33MB）。
#[cfg(windows)]
#[test]
fn fallback_restore_passes_original_format_bytes() {
    use super::imp::{format_id, FallbackFormats};
    use windows_sys::Win32::System::Ole::{CF_DIB, CF_HDROP, CF_UNICODETEXT};

    let raw = FallbackFormats {
        text: Some("hello".into()),
        html: Some("<b>hi</b>".into()),
        png: Some(vec![0x89, b'P', b'N', b'G']),
        dib: Some(vec![1, 2, 3, 4]),
        files: Vec::new(),
    };
    let mut seen: Vec<(u32, Vec<u8>)> = Vec::new();
    assert!(raw.restore_with(|fmt, bytes| {
        seen.push((fmt, bytes.to_vec()));
        true
    }));
    assert!(seen
        .iter()
        .any(|(fmt, bytes)| *fmt == CF_UNICODETEXT as u32 && !bytes.is_empty()));
    assert!(seen.iter().any(|(fmt, _)| *fmt == format_id("PNG")));
    assert!(seen
        .iter()
        .any(|(fmt, bytes)| *fmt == CF_DIB as u32 && bytes.as_slice() == [1u8, 2, 3, 4]));
    assert!(
        !seen.iter().any(|(fmt, _)| *fmt == CF_HDROP as u32),
        "没有文件时不得写 CF_HDROP"
    );

    let blank = FallbackFormats {
        text: Some(String::new()),
        html: None,
        png: None,
        dib: None,
        files: Vec::new(),
    };
    assert!(blank.is_empty(), "空文本不算可恢复内容");
    assert!(!blank.restore_with(|_, _| true));
}

/// 修复回归（2026-11-03，采集丢失定位）：清空指令「记水位 → 推进代数」两步
/// 之间盖章派发的清空后新复制带旧代数，不能因旧代数丢弃——否则用户
/// 「清空历史后立即复制」会偶发丢失（症状：复制了却没出现）。
#[test]
fn post_clear_copy_stamped_with_old_epoch_survives_the_gate() {
    // 清空已发生：水位 100、当前代数 1；事件在两步窗口内盖章（代数 0），
    // 但复制发生在清空之后（序列号 105 > 100）：必须放行。
    assert!(
        !cleared_stale_gate(0, 1, 105, 100),
        "清空后的新复制不得被旧代数误杀"
    );
    // 内容层同样放行（读取发生在清空后，序列号是权威证据）。
    assert!(!cleared_stale_gate(0, 1, 101, 100));
    // 清空前的旧事件照旧丢弃：序列号不晚于水位。
    assert!(cleared_stale_gate(0, 1, 100, 100));
    assert!(cleared_stale_gate(0, 1, 99, 100));
    // 代数相同（正常路径）不因序列号丢弃。
    assert!(!cleared_stale_gate(1, 1, 99, 100));
    // 从未清空（水位 0）且代数变旧：保守维持旧语义丢弃。
    assert!(cleared_stale_gate(0, 1, 105, 0));
    // 未清空且代数相同：不丢。
    assert!(!cleared_stale_gate(0, 0, 105, 0));
}

/// 清空水位与代数的回绕安全：序列号回绕后复制的内容按回绕差仍晚于水位。
#[test]
fn clear_gate_is_wraparound_safe() {
    // 水位接近 u32::MAX，复制发生在回绕后（序列号很小但严格更晚）。
    let clear_sequence = u32::MAX - 2;
    assert!(!cleared_stale_gate(0, 1, 3, clear_sequence));
    // 回绕前的事件仍被丢弃。
    assert!(cleared_stale_gate(0, 1, clear_sequence, clear_sequence));
    assert!(cleared_stale_gate(0, 1, clear_sequence - 1, clear_sequence));
}

/// 队列淘汰必须保最新：容量淘汰丢最旧，字节预算淘汰也丢最旧，
/// 且多连丢时淘汰计数按实际条数累加。
#[test]
fn bounded_queue_evicts_oldest_and_keeps_newest() {
    let q: BoundedQueue<u32> = BoundedQueue::new(3, usize::MAX);
    for v in 1..=5u32 {
        let (outcome, dropped) = q.push_counting(v, 1);
        if v <= 3 {
            assert_eq!(outcome, PushOutcome::Pushed);
            assert_eq!(dropped, 0);
        } else {
            assert_eq!(outcome, PushOutcome::DroppedOldest);
            assert_eq!(dropped, 1, "容量淘汰一次只丢一条");
        }
    }
    let mut kept = Vec::new();
    while let Some(v) = q.try_pop() {
        kept.push(v);
    }
    assert_eq!(kept, vec![3, 4, 5], "必须保最新，丢最旧");

    // 字节预算：预算 10，权重 4 的条目 → 每次腾到装得下为止，计数按实际条数。
    let q: BoundedQueue<u32> = BoundedQueue::new(usize::MAX, 10);
    let (outcome, dropped) = q.push_counting(1, 4);
    assert_eq!((outcome, dropped), (PushOutcome::Pushed, 0));
    let (outcome, dropped) = q.push_counting(2, 4);
    assert_eq!((outcome, dropped), (PushOutcome::Pushed, 0));
    // 8+4 > 10 → 丢掉 1（4 字节，剩 4），3 入队。
    let (outcome, dropped) = q.push_counting(3, 4);
    assert_eq!(outcome, PushOutcome::DroppedOldest);
    assert_eq!(dropped, 1);
    // 8+4 > 10 → 再丢 1（剩 4），4 入队。
    let (outcome, dropped) = q.push_counting(4, 4);
    assert_eq!(outcome, PushOutcome::DroppedOldest);
    assert_eq!(dropped, 1);
    let mut kept = Vec::new();
    while let Some(v) = q.try_pop() {
        kept.push(v);
    }
    assert_eq!(kept, vec![3, 4], "字节预算下仍保最新，丢最旧");
    // 预算极紧时一次 push 连丢多条：计数必须按实际条数累加（不能低报）。
    let q: BoundedQueue<u32> = BoundedQueue::new(usize::MAX, 10);
    let _ = q.push_counting(1, 4);
    let _ = q.push_counting(2, 4);
    // 8+8 > 10 → 连丢 2 条后才装得下。
    let (outcome, dropped) = q.push_counting(3, 8);
    assert_eq!(outcome, PushOutcome::DroppedOldest);
    assert_eq!(dropped, 2, "一次 push 连丢多条时淘汰计数按实际条数累加");
}

/// 单条超过队列字节预算：拒绝入队而不是无限膨胀，也不得误伤队列内已有条目。
#[test]
fn bounded_queue_rejects_items_larger_than_budget() {
    let q: BoundedQueue<u32> = BoundedQueue::new(8, 10);
    let (outcome, dropped) = q.push_counting(1, 11);
    assert_eq!((outcome, dropped), (PushOutcome::RejectedTooLarge, 0));
    assert_eq!(q.len(), 0);
    // 预算内条目仍可正常入队。
    let (outcome, dropped) = q.push_counting(2, 10);
    assert_eq!((outcome, dropped), (PushOutcome::Pushed, 0));
}

/// 读取占用的有界重排常量：总等待必须收敛（每次重排内部还有约 120ms 重试）。
#[test]
fn read_busy_retry_bound_is_small() {
    assert!(
        MAX_READ_BUSY_RETRIES <= 5,
        "占用重试必须有界，不得用无限重试换成功率"
    );
}
