//! HGLOBAL、流与内容读取。

use super::*;

// ── 有界读取 ───────────────────────────────────────────────

/// `TYMED_HGLOBAL` 读取失败的分类。
///
/// 调用方要据此给出**准确**的错误码：拿不到索引（`Unavailable`）与
/// 内容超限（`TooLarge`）对用户是两件不同的事。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HgError {
    /// 来源没有提供该格式/索引（`DV_E_FORMATETC`）。
    Unavailable,
    /// 来源返回的 TYMED 与请求不符；不能安全释放，直接拒绝。
    WrongTymed,
    /// 数据超过调用方给定的内存上限。
    TooLarge,
    /// 内容为空或无法锁定。
    Empty,
    /// `GetData` 失败于「格式/索引之外」的原因（OOM、存储错误等）。
    Failed,
}

/// `GetData` 是否在说「没有这个格式/索引」。
///
/// `DV_E_LINDEX` 也是同一语义：来源有该格式但没有这个序号。其它错误
/// （如 `E_OUTOFMEMORY`）必须按读取失败处理，不能误报成「来源缺索引」。
pub(crate) fn is_missing_format(code: windows::core::HRESULT) -> bool {
    code == DV_E_FORMATETC || code == DV_E_LINDEX
}

/// 读一个 `TYMED_HGLOBAL` 格式的原始字节；超过 `cap` 直接放弃（不截断，
/// 截断的图片/文件比没有更危险）。
pub(crate) fn read_hglobal(obj: &IDataObject, cf: u16, cap: usize) -> Option<Vec<u8>> {
    // 普通格式（文本/HTML/图片）的 `lindex` 固定为 -1：它不是多条目格式。
    unsafe { read_hglobal_index(obj, cf, -1, cap).ok() }
}

/// 带索引的 `TYMED_HGLOBAL` 读取。
///
/// `FileContents` 是**多条目格式**：`FORMATETC.lindex` 就是虚拟文件在
/// `FileGroupDescriptorW` 里的序号。用 `-1` 去要第 N 个文件会拿到
/// `DV_E_FORMATETC`（或来源的「全部内容」），因此回退路径必须与流路径使用
/// **同一个** `index`。
pub(crate) unsafe fn read_hglobal_index(
    obj: &IDataObject,
    cf: u16,
    index: i32,
    cap: usize,
) -> Result<Vec<u8>, HgError> {
    let fmt = FORMATETC {
        cfFormat: cf,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: index,
        tymed: TYMED_HGLOBAL.0 as u32,
    };
    let mut medium = match obj.GetData(&fmt) {
        Ok(m) => m,
        // 来源没提供这个格式/索引是正常情况；其它错误是真正的读取失败。
        Err(e) if is_missing_format(e.code()) => {
            crate::dragdrop::observe::note_read(
                &format_display_name(cf),
                (index >= 0).then_some(index),
                "HGLOBAL",
                None,
                0,
                Some(codes::DRAG_NO_READABLE_CONTENT),
            );
            return Err(HgError::Unavailable);
        }
        Err(_) => {
            crate::dragdrop::observe::note_read(
                &format_display_name(cf),
                (index >= 0).then_some(index),
                "HGLOBAL",
                None,
                0,
                Some(codes::DRAG_PAYLOAD_INVALID),
            );
            return Err(HgError::Failed);
        }
    };
    let actual_tymed = medium.tymed;
    let format_name = format_display_name(cf);
    let left_index = (index >= 0).then_some(index);
    // `GetData` 成功不等于返回的就是请求的 TYMED：OLE 允许来源忽略请求
    // （个别邮件客户端/浏览器扩展会这么做）。此时 `u` 联合体里不是 HGLOBAL，
    // 直接读等同于拿句柄当内存指针——必须先核对。
    //
    // 核对失败时**不能**调用 `ReleaseStgMedium`：它按 `medium.tymed` 释放，
    // 而类型可能被来源谎报，释放动作本身就可能解引用错误指针并崩溃
    // （实测：把 HGLOBAL 谎报成 ISTREAM 会在 ReleaseStgMedium 里 AV）。
    // 这里选择拒绝并泄漏这一个异常 medium：拖入回调崩溃的代价远大于一次泄漏，
    // 且这类来源本身违反 OLE 契约。
    if actual_tymed != TYMED_HGLOBAL.0 as u32 {
        crate::dragdrop::observe::note_read(
            &format_name,
            left_index,
            "HGLOBAL",
            Some(actual_tymed),
            0,
            Some(codes::DRAG_PAYLOAD_INVALID),
        );
        return Err(HgError::WrongTymed);
    }
    let h = medium.u.hGlobal;
    let size = GlobalSize(h);
    if size == 0 {
        crate::dragdrop::observe::note_read(
            &format_name,
            left_index,
            "HGLOBAL",
            Some(actual_tymed),
            0,
            Some(codes::DRAG_NO_READABLE_CONTENT),
        );
        ReleaseStgMedium(&mut medium);
        return Err(HgError::Empty);
    }
    if size > cap {
        crate::dragdrop::observe::note_read(
            &format_name,
            left_index,
            "HGLOBAL",
            Some(actual_tymed),
            0,
            Some(codes::DRAG_SIZE_LIMIT_EXCEEDED),
        );
        ReleaseStgMedium(&mut medium);
        return Err(HgError::TooLarge);
    }
    let ptr = GlobalLock(h);
    if ptr.is_null() {
        crate::dragdrop::observe::note_read(
            &format_name,
            left_index,
            "HGLOBAL",
            Some(actual_tymed),
            0,
            Some(codes::DRAG_NO_READABLE_CONTENT),
        );
        ReleaseStgMedium(&mut medium);
        return Err(HgError::Empty);
    }
    let out = std::slice::from_raw_parts(ptr as *const u8, size).to_vec();
    let _ = GlobalUnlock(h);
    ReleaseStgMedium(&mut medium);
    if out.is_empty() {
        crate::dragdrop::observe::note_read(
            &format_name,
            left_index,
            "HGLOBAL",
            Some(actual_tymed),
            0,
            Some(codes::DRAG_NO_READABLE_CONTENT),
        );
        Err(HgError::Empty)
    } else {
        crate::dragdrop::observe::note_read(
            &format_name,
            left_index,
            "HGLOBAL",
            Some(actual_tymed),
            out.len(),
            None,
        );
        Ok(out)
    }
}

