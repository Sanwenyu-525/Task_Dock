//! 剪贴板平台测试分片 01/03。

use super::*;

#[test]
fn file_drop_effect_parser_only_treats_pure_move_as_cut() {
    assert!(!parse_file_drop_effect(None));
    assert!(!parse_file_drop_effect(Some(&[1, 0, 0, 0])));
    assert!(parse_file_drop_effect(Some(&[2, 0, 0, 0])));
    assert!(!parse_file_drop_effect(Some(&[3, 0, 0, 0])));
    assert!(!parse_file_drop_effect(Some(&[2, 0])));
}

#[cfg(windows)]
#[test]
fn cut_file_write_requires_preferred_drop_effect_marker() {
    use super::imp::write::write_formats_with_effect;
    let payload = ClipboardPayload::Files {
        paths: vec![r"C:\Windows\explorer.exe".into()],
    };
    let mut seen: Vec<(u32, Vec<u8>)> = Vec::new();
    let report = write_formats_with_effect(&payload, true, |fmt, data| {
        seen.push((fmt, data.to_vec()));
        true
    })
    .expect("剪切标记写入成功");
    assert!(report.degraded.is_empty());
    assert_eq!(seen.len(), 3, "剪切文件应写 CF_HDROP + 文本 + Preferred DropEffect");
    assert_eq!(seen[2].1, [2, 0, 0, 0]);

    let mut calls = 0usize;
    let failed = write_formats_with_effect(&payload, true, |_, _| {
        calls += 1;
        calls != 3
    });
    assert!(failed.is_err(), "剪切标记是必需格式，失败必须整体失败");

    let mut copy_calls = 0usize;
    let copy = write_formats_with_effect(&payload, false, |_, _| {
        copy_calls += 1;
        true
    });
    assert!(copy.is_ok(), "复制不写剪切标记");
    assert_eq!(copy_calls, 2);
}

#[test]
fn capture_metrics_count_failure_as_call_plus_failure() {
    // §26.3：一次调用无论成败记一次耗时；失败额外记一次失败。
    // capture 失败路径曾只记失败不记耗时，导致失败率分母偏小。
    fn capture_stats() -> (u64, u64) {
        let summary = crate::diagnostics::metrics::summary();
        summary
            .entries
            .iter()
            .find(|e| e.module == "clipboard" && e.action == "capture")
            .map(|e| (e.count, e.failures))
            .unwrap_or((0, 0))
    }

    let (count_before, failures_before) = capture_stats();
    record_capture_metrics(&Ok::<(), AppError>(()), Instant::now());
    let (count_ok, failures_ok) = capture_stats();
    assert_eq!(count_ok, count_before + 1, "成功调用必须记一次耗时");
    assert_eq!(failures_ok, failures_before, "成功调用不得记失败");

    let failure: AppResult<()> = Err(AppError::Validation("合成失败".into()));
    record_capture_metrics(&failure, Instant::now());
    let (count_failed, failures_failed) = capture_stats();
    assert_eq!(
        count_failed,
        count_ok + 1,
        "失败调用也必须计入调用次数（耗时一次）"
    );
    assert_eq!(failures_failed, failures_ok + 1, "失败调用额外记一次失败");
    assert!(
        failures_failed <= count_failed,
        "失败数不得超过调用次数：{failures_failed} > {count_failed}"
    );
}

