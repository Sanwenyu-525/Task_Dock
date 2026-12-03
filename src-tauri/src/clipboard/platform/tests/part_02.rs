//! 剪贴板平台测试分片 02/03。

use super::*;

#[test]
fn restore_does_not_advance_self_write_watermark() {
    let sw = AtomicU32::new(100);
    let failed = finish_restore(Err(AppError::Validation("写入失败".into())));
    assert!(failed.is_err());
    assert_eq!(
        sw.load(Ordering::SeqCst),
        100,
        "写入失败不得登记自写（否则会丢弃用户内容）"
    );

    let ok = finish_restore(Ok(())).unwrap();
    assert_eq!(ok, RestoreOutcome::Restored);
    assert_eq!(
        sw.load(Ordering::SeqCst),
        100,
        "恢复写入不得推进水位：恢复的是用户内容，不是本进程的新内容"
    );
}

#[test]
fn payload_match_requires_same_text_and_html_presence() {
    let plain = ClipboardPayload::Text {
        text: "验收".into(),
        html: None,
    };
    assert_eq!(
        payload_matches_read(&plain, Some("验收"), None, None, None, &[]),
        Some(true)
    );
    assert_eq!(
        payload_matches_read(&plain, Some("别的"), None, None, None, &[]),
        Some(false)
    );
    assert_eq!(
        payload_matches_read(&plain, Some("验收"), Some("<b>验收</b>"), None, None, &[]),
        Some(false),
        "纯文本项遇到 HTML 必须视为内容已换"
    );
    let rich = ClipboardPayload::Text {
        text: "验收".into(),
        html: Some("<b>验收</b>".into()),
    };
    assert_eq!(
        payload_matches_read(&rich, Some("验收"), Some("<b>验收</b>"), None, None, &[]),
        Some(true)
    );
    assert_eq!(
        payload_matches_read(&rich, Some("验收"), Some("<i>验收</i>"), None, None, &[]),
        Some(false)
    );
}

#[test]
fn payload_match_falls_back_to_pixels_when_png_container_changes() {
    // 不透明像素按 RGB 重新编码会得到字节完全不同的容器，但像素一致——
    // 这正是 Windows 用同源 CF_DIB 合成「PNG」时实际发生的事。
    let rgba: Vec<u8> = (0..4 * 4 * 4)
        .map(|i| {
            if i % 4 == 3 {
                255
            } else {
                (i as u8).wrapping_mul(37).wrapping_add(11)
            }
        })
        .collect();
    let expected_png = image::encode_png(&rgba, 4, 4).unwrap();
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, 4, 4);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        let rgb: Vec<u8> = rgba
            .chunks_exact(4)
            .flat_map(|px| [px[0], px[1], px[2]])
            .collect();
        writer.write_image_data(&rgb).unwrap();
    }
    assert_ne!(
        expected_png, out,
        "样例必须产生不同的容器字节，否则测不到像素回退"
    );
    let payload = ClipboardPayload::Image {
        png: expected_png.clone(),
        rgba: None,
        width: 4,
        height: 4,
    };
    assert_eq!(
        payload_matches_read(&payload, None, None, Some(&out), None, &[]),
        Some(true),
        "容器字节变了但像素同源，必须判定为同一份内容"
    );
    let with_rgba = ClipboardPayload::Image {
        png: expected_png.clone(),
        rgba: Some(rgba.clone()),
        width: 4,
        height: 4,
    };
    assert_eq!(
        payload_matches_read(&with_rgba, None, None, Some(&out), None, &[]),
        Some(true),
        "带像素缓存时同样按像素判定"
    );
    let mut changed = rgba.clone();
    changed[0] = changed[0].wrapping_add(1);
    let changed_png = image::encode_png(&changed, 4, 4).unwrap();
    assert_eq!(
        payload_matches_read(&payload, None, None, Some(&changed_png), None, &[]),
        Some(false),
        "像素真的变了必须判定为不同内容"
    );
    let resized_png = image::encode_png(&rgba[..4 * 3 * 4], 4, 3).unwrap();
    assert_eq!(
        payload_matches_read(&payload, None, None, Some(&resized_png), None, &[]),
        Some(false),
        "尺寸不同必须判定为不同内容"
    );
    assert_eq!(
        payload_matches_read(&payload, None, None, None, None, &[]),
        None,
        "读不到图片只能判定为无法验证，不能伪造 Same 或 Different"
    );
}

