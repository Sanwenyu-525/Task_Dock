//! Windows 11 托盘 UIAutomation 实际读取与调用实现（由 `explorer.rs` 按需调用）。

use super::*;
use std::sync::Mutex;
use std::thread::sleep;
use std::time::Duration;

use windows::core::{IUnknown, BOOL, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{CreateRectRgn, SetWindowRgn};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern,
    TreeScope_Descendants, UIA_InvokePatternId,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FindWindowW, GetClassNameW, GetWindowRect, IsWindowVisible, SetWindowPos,
    ShowWindow, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SW_HIDE, SW_SHOWNOACTIVATE,
};

use crate::desktop_shell::winrt::ensure_com;

const TRAY_CLASS: &str = "Shell_TrayWnd";
const OVERFLOW_CLASS: &str = "TopLevelWindowForOverflowXamlIsland";
const NORMAL_BUTTON_CLASS: &str = "SystemTray.NormalButton";
const NOTIFY_ITEM_ID: &str = "NotifyItemIcon";
const SYSTEM_TRAY_ICON_ID: &str = "SystemTrayIcon";

static OP_LOCK: Mutex<()> = Mutex::new(());

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn create_automation() -> Result<IUIAutomation, String> {
    ensure_com();
    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None::<&IUnknown>, CLSCTX_INPROC_SERVER) }
            .map_err(|error| format!("初始化 UI Automation 失败：{error}"))?;
    Ok(automation)
}

fn current_name(element: &IUIAutomationElement) -> String {
    unsafe { element.CurrentName() }
        .map(|value| value.to_string())
        .unwrap_or_default()
}

fn current_class(element: &IUIAutomationElement) -> String {
    unsafe { element.CurrentClassName() }
        .map(|value| value.to_string())
        .unwrap_or_default()
}

fn current_auto_id(element: &IUIAutomationElement) -> String {
    unsafe { element.CurrentAutomationId() }
        .map(|value| value.to_string())
        .unwrap_or_default()
}

fn collect_by_class(
    automation: &IUIAutomation,
    root: &IUIAutomationElement,
    class_name: &str,
) -> Vec<IUIAutomationElement> {
    let Ok(condition) = (unsafe { automation.CreateTrueCondition() }) else {
        return Vec::new();
    };
    let Ok(array) = (unsafe { root.FindAll(TreeScope_Descendants, &condition) }) else {
        return Vec::new();
    };
    let count = unsafe { array.Length() }.unwrap_or(0);
    let mut out = Vec::new();
    for index in 0..count {
        if let Ok(element) = unsafe { array.GetElement(index) } {
            if current_class(&element) == class_name {
                out.push(element);
            }
        }
    }
    out
}

fn collect_normal_buttons(
    automation: &IUIAutomation,
    root: &IUIAutomationElement,
) -> Vec<IUIAutomationElement> {
    collect_by_class(automation, root, NORMAL_BUTTON_CLASS)
}

fn notify_items(buttons: &[IUIAutomationElement]) -> Vec<IUIAutomationElement> {
    buttons
        .iter()
        .filter(|element| current_auto_id(element) == NOTIFY_ITEM_ID)
        .cloned()
        .collect()
}

fn find_overflow_toggle(buttons: &[IUIAutomationElement]) -> Option<IUIAutomationElement> {
    let mut fallback = None;
    for button in buttons {
        if current_auto_id(button) != SYSTEM_TRAY_ICON_ID {
            continue;
        }
        let name = current_name(button);
        let lower = name.to_lowercase();
        if name.contains("显示隐藏")
            || name.contains("隐藏的图标")
            || lower.contains("show hidden icons")
            || lower.contains("hidden icons")
        {
            return Some(button.clone());
        }
        if fallback.is_none() && !name.contains("输入") && !lower.contains("input") {
            fallback = Some(button.clone());
        }
    }
    fallback
}

fn invoke_pattern(element: &IUIAutomationElement) -> Result<(), String> {
    let pattern: IUIAutomationInvokePattern =
        unsafe { element.GetCurrentPatternAs(UIA_InvokePatternId) }
            .map_err(|error| format!("读取托盘按钮 Invoke 模式失败：{error}"))?;
    unsafe { pattern.Invoke() }.map_err(|error| format!("调用托盘按钮失败：{error}"))
}