/// 部分格式写入的契约（§九-2）：
/// - 必需格式写失败 → 整体失败，调用方负责回滚；
/// - 辅助格式写失败 → 降级成功，实际形态里剔除该字段，
///   后续比对以实际形态为准，不会把自己少写的格式误判成用户接管。
#[cfg(windows)]
#[test]
fn partial_format_write_reports_status_and_narrows_payload() {
    use super::imp::write_formats_with;

    // 第 n 次写入失败（n 从 1 计）
    fn failing_at(fail_at: usize) -> impl FnMut(u32, &[u8]) -> bool {
        let mut seen = 0usize;
        move |_fmt: u32, _data: &[u8]| {
            seen += 1;
            seen != fail_at
        }
    }

    // 纯文本 + HTML：CF_UNICODETEXT 是必需格式，HTML 是辅助格式。
    let rich = ClipboardPayload::Text {
        text: "正文".into(),
        html: Some("<b>正文</b>".into()),
    };
    let ok = write_formats_with(&rich, failing_at(0)).expect("全部格式写成功");
    assert!(ok.degraded.is_empty(), "全部成功不应有降级格式");
    assert!(matches!(
        &ok.effective,
        ClipboardPayload::Text { html: Some(_), .. }
    ));

    let html_failed = write_formats_with(&rich, failing_at(2)).expect("辅助格式失败应降级成功");
    assert_eq!(html_failed.degraded, vec!["HTML".to_string()]);
    assert!(
        matches!(
            &html_failed.effective,
            ClipboardPayload::Text { html: None, .. }
        ),
        "HTML 没写成时实际形态里不能还带着 HTML，否则比对必然失败"
    );

    // 必需格式失败：必须整体失败，不能报成功。
    let text_failed = write_formats_with(&rich, failing_at(1));
    assert!(
        text_failed.is_err(),
        "必需格式失败必须整体失败，实际 {:?}",
        text_failed.map(|r| r.degraded)
    );

    // 图片：PNG 是必需格式，DIB 是辅助格式。
    let rgba = vec![255u8; 2 * 2 * 4];
    let image = ClipboardPayload::Image {
        png: vec![0x89, b'P', b'N', b'G', 1, 2, 3],
        rgba: Some(rgba.clone()),
        width: 2,
        height: 2,
    };
    let dib_failed = write_formats_with(&image, failing_at(2)).expect("DIB 失败应降级成功");
    assert_eq!(dib_failed.degraded, vec!["DIB".to_string()]);
    assert!(
        matches!(&dib_failed.effective, ClipboardPayload::Image { .. }),
        "PNG 写成功时实际形态仍是图片"
    );

    let png_failed = write_formats_with(&image, failing_at(1));
    assert!(
        png_failed.is_err(),
        "PNG 写失败必须整体失败（剪贴板里没有这份图片）"
    );
}

/// 降级后的实际形态必须与「剪贴板上真实存在的内容」判定为一致，
/// 否则逐项粘贴会在自己少写一个格式时误判成用户接管并中止。
#[cfg(windows)]
#[test]
fn degraded_payload_matches_what_is_actually_on_the_clipboard() {
    let expected = ClipboardPayload::Text {
        text: "正文".into(),
        html: None,
    };
    assert_eq!(
        payload_matches_read(&expected, Some("正文"), None, None, None, &[]),
        Some(true),
        "只写了纯文本时，按纯文本形态比对必须一致"
    );
    // 期望里有 HTML、实际没有 → 不一致（这正是降级要规避的误判来源）。
    let with_html = ClipboardPayload::Text {
        text: "正文".into(),
        html: Some("<b>正文</b>".into()),
    };
    assert_eq!(
        payload_matches_read(&with_html, Some("正文"), None, None, None, &[]),
        Some(false),
        "实际没有 HTML 时，带 HTML 的期望形态不该判为一致"
    );
}