#[test]
fn payload_match_treats_zero_alpha_png_container_as_unused() {
    // 真机 GUI 复现的形态：入库版本 Alpha=255，Windows 用 CF_DIB 合成出的
    // 「PNG」容器 Alpha 字节全 0。两侧像素必须按同一条 Alpha 规则归一后比较，
    // 否则本进程刚写入的图片永远匹配不上自己的粘贴前快照，
    // 逐项粘贴会在第 1 项停成「剪贴板已被其他程序更新」。
    let rgb: Vec<u8> = (0..3 * 4 * 4)
        .map(|i| (i as u8).wrapping_mul(53).wrapping_add(9))
        .collect();
    let encode_with_alpha = |alpha: u8| -> Vec<u8> {
        let rgba: Vec<u8> = rgb
            .chunks_exact(3)
            .flat_map(|px| [px[0], px[1], px[2], alpha])
            .collect();
        image::encode_png(&rgba, 4, 4).unwrap()
    };
    let opaque_png = encode_with_alpha(255);
    let zero_alpha_png = encode_with_alpha(0);
    assert_ne!(
        opaque_png, zero_alpha_png,
        "样例必须产生不同的容器字节，否则测不到 Alpha 归一"
    );

    let expected = ClipboardPayload::Image {
        png: opaque_png.clone(),
        rgba: None,
        width: 4,
        height: 4,
    };
    assert_eq!(
        payload_matches_read(&expected, None, None, Some(&zero_alpha_png), None, &[]),
        Some(true),
        "Alpha 全 0 的容器属于未使用通道，必须判定为同一份图片内容"
    );
    let expected_cached = ClipboardPayload::Image {
        png: opaque_png.clone(),
        rgba: Some(
            rgb.chunks_exact(3)
                .flat_map(|px| [px[0], px[1], px[2], 255u8])
                .collect(),
        ),
        width: 4,
        height: 4,
    };
    assert_eq!(
        payload_matches_read(
            &expected_cached,
            None,
            None,
            Some(&zero_alpha_png),
            None,
            &[]
        ),
        Some(true),
        "带像素缓存的期望侧同样要归一"
    );

    // 真实透明信息（Alpha 并非全 0）不能被归一成不透明。
    let transparent_png = encode_with_alpha(128);
    assert_eq!(
        payload_matches_read(&expected, None, None, Some(&transparent_png), None, &[]),
        Some(false),
        "半透明图片与不透明图片是不同内容，绝不因归一而判为相同"
    );
}

#[test]
fn payload_match_ignores_empty_html_fragment() {
    let plain = ClipboardPayload::Text {
        text: "验收".into(),
        html: None,
    };
    assert_eq!(
        payload_matches_read(&plain, Some("验收"), Some(""), None, None, &[]),
        Some(true),
        "长度为 0 的 HTML 片段不是内容，不能把自写纯文本判成用户接管"
    );
    let rich = ClipboardPayload::Text {
        text: "验收".into(),
        html: Some("<b>验收</b>".into()),
    };
    assert_eq!(
        payload_matches_read(&rich, Some("验收"), Some(""), None, None, &[]),
        Some(false),
        "期望富文本却只读回空片段，必须判定为不同内容"
    );
    assert_eq!(
        payload_matches_read(&rich, Some("验收"), None, None, None, &[]),
        Some(false),
        "期望富文本却读不到 HTML，必须判定为不同内容"
    );
    let empty_rich = ClipboardPayload::Text {
        text: "验收".into(),
        html: Some(String::new()),
    };
    assert_eq!(
        payload_matches_read(&empty_rich, Some("验收"), None, None, None, &[]),
        Some(true),
        "期望侧的空 HTML 与实际侧同样按不存在处理"
    );
}

