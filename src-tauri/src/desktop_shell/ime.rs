//! 桌面壳层输入法面板：枚举当前用户已安装的键盘布局、读取前台窗口当前布局，
//! 并向前台窗口投递 `WM_INPUTLANGCHANGEREQUEST` 切换输入法。
//!
//! 只读取真实的键盘布局注册表项与 Win32 状态；读取失败时返回 `available=false`
//! 并附带原因，不伪造布局或候选词。

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ImeLayout {
    /// 键盘布局句柄（十六进制字符串，作为不透明标识回传给 `set_layout`）。
    pub hkl: String,
    /// 系统显示的布局名称（优先取 `Layout Display Name` 的本地化资源文本）。
    pub name: String,
    /// 胶囊与徽标使用的语言简写（中 / 英 / 日 / 한 / 文）。
    pub short: String,
    /// 语言 ID（低 16 位 LANGID）。
    pub lang_id: u16,
    pub active: bool,
}

/// 输入法转换模式（中/英、全/半角、中文/英文标点）；只读真实 IME 状态，不伪造。
#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct ImeConversionState {
    /// 是否成功读取到前台窗口的 IME 转换模式。
    pub available: bool,
    /// 原始 conversion mode 位域（诊断用）。
    pub mode: u32,
    /// 中文模式（IME_CMODE_NATIVE）。
    pub chinese: bool,
    /// 全角（IME_CMODE_FULLSHAPE）。
    pub fullshape: bool,
    /// 中文标点（IME_CMODE_SYMBOL）。
    pub symbol: bool,
    pub message: Option<String>,
}

/// 当前前台输入法的候选词快照（经 Win32 IMM32 读取真实输入上下文）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct ImeCandidateState {
    /// 是否读取到了候选词列表。
    pub available: bool,
    /// 当前输入串（未上屏的拼音/编码）。
    pub composition: String,
    pub candidates: Vec<String>,
    /// 当前高亮候选在列表中的下标（越界时为 0）。
    pub selected_index: usize,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct ImeState {
    pub available: bool,
    pub current_hkl: String,
    pub current_name: String,
    pub current_short: String,
    pub layouts: Vec<ImeLayout>,
    /// 当前前台窗口输入法的转换模式（中/英、全/半角、标点）。
    pub conversion: ImeConversionState,
    /// 当前前台窗口输入法的真实候选词。
    pub candidates: ImeCandidateState,
    /// 不可用或读取失败时的中文原因（可用时为空）。
    pub message: Option<String>,
}

const IME_CMODE_NATIVE: u32 = 0x0001;
const IME_CMODE_FULLSHAPE: u32 = 0x0008;
const IME_CMODE_SYMBOL: u32 = 0x0400;
const WM_IME_CONTROL: u32 = 0x0283;
const IMC_GETCONVERSIONMODE: usize = 0x0001;
const IMC_SETCONVERSIONMODE: usize = 0x0002;

/// 纯函数：把 IME conversion mode 位域解码为中/英、全/半角、标点开关。
pub fn decode_conversion_mode(mode: u32) -> ImeConversionState {
    ImeConversionState {
        available: true,
        mode,
        chinese: mode & IME_CMODE_NATIVE != 0,
        fullshape: mode & IME_CMODE_FULLSHAPE != 0,
        symbol: mode & IME_CMODE_SYMBOL != 0,
        message: None,
    }
}

/// 纯函数：按开关名翻转对应 IME conversion mode 位；未知名称返回错误。
pub fn toggle_conversion_mode(mode: u32, toggle: &str) -> Result<u32, String> {
    let bit = match toggle.trim() {
        "chinese" => IME_CMODE_NATIVE,
        "fullshape" => IME_CMODE_FULLSHAPE,
        "symbol" => IME_CMODE_SYMBOL,
        other => return Err(format!("未知的输入法模式：{other}")),
    };
    Ok(mode ^ bit)
}

/// 纯函数：HKL 数值 → 前端使用的十六进制标识。
pub fn format_hkl(raw: usize) -> String {
    format!("0x{raw:X}")
}

/// 纯函数：解析前端回传的 HKL 标识；非法或为 0 时返回 None。
pub fn parse_hkl(value: &str) -> Option<usize> {
    let trimmed = value.trim();
    let hex = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))?;
    if hex.is_empty() || hex.len() > 16 {
        return None;
    }
    usize::from_str_radix(hex, 16).ok().filter(|raw| *raw != 0)
}

