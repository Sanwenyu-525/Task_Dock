//! 暂存架数据模型与许可类型。

use super::*;

// ── 数据模型 ────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
pub struct ShelfItem {
    pub id: String,
    pub kind: String,
    pub display_name: String,
    pub source_kind: String,
    pub storage_mode: String,
    pub original_path: Option<String>,
    pub managed_path: Option<String>,
    /// link=URL；text=正文片段；列表不返回（单独 shelf_read_text 拉取）
    pub content: Option<String>,
    pub byte_size: i64,
    pub file_ext: Option<String>,
    pub favorite: bool,
    pub pinned: bool,
    pub exists_state: String,
    pub group_id: Option<String>,
    pub scene_id: Option<String>,
    /// 细粒度来源（v54）：`mobile_capture` = 手机采集经互传导入；NULL = 历史/其他来源。
    /// `source_kind` 是封闭枚举（CHECK 约束），这里只标记明确来源，不改旧值语义。
    pub origin: Option<String>,
    pub note: String,
    pub expire_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShelfGroup {
    pub id: String,
    pub name: String,
    pub builtin: bool,
    pub sort_order: i64,
    pub item_count: i64,
    /// 分区图标语义键（白名单由后端校验；前端映射主题图标）。
    pub icon_key: String,
    /// 分区颜色语义键（白名单，前端映射主题色 token）。
    pub color_token: String,
    /// 非文件夹条目数（文件 / 图片 / 链接 / 文本）。
    pub file_count: i64,
    /// 文件夹条目数；文件夹固定显示在「固定文件夹」区，不进入分区内容流。
    pub folder_count: i64,
}

#[derive(Debug, Serialize)]
pub struct ShelfPage {
    pub items: Vec<ShelfItem>,
    pub total: i64,
}

#[derive(Debug, Serialize)]
pub struct ShelfStats {
    pub total: i64,
    pub file_count: i64,
    pub image_count: i64,
    pub folder_count: i64,
    pub link_count: i64,
    pub text_count: i64,
    /// 托管条目 byte_size 之和（不含缩略图等索引开销）
    pub managed_bytes: i64,
    /// shelf 目录实际磁盘占用（含缩略图与可能的孤儿残留）
    pub disk_bytes: u64,
    pub quota_mb: i64,
}

#[derive(Debug, Serialize)]
pub struct ShelfDeleteReport {
    pub deleted: i64,
    /// 因收藏/置顶被保护而跳过的条目数
    pub skipped: i64,
    pub freed_bytes: i64,
    /// 数据库记录已删除但托管文件或缩略图删除失败的文件数；下次清理重试
    pub failed_files: i64,
}

#[derive(Debug, Serialize)]
pub struct ShelfCleanupReport {
    pub dry_run: bool,
    /// 将被/已被清理的条目数
    pub candidates: i64,
    /// 因收藏/置顶保护被跳过的过期条目数
    pub skipped_protected: i64,
    /// 未尝试删除的 .part/.tmp 文件数；正在写入或生命周期不明时保留。
    pub temporary_files_skipped: i64,
    /// 预计/实际释放的托管字节
    pub freed_bytes: i64,
    pub failed_files: i64,
    /// 数据库不再引用、已从磁盘移除的孤儿文件数（复制中断/删除失败残留兜底）
    pub orphan_files_removed: i64,
}

#[derive(Debug, Serialize)]
pub struct ShelfExistsReport {
    pub id: String,
    pub exists_state: String,
}

/// 未分组区域的真实统计（不从全局第一页推算）。
#[derive(Debug, Clone, Serialize)]
pub struct ShelfGroupCounts {
    pub total: i64,
    pub file_count: i64,
    pub folder_count: i64,
}

/// 批量归组被拒绝的单条记录：文件夹不参与归组、条目已不存在等。
#[derive(Debug, Clone, Serialize)]
pub struct GroupAssignRejection {
    pub id: String,
    pub reason: String,
}

/// 批量归组报告：已归组数 + 被拒绝条目。混合选择不整体失败，也不静默忽略。
#[derive(Debug, Clone, Serialize)]
pub struct GroupAssignReport {
    pub assigned: usize,
    pub rejected: Vec<GroupAssignRejection>,
}

#[derive(Debug, Serialize)]
pub struct ShelfTaskLink {
    pub task_id: String,
    pub item_id: String,
    pub task_title: String,
    pub created_at: String,
}

/// 暂存条目 ↔ 工作空间项目的直接关联（v51）。只存关系，不复制项目/条目。
#[derive(Debug, Clone, Serialize)]
pub struct ShelfProjectLink {
    pub project_id: String,
    pub item_id: String,
    pub project_name: String,
    pub created_at: String,
}

/// 并发复制闸：阻塞式（spawn_blocking 线程内使用），限制同时落盘的副本数，
/// 防止批量拖入打满磁盘带宽与线程池。
pub struct CopyGate {
    pub(crate) state: Mutex<CopyGateState>,
    pub(crate) cv: Condvar,
}

#[derive(Default)]
pub struct CopyGateState {
    pub(crate) active: usize,
    pub(crate) maintenance: bool,
}

/// RAII 许可：Drop 归还名额并唤醒等待者。
pub struct CopyPermit {
    pub(crate) gate: Arc<CopyGate>,
}

impl Drop for CopyPermit {
    fn drop(&mut self) {
        let mut state = self.gate.state.lock().expect("复制闸锁");
        state.active -= 1;
        self.gate.cv.notify_all();
    }
}

/// 独占暂存架文件区的维护许可；持有期间不会有新的写入许可。
pub struct ShelfMaintenancePermit {
    pub(crate) gate: Arc<CopyGate>,
}

impl Drop for ShelfMaintenancePermit {
    fn drop(&mut self) {
        let mut state = self.gate.state.lock().expect("暂存架维护闸锁");
        state.maintenance = false;
        self.gate.cv.notify_all();
    }
}
