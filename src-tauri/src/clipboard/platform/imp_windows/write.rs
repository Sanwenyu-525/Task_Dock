//! 格式写入、守卫写入与恢复。

use super::read::{
    close, open_clipboard, read_dib_bytes, read_files, read_html, read_png_bytes, read_text,
};
use super::*;

/// 写入前的兜底内容。只保留原始格式字节：恢复失败的写入不需要 RGBA、
/// 预览或来源信息，现场解码 4K 图（约 33MB RGBA）纯属浪费。
pub enum Preserved<'a> {
    Payload(&'a ClipboardPayload),
    Raw(FallbackFormats),
}

pub(crate) struct FallbackFormats {
    pub(crate) text: Option<String>,
    pub(crate) html: Option<String>,
    pub(crate) png: Option<Vec<u8>>,
    pub(crate) dib: Option<Vec<u8>>,
    pub(crate) files: Vec<String>,
}

impl FallbackFormats {
    pub(crate) fn is_empty(&self) -> bool {
        self.text.as_deref().is_none_or(str::is_empty)
            && self.html.as_deref().is_none_or(str::is_empty)
            && self.png.is_none()
            && self.dib.is_none()
            && self.files.is_empty()
    }

    /// 调用方必须已持有剪贴板锁且已清空剪贴板；返回是否至少写回一种格式。
    unsafe fn restore(&self) -> bool {
        self.restore_with(|fmt, bytes| set_bytes(fmt, bytes))
    }

    pub(crate) fn restore_with<F>(&self, mut set: F) -> bool
    where
        F: FnMut(u32, &[u8]) -> bool,
    {
        let mut wrote = false;
        if let Some(text) = self.text.as_deref().filter(|t| !t.is_empty()) {
            wrote |= set(CF_UNICODETEXT as u32, &text_utf16_bytes(text));
        }
        if let Some(html) = self.html.as_deref().filter(|h| !h.is_empty()) {
            let fmt = format_id("HTML Format");
            if fmt != 0 {
                wrote |= set(fmt, engine::cf_html(html).as_bytes());
            }
        }
        if let Some(png) = self.png.as_deref() {
            let fmt = format_id("PNG");
            if fmt != 0 {
                wrote |= set(fmt, png);
            }
        }
        if let Some(dib) = self.dib.as_deref() {
            wrote |= set(CF_DIB as u32, dib);
        }
        if !self.files.is_empty() {
            let valid: Vec<String> = self
                .files
                .iter()
                .filter(|p| Path::new(p).exists())
                .cloned()
                .collect();
            if !valid.is_empty() {
                wrote |= set(CF_HDROP as u32, &hdrop_bytes(&valid));
            }
        }
        wrote
    }
}

/// 调用方必须已持有剪贴板锁；只抓原始格式，不做解码/分类/预览。
/// 超过采集上限的内容与旧路径保持一致：不可恢复（宁可留空也不写残缺内容）。
pub unsafe fn capture_fallback() -> Option<FallbackFormats> {
    let raw = FallbackFormats {
        text: read_text().filter(|t| t.len() <= MAX_TEXT_BYTES),
        html: read_html(),
        png: read_png_bytes().filter(|b| b.len() <= MAX_IMAGE_BYTES),
        dib: read_dib_bytes(),
        files: read_files(),
    };
    if raw.is_empty() {
        None
    } else {
        Some(raw)
    }
}

pub unsafe fn set_bytes(fmt: u32, bytes: &[u8]) -> bool {
    let size = bytes.len().max(1);
    let handle = GlobalAlloc(GMEM_MOVEABLE, size);
    if handle.is_null() {
        return false;
    }
    let ptr = GlobalLock(handle);
    if ptr.is_null() {
        windows_sys::Win32::Foundation::GlobalFree(handle);
        return false;
    }
    if !bytes.is_empty() {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr as *mut u8, bytes.len());
    }
    GlobalUnlock(handle);
    if SetClipboardData(fmt, handle).is_null() {
        windows_sys::Win32::Foundation::GlobalFree(handle);
        return false;
    }
    true
}

pub fn text_utf16_bytes(text: &str) -> Vec<u8> {
    let mut units: Vec<u16> = text.encode_utf16().collect();
    units.push(0);
    let mut bytes = Vec::with_capacity(units.len() * 2);
    for u in units {
        bytes.extend_from_slice(&u.to_le_bytes());
    }
    bytes
}

