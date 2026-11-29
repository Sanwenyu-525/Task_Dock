//! 设计版本、快照、恢复与影响分析契约。

use super::link_types::{GameContentImplementationRef, GameContentLink};
use super::object_types::{GameContentFields, GameContentObject};
use serde::{Deserialize, Serialize};

// ── W4a：设计版本与影响分析模型 ─────────────────────────────────────────

/// 设计快照中的机制参数值；只保存设计值，不保存数据库行 ID 或时间。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignSnapshotParameter {
    pub key: String,
    pub display_name: String,
    pub value_type: String,
    pub unit: String,
    pub default_value: String,
    pub min_value: String,
    pub max_value: String,
    pub formula: String,
    pub design_reason: String,
    pub verification_criteria: String,
    pub sort_order: i64,
}

/// 不可变设计快照内容。`schema_version` 描述本 JSON 的字段约定，不随对象 revision 变化。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignSnapshot {
    pub schema_version: i64,
    pub object_type: String,
    pub name: String,
    pub summary: String,
    pub fields: GameContentFields,
    pub parameters: Vec<GameContentDesignSnapshotParameter>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignVersion {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub version_no: i64,
    pub status: String,
    pub parent_version_id: Option<String>,
    pub schema_version: i64,
    pub content_hash: String,
    pub summary: String,
    pub author: String,
    pub created_at: String,
    pub updated_at: String,
    pub approved_at: String,
    pub content: GameContentDesignSnapshot,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignVersionList {
    pub versions: Vec<GameContentDesignVersion>,
    pub total: i64,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignVersionInput {
    pub project_id: String,
    pub object_id: String,
    pub summary: Option<String>,
    pub author: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignRestoreInput {
    pub id: String,
    pub expected_revision: Option<i64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignRestoreResult {
    pub version: GameContentDesignVersion,
    pub object: GameContentObject,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDesignCompare {
    pub left: GameContentDesignVersion,
    pub right: GameContentDesignVersion,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImpactBuild {
    pub id: String,
    pub target: String,
    pub status: String,
    pub built_at: String,
    pub item_id: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImpactTest {
    pub id: String,
    pub title: String,
    pub result: String,
    pub tested_at: String,
    pub build_id: Option<String>,
    pub item_id: Option<String>,
    pub defect_count: i64,
}

/// 对象级只读影响面：直接使用对象的事项、资源、实现引用与构建/测试证据。
///
/// 构建/测试没有对象外键，只能通过事项弱关联命中；未关联事项的构建/测试不会被猜测纳入。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImpact {
    pub object_id: String,
    pub design_version_id: Option<String>,
    pub item_count: i64,
    pub asset_count: i64,
    pub implementation_count: i64,
    pub build_count: i64,
    pub test_count: i64,
    pub design_version_count: i64,
    pub items: Vec<GameContentLink>,
    pub assets: Vec<GameContentLink>,
    pub implementations: Vec<GameContentImplementationRef>,
    pub builds: Vec<GameContentImpactBuild>,
    pub tests: Vec<GameContentImpactTest>,
}
