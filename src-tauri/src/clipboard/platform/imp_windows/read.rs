//! 剪贴板读取、快照与格式枚举。

use super::write::{lock_access, payload_writable, valid_file_paths, window_title};
use super::*;

pub fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn current_sequence() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

/// 打开剪贴板失败的原因串：采集侧据此把「读过但读不到」与策略性跳过分开计数。
pub const READ_BUSY_REASON: &str = "剪贴板被其他程序占用";

pub fn open_clipboard() -> bool {
    for _ in 0..10 {
        if unsafe { OpenClipboard(null_mut()) } != 0 {
            return true;
        }
        std::thread::sleep(Duration::from_millis(12));
    }
    false
}

pub unsafe fn read_handle(handle: HGLOBAL) -> Option<Vec<u8>> {
    if handle.is_null() {
        return None;
    }
    let ptr = GlobalLock(handle);
    if ptr.is_null() {
        return None;
    }
    let size = GlobalSize(handle);
    let bytes = if size == 0 {
        Vec::new()
    } else {
        std::slice::from_raw_parts(ptr as *const u8, size).to_vec()
    };
    GlobalUnlock(handle);
    Some(bytes)
}

pub unsafe fn get_bytes_format(fmt: u32) -> Option<Vec<u8>> {
    if IsClipboardFormatAvailable(fmt) == 0 {
        return None;
    }
    read_handle(GetClipboardData(fmt) as HGLOBAL)
}

pub unsafe fn read_text() -> Option<String> {
    let bytes = get_bytes_format(CF_UNICODETEXT as u32)?;
    if bytes.is_empty() {
        return Some(String::new());
    }
    let mut units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    if let Some(pos) = units.iter().position(|&c| c == 0) {
        units.truncate(pos);
    }
    Some(String::from_utf16_lossy(&units))
}

pub unsafe fn read_html() -> Option<String> {
    let fmt = format_id("HTML Format");
    if fmt == 0 {
        return None;
    }
    let bytes = get_bytes_format(fmt)?;
    if bytes.len() > MAX_HTML_BYTES {
        return None;
    }
    let raw = String::from_utf8_lossy(&bytes).into_owned();
    Some(extract_html_fragment(&raw))
}

pub fn extract_html_fragment(raw: &str) -> String {
    fn offset(raw: &str, key: &str) -> Option<usize> {
        raw.lines().find_map(|l| {
            l.trim()
                .strip_prefix(key)
                .and_then(|v| v.trim().parse::<usize>().ok())
        })
    }
    if let (Some(s), Some(e)) = (offset(raw, "StartFragment:"), offset(raw, "EndFragment:")) {
        if s < e && e <= raw.len() && raw.is_char_boundary(s) && raw.is_char_boundary(e) {
            return raw[s..e].to_string();
        }
    }
    // 头部损坏时退化为「第一个 < 之后」；仍无法判定则不保存 HTML
    raw.find('<')
        .map(|i| raw[i..].to_string())
        .unwrap_or_default()
}

pub unsafe fn read_png(dib_alpha_unused: bool) -> Option<CapturedImage> {
    let fmt = format_id("PNG");
    if fmt == 0 {
        return None;
    }
    let bytes = get_bytes_format(fmt)?;
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return None;
    }
    // Windows 会从 32bpp DIB 合成 Alpha 全 0 的 PNG；只有同源 DIB 能
    // 证明「Alpha 未被使用」时才归一化为不透明，否则保留合法透明图。
    let (png, rgba, w, h) = image::normalize_clipboard_png(bytes, dib_alpha_unused).ok()?;
    Some(CapturedImage {
        png,
        width: w,
        height: h,
        rgba,
    })
}

/// 只读原始 PNG 字节（不解码），用于确认剪贴板仍是本进程写入的图片。
pub unsafe fn read_png_bytes() -> Option<Vec<u8>> {
    let fmt = format_id("PNG");
    if fmt == 0 {
        return None;
    }
    get_bytes_format(fmt).filter(|b| !b.is_empty())
}

