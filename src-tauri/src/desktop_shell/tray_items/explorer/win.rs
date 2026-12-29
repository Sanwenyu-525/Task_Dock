//! Passive Windows tray reads. No window visibility, region, position, or overflow state is changed.

use super::*;
use std::collections::HashSet;
use std::sync::Mutex;
use windows::core::{IUnknown, BOOL, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER, SAFEARRAY};
use windows::Win32::System::Ole::{
    SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetElement, SafeArrayGetLBound,
    SafeArrayGetUBound, SafeArrayGetVartype,
};
use windows::Win32::System::Variant::VT_I4;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern,
    TreeScope_Descendants, UIA_InvokePatternId,
};
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, FindWindowW, GetClassNameW, IsWindowVisible};
use crate::desktop_shell::winrt::ensure_com;

const TRAY_CLASS: &str = "Shell_TrayWnd";
const OVERFLOW_CLASS: &str = "TopLevelWindowForOverflowXamlIsland";
const NORMAL_BUTTON_CLASS: &str = "SystemTray.NormalButton";
const NOTIFY_ITEM_ID: &str = "NotifyItemIcon";
static OP_LOCK: Mutex<()> = Mutex::new(());

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn create_automation() -> Result<IUIAutomation, String> {
    ensure_com();
    unsafe { CoCreateInstance(&CUIAutomation, None::<&IUnknown>, CLSCTX_INPROC_SERVER) }
        .map_err(|error| format!("初始化 UI Automation 失败：{error}"))
}

fn is_visible(hwnd: HWND) -> bool {
    unsafe { IsWindowVisible(hwnd).as_bool() }
}

fn visible_window(scope: TrayScope) -> Option<HWND> {
    if scope == TrayScope::Visible {
        let class = wide(TRAY_CLASS);
        return unsafe { FindWindowW(PCWSTR(class.as_ptr()), PCWSTR::null()) }
            .ok().filter(|hwnd| is_visible(*hwnd));
    }
    struct State { class: Vec<u16>, found: Vec<HWND> }
    unsafe extern "system" fn callback(hwnd: HWND, data: LPARAM) -> BOOL {
        let state = &mut *(data.0 as *mut State);
        let mut buffer = [0u16; 64];
        let len = unsafe { GetClassNameW(hwnd, &mut buffer) };
        if len > 0 && buffer[..len as usize] == state.class[..] && is_visible(hwnd) {
            state.found.push(hwnd);
        }
        BOOL(1)
    }
    let mut state = State { class: OVERFLOW_CLASS.encode_utf16().collect(), found: Vec::new() };
    unsafe { EnumWindows(Some(callback), LPARAM(&mut state as *mut State as isize)) }.ok()?;
    // More than one visible overflow root is ambiguous; never guess.
    (state.found.len() == 1).then(|| state.found[0])
}

struct OwnedRuntimeId(*mut SAFEARRAY);
impl Drop for OwnedRuntimeId {
    fn drop(&mut self) {
        if !self.0.is_null() { let _ = unsafe { SafeArrayDestroy(self.0) }; }
    }
}

fn runtime_id(element: &IUIAutomationElement) -> Option<Vec<i32>> {
    let array = OwnedRuntimeId(unsafe { element.GetRuntimeId() }.ok()?);
    if array.0.is_null() || unsafe { SafeArrayGetDim(array.0) } != 1
        || unsafe { SafeArrayGetVartype(array.0) }.ok()? != VT_I4 {
        return None;
    }
    let first = unsafe { SafeArrayGetLBound(array.0, 1) }.ok()?;
    let last = unsafe { SafeArrayGetUBound(array.0, 1) }.ok()?;
    if last < first || i64::from(last) - i64::from(first) >= 64 { return None; }
    let mut id = Vec::new();
    for index in first..=last {
        let mut value = 0_i32;
        unsafe { SafeArrayGetElement(array.0, &index, (&mut value as *mut i32).cast()) }.ok()?;
        id.push(value);
    }
    Some(id)
}

type Identified = (TrayItem, IUIAutomationElement);