pub fn hdrop_bytes(paths: &[String]) -> Vec<u8> {
    let mut wide = Vec::<u16>::new();
    for p in paths {
        wide.extend(p.encode_utf16());
        wide.push(0);
    }
    wide.push(0);
    let mut out = vec![0u8; 20];
    out[0..4].copy_from_slice(&20u32.to_le_bytes());
    out[16..20].copy_from_slice(&1u32.to_le_bytes()); // fWide
    for u in wide {
        out.extend_from_slice(&u.to_le_bytes());
    }
    out
}

/// 进程级剪贴板访问锁：本进程所有 `OpenClipboard`→读写→`CloseClipboard`
/// 序列（采集读取、快照、内容比较、写入、恢复）都必须持有它。
///
/// 真机证据：同一进程的两个线程各自打开/关闭剪贴板会互相打断
/// `GetClipboardData`（对方 Close 后句柄失效）。不串行化时，粘贴线程
/// 刚写完就可能在验证读取中读到 None，被误判为“用户接管”。
/// 该锁只覆盖剪贴板打开窗口，绝不跨等待目标应用或发送按键持有。
pub static ACCESS_LOCK: Mutex<()> = Mutex::new(());

pub fn lock_access() -> std::sync::MutexGuard<'static, ()> {
    ACCESS_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// 非阻塞获取访问锁：锁定时清理绝不能被粘贴/采集线程卡住。
pub fn try_lock_access() -> Option<std::sync::MutexGuard<'static, ()>> {
    match ACCESS_LOCK.try_lock() {
        Ok(guard) => Some(guard),
        // 毒化不影响互斥语义：取回内部值继续用，避免一次 panic 让清理永久失效。
        Err(std::sync::TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(std::sync::TryLockError::WouldBlock) => None,
    }
}

/// 调用方必须已持有剪贴板锁；成功时返回写入后的序列号（仍在锁内读取）。
pub unsafe fn write_open(payload: &ClipboardPayload) -> AppResult<u32> {
    if EmptyClipboard() == 0 {
        // 清空失败时不再写格式：否则会往未知的旧剪贴板里叠加内容。
        return Err(AppError::Validation("写入剪贴板失败".into()));
    }
    write_formats(payload)?;
    Ok(GetClipboardSequenceNumber())
}

/// 调用方必须已持有剪贴板锁；已清空剪贴板；只写格式，不清空。
pub unsafe fn write_formats(payload: &ClipboardPayload) -> AppResult<FormatWrite> {
    write_formats_with(payload, |fmt, data| unsafe { set_bytes(fmt, data) })
}

/// 与 `write_formats` 相同；`file_cut` 为 true 时，Files 载荷额外写
/// `Preferred DropEffect = DROPEFFECT_MOVE`（必需格式，失败即整体失败）。
pub(crate) fn write_formats_with_effect<F>(
    payload: &ClipboardPayload,
    file_cut: bool,
    set: F,
) -> AppResult<FormatWrite>
where
    F: FnMut(u32, &[u8]) -> bool,
{
    write_formats_inner(payload, file_cut, set)
}

/// 每条内容只有一个必需格式，其余为辅助格式：
/// - 必需格式失败 → 整体失败，调用方负责把清空前的内容放回去；
/// - 辅助格式失败 → 记为降级，实际形态里剔除该字段，
///   后续比对以实际形态为准。
///
/// 之所以必须区分必需与辅助：必需格式缺失时剪贴板里根本没有这份内容，
/// 报成功等于骗用户；辅助格式缺失只影响部分应用，剪贴板里仍有可用内容，
/// 应当如实降级而不是中止整轮粘贴。
///
/// 下面的 `*_payload_writable` 就是这里「必需格式」的判据：快照重建探测与
/// 真实写入共用同一组函数，避免探测放行、写入才失败的规则漂移
/// （HTML-only 就是典型：读取侧有载荷，写入侧直接报错）。
pub(crate) fn text_payload_writable(text: &str) -> bool {
    !text.is_empty()
}

/// 图片载荷能否写入：`PNG` 是必需格式（DIB 只是辅助格式）。
pub(crate) fn image_payload_writable(png: &[u8]) -> bool {
    format_id("PNG") != 0 && !png.is_empty()
}