/// 只读原始 DIB 字节，用于判定 Alpha 来源；解码留到真正需要时再做。
pub unsafe fn read_dib_bytes() -> Option<Vec<u8>> {
    for fmt in [CF_DIBV5 as u32, CF_DIB as u32] {
        if let Some(bytes) = get_bytes_format(fmt) {
            if !bytes.is_empty() && bytes.len() <= MAX_IMAGE_BYTES {
                return Some(bytes);
            }
        }
    }
    None
}

pub fn captured_from_dib(bytes: &[u8]) -> Option<CapturedImage> {
    let (rgba, w, h) = image::dib_to_rgba(bytes)?;
    let png = image::encode_png(&rgba, w, h).ok()?;
    Some(CapturedImage {
        png,
        width: w,
        height: h,
        rgba,
    })
}

pub fn parse_hdrop(bytes: &[u8]) -> Vec<String> {
    if bytes.len() < 20 {
        return Vec::new();
    }
    let offset = u32::from_le_bytes(bytes[0..4].try_into().unwrap_or([0; 4])) as usize;
    let wide = u32::from_le_bytes(bytes[16..20].try_into().unwrap_or([0; 4])) != 0;
    if offset >= bytes.len() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut current: Vec<u8> = Vec::new();
    let mut i = offset;
    while i < bytes.len() && out.len() < MAX_FILE_COUNT {
        let ch = if wide {
            if i + 1 >= bytes.len() {
                break;
            }
            let v = u16::from_le_bytes([bytes[i], bytes[i + 1]]) as u32;
            i += 2;
            v
        } else {
            let v = bytes[i] as u32;
            i += 1;
            v
        };
        if ch == 0 {
            if current.is_empty() {
                break;
            }
            let s = if wide {
                let units: Vec<u16> = current
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .collect();
                String::from_utf16_lossy(&units)
            } else {
                String::from_utf8_lossy(&current).into_owned()
            };
            if !s.trim().is_empty() {
                out.push(s);
            }
            current.clear();
        } else if wide {
            current.extend_from_slice(&(ch as u16).to_le_bytes());
        } else {
            current.push(ch as u8);
        }
    }
    out
}

pub unsafe fn read_files() -> Vec<String> {
    get_bytes_format(CF_HDROP as u32)
        .map(|b| parse_hdrop(&b))
        .unwrap_or_default()
}

/// 只读文件剪贴板与 `Preferred DropEffect`（剪切/复制）；仅 CF_HDROP 非空时返回。
pub fn read_file_clipboard() -> Option<FileClipboardRead> {
    let _access = lock_access();
    if !open_clipboard() {
        return None;
    }
    let result = unsafe {
        if os_marker().is_some() {
            None
        } else {
            let files = read_files();
            if files.is_empty() {
                None
            } else {
                let effect_bytes = {
                    let fmt = format_id("Preferred DropEffect");
                    if fmt == 0 {
                        None
                    } else {
                        get_bytes_format(fmt)
                    }
                };
                Some(FileClipboardRead {
                    sequence: current_sequence(),
                    files,
                    cut: parse_file_drop_effect(effect_bytes.as_deref()),
                })
            }
        }
    };
    unsafe { close() };
    result
}

/// 操作系统/密码管理器放置的敏感标记。
pub unsafe fn os_marker() -> Option<&'static str> {
    for name in [
        "ExcludeClipboardContentFromMonitorProcessing",
        "Clipboard Viewer Ignore",
    ] {
        let fmt = format_id(name);
        if fmt != 0 && IsClipboardFormatAvailable(fmt) != 0 {
            return Some("系统或应用标记：不参与剪贴板监听");
        }
    }
    let fmt = format_id("CanIncludeInClipboardHistory");
    if fmt != 0 {
        if let Some(bytes) = get_bytes_format(fmt) {
            let v = u32::from_le_bytes(bytes[0..4].try_into().unwrap_or([1, 0, 0, 0]));
            if v == 0 {
                return Some("应用标记：不进入剪贴板历史");
            }
        }
    }
    None
}