/// 从 `TYMED_ISTREAM` 读取图片字节（有界、检查短读与空流）。
///
/// ChatGPT/浏览器有时把 PNG 只放在流里：`FORMATETC.tymed` 声明 ISTREAM，
/// 必须按实际 `STGMEDIUM.tymed` 读取；不能因为 HGLOBAL 读不到就断定图片不存在。
pub(crate) fn read_stream_index(
    obj: &IDataObject,
    cf: u16,
    index: i32,
    cap: usize,
) -> Result<Vec<u8>, HgError> {
    let fmt = FORMATETC {
        cfFormat: cf,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: index,
        tymed: TYMED_ISTREAM.0 as u32,
    };
    let format_name = format_display_name(cf);
    let left_index = (index >= 0).then_some(index);
    unsafe {
        let mut medium = match obj.GetData(&fmt) {
            Ok(m) => m,
            Err(e) if is_missing_format(e.code()) => {
                crate::dragdrop::observe::note_read(
                    &format_name,
                    left_index,
                    "ISTREAM",
                    None,
                    0,
                    Some(codes::DRAG_NO_READABLE_CONTENT),
                );
                return Err(HgError::Unavailable);
            }
            Err(_) => {
                crate::dragdrop::observe::note_read(
                    &format_name,
                    left_index,
                    "ISTREAM",
                    None,
                    0,
                    Some(codes::DRAG_PAYLOAD_INVALID),
                );
                return Err(HgError::Failed);
            }
        };
        let actual_tymed = medium.tymed;
        if actual_tymed != TYMED_ISTREAM.0 as u32 {
            // 与 HGLOBAL 分支同样的契约违例：不 Release（类型可能谎报）。
            crate::dragdrop::observe::note_read(
                &format_name,
                left_index,
                "ISTREAM",
                Some(actual_tymed),
                0,
                Some(codes::DRAG_PAYLOAD_INVALID),
            );
            return Err(HgError::WrongTymed);
        }
        let held: Option<IStream> = (*medium.u.pstm).clone();
        ReleaseStgMedium(&mut medium);
        let Some(stream) = held else {
            crate::dragdrop::observe::note_read(
                &format_name,
                left_index,
                "ISTREAM",
                Some(actual_tymed),
                0,
                Some(codes::DRAG_NO_READABLE_CONTENT),
            );
            return Err(HgError::Empty);
        };
        let mut out = Vec::new();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let mut read: u32 = 0;
            let hr = stream.Read(
                buf.as_mut_ptr() as *mut _,
                buf.len() as u32,
                Some(&mut read),
            );
            if hr.is_err() {
                crate::dragdrop::observe::note_read(
                    &format_name,
                    left_index,
                    "ISTREAM",
                    Some(actual_tymed),
                    out.len(),
                    Some(codes::DRAG_PAYLOAD_INVALID),
                );
                return Err(HgError::Failed);
            }
            if read == 0 {
                break;
            }
            out.extend_from_slice(&buf[..read as usize]);
            if out.len() > cap {
                crate::dragdrop::observe::note_read(
                    &format_name,
                    left_index,
                    "ISTREAM",
                    Some(actual_tymed),
                    out.len(),
                    Some(codes::DRAG_SIZE_LIMIT_EXCEEDED),
                );
                return Err(HgError::TooLarge);
            }
        }
        if out.is_empty() {
            crate::dragdrop::observe::note_read(
                &format_name,
                left_index,
                "ISTREAM",
                Some(actual_tymed),
                0,
                Some(codes::DRAG_NO_READABLE_CONTENT),
            );
            Err(HgError::Empty)
        } else {
            crate::dragdrop::observe::note_read(
                &format_name,
                left_index,
                "ISTREAM",
                Some(actual_tymed),
                out.len(),
                None,
            );
            Ok(out)
        }
    }
}