/// 文件载荷的必需路径，条件与 `write_formats_with` 完全一致。
pub(crate) fn valid_file_paths(paths: &[String]) -> Vec<String> {
    paths
        .iter()
        .filter(|p| {
            let path = Path::new(p);
            path.is_absolute() && path.exists()
        })
        .take(MAX_FILE_COUNT)
        .cloned()
        .collect()
}

/// 载荷能否经现有写入机制重建（只读判断，不触碰剪贴板）。
pub(crate) fn payload_writable(payload: &ClipboardPayload) -> bool {
    match payload {
        ClipboardPayload::Text { text, .. } => text_payload_writable(text),
        ClipboardPayload::Image { png, .. } => image_payload_writable(png),
        ClipboardPayload::Files { paths } => !valid_file_paths(paths).is_empty(),
    }
}

/// 每种内容有且只有一个必需格式，其余为辅助格式：
/// - 必需格式失败 → 整体失败，调用方负责把清空前的内容放回去；
/// - 辅助格式失败 → 记为降级，实际形态里剔除该字段，
///   后续比对以实际形态为准。
///
/// 之所以必须区分必需与辅助：必需格式缺失时剪贴板里根本没有这份内容，
/// 报成功等于骗用户；辅助格式缺失只影响部分应用，剪贴板里仍有可用内容，
/// 应当如实降级而不是中止整轮粘贴。
pub(crate) fn write_formats_with<F>(
    payload: &ClipboardPayload,
    set: F,
) -> AppResult<FormatWrite>
where
    F: FnMut(u32, &[u8]) -> bool,
{
    write_formats_inner(payload, false, set)
}

fn write_formats_inner<F>(
    payload: &ClipboardPayload,
    file_cut: bool,
    mut set: F,
) -> AppResult<FormatWrite>
where
    F: FnMut(u32, &[u8]) -> bool,
{
    match payload {
        ClipboardPayload::Text { text, html } => {
            if !text_payload_writable(text) {
                return Err(AppError::Validation("写入剪贴板失败".into()));
            }
            if !set(CF_UNICODETEXT as u32, &text_utf16_bytes(text)) {
                return Err(AppError::Validation("写入剪贴板失败".into()));
            }
            let mut degraded = Vec::new();
            let html_ok = match html {
                Some(html) => {
                    let fmt = format_id("HTML Format");
                    if fmt == 0 {
                        false
                    } else {
                        set(fmt, engine::cf_html(html).as_bytes())
                    }
                }
                None => true,
            };
            if !html_ok {
                degraded.push("HTML".to_string());
            }
            Ok(FormatWrite {
                effective: ClipboardPayload::Text {
                    text: text.clone(),
                    html: if html_ok { html.clone() } else { None },
                },
                degraded,
            })
        }
        ClipboardPayload::Image {
            png,
            rgba,
            width,
            height,
        } => {
            let fmt = format_id("PNG");
            if !image_payload_writable(png) || !set(fmt, png) {
                return Err(AppError::Validation("写入剪贴板失败".into()));
            }
            let dib = match rgba {
                Some(rgba) if rgba.len() >= (*width as usize * *height as usize * 4) => {
                    Some(image::rgba_to_dib(rgba, *width, *height))
                }
                _ => image::decode_png_rgba(png)
                    .ok()
                    .map(|(r, w, h)| image::rgba_to_dib(&r, w, h)),
            };
            let mut degraded = Vec::new();
            let mut dib_ok = false;
            if let Some(dib) = dib {
                dib_ok = set(CF_DIB as u32, &dib);
            }
            if !dib_ok {
                degraded.push("DIB".to_string());
            }
            Ok(FormatWrite {
                effective: ClipboardPayload::Image {
                    png: png.clone(),
                    rgba: rgba.clone(),
                    width: *width,
                    height: *height,
                },
                degraded,
            })
        }
        ClipboardPayload::Files { paths } => {
            let valid = valid_file_paths(paths);
            if valid.is_empty() {
                return Err(AppError::Validation("写入剪贴板失败".into()));
            }
            if !set(CF_HDROP as u32, &hdrop_bytes(&valid)) {
                return Err(AppError::Validation("写入剪贴板失败".into()));
            }
            // 纯文本路径是辅助格式，失败不影响文件粘贴
            let mut degraded = Vec::new();
            if !set(
                CF_UNICODETEXT as u32,
                &text_utf16_bytes(&valid.join("\r\n")),
            ) {
                degraded.push("纯文本".to_string());
            }
            if file_cut {
                let fmt = format_id("Preferred DropEffect");
                let effect = 2u32.to_le_bytes();
                if fmt == 0 || !set(fmt, &effect) {
                    return Err(AppError::Validation("写入剪贴板剪切标记失败".into()));
                }
            }
            Ok(FormatWrite {
                effective: ClipboardPayload::Files { paths: valid },
                degraded,
            })
        }
    }
}

