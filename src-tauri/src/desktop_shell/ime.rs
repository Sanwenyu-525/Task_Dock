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

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct ImeState {
    pub available: bool,
    pub current_hkl: String,
    pub current_name: String,
    pub current_short: String,
    pub layouts: Vec<ImeLayout>,
    /// 不可用或读取失败时的中文原因（可用时为空）。
    pub message: Option<String>,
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
}