/// 纯函数：HKL 的高 16 位 KLID → 注册表键盘布局键名（8 位小写十六进制）。
pub fn layout_registry_key(raw: usize) -> String {
    format!("{:08x}", (raw >> 16) & 0xFFFF)
}

/// 纯函数：按语言 ID 给出简短输入态标记（与托盘胶囊保持一致）。
pub fn short_label(lang_id: u16) -> &'static str {
    match lang_id {
        0x0804 | 0x0404 | 0x0C04 | 0x1004 | 0x1404 => "中",
        0x0411 => "日",
        0x0412 => "한",
        0x0409 | 0x0809 | 0x0C09 | 0x1009 | 0x1409 | 0x1809 | 0x1C09 | 0x2009 | 0x2409 | 0x2809
        | 0x2C09 | 0x3009 | 0x3409 => "英",
        _ => "文",
    }
}

/// 纯函数：注册表缺项或间接字符串解析失败时的中文回退名。
pub fn fallback_layout_name(lang_id: u16) -> &'static str {
    match lang_id {
        0x0804 => "中文（简体）",
        0x0404 => "中文（繁体，台湾）",
        0x0C04 => "中文（繁体，香港）",
        0x1004 => "中文（简体，新加坡）",
        0x1404 => "中文（繁体，澳门）",
        0x0411 => "日语",
        0x0412 => "韩语",
        0x0409 => "英语（美国）",
        0x0809 => "英语（英国）",
        0x0407 => "德语",
        0x040C => "法语",
        0x0C0A => "西班牙语",
        0x0413 => "荷兰语",
        0x0416 => "葡萄牙语（巴西）",
        0x0419 => "俄语",
        _ => "键盘布局",
    }
}

/// 纯函数：合并已安装布局与当前布局（当前布局不在系统列表中时置顶补齐），去重并标记唯一激活项。
pub fn build_layouts(
    installed: &[usize],
    current: usize,
    name_for: &dyn Fn(usize) -> String,
) -> Vec<ImeLayout> {
    let mut ordered: Vec<usize> = installed.to_vec();
    if current != 0 && !ordered.contains(&current) {
        ordered.insert(0, current);
    }
    let mut seen: Vec<usize> = Vec::new();
    let mut layouts: Vec<ImeLayout> = Vec::new();
    for raw in ordered {
        if raw == 0 || seen.contains(&raw) {
            continue;
        }
        seen.push(raw);
        let lang_id = (raw & 0xFFFF) as u16;
        layouts.push(ImeLayout {
            hkl: format_hkl(raw),
            name: name_for(raw),
            short: short_label(lang_id).to_string(),
            lang_id,
            active: raw == current,
        });
    }
    layouts
}

/// 纯函数：解析 `CANDIDATELIST` 原始字节（偏移为相对结构体起点的 UTF-16LE 偏移）。
/// 越界、未对齐或空字符串的候选会被跳过，绝不读取缓冲区之外的内存。
pub fn parse_candidate_list(data: &[u8]) -> (Vec<String>, usize) {
    if data.len() < 24 {
        return (Vec::new(), 0);
    }
    let read_u32 = |offset: usize| -> Option<u32> {
        let bytes = data.get(offset..offset + 4)?;
        Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    };
    let (Some(declared_size), Some(count), Some(selection)) =
        (read_u32(0), read_u32(8), read_u32(12))
    else {
        return (Vec::new(), 0);
    };
    let limit = (declared_size as usize).min(data.len());
    let count = (count as usize).min(64);
    let mut candidates = Vec::new();
    for index in 0..count {
        let Some(offset) = read_u32(24 + index * 4) else {
            break;
        };
        let start = offset as usize;
        if start >= limit {
            continue;
        }
        let mut units: Vec<u16> = Vec::new();
        let mut cursor = start;
        while cursor + 2 <= limit {
            let unit = u16::from_le_bytes([data[cursor], data[cursor + 1]]);
            cursor += 2;
            if unit == 0 {
                break;
            }
            units.push(unit);
        }
        if units.is_empty() || cursor > limit {
            continue;
        }
        candidates.push(String::from_utf16_lossy(&units));
    }
    let selected = (selection as usize).min(candidates.len().saturating_sub(1));
    (candidates, selected)
}

