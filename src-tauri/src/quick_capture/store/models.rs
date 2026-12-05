//! 快速捕获：models 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 数据模型（IPC 序列化，字段 snake_case，与仓库既有命令一致）──

/// 收集箱条目。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureItem {
    pub id: String,
    pub client_id: String,
    pub kind: String,
    pub content: String,
    pub url: Option<String>,
    pub note: Option<String>,
    /// inbox（待处理）/ handled（已处理）/ converted（已转任务）
    pub status: String,
    pub task_id: Option<String>,
    pub source: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// 图片附件元数据（按粘贴顺序）；旧记录为空数组。
    pub attachments: Vec<CaptureAttachment>,
}

/// 单行草稿（`quick_capture_state` 恢复用）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureDraft {
    pub kind: String,
    pub content: String,
    pub updated_at: String,
    /// 草稿期间粘贴的图片；正文为空但有附件时草稿仍然有效。
    pub attachments: Vec<CaptureAttachment>,
}

/// 快速捕获窗口初始状态。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureState {
    pub draft: Option<CaptureDraft>,
    pub last_type: String,
    pub inbox_count: u32,
    /// 收集箱全部条目数（含已处理/已转任务），供列表「全部」计数使用：
    /// 列表是分页的，前端不能拿已加载条数冒充总数。
    pub total_count: u32,
}

/// 专注处理页：keyset 分页，游标为上一页最后一条的 `(created_at, id)`。
/// `session_token` 由首次调用生成并携带 rowid 高水位；前端翻页时原样回传，
/// 用于冻结本次会话的条目集合与初始总数。
#[derive(Debug, Clone, Serialize)]
pub struct CaptureFocusPage {
    pub items: Vec<CaptureItem>,
    pub total: u32,
    pub next_cursor: Option<String>,
    pub has_more: bool,
    pub session_token: String,
}

/// 批量操作失败项：`id` 与用户可读错误，不回显正文。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureBatchFailure {
    pub id: String,
    pub error: String,
}

/// 批量操作结果：成功 / 幂等跳过 / 失败逐项列出，不静默截断。
#[derive(Debug, Clone, Serialize, Default)]
pub struct CaptureBatchReport {
    pub requested: usize,
    pub succeeded: usize,
    pub skipped: usize,
    pub succeeded_ids: Vec<String>,
    pub failed: Vec<CaptureBatchFailure>,
    /// 批量转任务：本次真正新建的任务数（其余 succeeded 为已存在任务）。
    #[serde(default)]
    pub created: Option<usize>,
    /// 批量转任务：命中已有任务、只补标记的条数。
    #[serde(default)]
    pub existing: Option<usize>,
}

/// 收集箱 → 暂存分区投递结果。`duplicate = true` 表示同一条目已投递到该分区，
/// 本次只返回既有暂存条目，不重复创建。
#[derive(Debug, Clone, Serialize)]
pub struct CaptureShelfDelivery {
    pub capture_id: String,
    pub group_id: String,
    pub shelf_item_id: String,
    pub delivery_count: i64,
    pub duplicate: bool,
}

/// 批量投递单条结果：与前端 `CaptureBatchDeliveryItem` 契约一致。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CaptureBatchDeliveryItem {
    pub capture_id: String,
    /// delivered（新建暂存条目）/ duplicate（已投递过）/ failed / skipped
    pub status: String,
    /// 目标暂存分区 id；失败项也回填请求的分区，便于重试。
    pub target_id: String,
    pub reason: Option<String>,
    pub shelf_item_id: Option<String>,
}

/// 批量投递汇总：成功 / 已投递 / 失败分区，失败项保留原因可单独重试。
#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
pub struct CaptureBatchDeliveryReport {
    pub requested: usize,
    pub delivered: usize,
    pub duplicate: usize,
    pub failed: usize,
    pub items: Vec<CaptureBatchDeliveryItem>,
}

/// 收集箱专注页 / 批量操作单次上限。
pub const MAX_FOCUS_LIMIT: u32 = 100;
/// 批量处理单次上限。
pub const MAX_BATCH: usize = 100;

/// 提交入参（前端每次打开窗口生成一个 `client_id`，重试复用同一个）。
#[derive(Debug, Clone, Deserialize)]
pub struct SubmitCaptureInput {
    pub client_id: String,
    pub kind: String,
    pub content: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    /// 草稿附件的 ID 列表：与正文一起在提交事务内转成条目附件。
    /// 旧前端不传视为无附件（向后兼容）。
    #[serde(default)]
    pub attachment_ids: Vec<String>,
}

/// 提交结果。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SubmitCaptureResult {
    pub id: String,
    pub kind: String,
    pub status: String,
    pub task_id: Option<String>,
    /// true = 同一 `client_id` 已提交过，本次未新建任何数据
    pub duplicate: bool,
    pub created_at: String,
}

/// 草稿保存结果：前端只有拿到 `saved_at` 才显示「已保存」。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DraftSaved {
    pub saved_at: String,
}