fn find_window_by_class(class_name: &str) -> Option<HWND> {
    struct FindState {
        class: Vec<u16>,
        found: HWND,
    }
    unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam.0 as *mut FindState);
        let mut buffer = [0u16; 64];
        let len = unsafe { GetClassNameW(hwnd, &mut buffer) };
        if len > 0 && buffer[..len as usize] == state.class[..] {
            state.found = hwnd;
            return BOOL(0);
        }
        BOOL(1)
    }
    let mut state = FindState {
        class: class_name.encode_utf16().collect(),
        found: HWND(std::ptr::null_mut()),
    };
    let _ = unsafe {
        EnumWindows(
            Some(callback),
            LPARAM(&mut state as *mut FindState as isize),
        )
    };
    (!state.found.0.is_null()).then_some(state.found)
}

fn visible_overflow_window() -> Option<HWND> {
    find_window_by_class(OVERFLOW_CLASS).filter(|hwnd| unsafe { IsWindowVisible(*hwnd).as_bool() })
}

fn is_visible(hwnd: HWND) -> bool {
    unsafe { IsWindowVisible(hwnd).as_bool() }
}

/// 原生任务栏在桌面壳层启用时处于隐藏状态：临时设为空区域并以不激活方式显示，
/// 让 UIA 树存在但不绘制任何像素；Drop 时恢复隐藏并清空区域。
struct TaskbarAccess {
    hwnd: HWND,
    hidden_restore: bool,
}

impl TaskbarAccess {
    fn open() -> Result<Self, String> {
        let class = wide(TRAY_CLASS);
        let hwnd = unsafe { FindWindowW(PCWSTR(class.as_ptr()), PCWSTR::null()) }
            .map_err(|_| "未找到 Windows 任务栏窗口（Shell_TrayWnd）".to_string())?;
        if is_visible(hwnd) {
            return Ok(Self {
                hwnd,
                hidden_restore: false,
            });
        }
        let region = unsafe { CreateRectRgn(0, 0, 0, 0) };
        if unsafe { SetWindowRgn(hwnd, Some(region), true) } == 0 {
            return Err("无法设置 Windows 任务栏临时窗口区域".into());
        }
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        if !is_visible(hwnd) {
            unsafe {
                let _ = ShowWindow(hwnd, SW_HIDE);
                let _ = SetWindowRgn(hwnd, None, true);
            }
            return Err("无法临时显示 Windows 任务栏 UIA 树".into());
        }
        Ok(Self {
            hwnd,
            hidden_restore: true,
        })
    }
}

impl Drop for TaskbarAccess {
    fn drop(&mut self) {
        if self.hidden_restore {
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_HIDE);
                let _ = SetWindowRgn(self.hwnd, None, true);
            }
        }
    }
}

fn wait_tray_buttons(
    automation: &IUIAutomation,
    hwnd: HWND,
) -> Result<(IUIAutomationElement, Vec<IUIAutomationElement>), String> {
    for _ in 0..12 {
        if let Ok(element) = unsafe { automation.ElementFromHandle(hwnd) } {
            let buttons = collect_normal_buttons(automation, &element);
            if !buttons.is_empty() {
                return Ok((element, buttons));
            }
        }
        sleep(Duration::from_millis(20));
    }
    Err("尚未读取到 Windows 托盘按钮".into())
}

struct OverflowSession {
    toggle: IUIAutomationElement,
    hwnd: HWND,
    opened_by_us: bool,
    original_rect: Option<RECT>,
}

impl OverflowSession {
    fn open(toggle: IUIAutomationElement) -> Result<Self, String> {
        if let Some(hwnd) = visible_overflow_window() {
            return Ok(Self {
                toggle,
                hwnd,
                opened_by_us: false,
                original_rect: None,
            });
        }
        invoke_pattern(&toggle)?;
        for _ in 0..80 {
            sleep(Duration::from_millis(8));
            if let Some(hwnd) = visible_overflow_window() {
                return Ok(Self {
                    toggle,
                    hwnd,
                    opened_by_us: true,
                    original_rect: None,
                });
            }
        }
        Err("打开 Windows 托盘溢出区超时".into())
    }

    fn move_offscreen(&mut self) {
        let mut rect: RECT = unsafe { std::mem::zeroed() };
        if unsafe { GetWindowRect(self.hwnd, &mut rect) }.is_ok() {
            self.original_rect = Some(rect);
            let _ = unsafe {
                SetWindowPos(
                    self.hwnd,
                    None,
                    -10000,
                    -10000,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                )
            };
        }
    }

    fn restore_position(&mut self) {
        if let Some(rect) = self.original_rect.take() {
            let _ = unsafe {
                SetWindowPos(
                    self.hwnd,
                    None,
                    rect.left,
                    rect.top,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                )
            };
        }
    }
}