/// 纯函数：把输入串和候选词列表组装为对外的候选词状态（空候选时给出如实降级原因）。
pub fn build_candidate_state(
    composition: String,
    candidates: Vec<String>,
    selected_index: usize,
) -> ImeCandidateState {
    if candidates.is_empty() {
        let message = if composition.trim().is_empty() {
            "当前输入法未向系统提供候选词列表（新式输入法通常由自身绘制候选窗）".to_string()
        } else {
            format!("已读取到输入串「{composition}」，当前输入法未向系统提供候选词列表")
        };
        return ImeCandidateState {
            available: false,
            composition,
            candidates,
            selected_index: 0,
            message: Some(message),
        };
    }
    let selected_index = selected_index.min(candidates.len() - 1);
    ImeCandidateState {
        available: true,
        composition,
        candidates,
        selected_index,
        message: None,
    }
}

/// 读取前台窗口输入法的真实候选词（Win32 IMM32 输入上下文）；新式 TSF 输入法不暴露列表时如实降级。
pub fn candidate_state() -> ImeCandidateState {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::Input::Ime::{
            ImmGetCandidateListCountW, ImmGetCandidateListW, ImmGetCompositionStringW, ImmGetContext,
            ImmReleaseContext, GCS_COMPSTR,
        };
        const GCS_COMPSTR_FLAG: u32 = GCS_COMPSTR;
        let Some(target) = target_window() else {
            return ImeCandidateState {
                message: Some("当前没有可读取输入法状态的前台窗口".into()),
                ..ImeCandidateState::default()
            };
        };
        let hwnd = target as HWND;
        let himc = unsafe { ImmGetContext(hwnd) };
        if himc.is_null() {
            return ImeCandidateState {
                message: Some("当前前台窗口未提供可读取的输入法上下文".into()),
                ..ImeCandidateState::default()
            };
        }
        let composition = unsafe {
            let bytes = ImmGetCompositionStringW(himc, GCS_COMPSTR_FLAG, std::ptr::null_mut(), 0);
            if bytes <= 0 {
                String::new()
            } else {
                let units = (bytes as usize) / 2;
                let mut buffer = vec![0u16; units];
                let copied = ImmGetCompositionStringW(
                    himc,
                    GCS_COMPSTR_FLAG,
                    buffer.as_mut_ptr() as *mut _,
                    bytes as u32,
                );
                if copied <= 0 {
                    String::new()
                } else {
                    let len = (copied as usize / 2).min(units);
                    String::from_utf16_lossy(&buffer[..len]).trim_end_matches('\0').to_string()
                }
            }
        };
        let (candidates, selected) = unsafe {
            let mut total_bytes: u32 = 0;
            let _ = ImmGetCandidateListCountW(himc, &mut total_bytes);
            let size = ImmGetCandidateListW(himc, 0, std::ptr::null_mut(), 0);
            if size == 0 {
                (Vec::new(), 0)
            } else {
                let mut buffer = vec![0u8; size as usize];
                let written = ImmGetCandidateListW(
                    himc,
                    0,
                    buffer.as_mut_ptr() as *mut _,
                    size,
                );
                if written == 0 {
                    (Vec::new(), 0)
                } else {
                    buffer.truncate(written.min(size) as usize);
                    parse_candidate_list(&buffer)
                }
            }
        };
        unsafe { ImmReleaseContext(hwnd, himc) };
        build_candidate_state(composition, candidates, selected)
    }
    #[cfg(not(windows))]
    {
        ImeCandidateState {
            available: false,
            message: Some("输入法候选词读取仅支持 Windows".into()),
            ..ImeCandidateState::default()
        }
    }
}

#[cfg(windows)]
fn resolve_indirect_string(value: &str) -> Option<String> {
    if !value.starts_with('@') {
        let trimmed = value.trim();
        return (!trimmed.is_empty()).then(|| trimmed.to_string());
    }
    use windows_sys::Win32::UI::Shell::SHLoadIndirectString;
    let source: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
    let mut out = vec![0u16; 512];
    let hr = unsafe {
        SHLoadIndirectString(
            source.as_ptr(),
            out.as_mut_ptr(),
            out.len() as u32,
            std::ptr::null(),
        )
    };
    if hr < 0 {
        return None;
    }
    let len = out.iter().position(|&unit| unit == 0).unwrap_or(out.len());
    if len == 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&out[..len]))
}