fn read_scope(
    automation: &IUIAutomation,
    scope: TrayScope,
) -> Result<(TrayCoverage, Vec<Identified>), String> {
    let unavailable = || "Windows 托盘来源当前不可读取，请使用原生任务栏预览".to_string();
    let hwnd = visible_window(scope).ok_or_else(unavailable)?;
    let root = unsafe { automation.ElementFromHandle(hwnd) }.map_err(|e| e.to_string())?;
    let condition = unsafe { automation.CreateTrueCondition() }.map_err(|e| e.to_string())?;
    let array = unsafe { root.FindAll(TreeScope_Descendants, &condition) }.map_err(|e| e.to_string())?;
    let count = unsafe { array.Length() }.map_err(|e| e.to_string())?;
    if count <= 0 { return Err(unavailable()); }
    let mut buttons = 0;
    let mut partial = false;
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let mut ambiguous = HashSet::new();
    for index in 0..count {
        let Ok(element) = (unsafe { array.GetElement(index) }) else { partial = true; continue; };
        let Ok(class) = (unsafe { element.CurrentClassName() }) else { partial = true; continue; };
        if class.to_string() != NORMAL_BUTTON_CLASS { continue; }
        buttons += 1;
        let Ok(auto_id) = (unsafe { element.CurrentAutomationId() }) else { partial = true; continue; };
        if auto_id.to_string() != NOTIFY_ITEM_ID { continue; }
        if !unsafe { element.CurrentIsOffscreen() }.ok().is_some_and(|value| !value.as_bool()) {
            partial = true;
            continue;
        }
        let (Ok(name), Ok(pid), Some(runtime)) = (
            unsafe { element.CurrentName() },
            unsafe { element.CurrentProcessId() },
            runtime_id(&element),
        ) else { partial = true; continue; };
        let label = clean_label(&name.to_string());
        if pid <= 0 { partial = true; continue; }
        let item = make_item(scope, pid, &runtime, &label);
        if !seen.insert(item.id.clone()) {
            ambiguous.insert(item.id);
            partial = true;
            continue;
        }
        result.push((item, element));
    }
    if buttons == 0 || !is_visible(hwnd) || visible_window(scope) != Some(hwnd) {
        return Err(unavailable());
    }
    result.retain(|(item, _)| !ambiguous.contains(&item.id));
    Ok((if partial { TrayCoverage::Partial } else { TrayCoverage::Read }, result))
}

pub(super) fn list_items() -> ExplorerSnapshot {
    let Ok(_guard) = OP_LOCK.lock() else { return ExplorerSnapshot::default(); };
    let Ok(automation) = create_automation() else { return ExplorerSnapshot::default(); };
    let mut snapshot = ExplorerSnapshot::default();
    for scope in [TrayScope::Visible, TrayScope::Overflow] {
        if let Ok((coverage, items)) = read_scope(&automation, scope) {
            match scope {
                TrayScope::Visible => snapshot.visible = coverage,
                TrayScope::Overflow => snapshot.overflow = coverage,
            }
            snapshot.items.extend(items.into_iter().map(|(item, _)| item));
        }
    }
    snapshot
}

pub(super) fn invoke(id: &str) -> Result<(), String> {
    let _guard = OP_LOCK.lock().map_err(|_| "托盘图标操作正忙，请稍后重试".to_string())?;
    let scope = parse_item_scope(id).ok_or_else(|| "托盘图标标识已过期，请重新读取或使用原生预览".to_string())?;
    let automation = create_automation()?;
    let (coverage, items) = read_scope(&automation, scope)?;
    // A partial read cannot prove the target has no ambiguous duplicate.
    if coverage != TrayCoverage::Read { return Err("托盘来源读取不完整，请使用原生预览".into()); }
    let mut matches = items.iter().filter(|(item, _)| item.id == id);
    let (_, element) = matches.next().ok_or_else(|| "Windows 托盘图标已变化，请重新读取".to_string())?;
    if matches.next().is_some() { return Err("托盘图标身份不明确".into()); }
    let pattern: IUIAutomationInvokePattern = unsafe { element.GetCurrentPatternAs(UIA_InvokePatternId) }
        .map_err(|error| format!("读取托盘按钮 Invoke 模式失败：{error}"))?;
    // Never retry an ambiguous native invocation: it might already have taken effect.
    unsafe { pattern.Invoke() }.map_err(|error| format!("调用托盘按钮失败：{error}"))
}