/// 同 [`read_hglobal`]，但只取前 `cap` 字节（允许来源分配得比实际数据大）。
///
/// 只给「读头部即可判定」的结构使用：`FileGroupDescriptorW` 的缓冲区大小由
/// 来源决定，常见实现会一次分配整块内存（4 + 592×N）或对齐到更大容量；
/// 若按「超过上限就整块放弃」，描述符会在分类阶段被判成「没有虚拟文件」，
/// 附件随即被同批的 HTML/文本旁路格式顶替——静默丢内容。这里只读头部，
/// 解析器仍会按实际长度报 `Truncated`/`TooMany`。
pub(crate) fn read_hglobal_prefix(obj: &IDataObject, cf: u16, cap: usize) -> Option<Vec<u8>> {
    let fmt = FORMATETC {
        cfFormat: cf,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
    };
    unsafe {
        let mut medium = match obj.GetData(&fmt) {
            Ok(m) => m,
            Err(e) if e.code() == DV_E_FORMATETC => return None,
            Err(_) => return None,
        };
        if medium.tymed != TYMED_HGLOBAL.0 as u32 {
            // 同上：temed 被来源谎报时，ReleaseStgMedium 本身不安全，拒绝并放弃。
            return None;
        }
        let h = medium.u.hGlobal;
        let size = GlobalSize(h) as usize;
        if size == 0 {
            ReleaseStgMedium(&mut medium);
            return None;
        }
        let take = size.min(cap);
        let ptr = GlobalLock(h);
        if ptr.is_null() {
            ReleaseStgMedium(&mut medium);
            return None;
        }
        let out = std::slice::from_raw_parts(ptr as *const u8, take).to_vec();
        let _ = GlobalUnlock(h);
        ReleaseStgMedium(&mut medium);
        Some(out)
    }
}

