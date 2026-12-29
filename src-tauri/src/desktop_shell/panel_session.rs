//! 共享浮层的进程内会话与转移序号。只改变 ShellState，不进行窗口/系统调用；
//! 发起的异步关闭及排队的 hide 必须绑定确切会话，不能关掉用户后来打开的面板。

use std::time::Instant;

use serde::Serialize;

use super::{geometry, windows, PanelKind, RectPx, ShellState};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct PanelSessionId(u64);

impl PanelSessionId {
    pub(super) fn parse(value: &str) -> Option<Self> {
        if value.is_empty() || value.len() > 20 {
            return None;
        }
        let sequence = value.parse::<u64>().ok()?;
        // 回传精确的规范十进制 ID，拒绝空、零、前导零、符号或越界。
        (sequence != 0 && sequence.to_string() == value).then_some(Self(sequence))
    }

    pub(super) fn wire(self) -> String {
        self.0.to_string()
    }
}

/// 将 IPC 可选字段转换为明确关闭意图。坏 token 不得变成 Manual。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CloseIntent {
    Manual,
    Session(PanelSessionId),
    Ignore,
}

impl CloseIntent {
    pub(super) fn from_wire(expected: Option<&str>) -> Self {
        match expected {
            None => Self::Manual,
            Some(raw) => PanelSessionId::parse(raw).map_or(Self::Ignore, Self::Session),
        }
    }
}

/// open: session 是当前会话；close: session 是被关闭会话；transition 是本次变更序号。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct PanelStamp {
    session: Option<PanelSessionId>,
    transition: u64,
}

impl PanelStamp {
    pub(super) fn session(self) -> Option<PanelSessionId> {
        self.session
    }

    pub(super) fn session_wire(self) -> Option<String> {
        self.session.map(PanelSessionId::wire)
    }

    pub(super) fn transition_wire(self) -> String {
        self.transition.to_string()
    }

    /// 菜单切到另一面板时，旧兼容菜单关闭事件使用被替换会话，但序号仍是当前转移。
    pub(super) fn with_session(self, session: Option<PanelSessionId>) -> Self {
        Self { session, ..self }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PanelOpening {
    FocusOnly,
    Relocated,
    Changed,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct PanelOpen {
    pub action: PanelOpening,
    pub stamp: PanelStamp,
    pub previous: Option<PanelKind>,
    pub previous_session: Option<PanelSessionId>,
    pub size: (f64, f64),
}

#[derive(Debug, Clone, Copy)]
pub(super) struct PanelClose {
    pub previous: Option<PanelKind>,
    pub stamp: PanelStamp,
}

/// 兼容事件的附加字段与同一状态锁内取得的 stamp 一一对应。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PanelEvent<'a> {
    panel: Option<&'static str>,
    open: bool,
    reason: &'a str,
    focus_search: bool,
    session_id: Option<String>,
    transition_seq: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MenuVisibilityEvent<'a> {
    open: bool,
    reason: &'a str,
    focus_search: bool,
    session_id: Option<String>,
    transition_seq: String,
}

impl PanelEvent<'_> {
    pub(super) fn new(
        panel: Option<PanelKind>,
        open: bool,
        reason: &str,
        focus_search: bool,
        stamp: PanelStamp,
    ) -> PanelEvent<'_> {
        PanelEvent {
            panel: panel.map(PanelKind::as_str),
            open,
            reason,
            focus_search,
            session_id: stamp.session_wire(),
            transition_seq: stamp.transition_wire(),
        }
    }
}

impl MenuVisibilityEvent<'_> {
    pub(super) fn new(
        open: bool,
        reason: &str,
        focus_search: bool,
        stamp: PanelStamp,
    ) -> MenuVisibilityEvent<'_> {
        MenuVisibilityEvent {
            open,
            reason,
            focus_search,
            session_id: stamp.session_wire(),
            transition_seq: stamp.transition_wire(),
        }
    }
}

impl ShellState {
    pub(super) fn current_panel_session(&self) -> Option<PanelSessionId> {
        self.panel
            .filter(|_| self.panel_transition_seq != 0)
            .map(|_| PanelSessionId(self.panel_transition_seq))
    }

    pub(super) fn current_panel_stamp(&self) -> PanelStamp {
        PanelStamp {
            session: self.current_panel_session(),
            transition: self.panel_transition_seq,
        }
    }