/// 调用方必须已持有剪贴板锁；读取全部可比较格式并判断内容是否一致。
///
/// 图片必须与快照走同一条语义：PNG 容器缺失时（剪贴板只有 CF_DIB/CF_DIBV5）
/// 回退到 DIB 像素；两者都读不出可靠内容时返回 `None`（无法验证），
/// 既不冒充 Same，也不谎报 Different。
pub unsafe fn content_matches_open(expected: &ClipboardPayload) -> Option<bool> {
    let text = read_text();
    let html = read_html();
    let files = read_files();
    let png = read_png_bytes();
    // 只有图片载荷、且 PNG 容器字节不等于期望值时，才需要额外读取 DIB：
    // 自写后比对通常 PNG 字节完全一致（Windows/延迟格式只影响序列号），
    // 不必每次比较都复制一份几十 MB 的 32bpp DIB。
    let dib = match expected {
        ClipboardPayload::Image {
            png: expected_png, ..
        } if png.as_deref() != Some(expected_png.as_slice()) => read_dib_bytes(),
        _ => None,
    };
    let same = payload_matches_read(
        expected,
        text.as_deref(),
        html.as_deref(),
        png.as_deref(),
        dib.as_deref(),
        &files,
    );
    if same != Some(true) {
        // 只记录格式与字节数，绝不记录正文/路径/图片内容。
        tracing::debug!(
            "剪贴板内容不一致（{}）：{}",
            match same {
                Some(_) => "已确认不同",
                None => "无法验证",
            },
            payload_mismatch_detail(
                expected,
                text.as_deref(),
                html.as_deref(),
                png.as_deref(),
                dib.as_deref(),
                &files
            )
        );
    }
    same
}

pub fn write_guarded(payload: &ClipboardPayload, guard: WriteGuard<'_>) -> AppResult<WriteOutcome> {
    write_guarded_inner(payload, guard, None, false)
}

pub fn write_guarded_notifying(
    payload: &ClipboardPayload,
    guard: WriteGuard<'_>,
    self_write: &AtomicU32,
) -> AppResult<WriteOutcome> {
    write_guarded_inner(payload, guard, Some(self_write), false)
}

pub fn write_files_guarded_notifying(
    payload: &ClipboardPayload,
    guard: WriteGuard<'_>,
    self_write: &AtomicU32,
    cut: bool,
) -> AppResult<WriteOutcome> {
    write_guarded_inner(payload, guard, Some(self_write), cut)
}