/// 一个窗口能给出的来源信息：应用（exe 文件名，小写）、窗口标题。
///
/// 过滤器很保守：句柄无效、PID 取不到、exe 路径取不到都算「认不出」，
/// 返回 None 交给上层回退，绝不用空壳数据冒充来源。
pub fn source_of_window(hwnd: HWND) -> Option<(String, String)> {
    unsafe {
        if hwnd.is_null() || IsWindow(hwnd) == 0 {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return None;
        }
        let exe = crate::navigation::window_manager::exe_path_of(pid).unwrap_or_default();
        let app = Path::new(&exe)
            .file_name()
            .map(|n| n.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if app.is_empty() {
            return None;
        }
        Some((app, window_title(hwnd)))
    }
}

/// 采集环境来源：（应用, 窗口标题, 识别方式）。
///
/// 先问剪贴板所有者。`WM_CLIPBOARDUPDATE` 只说明「有人写过剪贴板」，监听线程
/// 真正处理时前台窗口可能早已切走（截图工具写完就收起、用户随手点了浏览器）；
/// `GetClipboardOwner()` 指向系统登记的所有者窗口，相对更接近「内容从哪来」，
/// 但它仍只是系统记录，不保证等于实际执行复制的程序。
/// 所有者也可能为空、已销毁、或只是个消息窗口，那就退回前台窗口，并把
/// 「这是推断」记进 `source_kind`，不许把回退值伪装成准确来源。
/// 前台窗口若属于本进程，说明这次外部写入发生时用户正看着 Task Dock；
/// 把它记成 task_dock.exe 只会制造虚假来源，按 unknown 处理。
///
/// 必须在剪贴板已打开、且持有进程内访问锁时调用：`OpenClipboard` 期间其他进程
/// 无法写入，读到内容与来源窗口来自同一份剪贴板状态；锁在 `read_open` 返回前
/// 一直持有，不存在“读完内容再猜来源”的窗口期。
pub fn clipboard_source() -> (String, String, &'static str) {
    if let Some((app, title)) = source_of_window(unsafe { GetClipboardOwner() }) {
        return (app, title, super::super::super::SOURCE_OWNER);
    }
    let foreground = unsafe { GetForegroundWindow() };
    if !foreground.is_null() && unsafe { IsWindow(foreground) } != 0 {
        let mut pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(foreground, &mut pid) };
        if pid != 0 && pid != std::process::id() {
            if let Some((app, title)) = source_of_window(foreground) {
                return (app, title, super::super::super::SOURCE_FOREGROUND);
            }
        }
    }
    (
        "unknown".into(),
        String::new(),
        super::super::super::SOURCE_UNKNOWN,
    )
}

pub fn read_clipboard(ignore_markers: bool) -> ClipboardRead {
    let _access = lock_access();
    read_locked(ignore_markers)
}

pub fn read_locked(ignore_markers: bool) -> ClipboardRead {
    if !open_clipboard() {
        return ClipboardRead::Skip(READ_BUSY_REASON);
    }
    let result = unsafe { read_open(ignore_markers) };
    unsafe { close() };
    result
}

pub fn read_clipboard_for_event(
    ignore_markers: bool,
    event_sequence: u32,
    self_write: &AtomicU32,
) -> ClipboardRead {
    let _access = lock_access();
    // 自写登记与这里使用同一把锁，锁内读到的值一定是最新值；
    // 事件在登记前通过检查也不会造成写入结束后再读一次剪贴板。
    if is_own_write_sequence(event_sequence, self_write.load(Ordering::SeqCst)) {
        return ClipboardRead::Skip("本应用自身写入");
    }
    read_locked(ignore_markers)
}