/// UTF-16 / UTF-8 自动判别（含 BOM）。
pub(crate) fn decode_text_bytes(raw: &[u8]) -> Option<String> {
    if raw.len() >= 2 && raw[0] == 0xFF && raw[1] == 0xFE {
        let units: Vec<u16> = raw[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return Some(
            String::from_utf16_lossy(&units)
                .trim_end_matches('\0')
                .to_string(),
        );
    }
    // UTF-16LE 的强信号：偶数长度，且至少一半的**高字节**为 0。
    // 旧判据是「零字节数 > 总长/4」，会把短 ASCII（如 "abc\0\0"）误判成 UTF-16。
    let pairs = raw.len() / 2;
    let odd_zeros = raw.chunks_exact(2).filter(|c| c[1] == 0).count();
    if raw.len() % 2 == 0 && pairs >= 2 && odd_zeros * 2 >= pairs {
        let units: Vec<u16> = raw
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return Some(
            String::from_utf16_lossy(&units)
                .trim_end_matches('\0')
                .to_string(),
        );
    }
    match std::str::from_utf8(raw) {
        Ok(s) => Some(s.trim_end_matches('\0').to_string()),
        Err(_) => {
            // 不是合法 UTF-8：偶数长度时优先按 UTF-16LE 解（无 BOM 的中文
            // CF_UNICODETEXT 常见）；出现替换字符说明猜错，退回 lossy UTF-8。
            if raw.len() % 2 == 0 {
                let units: Vec<u16> = raw
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .collect();
                let text = String::from_utf16_lossy(&units);
                if !text.contains('\u{FFFD}') {
                    return Some(text.trim_end_matches('\0').to_string());
                }
            }
            Some(
                String::from_utf8_lossy(raw)
                    .trim_end_matches('\0')
                    .to_string(),
            )
        }
    }
}

/// `HTML Format` 有一段 `Version:/StartHTML:` 头，真 HTML 从 `StartHTML` 偏移开始。
pub(crate) fn strip_html_header(raw: &str) -> &str {
    if !raw.starts_with("Version:") {
        return raw;
    }
    let Some(pos) = raw.find("StartHTML:") else {
        return raw;
    };
    let digits: String = raw[pos + "StartHTML:".len()..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    match digits.parse::<usize>() {
        // `get` 而不是直接切片：StartHTML 是**字节**偏移，来源给出越界或落在
        // 多字节字符中间的偏移时，直接 `&raw[offset..]` 会 panic。拖入回调里
        // 任何 panic 都会打断 OLE 拖放，宁可退回原文也不崩。
        Ok(offset) if offset >= pos => raw.get(offset..).unwrap_or(raw),
        _ => raw,
    }
}

/// CF_HDROP：解析 `DROPFILES` 头 + UTF-16 路径列表。
///
/// 不用 `DragFinish`：这块 HGLOBAL 的所有权在 `STGMEDIUM` 上，
/// 两条释放路径同时用会双重释放。
pub(crate) fn read_hdrop(obj: &IDataObject) -> Option<Vec<String>> {
    let raw = read_hglobal(obj, CF_HDROP.0, 32 * 1024 * 1024)?;
    let paths = parse_hdrop_bytes(&raw);
    if paths.is_empty() {
        None
    } else {
        Some(paths)
    }
}

/// `DROPFILES` 的纯字节解析（无 COM 依赖，可直接单测）。
///
/// 只读路径**字符串**，不 stat 任何路径：有效性判断交给分类层，
/// 这里绝不因为「看起来不像文件」而丢掉真实来源的数据。
pub(crate) fn parse_hdrop_bytes(raw: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    if raw.len() < std::mem::size_of::<DROPFILES>() {
        return out;
    }
    let header = unsafe { std::ptr::read_unaligned(raw.as_ptr() as *const DROPFILES) };
    let offset = header.pFiles as usize;
    // 偏移必须在头部之后、缓冲区内：越界说明数据被截断，直接放弃整批。
    if offset < std::mem::size_of::<DROPFILES>() || offset >= raw.len() {
        return out;
    }
    if header.fWide.0 != 0 {
        let mut units: Vec<u16> = Vec::new();
        let mut cursor = offset;
        while cursor + 1 < raw.len() {
            let unit = u16::from_le_bytes([raw[cursor], raw[cursor + 1]]);
            cursor += 2;
            if unit == 0 {
                if units.is_empty() {
                    break;
                }
                out.push(String::from_utf16_lossy(&units));
                units.clear();
                if out.len() >= 500 {
                    break;
                }
            } else {
                units.push(unit);
            }
        }
        if !units.is_empty() && out.len() < 500 {
            out.push(String::from_utf16_lossy(&units));
        }
    } else {
        for chunk in raw[offset..].split(|b| *b == 0) {
            if chunk.is_empty() {
                break;
            }
            out.push(String::from_utf8_lossy(chunk).into_owned());
            if out.len() >= 500 {
                break;
            }
        }
    }
    out
}

/// 描述符数量：只解析头部，供 `enter` 探测用。
///
/// 只读 4 字节数量头：`DragOver` 每次都会走到这里，没必要为计数复制整组描述符
/// （完整缓冲区由 `collect_virtual` 在 Drop 阶段按 `4 + 592×N` 读取）。
pub(crate) fn read_descriptor_count(obj: &IDataObject, formats: &[(u16, String)]) -> usize {
    let Some(id) = formats
        .iter()
        .find(|(_, n)| n.eq_ignore_ascii_case("FileGroupDescriptorW"))
        .map(|(id, _)| *id)
    else {
        return 0;
    };
    match read_hglobal_prefix(obj, id, 4) {
        Some(raw) if raw.len() >= 4 => {
            // 只用于提示的计数：恶意/损坏头可能给出 u32::MAX，先按项目上限收敛，
            // 避免进入/悬停时界面出现荒谬数字；Drop 阶段仍会按 TooMany 明确拒绝。
            (u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize).min(MAX_ITEMS)
        }
        _ => 0,
    }
}

/// 图片 HGLOBAL 读取失败 → 稳定码。
///
/// 旧实现把所有失败都映射成 `DRAG_SIZE_LIMIT_EXCEEDED`：来源返回空块/TYMED
/// 违约时，用户会看到「超过大小上限」这种错误解释。现在按原因区分。
pub(crate) fn image_read_error(error: HgError) -> &'static str {
    match error {
        HgError::TooLarge => codes::DRAG_SIZE_LIMIT_EXCEEDED,
        HgError::WrongTymed => codes::DRAG_PAYLOAD_INVALID,
        HgError::Unavailable | HgError::Empty | HgError::Failed => codes::DRAG_NO_READABLE_CONTENT,
    }
}

/// 读图片格式（`lindex=-1`）并保留失败原因。
pub(crate) fn read_image_hglobal(
    obj: &IDataObject,
    cf: u16,
    cap: usize,
) -> Result<Vec<u8>, HgError> {
    unsafe { read_hglobal_index(obj, cf, -1, cap) }
}

/// Drop 阶段读取图片字节并统一转 PNG。
pub(crate) fn read_image(
    obj: &IDataObject,
    source: ImageSource,
) -> Result<(Vec<u8>, u32, u32), &'static str> {
    match source {
        ImageSource::Png => {
            let id = format_id("PNG")
                .or_else(|| format_id("image/png"))
                .ok_or(codes::DRAG_FORMAT_UNSUPPORTED)?;
            // 先试 HGLOBAL（浏览器最常见），再试 ISTREAM（部分 OLE 来源只给流）。
            // 两种都失败时保留更具体的原因：超限优先于「没有可用内容」。
            let raw = match read_image_hglobal(obj, id as u16, MAX_IMAGE_BYTES as usize) {
                Ok(raw) => raw,
                Err(hg_error) => {
                    match read_stream_index(obj, id as u16, -1, MAX_IMAGE_BYTES as usize) {
                        Ok(raw) => raw,
                        Err(stream_error) => {
                            return Err(image_read_error(if hg_error == HgError::TooLarge {
                                hg_error
                            } else {
                                stream_error
                            }))
                        }
                    }
                }
            };
            // 真正解码一遍：魔数、MIME、尺寸、数据完整性都在这一步被验证。
            let (rgba, w, h) =
                decode_png_rgba(&raw).map_err(|_| codes::DRAG_IMAGE_DECODE_FAILED)?;
            if !within_image_limits(w as usize, h as usize) {
                return Err(codes::DRAG_SIZE_LIMIT_EXCEEDED);
            }
            let png = encode_png(&rgba, w, h).map_err(|_| codes::DRAG_IMAGE_DECODE_FAILED)?;
            Ok((png, w, h))
        }
        ImageSource::Dib => {
            // DIBV5 优先（带 alpha），退回 CF_DIB。第一个格式不可用时才尝试第二个；
            // 两个都失败时保留第二个（更通用）的准确原因。
            let raw = match read_image_hglobal(obj, 17, MAX_IMAGE_BYTES as usize) {
                Ok(raw) => raw,
                Err(_) => read_image_hglobal(obj, 8, MAX_IMAGE_BYTES as usize)
                    .map_err(image_read_error)?,
            };
            let (rgba, w, h) = dib_to_rgba(&raw).ok_or(codes::DRAG_IMAGE_DECODE_FAILED)?;
            if !within_image_limits(w as usize, h as usize) {
                return Err(codes::DRAG_SIZE_LIMIT_EXCEEDED);
            }
            let png = encode_png(&rgba, w, h).map_err(|_| codes::DRAG_IMAGE_DECODE_FAILED)?;
            Ok((png, w, h))
        }
    }
}