#[cfg(windows)]
fn registry_layout_name(raw: usize) -> Option<String> {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;
    let key = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(format!(
            "SYSTEM\\CurrentControlSet\\Control\\Keyboard Layouts\\{}",
            layout_registry_key(raw)
        ))
        .ok()?;
    let display = key
        .get_value::<String, _>("Layout Display Name")
        .ok()
        .and_then(|value| resolve_indirect_string(&value));
    if display.is_some() {
        return display;
    }
    key.get_value::<String, _>("Layout Text")
        .ok()
        .and_then(|value| resolve_indirect_string(&value))
}

#[cfg(windows)]
fn describe_layout(raw: usize) -> String {
    registry_layout_name(raw).unwrap_or_else(|| {
        fallback_layout_name((raw & 0xFFFF) as u16).to_string()
    })
}

#[cfg(windows)]
pub fn is_current_process_window(hwnd: isize) -> bool {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    if hwnd == 0 {
        return false;
    }
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(hwnd as HWND, &mut pid);
    }
    pid == std::process::id()
}

#[cfg(not(windows))]
pub fn is_current_process_window(_hwnd: isize) -> bool {
    false
}

/// 取输入法目标窗口：优先使用浮层打开前记录的应用窗口；若失效则回退当前前台窗口，
/// 但排除 Task Dock 自身窗口（浮层持有焦点时不能把输入法切到浮层自己）。
#[cfg(windows)]
fn target_window() -> Option<isize> {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, IsWindow};
    let recorded = super::lock_state().panel_return_hwnd;
    if recorded != 0 {
        let valid = unsafe { IsWindow(recorded as HWND) } != 0;
        if valid && !is_current_process_window(recorded) {
            return Some(recorded);
        }
    }
    let foreground = unsafe { GetForegroundWindow() };
    if foreground.is_null() {
        return None;
    }
    let raw = foreground as isize;
    (!is_current_process_window(raw)).then_some(raw)
}

#[cfg(windows)]
fn current_layout_raw() -> usize {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetKeyboardLayout;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId,
    };
    let target = target_window()
        .map(|hwnd| hwnd as HWND)
        .unwrap_or_else(|| unsafe { GetForegroundWindow() });
    unsafe {
        let thread_id = if target.is_null() {
            0
        } else {
            GetWindowThreadProcessId(target, std::ptr::null_mut())
        };
        GetKeyboardLayout(thread_id) as usize
    }
}

#[cfg(windows)]
fn installed_layouts() -> Vec<usize> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayoutList, HKL};
    unsafe {
        let count = GetKeyboardLayoutList(0, std::ptr::null_mut());
        if count <= 0 {
            return Vec::new();
        }
        let mut buffer: Vec<HKL> = vec![std::ptr::null_mut(); count as usize];
        let written = GetKeyboardLayoutList(buffer.len() as i32, buffer.as_mut_ptr());
        if written <= 0 {
            return Vec::new();
        }
        buffer.truncate(written.min(buffer.len() as i32) as usize);
        buffer.into_iter().map(|hkl| hkl as usize).collect()
    }
}

#[cfg(windows)]
fn ime_window() -> Option<isize> {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::Input::Ime::ImmGetDefaultIMEWnd;
    let target = target_window()?;
    let ime = unsafe { ImmGetDefaultIMEWnd(target as HWND) };
    (!ime.is_null()).then_some(ime as isize)
}

#[cfg(windows)]
fn send_ime_control(ime: isize, command: usize, value: isize) -> isize {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::SendMessageW;
    unsafe { SendMessageW(ime as HWND, WM_IME_CONTROL, command, value) }
}

/// 读取前台窗口输入法的转换模式（中/英、全/半角、标点）；无可用 IME 窗口时如实返回不可用。
pub fn conversion_state() -> ImeConversionState {
    #[cfg(windows)]
    {
        let Some(ime) = ime_window() else {
            return ImeConversionState {
                message: Some("当前前台窗口没有可用的输入法窗口".into()),
                ..ImeConversionState::default()
            };
        };
        let mode = send_ime_control(ime, IMC_GETCONVERSIONMODE, 0) as u32;
        decode_conversion_mode(mode)
    }
    #[cfg(not(windows))]
    {
        ImeConversionState {
            message: Some("输入法模式仅支持 Windows".into()),
            ..ImeConversionState::default()
        }
    }
}