pub fn write_guarded_inner(
    payload: &ClipboardPayload,
    guard: WriteGuard<'_>,
    notify: Option<&AtomicU32>,
    file_cut: bool,
) -> AppResult<WriteOutcome> {
    let _access = lock_access();
    if !open_clipboard() {
        return Err(AppError::Validation(
            "剪贴板被其他程序占用，请稍后重试".into(),
        ));
    }
    // 守卫判定与 EmptyClipboard/写入全程持有剪贴板锁：
    // 其他进程无法在这两步之间插入，内容一致即可安全覆盖。
    let mut content_verdict: Option<Option<bool>> = None;
    let allowed = unsafe {
        let sequence = GetClipboardSequenceNumber();
        match &guard {
            WriteGuard::Content(expected) => {
                let verdict = content_matches_open(expected);
                content_verdict = Some(verdict);
                verdict == Some(true)
            }
            _ => guard_allows(&guard, sequence, false),
        }
    };
    if !allowed {
        unsafe { CloseClipboard() };
        // Content 守卫「无法验证」时不能返回 SequenceChanged：那会让上层
        // 误报成「用户/其他程序接管」，实际只是当前图片格式读不出可靠内容。
        if content_verdict == Some(None) {
            return Ok(WriteOutcome::Unverifiable);
        }
        return Ok(WriteOutcome::SequenceChanged);
    }
    // EmptyClipboard 是不可逆动作：一旦清空成功、后续主格式写入失败，用户
    // 原来的剪贴板就直接丢了。所以清空前先准备好「万一失败要放回什么」——
    // Content 守卫自带这份内容；序列号守卫与无条件覆盖在锁内现场抓取原始
    // 格式即可，不需要为了「可能用不到」的恢复去解码图片、生成预览。
    let preserve = match &guard {
        WriteGuard::Content(expected) => Some(Preserved::Payload(*expected)),
        _ => unsafe { capture_fallback() }.map(Preserved::Raw),
    };
    let emptied = unsafe { EmptyClipboard() != 0 };
    let written = if emptied {
        unsafe { write_formats_with_effect(payload, file_cut, |fmt, data| set_bytes(fmt, data)) }
    } else {
        Err(AppError::Validation("写入剪贴板失败".into()))
    };
    if written.is_err() && emptied {
        // 写入失败已经发生在清空之后：尽力回写清空前的内容并如实记录。
        match &preserve {
            Some(Preserved::Payload(expected)) => {
                let recovered = unsafe { EmptyClipboard() != 0 && write_formats(expected).is_ok() };
                if recovered {
                    // 回写的是清空前的内容，不是本次要写入的内容，因此**不得**
                    // 登记自写水位：否则会把用户此前复制、尚未采集的外部内容
                    // 当成“本进程写入”丢弃。失败的命令不应声称拥有剪贴板。
                    tracing::warn!("剪贴板写入失败，已恢复写入前内容");
                } else {
                    tracing::warn!("剪贴板写入失败，且未能恢复写入前内容");
                }
            }
            Some(Preserved::Raw(raw)) => {
                if unsafe { raw.restore() } {
                    tracing::warn!("剪贴板写入失败，已按原始格式恢复写入前内容");
                } else {
                    tracing::warn!("剪贴板写入失败，且未能恢复写入前内容");
                }
            }
            None => {
                // 清空前的内容不可比较（非文本/图片/文件形态或读取失败）：
                // 没有可靠的重建依据，宁可留空也不猜写一份残缺内容。
                tracing::warn!("剪贴板写入失败，且写入前内容无法比较，未能恢复用户剪贴板");
            }
        }
    }
    unsafe { CloseClipboard() };
    match written {
        // Windows 可能在 CloseClipboard 之后继续为合成/延迟渲染格式递增序列号，
        // 锁内读到的值不是最终值。必须返回关闭后的序列号，调用方仍需内容比较兜底。
        Ok(report) => {
            let final_seq = unsafe { GetClipboardSequenceNumber() };
            if let Some(sw) = notify {
                // 仍在访问锁内：采集线程的锁内复核必然读到该值，
                // 不会再为本次写入打开剪贴板。
                note_self_write_watermark(sw, final_seq);
            }
            Ok(WriteOutcome::Written {
                seq: final_seq,
                effective: report.effective,
                degraded: report.degraded,
            })
        }
        Err(e) => Err(e),
    }
}

/// 按文本指纹清除（保险箱锁定专用，见公开封装处的约束说明）。
pub fn try_scrub_text_if_digest(digest: &[u8; 32], self_write: &AtomicU32) -> ScrubOutcome {
    use sha2::{Digest, Sha256};

    let _access = match try_lock_access() {
        Some(guard) => guard,
        None => return ScrubOutcome::Busy,
    };
    if !open_clipboard() {
        return ScrubOutcome::Busy;
    }
    let current_text = unsafe { read_text() };
    let Some(text) = current_text else {
        unsafe { CloseClipboard() };
        return ScrubOutcome::NothingToClear;
    };
    if Sha256::digest(text.as_bytes()).as_slice() != digest {
        unsafe { CloseClipboard() };
        return ScrubOutcome::ContentChanged;
    }
    // 指纹一致且仍持有打开的剪贴板：清空并写回空文本。
    // 清空是不可逆动作，先留住原文本，写空失败时放回去。
    let original = ClipboardPayload::Text { text, html: None };
    let blank = ClipboardPayload::Text {
        text: String::new(),
        html: None,
    };
    let emptied = unsafe { EmptyClipboard() != 0 };
    let written = if emptied {
        unsafe { write_formats(&blank) }
    } else {
        Err(AppError::Validation("写入剪贴板失败".into()))
    };
    let outcome = match written {
        Ok(_) => {
            let seq = unsafe { GetClipboardSequenceNumber() };
            // 仍在访问锁内登记自写水位：采集线程不会把我们清空后的空文本当成用户复制。
            note_self_write_watermark(self_write, seq);
            ScrubOutcome::Cleared
        }
        Err(_) => {
            if emptied {
                // 已清空但写空失败：尽量把原文本放回去，避免用户剪贴板凭空消失。
                let recovered =
                    unsafe { EmptyClipboard() != 0 && write_formats(&original).is_ok() };
                if recovered {
                    tracing::warn!("清空剪贴板失败，已恢复原文本");
                } else {
                    tracing::warn!("清空剪贴板失败，且未能恢复原文本");
                }
            }
            ScrubOutcome::Unavailable
        }
    };
    unsafe { CloseClipboard() };
    outcome
}

