//! 内嵌浏览器键盘快捷键：虚拟键 + 修饰键 → 语义动作的纯映射。
//!
//! 两条生效路径共用这一套动作标识：
//! - 焦点在主页面（工具栏/标签栏/空白起始页）：前端 `keydown` 映射（`browserShortcuts.ts`）；
//! - 焦点在原生子 WebView：WebView2 `AcceleratorKeyPressed` 回调调用 [`map_shortcut`]，
//!   命中后 `SetHandled(true)` 并转发给前端（`manager.rs::attach_webview_hooks`）。
//!
//! 只有命中的组合会被浏览器接管，其余按键保持页面/WebView2 默认行为。

/// 浏览器保留键对应的语义动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShortcutAction {
    NewTab,
    CloseTab,
    /// 重新打开最近关闭的网页标签（v19，Ctrl+Shift+T）。
    ReopenTab,
    FocusAddress,
    Reload,
    Stop,
    Back,
    Forward,
    NextTab,
    PrevTab,
    /// 0 起始的标签序号（`Ctrl+1` → 0 … `Ctrl+9` → 8）。
    SelectTab(usize),
    ZoomIn,
    ZoomOut,
    ZoomReset,
    /// 打开 DevTools。WebView2 没有关闭 DevTools 的 API（wry `close_devtools` 在 Windows 为空实现），
    /// 因此只负责打开；关闭用 DevTools 窗口自身的关闭按钮。
    OpenDevtools,
    /// 打开页面内查找条并聚焦输入框（v17）。
    Find,
    FindNext,
    FindPrev,
}

impl ShortcutAction {
    /// 传给前端的事件字段值（kebab-case，与前端联合类型一致）。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NewTab => "new-tab",
            Self::CloseTab => "close-tab",
            Self::ReopenTab => "reopen-tab",
            Self::FocusAddress => "focus-address",
            Self::Reload => "reload",
            Self::Stop => "stop",
            Self::Back => "back",
            Self::Forward => "forward",
            Self::NextTab => "next-tab",
            Self::PrevTab => "prev-tab",
            Self::SelectTab(_) => "select-tab",
            Self::ZoomIn => "zoom-in",
            Self::ZoomOut => "zoom-out",
            Self::ZoomReset => "zoom-reset",
            Self::OpenDevtools => "open-devtools",
            Self::Find => "find",
            Self::FindNext => "find-next",
            Self::FindPrev => "find-prev",
        }
    }

    /// 仅 `select-tab` 携带的标签序号；其余动作为 `None`。
    pub fn index(self) -> Option<usize> {
        match self {
            Self::SelectTab(index) => Some(index),
            _ => None,
        }
    }
}

// Windows 虚拟键码（WinUser.h）。仅本模块使用的最小集合，避免额外依赖。
const VK_TAB: u32 = 0x09;
const VK_ESCAPE: u32 = 0x1B;
const VK_LEFT: u32 = 0x25;
const VK_RIGHT: u32 = 0x27;
const VK_0: u32 = 0x30;
const VK_1: u32 = 0x31;
const VK_8: u32 = 0x38;
const VK_9: u32 = 0x39;
const VK_D: u32 = 0x44;
const VK_F: u32 = 0x46;
const VK_G: u32 = 0x47;
const VK_I: u32 = 0x49;
const VK_L: u32 = 0x4C;
const VK_R: u32 = 0x52;
const VK_T: u32 = 0x54;
const VK_W: u32 = 0x57;
const VK_ADD: u32 = 0x6B;
const VK_SUBTRACT: u32 = 0x6D;
const VK_F3: u32 = 0x72;
const VK_F5: u32 = 0x74;
const VK_F12: u32 = 0x7B;
const VK_OEM_MINUS: u32 = 0xBD;
const VK_OEM_PLUS: u32 = 0xBB;