/// 切换前台窗口输入法的转换模式开关（chinese / fullshape / symbol），返回切换后的状态。
pub fn set_conversion(toggle: &str) -> Result<ImeConversionState, String> {
    // 先校验开关名，任何平台都拒绝未知值。
    let _ = toggle_conversion_mode(0, toggle)?;
    #[cfg(windows)]
    {
        let ime = ime_window().ok_or_else(|| "当前前台窗口没有可用的输入法窗口".to_string())?;
        let current = send_ime_control(ime, IMC_GETCONVERSIONMODE, 0) as u32;
        let next = toggle_conversion_mode(current, toggle)?;
        send_ime_control(ime, IMC_SETCONVERSIONMODE, next as isize);
        Ok(decode_conversion_mode(next))
    }
    #[cfg(not(windows))]
    {
        Err("输入法模式切换仅支持 Windows".into())
    }
}

/// 读取当前输入法状态；任何一项失败都降级为 `available=false` 或空列表。
pub fn state() -> ImeState {
    #[cfg(windows)]
    {
        let current = current_layout_raw();
        let installed = installed_layouts();
        let layouts = build_layouts(&installed, current, &describe_layout);
        let active = layouts.iter().find(|layout| layout.active).cloned();
        let available = !layouts.is_empty();
        ImeState {
            available,
            current_hkl: active
                .as_ref()
                .map(|layout| layout.hkl.clone())
                .unwrap_or_else(|| format_hkl(current)),
            current_name: active
                .as_ref()
                .map(|layout| layout.name.clone())
                .unwrap_or_else(|| fallback_layout_name((current & 0xFFFF) as u16).to_string()),
            current_short: short_label((current & 0xFFFF) as u16).to_string(),
            layouts,
            conversion: conversion_state(),
            candidates: candidate_state(),
            message: (!available).then(|| "无法读取系统已安装的输入法".to_string()),
        }
    }
    #[cfg(not(windows))]
    {
        ImeState {
            available: false,
            message: Some("输入法面板仅支持 Windows".into()),
            ..ImeState::default()
        }
    }
}