// ── 虚拟文件 ───────────────────────────────────────────────

pub(crate) fn collect_virtual(
    obj: &IDataObject,
    expected: usize,
    _dir: &Path,
    pending: &mut Vec<Pending>,
    failures: &mut Vec<PayloadFailure>,
    skipped: &mut usize,
) {
    let Some(fd_id) = format_id("FileGroupDescriptorW") else {
        *skipped += 1;
        failures.push(PayloadFailure {
            code: codes::DRAG_FORMAT_UNSUPPORTED.into(),
            scope: "format".into(),
            format: Some("FileGroupDescriptor".into()),
            reason: "来源只提供 ANSI 描述符（暂不支持）".into(),
        });
        return;
    };
    let Some(raw) = read_hglobal_prefix(obj, fd_id as u16, 4 + MAX_ITEMS * FILEDESCRIPTORW_LEN)
    else {
        *skipped += 1;
        failures.push(PayloadFailure {
            code: codes::DRAG_PAYLOAD_INVALID.into(),
            scope: "virtual-file".into(),
            format: Some("FileGroupDescriptorW".into()),
            reason: "虚拟文件描述符读取失败".into(),
        });
        return;
    };
    let group = match parse_file_group_descriptor_w(&raw) {
        Ok(g) => g,
        Err(e) => {
            // 整组都不可用：按数量头计入 skipped（不是只算 1 项），部分成功报告才准确。
            *skipped += expected.max(1);
            failures.push(PayloadFailure {
                code: match e {
                    DescError::TooMany => codes::DRAG_TOO_MANY_ITEMS,
                    DescError::Truncated => codes::DRAG_PAYLOAD_INVALID,
                }
                .into(),
                scope: "virtual-file".into(),
                format: Some("FileGroupDescriptorW".into()),
                reason: e.reason().into(),
            });
            return;
        }
    };
    *skipped += group.skipped;
    let total_declared: u64 = group.files.iter().filter_map(|f| f.size).sum();
    if total_declared > MAX_VIRTUAL_TOTAL_BYTES {
        *skipped += group.files.len();
        failures.push(PayloadFailure {
            code: codes::DRAG_SIZE_LIMIT_EXCEEDED.into(),
            scope: "virtual-file".into(),
            format: None,
            reason: "虚拟文件总量超过单次上限".into(),
        });
        return;
    }
    let _ = expected;

    let Some(fc_id) = format_id("FileContents") else {
        *skipped += group.files.len();
        failures.push(PayloadFailure {
            code: codes::DRAG_VIRTUAL_FILE_READ_FAILED.into(),
            scope: "virtual-file".into(),
            format: Some("FileContents".into()),
            reason: "来源没有提供文件内容流".into(),
        });
        return;
    };

    // 内存块不能流式写盘，必须在 `Drop` 回调里整块复制：除单条上限外还要有
    // 本批总量预算，否则 32 条 × 64MB 会让主线程一次持有 2GB。
    let mut memory_total: u64 = 0;
    for desc in &group.files {
        // 索引必须来自**原始描述符序号**：空名/目录/超限条目被跳过后，
        // `group.files` 的下标会前移，用过滤后下标会读错文件内容。
        match obtain_content(obj, fc_id as u16, desc.original_index as i32) {
            Ok(Content::Stream(cookie)) => pending.push(Pending::Stream {
                name: desc.name.clone(),
                declared: desc.size,
                cookie,
            }),
            Ok(Content::Bytes(mut bytes)) => {
                // 描述符声明的长度是上界：HGLOBAL 的块大小可能带尾部填充。
                if let Some(declared) = desc.size {
                    if bytes.len() as u64 > declared {
                        bytes.truncate(declared as usize);
                    }
                }
                if exceeds_memory_budget(memory_total, bytes.len() as u64) {
                    *skipped += 1;
                    failures.push(PayloadFailure {
                        code: codes::DRAG_MEMORY_CONTENT_TOO_LARGE.into(),
                        scope: "virtual-file".into(),
                        format: Some(desc.name.clone()),
                        reason: format!(
                            "{}（单次内存数据总量上限 {} MB）",
                            codes::message(codes::DRAG_MEMORY_CONTENT_TOO_LARGE),
                            MAX_MEMORY_TOTAL_BYTES / (1024 * 1024)
                        ),
                    });
                    continue;
                }
                memory_total = memory_total.saturating_add(bytes.len() as u64);
                pending.push(Pending::Bytes {
                    name: desc.name.clone(),
                    bytes,
                    kind: StagedKind::VirtualFile,
                    mime: mime_for(&desc.name),
                    width: None,
                    height: None,
                });
            }
            Err(e) => {
                *skipped += 1;
                let code = e.code();
                let reason = match e {
                    ContentError::IndexUnavailable => {
                        // 序号只是计数，不是内容，可以安全写进诊断。
                        // 用**原始**序号，用户/日志才能对应来源里的第几项。
                        format!(
                            "{}（第 {} 项）",
                            codes::message(code),
                            desc.original_index + 1
                        )
                    }
                    ContentError::TooLargeForMemory => format!(
                        "{}（{} MB）",
                        codes::message(code),
                        MAX_MEMORY_CONTENT_BYTES / (1024 * 1024)
                    ),
                    ContentError::ReadFailed => codes::message(code).into(),
                };
                failures.push(PayloadFailure {
                    code: code.to_string(),
                    scope: "virtual-file".into(),
                    format: Some(desc.name.clone()),
                    reason,
                });
            }
        }
    }
}