/// P2 快照完整性：写入型真机测试只允许在「显式写回 + 系统合成」的格式集合上启动。
///
/// RTF、Office 私有格式、第三方自定义格式与元文件都无法由 `ClipboardPayload`
/// 无损重建；把它们当成可恢复会在恢复时静默丢掉原始格式，因此必须判为不可恢复。
#[cfg(windows)]
#[test]
fn snapshot_integrity_allows_only_losslessly_recoverable_formats() {
    use super::imp::{describe_format, format_id, is_recoverable_format};
    use windows_sys::Win32::System::Ole::{
        CF_BITMAP, CF_DIB, CF_DIBV5, CF_HDROP, CF_LOCALE, CF_METAFILEPICT, CF_OEMTEXT, CF_PALETTE,
        CF_TEXT, CF_UNICODETEXT,
    };

    for fmt in [
        CF_TEXT as u32,
        CF_BITMAP as u32,
        CF_OEMTEXT as u32,
        CF_DIB as u32,
        CF_PALETTE as u32,
        CF_UNICODETEXT as u32,
        CF_HDROP as u32,
        CF_LOCALE as u32,
        // EnumClipboardFormats 会把系统合成格式一并枚举：只有 CF_DIB 的剪贴板
        // 也会看到 CF_DIBV5，因此它必须按可恢复处理，否则所有图片剪贴板都会被误拒。
        CF_DIBV5 as u32,
    ] {
        assert!(
            is_recoverable_format(fmt),
            "{} 是显式写回或系统合成格式，必须判为可恢复",
            describe_format(fmt)
        );
    }

    for name in ["HTML Format", "PNG"] {
        let fmt = format_id(name);
        assert_ne!(fmt, 0, "{name} 必须可注册");
        assert!(
            is_recoverable_format(fmt),
            "{name} 由本工具显式写回，必须判为可恢复"
        );
    }

    // 元文件无法由 ClipboardPayload 重建；RTF 等私有格式更不可能。
    assert!(!is_recoverable_format(CF_METAFILEPICT as u32));
    assert_eq!(describe_format(CF_METAFILEPICT as u32), "CF_METAFILEPICT");
    let rtf = format_id("Rich Text Format");
    assert_ne!(rtf, 0);
    assert!(
        !is_recoverable_format(rtf),
        "RTF 无法通过 ClipboardPayload 无损重建"
    );
    assert!(
        describe_format(rtf).contains("Rich Text Format"),
        "拒绝信息必须让用户看懂是哪种格式"
    );
    let private = format_id("Vendor.Private.Payload");
    assert!(!is_recoverable_format(private));
}

