//! 粘贴状态、计时与计划类型。

use super::*;

/// 单个条目的粘贴生命周期。`InputSent` 不等于目标已接收。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemState {
    Pending,
    Preparing,
    ClipboardWritten,
    /// 按键正在投递：已写入剪贴板、即将/正在调用 SendInput。
    /// 这一状态必须在按键之前落库——它是「可能已经产生外部副作用」的崩溃锚点。
    Dispatching,
    InputSent,
    Settling,
    /// 仅在存在可验证的接收信号时使用；当前第三方应用普遍不提供。
    Confirmed,
    /// 动作已发送，但没有可靠证据表明目标已接收。
    Unverified,
    Failed,
    /// 内容确实不可用（读取失败/文件已删除），本项不发送也不进待处理队列。
    Skipped,
    /// 按键可能已经发出、也可能没有：不能自动重发，必须用户确认后才能再试。
    Uncertain,
    Cancelled,
}

impl ItemState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Preparing => "preparing",
            Self::ClipboardWritten => "clipboard_written",
            Self::Dispatching => "dispatching",
            Self::InputSent => "input_sent",
            Self::Settling => "settling",
            Self::Confirmed => "confirmed",
            Self::Unverified => "unverified",
            Self::Failed => "failed",
            Self::Skipped => "skipped",
            Self::Uncertain => "uncertain",
            Self::Cancelled => "cancelled",
        }
    }

    pub(crate) fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Confirmed
                | Self::Unverified
                | Self::Failed
                | Self::Skipped
                | Self::Uncertain
                | Self::Cancelled
        )
    }

    /// 这一项是否会占用「待处理」队列：只有确认/未确认/跳过/不确定/取消 不再重发。
    #[allow(dead_code)]
    fn consumed(self) -> bool {
        matches!(
            self,
            Self::Confirmed | Self::Unverified | Self::Skipped | Self::Uncertain | Self::Cancelled
        )
    }
}

/// 按内容类型区分的粘贴节奏。图片/富文本/文件目标需要更长的消费时间。
#[derive(Debug, Clone, Copy, Serialize)]
pub struct PasteTiming {
    pub text_ms: u64,
    pub html_ms: u64,
    pub image_ms: u64,
    pub files_ms: u64,
}

impl PasteTiming {
    pub fn from_settings(s: &Settings) -> Self {
        let clamp = |v: u32| (v as u64).clamp(100, 5000);
        Self {
            text_ms: clamp(s.clipboard_paste_interval_ms),
            html_ms: clamp(s.clipboard_paste_interval_html_ms),
            image_ms: clamp(s.clipboard_paste_interval_image_ms),
            files_ms: clamp(s.clipboard_paste_interval_files_ms),
        }
    }

    pub fn interval_for(&self, kind: &str) -> u64 {
        match kind {
            KIND_IMAGE => self.image_ms,
            KIND_HTML => self.html_ms,
            KIND_FILES => self.files_ms,
            _ => self.text_ms,
        }
    }

    /// 单项发送后的观察窗口：给目标应用留出异步读取剪贴板的时间。
    pub fn settle_for(&self, kind: &str) -> u64 {
        (self.interval_for(kind) / 2).clamp(120, 900)
    }

    /// 最后一项的独立收尾时间，必须覆盖目标异步解码图片的最坏情况。
    pub fn finishing_for(&self, kind: Option<&str>) -> u64 {
        match kind {
            Some(k) => self.settle_for(k).max(250),
            None => 250,
        }
    }
}

/// 平台副作用抽象：生产实现走 Win32，测试注入可控假实现以构造竞态。
pub(crate) trait PasteIo {
    fn sequence(&self) -> u32;
    /// 只读比较当前剪贴板内容与 `expected`。
    /// 必须区分「内容不同」与「暂时读不到」：后者不能当成用户接管。
    fn clipboard_match(&self, expected: &ClipboardPayload) -> ClipboardMatch;
    fn snapshot(&self) -> Snapshot;
    fn target_pid(&self, hwnd: isize) -> Option<u32>;
    /// 目标当前是否处于前台。运行期只读取，绝不主动激活（SetForegroundWindow 只在
    /// 用户点击开始时执行一次）。
    fn is_foreground(&self, hwnd: isize) -> bool;
    /// 用户点击「开始」时主动把目标置前一次；自动循环中不得再次调用。
    fn focus(&self, hwnd: isize, pid: u32, cancel: &AtomicBool) -> AppResult<()>;
    fn write_guarded(
        &self,
        payload: &ClipboardPayload,
        guard: WriteGuard<'_>,
    ) -> AppResult<WriteOutcome>;
    fn send_paste(&self, hwnd: isize, pid: u32) -> AppResult<()>;
    fn restore_if_own_content(
        &self,
        snapshot: &Snapshot,
        last_written: &ClipboardPayload,
    ) -> AppResult<RestoreOutcome>;
    fn note_self_write(&self, sequence: u32);
    fn sleep_ms(&self, ms: u64);
}

pub(crate) struct LoadedPayload {
    pub kind: String,
    pub payload: ClipboardPayload,
}

pub(crate) struct PastePlan {
    pub target: TargetWindow,
    pub item_ids: Vec<String>,
    pub total: i64,
    pub sent_start: i64,
    pub timing: PasteTiming,
}

pub(crate) struct PasteProgress<'a> {
    pub item_id: &'a str,
    pub index: usize,
    pub state: ItemState,
    pub sent: i64,
    pub total: i64,
    pub remaining: &'a [String],
    pub note: Option<&'a str>,
}

pub(crate) struct PasteRunOutcome {
    pub status: &'static str,
    pub sent: i64,
    pub skipped: i64,
    pub remaining: Vec<String>,
    /// 按键可能已发出但结果不可证明的条目：不自动重发，必须用户确认。
    pub uncertain: Vec<String>,
    pub restored: bool,
    pub user_took_over: bool,
    /// 暂停原因：user_switched / target_closed / hwnd_reused / focus_denied。
    pub pause_reason: Option<&'static str>,
    /// 失败原因码（与诊断契约的 error_code 同形），供前端与诊断区分场景。
    pub reason_code: Option<&'static str>,
    pub notes: Vec<String>,
    pub states: Vec<(String, ItemState)>,
}

impl PasteRunOutcome {
    pub fn unverified(&self) -> i64 {
        self.states
            .iter()
            .filter(|(_, s)| *s == ItemState::Unverified)
            .count() as i64
    }

    pub fn confirmed(&self) -> i64 {
        self.states
            .iter()
            .filter(|(_, s)| *s == ItemState::Confirmed)
            .count() as i64
    }
}
