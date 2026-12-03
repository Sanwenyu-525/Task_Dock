//! 返回模型与模板输入。

use super::*;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GeneralMilestone {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub target_date: Option<String>,
    pub status: String,
    pub note: String,
    pub sort_order: i64,
    pub linked_item_id: Option<String>,
    pub linked_item_exists: bool,
    pub linked_item_title: Option<String>,
    pub linked_task_id: Option<String>,
    pub linked_task_exists: bool,
    pub linked_task_title: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GeneralMaterial {
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub title: String,
    pub path: String,
    pub note: String,
    /// 来源当前是否可用（文件/目录存在、URL 合法、笔记记录仍在）。
    pub alive: bool,
    /// 失效原因（仅 `alive = false` 时给出可读中文说明）。
    pub alive_reason: Option<String>,
    /// note 类型：关联笔记的当前标题；其他类型为空。
    pub linked_title: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// 资料登记摘要：不解析路径、不探测文件、不读取关联笔记。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralMaterialSummary {
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub title: String,
    pub note: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub revision: i64,
}

/// 仅供共享业务核心使用的登记行；不探测文件系统、不读取关联笔记。
pub(crate) struct GeneralMaterialRecord {
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub title: String,
    pub path: String,
    pub note: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

impl GeneralMaterialRecord {
    pub(crate) fn summary(&self, conn: &Connection) -> AppResult<GeneralMaterialSummary> {
        let snapshot = crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "general.material",
            &self.id,
            &self.updated_at,
        )?;
        Ok(GeneralMaterialSummary {
            id: self.id.clone(),
            project_id: self.project_id.clone(),
            kind: self.kind.clone(),
            title: self.title.clone(),
            note: self.note.clone(),
            sort_order: self.sort_order,
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
            revision: snapshot.revision,
        })
    }
}

/// 项目内聚合计数，不读取关联资源正文或探测文件系统。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralStatsSummary {
    pub total_items: i64,
    pub todo_items: i64,
    pub doing_items: i64,
    pub blocked_items: i64,
    pub done_items: i64,
    pub milestones_total: i64,
    pub milestones_open: i64,
    pub milestones_done: i64,
    pub milestones_skipped: i64,
    pub linked_tasks: i64,
    pub materials_total: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GeneralActivityEvent {
    pub kind: String,
    pub ref_id: String,
    pub title: String,
    pub status: Option<String>,
    pub at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GeneralStats {
    pub total_items: i64,
    pub todo_items: i64,
    pub doing_items: i64,
    pub blocked_items: i64,
    pub done_items: i64,
    pub milestones_total: i64,
    pub milestones_open: i64,
    pub milestones_done: i64,
    pub milestones_skipped: i64,
    pub linked_tasks: i64,
    pub materials_total: i64,
    pub materials_alive: i64,
    pub current_milestone: Option<GeneralMilestone>,
    pub recent_activity: Vec<GeneralActivityEvent>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralMilestoneList {
    pub milestones: Vec<GeneralMilestone>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralMilestoneSaved {
    pub milestone: GeneralMilestone,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralMaterialList {
    pub materials: Vec<GeneralMaterial>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralMaterialSaved {
    pub material: GeneralMaterial,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralStatsReport {
    pub stats: GeneralStats,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralApplyTemplateResult {
    pub applied: bool,
    pub items_created: i64,
    pub milestones_created: i64,
    pub reason: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralMaterialOpened {
    pub kind: String,
    pub opened: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralOk {
    pub ok: bool,
}

// ── 模板输入（前端常量下发，后端只做校验与真实落库）─────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateMilestoneInput {
    pub title: String,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateStageInput {
    pub title: String,
    #[serde(default)]
    pub items: Vec<String>,
    #[serde(default)]
    pub milestone: Option<TemplateMilestoneInput>,
}