/// P1-1/P1-2：整份快照能否由读取到的单个载荷重建。
///
/// 白名单只证明「每个格式单独受支持」；文本 + PNG 这类复合剪贴板在恢复时
/// 只能保留一种表示，必须拒绝。HTML-only 能从读取侧得到载荷，但写入层要求
/// 非空纯文本，也必须拒绝——否则会先清空剪贴板、再写回失败，丢掉用户内容。
#[cfg(windows)]
#[test]
fn snapshot_reconstruction_requires_rebuilding_every_independent_format() {
    use super::imp::{format_id, payload_writable, snapshot_reconstruction, write_formats_with};
    use windows_sys::Win32::System::Ole::{
        CF_BITMAP, CF_DIB, CF_DIBV5, CF_HDROP, CF_LOCALE, CF_OEMTEXT, CF_PALETTE, CF_TEXT,
        CF_UNICODETEXT,
    };

    fn formats(ids: &[u32]) -> Vec<(u32, String)> {
        ids.iter()
            .map(|id| (*id, imp::describe_format(*id)))
            .collect()
    }

    let text_formats = [
        CF_UNICODETEXT as u32,
        CF_TEXT as u32,
        CF_OEMTEXT as u32,
        CF_LOCALE as u32,
    ];
    // 2x2 图片：只用于验证写入层约束，避免 DIB 往返产生大块内存。
    let image = ClipboardPayload::Image {
        png: vec![1, 2, 3, 4],
        rgba: Some(vec![0u8; 2 * 2 * 4]),
        width: 2,
        height: 2,
    };
    let image_formats = [
        format_id("PNG"),
        CF_DIB as u32,
        CF_DIBV5 as u32,
        CF_BITMAP as u32,
        CF_PALETTE as u32,
    ];
    let html_format = format_id("HTML Format");
    assert_ne!(html_format, 0, "HTML Format 必须可注册");
    let body = ClipboardPayload::Text {
        text: "正文".into(),
        html: None,
    };

    // 纯文本 / 纯 PNG / PNG+DIB —— 单族格式必须放行，且载荷确实能写回。
    for (ids, payload, label) in [
        (&text_formats[..], &body, "纯文本"),
        (&image_formats[..], &image, "PNG+DIB 同源图片"),
    ] {
        assert!(
            snapshot_reconstruction(&formats(ids), payload).is_ok(),
            "{label} 必须允许启动"
        );
        assert!(payload_writable(payload), "{label} 载荷必须满足写入条件");
        assert!(
            write_formats_with(payload, |_, _| true).is_ok(),
            "{label} 放行载荷必须符合真实写入约束"
        );
    }

    // 文本 + HTML：同一 Text 载荷可同时重建两个格式，放行。
    let rich = ClipboardPayload::Text {
        text: "正文".into(),
        html: Some("<b>正文</b>".into()),
    };
    let mut text_html = text_formats.to_vec();
    text_html.push(html_format);
    assert!(
        snapshot_reconstruction(&formats(&text_html), &rich).is_ok(),
        "纯文本+HTML 在能正确重建时必须放行"
    );
    assert!(write_formats_with(&rich, |_, _| true).is_ok());

    // HTML-only：读取成功但写入层拒绝，探测必须提前拒绝。
    let html_only = ClipboardPayload::Text {
        text: String::new(),
        html: Some("<b>x</b>".into()),
    };
    let reason = snapshot_reconstruction(&formats(&[html_format]), &html_only)
        .expect_err("HTML-only 不可安全恢复");
    assert!(
        reason.contains("HTML") && reason.contains("纯文本"),
        "拒绝原因必须说明 HTML-only 的写入约束：{reason}"
    );
    assert!(
        write_formats_with(&html_only, |_, _| true).is_err(),
        "写入层必须同样拒绝 HTML-only，证明探测与写入判据一致"
    );

    // PNG + 独立文本：classify 只会保留图片，文本会丢失。
    let mut png_text = image_formats.to_vec();
    png_text.push(CF_UNICODETEXT as u32);
    png_text.push(CF_TEXT as u32);
    let reason =
        snapshot_reconstruction(&formats(&png_text), &image).expect_err("图片+独立文本必须拒绝");
    assert!(reason.contains("文本"), "拒绝原因必须点名文本：{reason}");

    // 图片 + 独立 HTML：classify 只会保留图片，HTML 会丢失。
    let mut png_html = image_formats.to_vec();
    png_html.push(html_format);
    let reason =
        snapshot_reconstruction(&formats(&png_html), &image).expect_err("图片+独立 HTML 必须拒绝");
    assert!(reason.contains("HTML"), "拒绝原因必须点名 HTML：{reason}");

    // 文件 + 文本：无法证明文本只是路径清单，保守拒绝。
    let existing = std::env::current_exe()
        .expect("测试进程路径")
        .to_string_lossy()
        .to_string();
    let files = ClipboardPayload::Files {
        paths: vec![existing.clone()],
    };
    let mut files_text = vec![CF_HDROP as u32, CF_UNICODETEXT as u32];
    let reason =
        snapshot_reconstruction(&formats(&files_text), &files).expect_err("文件+独立文本必须拒绝");
    assert!(reason.contains("文件"), "拒绝原因必须点名文件：{reason}");
    files_text.clear();
    files_text.push(CF_HDROP as u32);
    assert!(
        snapshot_reconstruction(&formats(&files_text), &files).is_ok(),
        "纯文件路径必须允许启动"
    );

    // 路径失效：读得到却写不回，必须拒绝。
    let gone = ClipboardPayload::Files {
        paths: vec!["C:\\task-dock-nonexistent\\nope.txt".into()],
    };
    let reason =
        snapshot_reconstruction(&formats(&[CF_HDROP as u32]), &gone).expect_err("失效路径必须拒绝");
    assert!(
        reason.contains("失效"),
        "拒绝原因必须说明路径失效：{reason}"
    );
    assert!(
        write_formats_with(&gone, |_, _| true).is_err(),
        "写入层同样不接受失效路径"
    );

    // 空格式集合 / 空载荷：无法确认，保守拒绝。
    assert!(snapshot_reconstruction(&[], &body).is_err());
    let empty = ClipboardPayload::Text {
        text: String::new(),
        html: None,
    };
    assert!(snapshot_reconstruction(&formats(&text_formats), &empty).is_err());

    // 未注册/私有格式混入：无论载荷多正常都必须拒绝。
    let rtf = format_id("Rich Text Format");
    assert_ne!(rtf, 0);
    let mut with_rtf = text_formats.to_vec();
    with_rtf.push(rtf);
    let reason = snapshot_reconstruction(&formats(&with_rtf), &body).expect_err("RTF 会永久丢失");
    assert!(
        reason.contains("Rich Text Format"),
        "拒绝原因必须点名 RTF：{reason}"
    );
    let office = format_id("Microsoft Office Word 2003 XML");
    let mut with_office = text_formats.to_vec();
    with_office.push(office);
    let reason =
        snapshot_reconstruction(&formats(&with_office), &body).expect_err("Office 私有格式会丢失");
    assert!(
        reason.contains("Office"),
        "拒绝原因必须点名 Office 格式：{reason}"
    );
}