/// 单次拖入的内存数据总量预算（纯函数，便于单测）。
pub(crate) fn exceeds_memory_budget(total: u64, next: u64) -> bool {
    total.saturating_add(next) > MAX_MEMORY_TOTAL_BYTES
}

pub(crate) fn mime_for(name: &str) -> Option<String> {
    let ext = name.rsplit('.').next()?.to_ascii_lowercase();
    Some(
        match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "pdf" => "application/pdf",
            "txt" => "text/plain",
            "zip" => "application/zip",
            _ => "application/octet-stream",
        }
        .to_string(),
    )
}

pub(crate) enum Content {
    /// 已注册进 GIT 的流（cookie 交给后台线程取用）。
    Stream(u32),
    /// 来源只支持 `TYMED_HGLOBAL` 时直接拿到的字节。
    Bytes(Vec<u8>),
}

/// 内容获取失败的原因（映射到稳定错误码，便于诊断与用户反馈）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ContentError {
    /// 描述符声明了这一项，但 `FileContents` 给不出该索引（lindex 不匹配/缺失）。
    IndexUnavailable,
    /// 来源只提供内存块，且超过安全读取上限。
    TooLargeForMemory,
    /// 读取失败（空内容、GIT 注册失败、TYMED 违约等）。
    ReadFailed,
}

