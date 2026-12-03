//! 拖放目标、事件与格式探测。

use super::*;

// ── 事件载荷 ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PointPx {
    pub(crate) x: i32,
    pub(crate) y: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProbeEvent {
    /// `enter` | `over` | `leave`
    pub(crate) phase: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) point: Option<PointPx>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) probe: Option<DragProbe>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AcceptedEvent {
    pub(crate) operation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) point: Option<PointPx>,
    pub(crate) probe: DragProbe,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PayloadEvent {
    pub(crate) operation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) point: Option<PointPx>,
    pub(crate) payload: DragPayloadView,
    pub(crate) failures: Vec<PayloadFailure>,
    pub(crate) skipped: usize,
}

pub(crate) fn emit_to_webview<S: Serialize + Clone>(
    app: &AppHandle,
    label: &str,
    event: &str,
    payload: &S,
) {
    // AnyLabel：同名 webview 的 `listen` 订阅能收到；失败只记 warn，不影响业务。
    if let Err(e) = app.emit_to(EventTarget::labeled(label), event, payload.clone()) {
        tracing::warn!(event, "拖入事件发送失败: {e}");
    }
}

pub(crate) fn emit_probe(phase: &'static str, point: Option<PointPx>, probe: Option<DragProbe>) {
    if let Some((app, label, _, _)) = bridge() {
        emit_to_webview(
            &app,
            &label,
            EVENT_PROBE,
            &ProbeEvent {
                phase,
                point,
                probe,
            },
        );
    }
}

// ── IDropTarget 实现 ──────────────────────────────────────

#[implement(IDropTarget)]
pub(crate) struct BridgeTarget;

impl IDropTarget_Impl for BridgeTarget_Impl {
    fn DragEnter(
        &self,
        p_data_obj: Ref<'_, IDataObject>,
        _key_state: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        pdw_effect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        // 默认「不接受」：任何异常分支都让光标说真话，绝不假装能放。
        unsafe { *pdw_effect = DROPEFFECT_NONE };
        let Some(obj) = p_data_obj.as_ref() else {
            return Ok(());
        };
        let point =
            bridge().and_then(|(_, _, _, hwnd)| point_of(HWND(hwnd as *mut core::ffi::c_void), pt));

        let facts = probe_facts(obj, ProbeDepth::Preview);
        let class = classify(&facts);
        let mut view = class.to_probe_view();
        if let DragPayloadView::Unsupported { formats, .. } = &mut view {
            *formats = facts.formats.clone();
        }
        let probe = DragProbe::from_view(&view, facts.formats.clone());

        {
            let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(Session {
                probe: probe.clone(),
                last_over: None,
            });
        }
        emit_probe("enter", point, Some(probe.clone()));

        if probe.can_shelf || probe.can_directory {
            unsafe { *pdw_effect = DROPEFFECT_COPY };
        }
        Ok(())
    }

    fn DragOver(
        &self,
        _key_state: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        pdw_effect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        unsafe { *pdw_effect = DROPEFFECT_NONE };
        let (probe, throttled_ok) = {
            let mut guard = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            match guard.as_mut() {
                Some(s) => {
                    let now = Instant::now();
                    let ok = s
                        .last_over
                        .map(|t| now.duration_since(t) >= OVER_THROTTLE)
                        .unwrap_or(true);
                    if ok {
                        s.last_over = Some(now);
                    }
                    (Some(s.probe.clone()), ok)
                }
                None => (None, false),
            }
        };
        let Some(probe) = probe else {
            return Ok(());
        };
        // OLE 每次鼠标移动都回调；不节流会把 IPC 与前端命中测试打爆。
        if throttled_ok {
            let point = bridge()
                .and_then(|(_, _, _, hwnd)| point_of(HWND(hwnd as *mut core::ffi::c_void), pt));
            emit_probe("over", point, Some(probe.clone()));
        }
        if probe.can_shelf || probe.can_directory {
            unsafe { *pdw_effect = DROPEFFECT_COPY };
        }
        Ok(())
    }

    fn DragLeave(&self) -> windows::core::Result<()> {
        SESSION.lock().unwrap_or_else(|e| e.into_inner()).take();
        emit_probe("leave", None, None);
        Ok(())
    }