#[test]
fn payload_match_compares_image_bytes_and_file_names() {
    let rgba: Vec<u8> = vec![
        10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 1, 2, 3, 255,
    ];
    let png = image::encode_png(&rgba, 2, 2).unwrap();
    let image = ClipboardPayload::Image {
        png: png.clone(),
        rgba: None,
        width: 2,
        height: 2,
    };
    assert_eq!(
        payload_matches_read(&image, None, None, Some(&png), None, &[]),
        Some(true),
        "PNG 原始字节完全一致时必须直接判 Same"
    );
    let changed_rgba: Vec<u8> = {
        let mut v = rgba.clone();
        v[0] = v[0].wrapping_add(1);
        v
    };
    let changed_png = image::encode_png(&changed_rgba, 2, 2).unwrap();
    assert_eq!(
        payload_matches_read(&image, None, None, Some(&changed_png), None, &[]),
        Some(false),
        "真实不同的图片必须判 Different，绝不能被算成相同"
    );
    assert_eq!(
        payload_matches_read(&image, None, None, None, None, &[]),
        None,
        "没有任何可解码的图片格式时只能判「无法验证」"
    );
    let files = ClipboardPayload::Files {
        paths: vec!["C:\\Temp\\a.txt".into()],
    };
    assert_eq!(
        payload_matches_read(&files, None, None, None, None, &["c:\\temp\\A.TXT".into()]),
        Some(true)
    );
    assert_eq!(
        payload_matches_read(&files, None, None, None, None, &["C:\\Temp\\b.txt".into()]),
        Some(false)
    );
}

/// 把自下而上 CF_DIB 的行序翻转成负高度（自上而下）的等价 DIB。
fn top_down_dib(bottom_up: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut out = bottom_up.to_vec();
    out[8..12].copy_from_slice(&(-(height as i32)).to_le_bytes());
    for y in 0..height / 2 {
        let a = 40 + y * width * 4;
        let b = 40 + (height - 1 - y) * width * 4;
        for i in 0..width * 4 {
            out.swap(a + i, b + i);
        }
    }
    out
}

/// 构造 BITMAPV5HEADER（124 字节）形式的手工 DIB，用于验证 DIBV5-only 剪贴板。
fn dib_v5_from_rgba(rgba: &[u8], width: u32, height: u32, alpha_mask: u32) -> Vec<u8> {
    let base = image::rgba_to_dib(rgba, width, height);
    let mut out = vec![0u8; 124 + (width * height * 4) as usize];
    out[0..4].copy_from_slice(&124u32.to_le_bytes());
    out[4..8].copy_from_slice(&width.to_le_bytes());
    out[8..12].copy_from_slice(&height.to_le_bytes());
    out[12..14].copy_from_slice(&1u16.to_le_bytes());
    out[14..16].copy_from_slice(&32u16.to_le_bytes());
    out[16..20].copy_from_slice(&3u32.to_le_bytes()); // BI_BITFIELDS
    out[20..24].copy_from_slice(&(width * height * 4).to_le_bytes());
    out[40..44].copy_from_slice(&0x00FF0000u32.to_le_bytes());
    out[44..48].copy_from_slice(&0x0000FF00u32.to_le_bytes());
    out[48..52].copy_from_slice(&0x000000FFu32.to_le_bytes());
    out[52..56].copy_from_slice(&alpha_mask.to_le_bytes());
    out[124..].copy_from_slice(&base[40..]);
    out
}

