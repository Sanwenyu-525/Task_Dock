//! 游戏工作空间返回模型。

use super::*;

// ── 返回模型 ────────────────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameProjectFact {
    pub id: String,
    pub project_id: String,
    pub engine: String,
    pub detection_method: String,
    pub engine_version: String,
    pub evidence: String,
    pub created_at: String,
    pub updated_at: String,
}

/// 只读扫描结果：不落库；确认后由 `game_project_facts_save` 持久化。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameDetectionReport {
    pub engine: String,
    pub engine_version: String,
    /// 命中的真实特征标记（相对项目根的路径片段）；未命中为空。
    pub evidence: Vec<String>,
    /// 多引擎标记冲突：除胜出引擎外，其余命中引擎的特征标记；无冲突为空。
    pub conflicts: Vec<String>,
    pub root_exists: bool,
    pub root_path: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameAsset {
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub location: String,
    pub size_bytes: i64,
    pub modified_at: String,
    pub item_id: Option<String>,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
    /// 桌面读时计算：路径当前是否指向允许打开的文件（不落库）。
    pub path_exists: bool,
    /// 仅桌面读取探测；Agent 元数据读取不填充此字段。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path_status: Option<GameAssetPathStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path_status_message: Option<String>,
    /// 读时计算：关联事项是否仍存在（弱引用，不落库）。
    pub item_exists: bool,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GameAssetPathStatus {
    Available,
    Missing,
    Inaccessible,
    OutsideProject,
    Unresolved,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameBuild {
    pub id: String,
    pub project_id: String,
    pub target: String,
    pub engine: String,
    pub config: String,
    pub status: String,
    pub built_at: String,
    pub log_path: String,
    pub log_summary: String,
    pub artifact_path: String,
    pub source: String,
    pub item_id: Option<String>,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
    pub log_exists: bool,
    pub artifact_exists: bool,
    /// 读时计算：关联事项是否仍存在（弱引用，不落库）。
    pub item_exists: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameTestRecord {
    pub id: String,
    pub project_id: String,
    pub build_id: Option<String>,
    pub title: String,
    pub scope: String,
    pub result: String,
    pub tested_at: String,
    pub summary: String,
    pub defect_count: i64,
    pub item_id: Option<String>,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
    /// 读时计算：关联构建是否仍存在（弱引用，不落库）。
    pub build_exists: bool,
    /// 读时计算：关联事项是否仍存在（弱引用，不落库）。
    pub item_exists: bool,
}

// ── 命令响应包装 ────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct GameFactGot {
    pub facts: Option<GameProjectFact>,
}

#[derive(Serialize)]
pub struct GameFactSaved {
    pub facts: GameProjectFact,
}

#[derive(Serialize)]
pub struct GameDetection {
    pub detection: GameDetectionReport,
    pub facts: Option<GameProjectFact>,
}

#[derive(Serialize)]
pub struct GameAssetList {
    pub assets: Vec<GameAsset>,
}

#[derive(Serialize)]
pub struct GameAssetSaved {
    pub asset: GameAsset,
}

#[derive(Serialize)]
pub struct GameBuildList {
    pub builds: Vec<GameBuild>,
}

#[derive(Serialize)]
pub struct GameBuildSaved {
    pub build: GameBuild,
}

#[derive(Serialize)]
pub struct GameTestList {
    pub tests: Vec<GameTestRecord>,
}

#[derive(Serialize)]
pub struct GameTestSaved {
    pub test: GameTestRecord,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameOk {
    pub ok: bool,
}

/// 游戏项目概览统计（项目中枢「专业工作进展」摘要）。
///
/// 口径（全部为整表聚合，不加载资源 / 构建 / 测试行，也不扫描产物与日志文件）：
/// - `asset_count`：登记资源总数（不判断路径是否存在，避免逐条磁盘探测）；
/// - `build_count` 与三种状态计数：构建真实状态 `success` / `failed` / `planned`；
/// - `test_count` 与三种结果计数：测试真实结果 `passed` / `failed` / `blocked`；
/// - `latest_build_at` / `latest_build_status`：按 `built_at` 排序的最近一条构建，无记录为 `None`；
/// - `updated_at`：领域表最近一次 `updated_at`，空项目为 `None`。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameOverviewStats {
    pub project_id: String,
    pub asset_count: i64,
    pub build_count: i64,
    pub successful_build_count: i64,
    pub failed_build_count: i64,
    pub planned_build_count: i64,
    pub test_count: i64,
    pub passed_test_count: i64,
    pub failed_test_count: i64,
    pub blocked_test_count: i64,
    pub latest_build_at: Option<String>,
    pub latest_build_status: Option<String>,
    pub updated_at: Option<String>,
}