/// 把按键组合映射为浏览器动作；未命中返回 `None`（不拦截）。
///
/// 规则：
/// - `Ctrl` 类：Ctrl+T/W/L/R/F/G、Ctrl+Shift+T（重新打开关闭的标签）、Ctrl+Tab、Ctrl+Shift+Tab、
///   Ctrl+1…9、Ctrl+=/-/0、Ctrl+Shift+I、Ctrl+Shift+G；多余修饰键的组合一律不命中，避免抢占系统或其他应用快捷键。
/// - `Alt` 类：Alt+←/→/D；不带其他修饰键。
/// - 单键：F5、F12、Esc、F3（Shift+F3 上一个）。
/// - 缩放：`Ctrl+=`（含 Shift 的 `Ctrl++`）与小键盘加号放大；`Ctrl+-` 与小键盘减号缩小。
pub fn map_shortcut(virtual_key: u32, ctrl: bool, shift: bool, alt: bool) -> Option<ShortcutAction> {
    if ctrl && !alt {
        return match virtual_key {
            VK_TAB => Some(if shift { ShortcutAction::PrevTab } else { ShortcutAction::NextTab }),
            VK_T if shift => Some(ShortcutAction::ReopenTab),
            VK_T if !shift => Some(ShortcutAction::NewTab),
            VK_W if !shift => Some(ShortcutAction::CloseTab),
            VK_L if !shift => Some(ShortcutAction::FocusAddress),
            VK_R if !shift => Some(ShortcutAction::Reload),
            VK_F if !shift => Some(ShortcutAction::Find),
            VK_G => Some(if shift { ShortcutAction::FindPrev } else { ShortcutAction::FindNext }),
            VK_I if shift => Some(ShortcutAction::OpenDevtools),
            VK_1..=VK_8 if !shift => Some(ShortcutAction::SelectTab((virtual_key - VK_1) as usize)),
            VK_9 if !shift => Some(ShortcutAction::SelectTab(8)),
            VK_OEM_PLUS | VK_ADD => Some(ShortcutAction::ZoomIn),
            VK_OEM_MINUS | VK_SUBTRACT if !shift => Some(ShortcutAction::ZoomOut),
            VK_0 if !shift => Some(ShortcutAction::ZoomReset),
            _ => None,
        };
    }
    if !ctrl && !alt && virtual_key == VK_F3 {
        return Some(if shift { ShortcutAction::FindPrev } else { ShortcutAction::FindNext });
    }
    if alt && !ctrl && !shift {
        return match virtual_key {
            VK_LEFT => Some(ShortcutAction::Back),
            VK_RIGHT => Some(ShortcutAction::Forward),
            VK_D => Some(ShortcutAction::FocusAddress),
            _ => None,
        };
    }
    if !ctrl && !shift && !alt {
        return match virtual_key {
            VK_F5 => Some(ShortcutAction::Reload),
            VK_F12 => Some(ShortcutAction::OpenDevtools),
            VK_ESCAPE => Some(ShortcutAction::Stop),
            _ => None,
        };
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(vk: u32, ctrl: bool, shift: bool, alt: bool) -> Option<ShortcutAction> {
        map_shortcut(vk, ctrl, shift, alt)
    }

    #[test]
    fn ctrl_shortcuts_map_to_expected_actions() {
        assert_eq!(map(VK_T, true, false, false), Some(ShortcutAction::NewTab));
        assert_eq!(map(VK_T, true, true, false), Some(ShortcutAction::ReopenTab));
        assert_eq!(map(VK_W, true, false, false), Some(ShortcutAction::CloseTab));
        assert_eq!(map(VK_L, true, false, false), Some(ShortcutAction::FocusAddress));
        assert_eq!(map(VK_R, true, false, false), Some(ShortcutAction::Reload));
        assert_eq!(map(VK_TAB, true, false, false), Some(ShortcutAction::NextTab));
        assert_eq!(map(VK_TAB, true, true, false), Some(ShortcutAction::PrevTab));
        assert_eq!(map(VK_I, true, true, false), Some(ShortcutAction::OpenDevtools));
        assert_eq!(map(VK_OEM_PLUS, true, false, false), Some(ShortcutAction::ZoomIn));
        assert_eq!(map(VK_OEM_PLUS, true, true, false), Some(ShortcutAction::ZoomIn));
        assert_eq!(map(VK_ADD, true, false, false), Some(ShortcutAction::ZoomIn));
        assert_eq!(map(VK_OEM_MINUS, true, false, false), Some(ShortcutAction::ZoomOut));
        assert_eq!(map(VK_SUBTRACT, true, false, false), Some(ShortcutAction::ZoomOut));
        assert_eq!(map(VK_0, true, false, false), Some(ShortcutAction::ZoomReset));
        assert_eq!(map(VK_F, true, false, false), Some(ShortcutAction::Find));
        assert_eq!(map(VK_G, true, false, false), Some(ShortcutAction::FindNext));
        assert_eq!(map(VK_G, true, true, false), Some(ShortcutAction::FindPrev));
    }

    #[test]
    fn ctrl_shift_t_reopens_closed_tab() {
        assert_eq!(map(VK_T, true, true, false), Some(ShortcutAction::ReopenTab));
        assert_eq!(ShortcutAction::ReopenTab.as_str(), "reopen-tab");
        assert_eq!(ShortcutAction::ReopenTab.index(), None);
        assert_eq!(map(VK_T, true, true, true), None, "Ctrl+Alt+Shift+T 不接管");
        assert_eq!(map(VK_W, true, true, false), None, "Ctrl+Shift+W 不接管");
    }

    #[test]
    fn find_function_keys_and_unbound_find_combos() {
        assert_eq!(map(VK_F3, false, false, false), Some(ShortcutAction::FindNext));
        assert_eq!(map(VK_F3, false, true, false), Some(ShortcutAction::FindPrev));
        assert_eq!(map(VK_F, true, true, false), None, "Ctrl+Shift+F 不接管");
        assert_eq!(map(VK_F, true, false, true), None);
        assert_eq!(map(VK_G, true, false, true), None);
        assert_eq!(map(VK_F3, false, false, true), None, "Alt+F3 不接管");
        assert_eq!(map(VK_F3, true, false, false), None, "Ctrl+F3 不接管");
    }

    #[test]
    fn ctrl_digits_select_tab_index() {
        assert_eq!(map(VK_1, true, false, false), Some(ShortcutAction::SelectTab(0)));
        assert_eq!(map(VK_8, true, false, false), Some(ShortcutAction::SelectTab(7)));
        assert_eq!(map(VK_9, true, false, false), Some(ShortcutAction::SelectTab(8)));
        assert_eq!(map(VK_1, true, true, false), None, "Ctrl+Shift+1 不接管");
        assert_eq!(map(0x35, true, true, false), None);
    }

    #[test]
    fn alt_and_function_key_shortcuts() {
        assert_eq!(map(VK_LEFT, false, false, true), Some(ShortcutAction::Back));
        assert_eq!(map(VK_RIGHT, false, false, true), Some(ShortcutAction::Forward));
        assert_eq!(map(VK_D, false, false, true), Some(ShortcutAction::FocusAddress));
        assert_eq!(map(VK_F5, false, false, false), Some(ShortcutAction::Reload));
        assert_eq!(map(VK_F12, false, false, false), Some(ShortcutAction::OpenDevtools));
        assert_eq!(map(VK_ESCAPE, false, false, false), Some(ShortcutAction::Stop));
    }

    #[test]
    fn unbound_or_extra_modifier_combos_are_not_consumed() {
        // 未定义组合 / 多余修饰键都不接管，保留页面与系统默认行为。
        assert_eq!(map(VK_T, true, true, true), None, "Ctrl+Alt+Shift+T 不接管");
        assert_eq!(map(VK_W, true, true, false), None, "Ctrl+Shift+W 不接管");
        assert_eq!(map(VK_T, true, false, true), None);
        assert_eq!(map(VK_W, false, false, false), None);
        assert_eq!(map(VK_ESCAPE, true, false, false), None);
        assert_eq!(map(VK_LEFT, false, false, false), None);
        assert_eq!(map(VK_D, true, false, false), None);
        assert_eq!(map(VK_OEM_MINUS, true, true, false), None);
        assert_eq!(map(0x41, true, false, false), None);
    }

    #[test]
    fn action_names_and_index_match_wire_contract() {
        assert_eq!(ShortcutAction::NewTab.as_str(), "new-tab");
        assert_eq!(ShortcutAction::CloseTab.as_str(), "close-tab");
        assert_eq!(ShortcutAction::ReopenTab.as_str(), "reopen-tab");
        assert_eq!(ShortcutAction::ReopenTab.index(), None);
        assert_eq!(ShortcutAction::SelectTab(2).as_str(), "select-tab");
        assert_eq!(ShortcutAction::SelectTab(2).index(), Some(2));
        assert_eq!(ShortcutAction::ZoomReset.index(), None);
        assert_eq!(ShortcutAction::OpenDevtools.as_str(), "open-devtools");
        assert_eq!(ShortcutAction::Find.as_str(), "find");
        assert_eq!(ShortcutAction::FindNext.as_str(), "find-next");
        assert_eq!(ShortcutAction::FindPrev.as_str(), "find-prev");
        assert_eq!(ShortcutAction::Find.index(), None);
    }
}