    /// 只有共享 MENU WebView 明确回传当时的真实会话才有自动关闭权。
    /// 无 token、坏 token、过期 token、Dock 等其它窗口仍可执行原启动动作，但不猜测浮层。
    pub(super) fn capture_launch_session(
        &self,
        caller_label: &str,
        expected: Option<&str>,
    ) -> Option<PanelSessionId> {
        if caller_label != windows::MENU_LABEL {
            return None;
        }
        let expected = PanelSessionId::parse(expected?)?;
        (self.current_panel_session() == Some(expected)).then_some(expected)
    }

    pub(super) fn panel_open_effect_is_current(&self, stamp: PanelStamp) -> bool {
        stamp.session().is_some()
            && self.current_panel_session() == stamp.session()
            && self.panel_transition_seq == stamp.transition
    }

    /// 排队的 hide / close 事件只有仍处于这个已关闭代才有权执行。
    pub(super) fn panel_close_effect_is_current(&self, stamp: PanelStamp) -> bool {
        self.panel.is_none() && self.panel_transition_seq == stamp.transition
    }

    /// 新面板或跨屏重定位生成不可复用会话；同面板同屏仅聚焦，保留原会话与内容。
    /// primary_monitor 用于判断 None 与明确主屏是否同一显示器（调用方在锁外取样）。
    pub(super) fn begin_panel_open(
        &mut self,
        kind: PanelKind,
        monitor: Option<(RectPx, f64)>,
        primary_monitor: Option<(RectPx, f64)>,
        return_hwnd: Option<isize>,
        now: Instant,
    ) -> Result<PanelOpen, String> {
        if !self.enabled {
            return Err("桌面壳层未启用".into());
        }
        let previous = self.panel;
        let previous_session = self.current_panel_session();
        let action = if previous == Some(kind) {
            if self.flyout_monitor.or(primary_monitor) == monitor.or(primary_monitor)
                && previous_session.is_some()
            {
                PanelOpening::FocusOnly
            } else {
                PanelOpening::Relocated
            }
        } else {
            PanelOpening::Changed
        };

        if action != PanelOpening::FocusOnly {
            // 为之后的关闭保留一个序号；拒绝溢出而非回绕导致旧 token 被复用。
            self.panel_transition_seq = self
                .panel_transition_seq
                .checked_add(1)
                .filter(|seq| *seq < u64::MAX)
                .ok_or("浮层会话序号已用尽，请重新启动应用")?;
            self.panel_opened_at = Some(now);
        }
        if action == PanelOpening::Changed {
            if let Some(hwnd) = return_hwnd {
                self.panel_return_hwnd = hwnd;
            }
            self.panel = Some(kind);
            self.menu_open = kind == PanelKind::Menu;
            if kind != PanelKind::Menu {
                self.panel_size = kind.default_size();
            }
        }
        self.flyout_monitor = monitor;
        let size = if kind == PanelKind::Menu {
            (geometry::MENU_WIDTH, self.menu_height_css)
        } else {
            self.panel_size
        };
        Ok(PanelOpen {
            action,
            stamp: self.current_panel_stamp(),
            previous,
            previous_session,
            size,
        })
    }

    /// 比较会话与清状态是一次操作（调用方持同一 STATE 锁）。
    /// None 专供明确即时的关闭；异步调用必须先解析为 Some 且不可降级为无参关闭。
    pub(super) fn begin_panel_close(
        &mut self,
        expected: Option<PanelSessionId>,
    ) -> Option<PanelClose> {
        self.panel?;
        if expected.is_some() && self.current_panel_session() != expected {
            return None;
        }
        Some(self.invalidate_panel())
    }

    /// 壳层停用/启用/退出及显式关闭都作废旧 session；不在此函数触碰实际窗口。
    pub(super) fn invalidate_panel(&mut self) -> PanelClose {
        let previous = self.panel;
        let session = self.current_panel_session();
        // 末尾序号耗尽也允许恢复/清理；新 open 已保留最后一代且溢出后不可重新打开。
        self.panel_transition_seq = self.panel_transition_seq.saturating_add(1);
        self.panel = None;
        self.menu_open = false;
        self.panel_opened_at = None;
        self.flyout_monitor = None;
        PanelClose {
            previous,
            stamp: PanelStamp {
                session,
                transition: self.panel_transition_seq,
            },
        }
    }
}

/// 完成时必须是业务真实成功且仍携带原捕获会话；失败或无会话绝不显式收起。
pub(super) fn launch_completion_session(
    success: bool,
    origin: Option<PanelSessionId>,
) -> Option<PanelSessionId> {
    if success {
        origin
    } else {
        None
    }
}

#[cfg(test)]
mod tests;