impl Drop for OverflowSession {
    fn drop(&mut self) {
        if self.opened_by_us && is_visible(self.hwnd) {
            let _ = invoke_pattern(&self.toggle);
        }
    }
}

fn list_once(automation: &IUIAutomation) -> Result<Vec<TrayItem>, String> {
    let access = TaskbarAccess::open()?;
    let (_tray, tray_buttons) = wait_tray_buttons(automation, access.hwnd)?;
    let visible = notify_items(&tray_buttons);
    let visible_names: Vec<String> = visible.iter().map(current_name).collect();
    let mut items = make_items(TrayScope::Visible, &visible_names);

    let Some(toggle) = find_overflow_toggle(&tray_buttons) else {
        return Ok(items);
    };
    let mut session = OverflowSession::open(toggle)?;
    if session.opened_by_us {
        session.move_offscreen();
        sleep(Duration::from_millis(60));
    }
    let overflow_root = unsafe { automation.ElementFromHandle(session.hwnd) }
        .map_err(|error| format!("读取 Windows 托盘溢出区失败：{error}"))?;
    let overflow_buttons = collect_normal_buttons(automation, &overflow_root);
    let overflow = notify_items(&overflow_buttons);
    if session.opened_by_us && overflow.is_empty() {
        return Err("Windows 托盘溢出区暂未就绪".into());
    }
    let overflow_names: Vec<String> = overflow.iter().map(current_name).collect();
    items.extend(make_items(TrayScope::Overflow, &overflow_names));
    Ok(items)
}

fn invoke_once(id: &str) -> Result<(), String> {
    let (scope, index) = parse_item_id(id).ok_or_else(|| format!("无效的 Windows 托盘项：{id}"))?;
    let automation = create_automation()?;
    let access = TaskbarAccess::open()?;
    let (_tray, tray_buttons) = wait_tray_buttons(&automation, access.hwnd)?;

    if scope == TrayScope::Visible {
        let icons = notify_items(&tray_buttons);
        let element = icons
            .get(index)
            .ok_or_else(|| "Windows 托盘图标已变化，请重新打开托盘面板".to_string())?;
        return invoke_pattern(element);
    }

    let toggle = find_overflow_toggle(&tray_buttons)
        .ok_or_else(|| "未找到 Windows 隐藏图标入口".to_string())?;
    let mut session = OverflowSession::open(toggle)?;
    if session.opened_by_us {
        session.move_offscreen();
        sleep(Duration::from_millis(60));
    }
    let overflow_root = unsafe { automation.ElementFromHandle(session.hwnd) }
        .map_err(|error| format!("读取 Windows 托盘溢出区失败：{error}"))?;
    let overflow_buttons = collect_normal_buttons(&automation, &overflow_root);
    let icons = notify_items(&overflow_buttons);
    let element = icons
        .get(index)
        .ok_or_else(|| "Windows 托盘图标已变化，请重新打开托盘面板".to_string())?;
    if session.opened_by_us {
        session.restore_position();
        sleep(Duration::from_millis(20));
    }
    invoke_pattern(element)?;
    // 给系统托盘应用一点时间让溢出区自动收起；未收起时 Drop 会再关闭一次。
    sleep(Duration::from_millis(120));
    Ok(())
}

pub(super) fn list_items() -> Vec<TrayItem> {
    let Ok(_guard) = OP_LOCK.lock() else {
        return Vec::new();
    };
    for attempt in 0..3 {
        let result = create_automation().and_then(|automation| list_once(&automation));
        if let Ok(items) = result {
            return items;
        }
        if attempt < 2 {
            // 壳层宿主每秒会重新隐藏原生任务栏，极小概率与临时 UIA 读取竞争；稍后重试。
            sleep(Duration::from_millis(40));
        }
    }
    Vec::new()
}

pub(super) fn invoke(id: &str) -> Result<(), String> {
    let _guard = OP_LOCK
        .lock()
        .map_err(|_| "托盘图标操作正忙，请稍后重试".to_string())?;
    let mut last_error = None;
    for attempt in 0..2 {
        match invoke_once(id) {
            Ok(()) => return Ok(()),
            Err(error) => {
                last_error = Some(error);
                if attempt == 0 {
                    sleep(Duration::from_millis(30));
                }
            }
        }
    }
    Err(last_error.unwrap_or_else(|| "调用 Windows 托盘图标失败".into()))
}