/// 调用方必须已持有剪贴板锁；返回前不关闭。
pub unsafe fn read_open(ignore_markers: bool) -> ClipboardRead {
    // 读到的内容属于「此刻」的剪贴板状态：必须在锁内取序列号，
    // 之后任何写入都会让事件序列号与内容对不上。
    let sequence = current_sequence();
    if !ignore_markers {
        if let Some(reason) = os_marker() {
            return ClipboardRead::Skip(reason);
        }
    }
    let text = read_text().unwrap_or_default();
    let html = read_html().unwrap_or_default();
    let files = read_files();
    // 先取 DIB 原始字节作为「Alpha 是否被使用」的佐证，再决定 PNG 归一化；
    // PNG 缺失或损坏时才解码 DIB 兜底。
    let dib = read_dib_bytes();
    let dib_alpha_unused = dib.as_deref().is_some_and(image::dib_alpha_is_unused);
    let image = read_png(dib_alpha_unused).or_else(|| dib.as_deref().and_then(captured_from_dib));

    let kind = match super::super::super::engine::classify(&text, &html, image.is_some(), &files) {
        Some(k) => k,
        // 虚拟文件（Outlook 附件等）只提供描述符 + FileContents，没有可用的
        // 单索引 HGLOBAL 读取路径。明确告诉用户格式未被支持，而不是误报「空」。
        None if has_virtual_file_formats() => {
            return ClipboardRead::Empty("剪贴板只包含虚拟文件格式，暂时无法直接暂存")
        }
        None => return ClipboardRead::Empty("剪贴板为空或只有无法识别的格式"),
    };
    if matches!(
        kind,
        super::super::super::KIND_TEXT
            | super::super::super::KIND_HTML
            | super::super::super::KIND_URL
    ) && text.len() > MAX_TEXT_BYTES
    {
        return ClipboardRead::Skip("文本超过采集上限");
    }
    let (source_app, source_title, source_kind) = clipboard_source();
    let preview = super::super::super::engine::make_preview(
        kind,
        &text,
        &html,
        &files,
        image.as_ref().map(|i| i.width),
        image.as_ref().map(|i| i.height),
    );
    ClipboardRead::Content {
        sequence,
        content: Box::new(CapturedContent {
            kind: kind.into(),
            text,
            html,
            preview,
            file_paths: files,
            image,
            source_app,
            source_title,
            source_kind: source_kind.into(),
            byte_size: 0,
        }),
    }
}

pub unsafe fn close() {
    CloseClipboard();
}

pub fn snapshot() -> Snapshot {
    let _access = lock_access();
    if !open_clipboard() {
        return Snapshot {
            sequence: current_sequence(),
            payload: None,
            state: SnapshotState::Unreadable,
        };
    }
    let read = unsafe { read_open(true) };
    let (payload, state) = unsafe { snapshot_payload_state(read) };
    unsafe { close() };
    // 序列号必须在 CloseClipboard 之后读取：关闭时可能因合成格式继续递增，
    // 锁内读到的值会偏小，导致后续守卫误判“剪贴板已被其他程序更新”。
    let sequence = unsafe { GetClipboardSequenceNumber() };
    Snapshot {
        sequence,
        payload,
        state,
    }
}

/// 把已打开剪贴板读到的内容归类成可恢复载荷 + 快照语义。
///
/// 「空」与「读不到/不支持」必须分开：前者没有可保护内容，后者只能说明
/// 无法验证，不能在任何后续路径里被当成「用户接管」。
pub unsafe fn snapshot_payload_state(
    read: ClipboardRead,
) -> (Option<ClipboardPayload>, SnapshotState) {
    let payload = payload_from_read(read);
    if payload.is_some() {
        return (payload, SnapshotState::Captured);
    }
    // 读不到可比较载荷：只有剪贴板上确实存在本应用认识的内容格式，
    // 才说明这是「存在但无法完整读取」而不是「确实为空」。
    let state = if has_recognizable_content_format() {
        SnapshotState::Unsupported
    } else {
        SnapshotState::Empty
    };
    (None, state)
}