#[test]
fn hdrop_parser_reads_wide_paths() {
    let paths = ["C:\\temp\\a.txt", "D:\\图片\\b.png"];
    let mut bytes = vec![0u8; 20];
    bytes[0..4].copy_from_slice(&20u32.to_le_bytes());
    bytes[16..20].copy_from_slice(&1u32.to_le_bytes());
    for p in paths {
        for u in p.encode_utf16() {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        bytes.extend_from_slice(&0u16.to_le_bytes());
    }
    bytes.extend_from_slice(&0u16.to_le_bytes());
    #[cfg(windows)]
    {
        let parsed = imp::parse_hdrop(&bytes);
        assert_eq!(parsed, paths);
    }
}

#[test]
fn exclusion_list_matches_basename() {
    assert!(excluded("keepass.exe, 1password.exe", "keepass.exe"));
    assert!(excluded("KeePass.exe\r\nBitwarden.exe", "bitwarden.exe"));
    assert!(!excluded("keepass.exe", "chrome.exe"));
    assert!(!excluded("", "chrome.exe"));
}

#[test]
fn write_guard_uses_content_for_own_writes() {
    let own = ClipboardPayload::Text {
        text: "自己的内容".into(),
        html: None,
    };
    // 内容一致时序列号因合成格式增长不影响写入
    assert!(guard_allows(&WriteGuard::Content(&own), 99, true));
    assert!(!guard_allows(&WriteGuard::Content(&own), 10, false));
}

#[test]
fn write_guard_uses_sequence_only_for_uncomparable_baseline() {
    assert!(guard_allows(&WriteGuard::Sequence(5), 5, false));
    assert!(!guard_allows(&WriteGuard::Sequence(5), 6, false));
}

#[test]
fn unconditional_write_has_no_guard_constraint() {
    assert!(guard_allows(&WriteGuard::Unconditional, 7, false));
}

#[test]
fn self_write_gate_skips_only_covered_events() {
    // 本进程写入的最终序列（含 CloseClipboard 后递增）及更早的重复通知
    assert!(is_own_write_sequence(42, 42));
    assert!(is_own_write_sequence(41, 42), "延迟/重复通知不得再入库");
    assert!(is_own_write_sequence(0, 42));
    // 用户随后复制的新内容严格更晚，必须放行
    assert!(!is_own_write_sequence(43, 42));
    // 回绕感知：u32::MAX 在 42 之前（回绕后 0 才是最新），属于过去事件
    assert!(is_own_write_sequence(u32::MAX, 42));
    // 启动时未登记任何自写：所有事件都应被读取
    assert!(!is_own_write_sequence(1, 0));
}

/// 事件处置必须区分「读」「已覆盖」「自写」三条路径。
///
/// 覆盖判定用的是**读取时刻**的序列号水位：事件序列号取自消息处理时刻，
/// 可能晚于真正读到的内容，于是同一份剪贴板状态会被第二个事件再读一次。
/// 这条测试锁住「一份状态只记一次」的去重语义。
#[test]
fn event_disposition_separates_read_superseded_and_self_write() {
    // 启动时 self_write 水位就是当时的剪贴板序列号（通常是几十以上）
    let sw = 50u32;

    // 用户复制，水位停在 100：更晚的事件要读
    assert_eq!(
        classify_event(101, 100, sw),
        EventDisposition::Read,
        "晚于水位且不是自写，必须读取"
    );

    // 同一份状态的通知再来一次：序列号不晚于水位，不得重复入库
    assert_eq!(
        classify_event(100, 100, sw),
        EventDisposition::Superseded,
        "不晚于水位的事件不得重复读取"
    );
    assert_eq!(
        classify_event(99, 100, sw),
        EventDisposition::Superseded,
        "早于水位的事件属于过去，不得读取"
    );

    // 关键回归：上一条事件读到的内容对应 105（水位推进到读取时刻），
    // 随后到达的 102 号通知属于同一份状态，必须判为覆盖而不是再次入库。
    assert_eq!(
        classify_event(102, 105, sw),
        EventDisposition::Superseded,
        "读取水位之后的旧通知不得把同一份内容记两遍"
    );

    // 自写事件即便晚于水位也必须先判为自写，便于单独归因
    assert_eq!(
        classify_event(110, 105, 110),
        EventDisposition::SelfWrite,
        "本进程写入的事件必须归因为自写"
    );
    assert_eq!(
        classify_event(105, 105, 110),
        EventDisposition::SelfWrite,
        "自写的重复/延迟通知同样归因为自写"
    );

    // 回绕：水位 u32::MAX 之后，序列号 0 是最新内容
    let sw_wrap = u32::MAX - 5;
    assert_eq!(
        classify_event(0, u32::MAX, sw_wrap),
        EventDisposition::Read,
        "回绕后的新内容必须放行"
    );
    assert_eq!(
        classify_event(u32::MAX, u32::MAX, sw_wrap),
        EventDisposition::Superseded,
        "回绕前的状态不得重复入库"
    );
}

/// 清空历史与在途采集的竞态：入队盖章、出队核对，两次之间发生清空也必须拦下。
#[test]
fn stale_capture_epoch_blocks_work_queued_before_clear() {
    let epoch = Arc::new(AtomicU64::new(7));

    // 未清空时，正常的新复制必须一路放行：代数门不得误杀常规采集
    let queued = epoch.load(Ordering::SeqCst);
    assert_eq!(classify_event(120, 119, 50), EventDisposition::Read);
    assert!(!epoch_is_stale(queued, epoch.load(Ordering::SeqCst)));

    // 命令侧清空历史的顺序是：持 capture_gate → 代数 +1 → 删库
    epoch.fetch_add(1, Ordering::SeqCst);

    // worker 此刻才取出「清空前」排队的事件与内容：必须拦下，
    // 否则旧内容会在删库之后重新出现在历史里。
    assert!(
        epoch_is_stale(queued, epoch.load(Ordering::SeqCst)),
        "清空前排队的事件不得在清空后入库"
    );

    // 清空之后用户新复制的内容盖的是新一代，采集不能被连带封死
    let after_clear = epoch.load(Ordering::SeqCst);
    assert!(!epoch_is_stale(after_clear, epoch.load(Ordering::SeqCst)));
}

#[test]
fn sequence_wrap_does_not_pin_self_write_watermark() {
    assert!(sequence_after(0, u32::MAX), "回绕后 0 晚于 MAX");
    assert!(!sequence_after(u32::MAX, 0), "MAX 早于回绕后的 0");

    let sw = AtomicU32::new(u32::MAX - 2);
    note_self_write_watermark(&sw, 3);
    assert_eq!(sw.load(Ordering::SeqCst), 3, "回绕时必须更新水位");
    assert!(!is_own_write_sequence(4, 3), "回绕后的用户复制必须放行");
    assert!(is_own_write_sequence(3, 3));
    assert!(is_own_write_sequence(u32::MAX - 2, 3), "回绕前事件属于过去");

    note_self_write_watermark(&sw, u32::MAX - 10);
    assert_eq!(sw.load(Ordering::SeqCst), 3, "回绕前的旧通知不得把水位拉回");

    // 恢复写入不推进水位：内容相同，重复记录交给 store 去重。
    let before = sw.load(Ordering::SeqCst);
    finish_restore(Ok(())).unwrap();
    assert_eq!(
        sw.load(Ordering::SeqCst),
        before,
        "恢复写入不得推进自写水位"
    );
}