    fn Drop(
        &self,
        p_data_obj: Ref<'_, IDataObject>,
        _key_state: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        pdw_effect: *mut DROPEFFECT,
    ) -> windows::core::Result<()> {
        unsafe { *pdw_effect = DROPEFFECT_NONE };
        let Some(obj) = p_data_obj.as_ref() else {
            return Ok(());
        };
        let Some((app, label, state, hwnd)) = bridge() else {
            return Ok(());
        };
        let point = point_of(HWND(hwnd as *mut core::ffi::c_void), pt);
        // 会话在 Drop 内清空：一次拖放只允许一次消费，重复 Drop 不会重复入库。
        SESSION.lock().unwrap_or_else(|e| e.into_inner()).take();

        // Drop 阶段重新采样：enter 与 drop 之间来源内容可能已经变化。
        // 读取日志必须在采样之前挂上：文本/HTML/PNG 的每次 `GetData` 都要能
        // 记录「请求了什么介质、实际返回了什么介质」。
        let read_log = crate::dragdrop::observe::begin_read_log();
        let facts = probe_facts(obj, ProbeDepth::Full);
        let class = classify(&facts);
        // 结构性诊断（默认关闭）：分类后先建骨架，真正读取/解码/暂存的
        // 结果码在对应阶段补进去，最后只落一条完整记录。
        let mut observation = crate::dragdrop::observe::enabled().then(|| {
            crate::dragdrop::observe::build(
                &facts,
                &class,
                list_format_mediums(obj),
                crate::diagnostics::now_iso(),
            )
        });
        let mut base_view = class.to_probe_view();
        if let DragPayloadView::Unsupported { formats, .. } = &mut base_view {
            *formats = facts.formats.clone();
        }
        let probe = DragProbe::from_view(&base_view, facts.formats.clone());

        let op = state.begin(probe.clone(), point.as_ref().map(|p| (p.x, p.y)), base_view);
        // 先记住受理结论，`probe` 马上会随事件载荷移动出去。
        let accepted = probe.can_shelf || probe.can_directory;
        emit_to_webview(
            &app,
            &label,
            EVENT_ACCEPTED,
            &AcceptedEvent {
                operation_id: op.id.clone(),
                point: point.clone(),
                probe,
            },
        );

        let mut items: Vec<StagedItem> = Vec::new();
        let mut failures: Vec<PayloadFailure> = Vec::new();
        let mut pending: Vec<Pending> = Vec::new();
        let mut skipped = 0usize;

        match &class {
            Classification::LocalFiles { paths } => {
                // 本地文件走 MAX_LOCAL_PATHS（500），与暂存架单批上限、docs/DRAG_INPUT.md 一致。
                // 以前误用 MAX_ITEMS(32)，导致拖 100 个文件只处理前 32 个且前端数量对不上。
                let (kept, dropped) = cap_local_paths(paths);
                items.extend(kept);
                skipped += dropped;
            }
            Classification::Mixed {
                local_paths,
                virtual_count,
            } => {
                let (kept, dropped) = cap_local_paths(local_paths);
                items.extend(kept);
                skipped += dropped;
                collect_virtual(
                    obj,
                    *virtual_count,
                    &op.dir,
                    &mut pending,
                    &mut failures,
                    &mut skipped,
                );
            }
            Classification::VirtualFiles { count } => {
                collect_virtual(
                    obj,
                    *count,
                    &op.dir,
                    &mut pending,
                    &mut failures,
                    &mut skipped,
                );
            }
            Classification::Image(source) => match read_image(obj, *source) {
                Ok((bytes, w, h)) => {
                    if let Some(obs) = observation.as_mut() {
                        obs.set_decode(
                            image_source_label(*source),
                            bytes.len(),
                            Some(w),
                            Some(h),
                            None,
                        );
                    }
                    pending.push(Pending::Bytes {
                        name: "拖入图片.png".to_string(),
                        bytes,
                        kind: StagedKind::Image,
                        mime: Some("image/png".into()),
                        width: Some(w),
                        height: Some(h),
                    })
                }
                Err(code) => {
                    if let Some(obs) = observation.as_mut() {
                        obs.set_decode(image_source_label(*source), 0, None, None, Some(code));
                    }
                    failures.push(PayloadFailure {
                        code: code.to_string(),
                        scope: "image".into(),
                        format: Some(image_source_label(*source).to_string()),
                        reason: codes::message(code).into(),
                    })
                }
            },
            Classification::Url { url, is_image, .. } => items.push(StagedItem::Url {
                url: url.clone(),
                is_image: *is_image,
            }),
            Classification::Html { text, image_url } => {
                if text.trim().is_empty() {
                    // 只有图片地址、没有正文：按链接处理，并标明这是图片地址。
                    match image_url.clone() {
                        Some(url) => items.push(StagedItem::Url {
                            url,
                            is_image: true,
                        }),
                        None => failures.push(PayloadFailure {
                            code: codes::DRAG_NO_READABLE_CONTENT.into(),
                            scope: "html".into(),
                            format: Some("HTML Format".into()),
                            reason: codes::message(codes::DRAG_NO_READABLE_CONTENT).into(),
                        }),
                    }
                } else {
                    // HTML 一律只保留**安全提取后的纯文本**，不保留富文本属性。
                    items.push(StagedItem::Text {
                        text: text.clone(),
                        from_html: true,
                    });
                }
            }
            Classification::Text(text) => items.push(StagedItem::Text {
                text: text.clone(),
                from_html: false,
            }),
            Classification::Unsupported { reason, code } => failures.push(PayloadFailure {
                code: (*code).to_string(),
                scope: "format".into(),
                format: None,
                reason: reason.clone(),
            }),
        }

        if pending.is_empty() {
            // 纯内存条目：立刻收尾，不引入任何后台调度。
            op.finish(items, failures.clone(), skipped);
            if let Some(mut obs) = observation.take() {
                obs.reads = read_log
                    .as_deref()
                    .map(crate::dragdrop::observe::snapshot_reads)
                    .unwrap_or_default();
                obs.set_staging(
                    op.inner
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .items
                        .len(),
                    &failures,
                    skipped,
                );
                crate::dragdrop::observe::record(&app, &obs);
            }
            crate::dragdrop::observe::deactivate_read_log();
            let view = op
                .inner
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .view
                .clone()
                .unwrap_or(DragPayloadView::Unsupported {
                    formats: Vec::new(),
                    reason: codes::message(codes::DRAG_NO_READABLE_CONTENT).into(),
                    code: codes::DRAG_NO_READABLE_CONTENT.into(),
                });
            emit_to_webview(
                &app,
                &label,
                EVENT_PAYLOAD,
                &PayloadEvent {
                    operation_id: op.id.clone(),
                    point,
                    payload: view,
                    failures,
                    skipped,
                },
            );
        } else {
            enqueue(WorkerJob {
                app: app.clone(),
                label: label.clone(),
                op: op.clone(),
                items,
                pending,
                failures,
                skipped,
                observation,
                read_log,
            });
        }
        crate::dragdrop::observe::deactivate_read_log();

        // `Drop` 是拖放的最后一次回调：来源据此判断落点是否真的接受了内容。
        // 可处理内容回 COPY（我们已受理，会在后台落库）；完全不可读时保持
        // 开头设置的 NONE，让来源如实显示失败，而不是以为已经复制成功。
        if accepted {
            unsafe { *pdw_effect = DROPEFFECT_COPY };
        }
        Ok(())
    }
}