/// 剪贴板上是否存在本应用能识别（但不一定能完整比较）的内容格式。
pub unsafe fn has_recognizable_content_format() -> bool {
    if IsClipboardFormatAvailable(CF_UNICODETEXT as u32) != 0
        || IsClipboardFormatAvailable(CF_HDROP as u32) != 0
        || IsClipboardFormatAvailable(CF_DIB as u32) != 0
        || IsClipboardFormatAvailable(CF_DIBV5 as u32) != 0
    {
        return true;
    }
    let html = format_id("HTML Format");
    if html != 0 && IsClipboardFormatAvailable(html) != 0 {
        return true;
    }
    let png = format_id("PNG");
    png != 0 && IsClipboardFormatAvailable(png) != 0
}

/// 剪贴板是否只提供了 OLE 虚拟文件格式（描述符/文件内容）。
///
/// 这两种格式没有「按 lindex 取单个 HGLOBAL」的公开剪贴板 API；主动粘贴
/// 通道明确不支持，不能用「剪贴板为空」掩盖。拖入通道有自己的 IDataObject
/// 读取实现，两者互不影响。
pub unsafe fn has_virtual_file_formats() -> bool {
    let descriptor = format_id("FileGroupDescriptorW");
    let contents = format_id("FileContents");
    (descriptor != 0 && IsClipboardFormatAvailable(descriptor) != 0)
        || (contents != 0 && IsClipboardFormatAvailable(contents) != 0)
}

/// 快照 + 不可无损恢复格式清单 + 整份快照重建判定。
///
/// 格式枚举与内容读取在同一次 `OpenClipboard` 内完成：两者对应同一份剪贴板
/// 状态，不存在「按旧格式列表判断新内容」的窗口。这里只做**只读**判断，
/// 不尝试解析或保存未知格式；无法读出的格式一律视为「不可完整恢复」，
/// 由调用方拒绝写入型测试。
pub fn snapshot_probe() -> SnapshotProbe {
    let _access = lock_access();
    if !open_clipboard() {
        return SnapshotProbe {
            snapshot: None,
            unsupported_formats: Vec::new(),
            // 打不开剪贴板时连格式都枚举不到，必须 fail-closed。
            reconstruction: Err("剪贴板被其他程序占用，无法枚举格式".into()),
        };
    }
    let enumerated = unsafe { enum_formats_open() };
    let read = unsafe { read_open(true) };
    let (payload, state) = unsafe { snapshot_payload_state(read) };
    unsafe { close() };
    let sequence = unsafe { GetClipboardSequenceNumber() };
    let (unsupported_formats, reconstruction) = match enumerated {
        Ok(formats) => {
            let mut unsupported: Vec<String> = formats
                .iter()
                .filter(|(fmt, _)| !is_recoverable_format(*fmt))
                .map(|(_, name)| name.clone())
                .collect();
            if unsupported.len() > 32 {
                unsupported.truncate(32);
                unsupported.push("（其余格式省略）".into());
            }
            let reconstruction = match payload.as_ref() {
                Some(payload) => snapshot_reconstruction(&formats, payload),
                // 空/不可读快照由调用方按 `SnapshotState` 给出更精确的拒绝原因。
                None => Ok(()),
            };
            (unsupported, reconstruction)
        }
        Err(reason) => (Vec::new(), Err(reason)),
    };
    SnapshotProbe {
        snapshot: Some(Snapshot {
            sequence,
            payload,
            state,
        }),
        unsupported_formats,
        reconstruction,
    }
}