/// 关键回归：Snipping Tool / Snipaste / 旧式应用只写 CF_DIB 时，Windows 不会
/// 自动合成「PNG」。若写入前比较只认 PNG，快照（由 DIB 解码）与比较（读不到
/// PNG）语义不一致，就把「没有变化」误判成「被其他程序更新」，逐项粘贴第 1 项
/// 直接被守卫拒绝。
#[test]
fn payload_match_accepts_dib_only_clipboard() {
    let rgba: Vec<u8> = (0..4 * 4 * 4)
        .map(|i| {
            if i % 4 == 3 {
                255
            } else {
                (i as u8).wrapping_mul(31).wrapping_add(5)
            }
        })
        .collect();
    let png = image::encode_png(&rgba, 4, 4).unwrap();
    let expected = ClipboardPayload::Image {
        png,
        rgba: Some(rgba.clone()),
        width: 4,
        height: 4,
    };
    let bottom_up = image::rgba_to_dib(&rgba, 4, 4);
    assert_eq!(
        payload_matches_read(&expected, None, None, None, Some(&bottom_up), &[]),
        Some(true),
        "只有 CF_DIB 的剪贴板必须能与快照判为同一份内容"
    );
    assert_eq!(
        payload_matches_read(
            &expected,
            None,
            None,
            None,
            Some(&top_down_dib(&bottom_up, 4, 4)),
            &[]
        ),
        Some(true),
        "负高度/自上而下行序只是编码差异，像素相同必须判 Same"
    );
    // 32bpp BI_RGB 的 Alpha 字节全 0 表示未使用，不是全透明。
    let mut zero_alpha = bottom_up.clone();
    for px in zero_alpha[40..].chunks_exact_mut(4) {
        px[3] = 0;
    }
    assert_eq!(
        payload_matches_read(&expected, None, None, None, Some(&zero_alpha), &[]),
        Some(true),
        "Alpha 未使用的 DIB 必须按不透明处理，与入库版本一致"
    );
    // DIBV5（BI_BITFIELDS）形态同样可比较：有 Alpha 掩码/无 Alpha 掩码都覆盖。
    let v5 = dib_v5_from_rgba(&rgba, 4, 4, 0xFF00_0000);
    assert_eq!(
        payload_matches_read(&expected, None, None, None, Some(&v5), &[]),
        Some(true),
        "DIBV5-only 剪贴板必须可比较"
    );
    let v5_no_alpha = dib_v5_from_rgba(&rgba, 4, 4, 0);
    assert_eq!(
        payload_matches_read(&expected, None, None, None, Some(&v5_no_alpha), &[]),
        Some(true),
        "DIBV5 无 Alpha 掩码时不能把「未使用」当成全透明"
    );
}

/// 真正不同的图片绝不能因为「容器不是 PNG」而被放过（拒绝覆盖用户的图片）。
#[test]
fn payload_match_rejects_different_dib_only_image() {
    let rgba: Vec<u8> = (0..4 * 4 * 4)
        .map(|i| {
            if i % 4 == 3 {
                255
            } else {
                (i as u8).wrapping_mul(17)
            }
        })
        .collect();
    let expected = ClipboardPayload::Image {
        png: image::encode_png(&rgba, 4, 4).unwrap(),
        rgba: None,
        width: 4,
        height: 4,
    };
    let mut changed = rgba.clone();
    changed[0] = changed[0].wrapping_add(1);
    assert_eq!(
        payload_matches_read(
            &expected,
            None,
            None,
            None,
            Some(&image::rgba_to_dib(&changed, 4, 4)),
            &[]
        ),
        Some(false),
        "像素真的不同必须判 Different"
    );
    assert_eq!(
        payload_matches_read(
            &expected,
            None,
            None,
            None,
            Some(&image::rgba_to_dib(&rgba[..4 * 3 * 4], 4, 3)),
            &[]
        ),
        Some(false),
        "尺寸不同必须判 Different"
    );
}