impl ContentError {
    fn code(self) -> &'static str {
        match self {
            ContentError::IndexUnavailable => codes::DRAG_VIRTUAL_INDEX_INVALID,
            ContentError::TooLargeForMemory => codes::DRAG_MEMORY_CONTENT_TOO_LARGE,
            ContentError::ReadFailed => codes::DRAG_VIRTUAL_FILE_READ_FAILED,
        }
    }
}

/// `GetData(FileContents, lindex=i)`：优先 `TYMED_ISTREAM`，退回 `TYMED_HGLOBAL`。
/// **必须在 `Drop` 调用内执行**（OLE 契约）。
///
/// 两条路径都用**同一个 `index`**：`lindex` 是虚拟文件的序号，`-1`（旧实现
/// 的回退值）在多文件来源里拿不到第 i 个文件。
pub(crate) fn obtain_content(
    obj: &IDataObject,
    cf: u16,
    index: i32,
) -> Result<Content, ContentError> {
    let stream_fmt = FORMATETC {
        cfFormat: cf,
        ptd: std::ptr::null_mut(),
        dwAspect: DVASPECT_CONTENT.0,
        lindex: index,
        tymed: TYMED_ISTREAM.0 as u32,
    };
    unsafe {
        match obj.GetData(&stream_fmt) {
            Ok(mut medium) => {
                let tymed = medium.tymed;
                if tymed == TYMED_ISTREAM.0 as u32 && medium.u.pstm.is_some() {
                    // `STGMEDIUM_0.pstm` 是 `ManuallyDrop<Option<IStream>>`：clone 会 AddRef，
                    // 于是我们持有一份独立引用；ReleaseStgMedium 释放的是 medium 自己那份。
                    let held: Option<IStream> = (*medium.u.pstm).clone();
                    let registered = held.as_ref().and_then(register_stream);
                    drop(held);
                    ReleaseStgMedium(&mut medium);
                    return match registered {
                        Some(cookie) => Ok(Content::Stream(cookie)),
                        None => Err(ContentError::ReadFailed),
                    };
                }
                if tymed == TYMED_HGLOBAL.0 as u32 {
                    // 来源无视了 TYMED 请求，但**如实**返回了 HGLOBAL：
                    // 内容确实在内存块里，按同一个索引读出来即可（不是错误）。
                    let bytes = take_hglobal_bytes(medium, MAX_MEMORY_CONTENT_BYTES as usize)?;
                    return Ok(Content::Bytes(bytes));
                }
                // 谎报/其它类型：**不**调用 ReleaseStgMedium（见 read_hglobal_index 注释），
                // 拒绝并放弃这一个 medium。
                //
                // 已知残余风险：如果来源把 HGLOBAL 谎报成 TYMED_ISTREAM 并给出非空
                // `pstm`，这里无法安全识别——校验 `pstm` 是否为真接口指针只能靠
                // 调用它（AddRef），而对假指针调用就已经 AV。OLE 没有可靠的
                // 「这个指针是不是接口」API，因此 ISTREAM 分支**依赖来源遵守契约**；
                // 只支持内存块的正常来源会返回 `tymed=HGLOBAL`（已正确处理）。
                // 见 report.md「D. 剩余风险」。
                return Err(ContentError::ReadFailed);
            }
            // 流不可用：退回内存块。只有「流」与「内存块」都说格式/索引不存在，
            // 才能确定是 lindex 不匹配（而不是读取失败）。
            Err(e) => fallback_to_hglobal(obj, cf, index, is_missing_format(e.code())),
        }
    }
}