pub(crate) fn image_source_label(src: ImageSource) -> &'static str {
    match src {
        ImageSource::Png => "PNG",
        ImageSource::Dib => "CF_DIB",
    }
}

// ── 事实探测 ───────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ProbeDepth {
    /// enter/over：只读小片段（文本 ≤8KB、HTML ≤64KB）。
    Preview,
    /// drop：读完整上限内的内容（文本 ≤512KB、HTML ≤1MB）。
    Full,
}

/// 预定义剪贴板格式名（`GetClipboardFormatNameW` 对它们返回空）。
pub(crate) fn predefined_name(id: u16) -> Option<&'static str> {
    Some(match id {
        1 => "CF_TEXT",
        2 => "CF_BITMAP",
        3 => "CF_METAFILEPICT",
        4 => "CF_SYLK",
        5 => "CF_DIF",
        6 => "CF_TIFF",
        7 => "CF_OEMTEXT",
        8 => "CF_DIB",
        9 => "CF_PALETTE",
        10 => "CF_PENDATA",
        11 => "CF_RIFF",
        12 => "CF_WAVE",
        13 => "CF_UNICODETEXT",
        14 => "CF_ENHMETAFILE",
        15 => "CF_HDROP",
        16 => "CF_LOCALE",
        17 => "CF_DIBV5",
        _ => return None,
    })
}

pub(crate) fn format_display_name(id: u16) -> String {
    if let Some(name) = predefined_name(id) {
        return name.to_string();
    }
    let mut buf = [0u16; 128];
    let n = unsafe { GetClipboardFormatNameW(u32::from(id), &mut buf) };
    if n > 0 {
        let len = (n as usize).min(buf.len());
        String::from_utf16_lossy(&buf[..len])
    } else {
        format!("CF#{id}")
    }
}

/// 取命名格式 id（`RegisterClipboardFormatW` 对已注册名字返回同一个 id）。
pub(crate) fn format_id(name: &str) -> Option<u32> {
    let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    let id = unsafe { RegisterClipboardFormatW(PCWSTR(wide.as_ptr())) };
    if id == 0 {
        None
    } else {
        Some(id)
    }
}