/// 调用方必须已持有剪贴板锁；枚举格式，并区分「正常结束」与枚举失败。
///
/// `EnumClipboardFormats` 返回 0 既可能是「没有更多格式」，也可能是 API 失败；
/// 文档要求用 `GetLastError` 区分。因此每次调用前清零错误码，返回 0 时只有
/// 错误码为 0 才算正常结束。枚举中途失败时不能用已枚举到的部分判断完整性——
/// 那样可能漏掉后面的不支持格式，整体判为「无法确认」，由调用方 fail-closed。
pub unsafe fn enum_formats_open() -> Result<Vec<(u32, String)>, String> {
    let mut out: Vec<(u32, String)> = Vec::new();
    let mut fmt = 0u32;
    loop {
        SetLastError(0);
        fmt = EnumClipboardFormats(fmt);
        if fmt == 0 {
            let err = GetLastError();
            if err != 0 {
                return Err(format!(
                    "枚举剪贴板格式失败（错误码 {err}），无法确认可完整恢复"
                ));
            }
            break;
        }
        out.push((fmt, describe_format(fmt)));
    }
    Ok(out)
}

/// 剪贴板格式承载的「内容表示」类别。
///
/// 只看格式 ID/名称，不读取格式内容。用于区分「Windows 自动合成的表示」
/// 与「独立存储的数据格式」：同一族的格式可由同一份载荷重建，不同族则
/// 会在单一载荷恢复时互相覆盖。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FormatClass {
    /// 文本正文（CF_TEXT / CF_OEMTEXT 与 CF_UNICODETEXT 由 Windows 互转）。
    Text,
    /// HTML 片段（独立格式，必须显式写回）。
    Html,
    /// 图片（PNG / CF_DIB / CF_DIBV5 / CF_BITMAP 是同一图像的不同表示）。
    Image,
    /// 文件路径列表。
    Files,
    /// 不承载独立内容：语言标记、调色板等，由 Windows 随内容重建。
    Companion,
    /// 本工具无法重建的格式。
    Unsupported,
}

pub(crate) fn classify_format(fmt: u32) -> FormatClass {
    match fmt {
        // CF_TEXT=1 / CF_OEMTEXT=7 与 CF_UNICODETEXT 是同一文本的系统转换形式。
        f if f == 1 || f == 7 || f == CF_UNICODETEXT as u32 => FormatClass::Text,
        // CF_BITMAP=2 / CF_DIB / CF_DIBV5 是同一图像的不同表示。
        f if f == 2 || f == CF_DIB as u32 || f == CF_DIBV5 as u32 => FormatClass::Image,
        // CF_PALETTE=9 只描述 CF_BITMAP 的调色板；CF_LOCALE=16 只标记语言。
        9 | 16 => FormatClass::Companion,
        f if f == CF_HDROP as u32 => FormatClass::Files,
        _ => match unsafe { clipboard_format_name(fmt) }.as_deref() {
            Some("HTML Format") => FormatClass::Html,
            Some("PNG") => FormatClass::Image,
            _ => FormatClass::Unsupported,
        },
    }
}

/// 本工具能**显式写回**或由 Windows 从这些格式**自动合成**的剪贴板格式。
///
/// 显式写回：CF_UNICODETEXT、CF_DIB、CF_HDROP、HTML Format、PNG；
/// 系统合成：CF_TEXT / CF_OEMTEXT / CF_BITMAP / CF_PALETTE / CF_DIBV5；
/// 随文本出现的元数据：CF_LOCALE（只标记语言，不承载正文内容）。
/// 注意 `EnumClipboardFormats` 会把系统可合成的格式一起枚举
/// （例如只有 CF_DIB 时也会出现 CF_DIBV5），因此「枚举到 DIBV5」不能证明
/// 剪贴板上有额外的私有数据，不能据此拒绝。
///
/// 其余格式（RTF、Office 私有格式、第三方自定义格式、元文件、TIFF/RIFF/WAVE、
/// 延迟渲染的自定义格式）不在 `ClipboardPayload` 的重建能力内：写回后会永久
/// 丢失，必须视为不可完整恢复。宁可拒绝启动，也不做「看起来恢复了、实际少了
/// 格式」的假成功。
pub(crate) fn is_recoverable_format(fmt: u32) -> bool {
    classify_format(fmt) != FormatClass::Unsupported
}