/// 流路径不可用时的内存块回退：**必须沿用同一个 `lindex`**。
pub(crate) fn fallback_to_hglobal(
    obj: &IDataObject,
    cf: u16,
    index: i32,
    stream_unavailable: bool,
) -> Result<Content, ContentError> {
    match unsafe { read_hglobal_index(obj, cf, index, MAX_MEMORY_CONTENT_BYTES as usize) } {
        Ok(bytes) => Ok(Content::Bytes(bytes)),
        Err(HgError::TooLarge) => Err(ContentError::TooLargeForMemory),
        Err(HgError::Unavailable) if stream_unavailable => Err(ContentError::IndexUnavailable),
        Err(_) => Err(ContentError::ReadFailed),
    }
}

/// 从一个**已核对**为 `TYMED_HGLOBAL` 的 medium 里复制字节并释放它。
///
/// 调用方保证 `medium.tymed == TYMED_HGLOBAL`：只有这种情形下
/// `ReleaseStgMedium` 才是安全的。
unsafe fn take_hglobal_bytes(
    mut medium: windows::Win32::System::Com::STGMEDIUM,
    cap: usize,
) -> Result<Vec<u8>, ContentError> {
    let h = medium.u.hGlobal;
    let size = GlobalSize(h);
    if size == 0 {
        ReleaseStgMedium(&mut medium);
        return Err(ContentError::ReadFailed);
    }
    if size > cap {
        ReleaseStgMedium(&mut medium);
        return Err(ContentError::TooLargeForMemory);
    }
    let ptr = GlobalLock(h);
    if ptr.is_null() {
        ReleaseStgMedium(&mut medium);
        return Err(ContentError::ReadFailed);
    }
    let out = std::slice::from_raw_parts(ptr as *const u8, size).to_vec();
    let _ = GlobalUnlock(h);
    ReleaseStgMedium(&mut medium);
    if out.is_empty() {
        Err(ContentError::ReadFailed)
    } else {
        Ok(out)
    }
}

/// 进程内 GIT 实例（每个 apartment 一个；cookie 进程内通用）。
pub(crate) fn git() -> Option<IGlobalInterfaceTable> {
    // CLSID_StdGlobalInterfaceTable = {00000323-0000-0000-C000-000000000046}
    //
    // 这个值取自本机 uuid.lib 的 COFF 符号表（CLSID_StdGlobalInterfaceTable
    // 的 16 字节定义），不是手抄：早前写成 0000033C 时 CoCreateInstance 返回
    // E_NOINTERFACE，git() 恒为 None，**所有虚拟文件都会被读成
    // DRAG_VIRTUAL_FILE_READ_FAILED**。受控 OLE 测试（ole_test_source）覆盖了
    // 这条路径，改错会立刻失败。
    let clsid = GUID::from_u128(0x0000_0323_0000_0000_c000_0000_0000_0046);
    unsafe { CoCreateInstance::<_, IGlobalInterfaceTable>(&clsid, None, CLSCTX_INPROC_SERVER).ok() }
}

pub(crate) fn register_stream(stream: &IStream) -> Option<u32> {
    let git = git()?;
    unsafe { git.RegisterInterfaceInGlobal(stream, &IStream::IID).ok() }
}

/// 撤销一个未消费的 GIT cookie（取消 / 会话被放弃时必须调用）。
pub(crate) fn revoke_cookie(cookie: u32) {
    if let Some(git) = git() {
        let _ = unsafe { git.RevokeInterfaceFromGlobal(cookie) };
    }
}