/// 切换前台窗口的键盘布局；仅接受当前系统已安装的布局标识。
pub fn set_layout(hkl: &str) -> Result<(), String> {
    let raw = parse_hkl(hkl).ok_or_else(|| "无效的输入法标识".to_string())?;
    #[cfg(windows)]
    {
        let installed = installed_layouts();
        if !installed.contains(&raw) {
            return Err("该输入法当前不可用，请刷新后重试".into());
        }
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            PostMessageW, WM_INPUTLANGCHANGEREQUEST,
        };
        let target = target_window().ok_or_else(|| "没有可切换输入法的前台窗口".to_string())?;
        let ok = unsafe {
            PostMessageW(
                target as HWND,
                WM_INPUTLANGCHANGEREQUEST,
                0,
                raw as isize,
            )
        };
        if ok == 0 {
            return Err("切换输入法请求失败".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = raw;
        Err("输入法切换仅支持 Windows".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_formats_hkl_hex() {
        assert_eq!(parse_hkl("0x08040804"), Some(0x0804_0804));
        assert_eq!(parse_hkl("0X4090409"), Some(0x0409_0409));
        assert_eq!(parse_hkl(""), None);
        assert_eq!(parse_hkl("0x"), None);
        assert_eq!(parse_hkl("0x0"), None);
        assert_eq!(parse_hkl("0x1FFFFFFFFFFFFFFFF"), None);
        assert_eq!(parse_hkl("not-hex"), None);
        assert_eq!(format_hkl(0x0804_0804), "0x8040804");
    }

    #[test]
    fn derives_registry_key_and_short_labels() {
        assert_eq!(layout_registry_key(0x0804_0804), "00000804");
        assert_eq!(layout_registry_key(0x0409_0409), "00000409");
        assert_eq!(short_label(0x0804), "中");
        assert_eq!(short_label(0x0404), "中");
        assert_eq!(short_label(0x0409), "英");
        assert_eq!(short_label(0x0411), "日");
        assert_eq!(short_label(0x0412), "한");
        assert_eq!(short_label(0x0407), "文");
        assert_eq!(fallback_layout_name(0x0804), "中文（简体）");
        assert_eq!(fallback_layout_name(0x9999), "键盘布局");
    }

    #[test]
    fn builds_unique_layouts_marks_active_and_prepends_unknown_current() {
        let installed = [0x0409_0409usize, 0x0804_0804, 0x0409_0409];
        let names = |raw: usize| fallback_layout_name((raw & 0xFFFF) as u16).to_string();
        let layouts = build_layouts(&installed, 0x0804_0804, &names);
        assert_eq!(layouts.len(), 2);
        assert_eq!(layouts[0].name, "英语（美国）");
        assert!(!layouts[0].active);
        assert_eq!(layouts[1].hkl, "0x8040804");
        assert_eq!(layouts[1].short, "中");
        assert!(layouts[1].active);
        assert_eq!(layouts[1].lang_id, 0x0804);

        let prepended = build_layouts(&installed, 0x0411_0411, &names);
        assert_eq!(prepended.len(), 3);
        assert_eq!(prepended[0].hkl, "0x4110411");
        assert_eq!(prepended[0].name, "日语");
        assert!(prepended[0].active);
        assert!(prepended[1..].iter().all(|layout| !layout.active));
    }
    #[test]
    fn decodes_conversion_mode_bits() {
        let state = decode_conversion_mode(IME_CMODE_NATIVE | IME_CMODE_FULLSHAPE | IME_CMODE_SYMBOL);
        assert!(state.available);
        assert_eq!(state.mode, 0x0409);
        assert!(state.chinese && state.fullshape && state.symbol);

        let english = decode_conversion_mode(0);
        assert!(english.available);
        assert!(!english.chinese && !english.fullshape && !english.symbol);
    }

    #[test]
    fn parses_candidate_list_and_skips_out_of_bounds() {
        // dwSize=40, style=0, count=2, selection=1, pageStart=0, pageSize=2,
        // 偏移表在 24..32；"你好" 在 32..38（含 NUL），第二项在 38..40。
        let mut data = vec![0u8; 40];
        data[0..4].copy_from_slice(&40u32.to_le_bytes());
        data[8..12].copy_from_slice(&2u32.to_le_bytes());
        data[12..16].copy_from_slice(&1u32.to_le_bytes());
        data[24..28].copy_from_slice(&32u32.to_le_bytes());
        data[28..32].copy_from_slice(&38u32.to_le_bytes());
        let first: Vec<u16> = "你好".encode_utf16().chain(std::iter::once(0)).collect();
        let mut cursor = 32;
        for unit in &first {
            data[cursor..cursor + 2].copy_from_slice(&unit.to_le_bytes());
            cursor += 2;
        }
        let second: Vec<u16> = "您".encode_utf16().chain(std::iter::once(0)).collect();
        for unit in &second {
            if cursor + 2 <= 40 {
                data[cursor..cursor + 2].copy_from_slice(&unit.to_le_bytes());
                cursor += 2;
            }
        }
        let (candidates, selected) = parse_candidate_list(&data);
        assert_eq!(candidates, vec!["你好".to_string(), "您".to_string()]);
        assert_eq!(selected, 1);
        assert_eq!(parse_candidate_list(&[0u8; 8]).0.len(), 0);
    }

    #[test]
    fn builds_candidate_state_truthfully() {
        let ready = build_candidate_state("nihao".into(), vec!["你好".into(), "拟好".into()], 99);
        assert!(ready.available);
        assert_eq!(ready.selected_index, 1);
        assert!(ready.message.is_none());
        let empty = build_candidate_state("nihao".into(), Vec::new(), 0);
        assert!(!empty.available);
        assert!(empty.message.as_deref().unwrap().contains("nihao"));
        let blank = build_candidate_state("   ".into(), Vec::new(), 0);
        assert!(blank.message.as_deref().unwrap().contains("候选词"));
    }

    #[test]
    fn toggles_conversion_mode_bits_and_rejects_unknown() {
        let base = IME_CMODE_NATIVE;
        assert_eq!(toggle_conversion_mode(base, "chinese").unwrap(), 0);
        assert_eq!(toggle_conversion_mode(base, "fullshape").unwrap(), base | IME_CMODE_FULLSHAPE);
        assert_eq!(toggle_conversion_mode(base, "symbol").unwrap(), base | IME_CMODE_SYMBOL);
        // 再切一次恢复原值（异或翻转）。
        let full = toggle_conversion_mode(base, " fullshape ").unwrap();
        assert_eq!(toggle_conversion_mode(full, "fullshape").unwrap(), base);
        assert!(toggle_conversion_mode(base, "kana").is_err());
        assert!(toggle_conversion_mode(base, "").is_err());
    }

}