/// 枚举数据对象提供的格式（最多 128 条，避免恶意来源刷爆枚举）。
pub(crate) fn list_formats(obj: &IDataObject) -> Vec<(u16, String)> {
    let mut out = Vec::new();
    let Ok(enumerator) = (unsafe { obj.EnumFormatEtc(DATADIR_GET.0 as u32) }) else {
        return out;
    };
    let mut buf = [FORMATETC::default(); 16];
    loop {
        let mut fetched = 0u32;
        let hr = unsafe { enumerator.Next(&mut buf, Some(&mut fetched)) };
        if hr.is_err() || fetched == 0 {
            break;
        }
        let take = (fetched as usize).min(buf.len());
        for f in buf.iter().take(take) {
            out.push((f.cfFormat, format_display_name(f.cfFormat)));
            if out.len() >= 128 {
                return out;
            }
        }
        if take < buf.len() {
            break;
        }
    }
    out
}

/// 枚举「格式 + 可接受介质」（`FORMATETC.tymed`）——仅诊断用。
///
/// 与 [`list_formats`] 同一套有界枚举，但保留介质位掩码：验收时要能回答
/// 「PNG 是 HGLOBAL 还是 ISTREAM」「CF_DIB 是否只有 GDI」这类问题，
/// 只记格式名不足以定位「读不到字节」的根因。
pub(crate) fn list_format_mediums(obj: &IDataObject) -> Vec<(String, u32)> {
    let mut out = Vec::new();
    let Ok(enumerator) = (unsafe { obj.EnumFormatEtc(DATADIR_GET.0 as u32) }) else {
        return out;
    };
    let mut buf = [FORMATETC::default(); 16];
    loop {
        let mut fetched = 0u32;
        let hr = unsafe { enumerator.Next(&mut buf, Some(&mut fetched)) };
        if hr.is_err() || fetched == 0 {
            break;
        }
        let take = (fetched as usize).min(buf.len());
        for f in buf.iter().take(take) {
            out.push((format_display_name(f.cfFormat), f.tymed));
            if out.len() >= 64 {
                return out;
            }
        }
        if take < buf.len() {
            break;
        }
    }
    out
}

pub(crate) fn probe_facts(obj: &IDataObject, depth: ProbeDepth) -> DragFacts {
    let formats = list_formats(obj);
    let text_cap = match depth {
        ProbeDepth::Preview => 8 * 1024,
        ProbeDepth::Full => MAX_TEXT_BYTES,
    };
    let html_cap = match depth {
        ProbeDepth::Preview => 64 * 1024,
        ProbeDepth::Full => MAX_HTML_BYTES,
    };

    let mut facts = DragFacts {
        formats: formats.iter().map(|(_, n)| n.clone()).collect(),
        ..Default::default()
    };

    if formats.iter().any(|(id, _)| *id == CF_HDROP.0) {
        facts.hdrop_paths = read_hdrop(obj).unwrap_or_default();
    }
    let has_w_descriptor = formats
        .iter()
        .any(|(_, n)| n.eq_ignore_ascii_case("FileGroupDescriptorW"));
    let has_ansi_descriptor = formats
        .iter()
        .any(|(_, n)| n.eq_ignore_ascii_case("FileGroupDescriptor"));
    if has_w_descriptor || has_ansi_descriptor {
        facts.file_descriptor_count = read_descriptor_count(obj, &formats);
        facts.has_ansi_file_descriptor = has_ansi_descriptor && !has_w_descriptor;
    }
    if formats
        .iter()
        .any(|(_, n)| n.eq_ignore_ascii_case("PNG") || n.eq_ignore_ascii_case("image/png"))
    {
        facts.has_png_bytes = true;
    }
    if formats.iter().any(|(id, _)| *id == 8 || *id == 17) {
        facts.has_dib = true;
    }
    if let Some((id, _)) = formats
        .iter()
        .find(|(_, n)| n.eq_ignore_ascii_case("CF_UNICODETEXT"))
    {
        facts.text = read_hglobal(obj, *id, text_cap).and_then(|raw| decode_text_bytes(&raw));
    }
    // HTML Format：命名格式，id 需要按名字查。
    if let Some(id) = format_id("HTML Format") {
        if formats.iter().any(|(cf, _)| u32::from(*cf) == id) {
            facts.html = read_hglobal(obj, id as u16, html_cap)
                .and_then(|raw| decode_text_bytes(&raw))
                .map(|s| strip_html_header(&s).to_string());
        }
    }
    // UniformResourceLocatorW（IE/Chromium）或 text/uri-list（跨平台约定）。
    for name in ["UniformResourceLocatorW", "text/uri-list"] {
        if let Some(id) = format_id(name) {
            if formats.iter().any(|(cf, _)| u32::from(*cf) == id) {
                if let Some(s) =
                    read_hglobal(obj, id as u16, 8 * 1024).and_then(|raw| decode_text_bytes(&raw))
                {
                    if !s.trim().is_empty() {
                        facts.url = Some(s);
                        break;
                    }
                }
            }
        }
    }
    facts
}