pub fn restore_if_own_content(
    snapshot_payload: &ClipboardPayload,
    last_written: &ClipboardPayload,
    self_write: &AtomicU32,
) -> AppResult<RestoreOutcome> {
    let _access = lock_access();
    if !open_clipboard() {
        return Err(AppError::Validation(
            "剪贴板被其他程序占用，未能恢复原内容".into(),
        ));
    }
    // 只有内容仍是本进程最后一次写入时才恢复；序列号增长不作为恢复依据。
    // 「无法验证」同样不恢复：宁可保留用户可能已复制的新内容，也不覆盖。
    let matches = unsafe { content_matches_open(last_written) };
    if matches != Some(true) {
        unsafe { CloseClipboard() };
        return Ok(RestoreOutcome::KeepUserCopy);
    }
    let restored = unsafe { write_open(snapshot_payload) };
    let restored = match restored {
        Ok(seq) => Ok(seq),
        Err(e) => {
            // 快照写入失败时尽量把本次写入内容放回，避免「恢复」反而清空剪贴板。
            let recovered = unsafe { EmptyClipboard() != 0 && write_formats(last_written).is_ok() };
            if recovered {
                let seq = unsafe { GetClipboardSequenceNumber() };
                note_self_write_watermark(self_write, seq);
                tracing::warn!("恢复原剪贴板失败，已回退为本次写入内容");
            } else {
                tracing::warn!("恢复原剪贴板失败，且未能保留本次写入内容");
            }
            Err(e)
        }
    };
    unsafe { CloseClipboard() };
    // 不读 final_seq、也不登记水位：恢复写回的是用户内容，登记会把它的
    // 通知判成自写而跳过（见 finish_restore 的说明）。
    finish_restore(restored.map(|_| ()))
}

pub fn clipboard_match(expected: &ClipboardPayload) -> ClipboardMatch {
    let _access = lock_access();
    if !open_clipboard() {
        tracing::debug!("剪贴板比较：无法打开剪贴板（可能被其他程序占用）");
        return ClipboardMatch::Unavailable;
    }
    let same = unsafe { content_matches_open(expected) };
    unsafe { close() };
    match same {
        Some(true) => ClipboardMatch::Same,
        Some(false) => ClipboardMatch::Different,
        // 读取不到可靠内容（例如只有损坏的图片格式）：如实返回无法确认，
        // 既不是 Same 也不是 Different。
        None => ClipboardMatch::Unavailable,
    }
}

pub fn send_ctrl_v() -> AppResult<()> {
    let key = |vk: u16, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if up { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let inputs = [
        key(VK_CONTROL, false),
        key(VK_V, false),
        key(VK_V, true),
        key(VK_CONTROL, true),
    ];
    let sent = unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        )
    };
    if sent != inputs.len() as u32 {
        return Err(AppError::Validation(
            "模拟按键被系统拦截（目标可能以管理员权限运行）".into(),
        ));
    }
    Ok(())
}

pub fn window_title(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), len + 1);
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }
}

pub fn window_pid(hwnd: isize) -> Option<u32> {
    if hwnd == 0 {
        return None;
    }
    unsafe {
        if IsWindow(hwnd as HWND) == 0 {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd as HWND, &mut pid);
        if pid == 0 {
            None
        } else {
            Some(pid)
        }
    }
}