/// 判断「读取到的载荷能否重建整份剪贴板」。
///
/// 白名单只能说明每个格式**单独**受支持；多个**独立内容表示**同时存在时，
/// `ClipboardPayload` 只能保留一种（`classify()` 优先级：文件 > 图片 >
/// HTML > 文本），恢复时其余表示会永久丢失。因此这里按内容族检查：
/// - 文本族与 HTML 由同一个 `Text` 载荷重建（要求纯文本非空、HTML 可写回）；
/// - PNG / DIB / DIBV5 / BITMAP / PALETTE 是同一图片的常见表示，由 `Image` 载荷重建；
/// - 文件列表只能由 `Files` 载荷重建，且路径必须仍然有效；
/// - 文本 / HTML / 图片 / 文件分属不同族时，当前载荷无法同时保留，保守拒绝；
/// - 枚举失败、格式为空、载荷过不了写入层约束，同样拒绝。
///
/// 无法可靠区分时一律拒绝：写入型真机测试宁可不动剪贴板，也不能做
/// 「看起来恢复了、实际少了内容」的假成功。
pub(crate) fn snapshot_reconstruction(
    formats: &[(u32, String)],
    payload: &ClipboardPayload,
) -> Result<(), String> {
    if formats.is_empty() {
        return Err("未能枚举到任何剪贴板格式，无法确认可完整恢复".into());
    }
    let mut text: Vec<&str> = Vec::new();
    let mut html: Vec<&str> = Vec::new();
    let mut image: Vec<&str> = Vec::new();
    let mut files: Vec<&str> = Vec::new();
    let mut unsupported: Vec<&str> = Vec::new();
    for (fmt, name) in formats {
        match classify_format(*fmt) {
            FormatClass::Text => text.push(name.as_str()),
            FormatClass::Html => html.push(name.as_str()),
            FormatClass::Image => image.push(name.as_str()),
            FormatClass::Files => files.push(name.as_str()),
            FormatClass::Companion => {}
            FormatClass::Unsupported => unsupported.push(name.as_str()),
        }
    }
    if !unsupported.is_empty() {
        return Err(format!(
            "剪贴板包含无法重建的格式：{}，写回后会永久丢失",
            unsupported.join("、")
        ));
    }
    let joined = |list: &[&str]| list.join("、");
    match payload {
        ClipboardPayload::Text {
            text: body,
            html: payload_html,
        } => {
            if !image.is_empty() {
                return Err(format!(
                    "剪贴板同时含文本与图片（{}、{}）：单一载荷只能保留图片，文本会在恢复时丢失",
                    joined(&text),
                    joined(&image)
                ));
            }
            if !files.is_empty() {
                return Err(format!(
                        "剪贴板同时含文本与文件路径（{}、{}）：单一载荷只能保留文件，文本会在恢复时丢失",
                        joined(&text),
                        joined(&files)
                    ));
            }
            if body.is_empty() {
                return Err(format!(
                        "剪贴板只有 HTML（{}）而没有纯文本：现有写入机制要求非空纯文本，无法无损写回 HTML",
                        joined(&html)
                    ));
            }
            if !html.is_empty() && payload_html.is_none() {
                return Err(format!(
                    "剪贴板含 HTML（{}），但未读出可写回的 HTML 片段，恢复会丢失 HTML",
                    joined(&html)
                ));
            }
            if html.is_empty() && payload_html.is_some() {
                return Err("读取到 HTML 载荷但剪贴板上没有 HTML Format，恢复会丢失 HTML".into());
            }
            if payload_html.is_some() && format_id("HTML Format") == 0 {
                return Err("HTML Format 无法注册，恢复会丢失 HTML".into());
            }
        }
        ClipboardPayload::Image { .. } => {
            if !text.is_empty() {
                return Err(format!(
                        "剪贴板同时含图片与独立文本（{}、{}）：单一载荷只能保留图片，文本会在恢复时丢失",
                        joined(&image),
                        joined(&text)
                    ));
            }
            if !html.is_empty() {
                return Err(format!(
                        "剪贴板同时含图片与独立 HTML（{}、{}）：单一载荷只能保留图片，HTML 会在恢复时丢失",
                        joined(&image),
                        joined(&html)
                    ));
            }
            if !files.is_empty() {
                return Err(format!(
                        "剪贴板同时含图片与文件路径（{}、{}）：单一载荷只能保留图片，文件会在恢复时丢失",
                        joined(&image),
                        joined(&files)
                    ));
            }
        }
        ClipboardPayload::Files { paths } => {
            if !text.is_empty() || !html.is_empty() || !image.is_empty() {
                return Err(format!(
                        "剪贴板同时含文件路径与文本/HTML/图片（{}）：单一载荷只能保留文件，其余内容会在恢复时丢失",
                        joined(&files)
                    ));
            }
            if valid_file_paths(paths).is_empty() {
                return Err(format!(
                    "剪贴板里的 {} 个文件路径已失效，恢复写入必然失败",
                    paths.len()
                ));
            }
        }
    }
    // 放行前再验证载荷能经现有写入机制重建（与 `write_formats_with` 共用判据）。
    if !payload_writable(payload) {
        return Err("读取到的载荷无法经现有写入机制重建，恢复必然失败".into());
    }
    Ok(())
}