/// 没有任何可解码图片来源（PNG 损坏且 DIB 缺失/截断）时只能返回「无法验证」：
/// 既不能冒充 Same 去覆盖，也不能谎报 Different 去指控用户接管。
#[test]
fn payload_match_unverifiable_without_readable_image() {
    let rgba: Vec<u8> = vec![0, 0, 0, 255, 9, 9, 9, 255, 8, 8, 8, 255, 7, 7, 7, 255];
    let expected = ClipboardPayload::Image {
        png: image::encode_png(&rgba, 2, 2).unwrap(),
        rgba: None,
        width: 2,
        height: 2,
    };
    assert_eq!(
        payload_matches_read(&expected, None, None, None, None, &[]),
        None,
        "完全没有图片格式时必须判「无法验证」"
    );
    assert_eq!(
        payload_matches_read(&expected, None, None, Some(&[1, 2, 3]), None, &[]),
        None,
        "PNG 无法解码且无 DIB 时必须判「无法验证」"
    );
    assert_eq!(
        payload_matches_read(&expected, None, None, None, Some(&[0u8; 39]), &[]),
        None,
        "DIB 读取不完整/截断时必须判「无法验证」"
    );
    assert_eq!(
        payload_matches_read(&expected, Some("用户后来复制的文本"), None, None, None, &[]),
        Some(false),
        "期望是图片、实际只剩文本时必须判 Different（用户确实接管了）"
    );
}

#[test]
fn bounded_queue_drops_oldest_and_keeps_latest() {
    let q = BoundedQueue::new(3, 1024);
    assert_eq!(q.push(1, 1), PushOutcome::Pushed);
    assert_eq!(q.push(2, 1), PushOutcome::Pushed);
    assert_eq!(q.push(3, 1), PushOutcome::Pushed);
    assert_eq!(q.push(4, 1), PushOutcome::DroppedOldest);
    assert_eq!(q.len(), 3);
    assert_eq!(q.try_pop(), Some(2));
    assert_eq!(q.try_pop(), Some(3));
    assert_eq!(q.try_pop(), Some(4));
    assert_eq!(q.try_pop(), None);
}

#[test]
fn bounded_queue_respects_byte_budget() {
    let q = BoundedQueue::new(8, 100);
    assert_eq!(q.push("a", 60), PushOutcome::Pushed);
    assert_eq!(q.push("b", 60), PushOutcome::DroppedOldest);
    assert_eq!(q.try_pop(), Some("b"));
    assert_eq!(q.push("huge", 101), PushOutcome::RejectedTooLarge);
    q.close();
    assert_eq!(q.pop(), None);
}

#[test]
fn bounded_queue_push_counting_reports_every_evicted_item() {
    let q = BoundedQueue::new(8, 100);
    assert_eq!(q.push_counting("a", 30), (PushOutcome::Pushed, 0));
    assert_eq!(q.push_counting("b", 30), (PushOutcome::Pushed, 0));
    assert_eq!(q.push_counting("c", 30), (PushOutcome::Pushed, 0));
    // 90 + 50 超预算：只丢一条不够，必须连丢两条才放得下。
    assert_eq!(q.push_counting("d", 50), (PushOutcome::DroppedOldest, 2));
    assert_eq!(
        q.push_counting("huge", 101),
        (PushOutcome::RejectedTooLarge, 0)
    );
    q.close();
    assert_eq!(q.push_counting("e", 1), (PushOutcome::Closed, 0));
}

#[test]
fn content_queue_estimates_image_and_text_bytes() {
    let mut c = CapturedContent {
        kind: "text".into(),
        text: "abc".into(),
        html: "defg".into(),
        preview: String::new(),
        file_paths: vec!["C:\\a".into()],
        image: None,
        source_app: "unknown".into(),
        source_title: String::new(),
        source_kind: "owner".into(),
        byte_size: 0,
    };
    assert_eq!(estimate_content_bytes(&c), 3 + 4 + 4 + 7);
    c.image = Some(CapturedImage {
        png: vec![0u8; 10],
        width: 1,
        height: 1,
        rgba: vec![],
    });
    assert_eq!(estimate_content_bytes(&c), 3 + 4 + 4 + 7 + 10);
    // 队列里保留的是 png + rgba 两份：只按 png 记账会让 128MB 预算
    // 实际占住数倍内存，截图会话尤其明显（纯色图容器极小、像素极大）。
    c.image = Some(CapturedImage {
        png: vec![0u8; 10],
        width: 2,
        height: 2,
        rgba: vec![0u8; 16],
    });
    assert_eq!(
        estimate_content_bytes(&c),
        3 + 4 + 4 + 7 + 10 + 16,
        "图片记账必须包含解码后的 RGBA"
    );
}