/// 仅供诊断/拒绝信息使用：预定义格式没有可查询名称，按常量名输出。
pub(crate) fn describe_format(fmt: u32) -> String {
    let known = match fmt {
        3 => Some("CF_METAFILEPICT"),
        4 => Some("CF_SYLK"),
        5 => Some("CF_DIF"),
        6 => Some("CF_TIFF"),
        10 => Some("CF_PENDATA"),
        11 => Some("CF_RIFF"),
        12 => Some("CF_WAVE"),
        14 => Some("CF_ENHMETAFILE"),
        17 => Some("CF_DIBV5"),
        _ => None,
    };
    if let Some(name) = known {
        return name.to_string();
    }
    unsafe { clipboard_format_name(fmt) }
        .map(|n| format!("\"{n}\""))
        .unwrap_or_else(|| format!("CF#{fmt}"))
}

pub unsafe fn clipboard_format_name(fmt: u32) -> Option<String> {
    let mut buf = [0u16; 256];
    let n = GetClipboardFormatNameW(fmt, buf.as_mut_ptr(), buf.len() as i32);
    if n <= 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buf[..n as usize]))
}

/// 已打开的剪贴板读到的内容 → 可回写的载荷；无法完整比较的形态返回 None。
///
/// `snapshot` 与「EmptyClipboard 之后的失败回滚」共用这份映射，
/// 避免两条路径对「什么算可恢复」给出不同答案。
pub(crate) fn payload_from_read(read: ClipboardRead) -> Option<ClipboardPayload> {
    let c = match read {
        ClipboardRead::Content { content, .. } => content,
        _ => return None,
    };
    match c.kind.as_str() {
        super::super::super::KIND_IMAGE => c.image.map(|i| ClipboardPayload::Image {
            png: i.png,
            rgba: Some(i.rgba),
            width: i.width,
            height: i.height,
        }),
        super::super::super::KIND_FILES if !c.file_paths.is_empty() => {
            Some(ClipboardPayload::Files {
                paths: c.file_paths,
            })
        }
        super::super::super::KIND_FILES => None,
        _ if !c.text.is_empty() || !c.html.is_empty() => Some(ClipboardPayload::Text {
            text: c.text,
            html: if c.html.is_empty() {
                None
            } else {
                Some(c.html)
            },
        }),
        _ => None,
    }
}
