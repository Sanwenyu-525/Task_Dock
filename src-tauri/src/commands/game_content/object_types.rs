//! 内容对象、字段、机制参数与编辑输入契约。

use serde::{Deserialize, Serialize};
// ── 返回模型 ────────────────────────────────────────────────────────────

/// 对象的专属字段合并为一层：按 `objectType` 只有对应字段有值。
/// 前端按类型分组展示，空串不渲染；M1 再按类型拆分 DTO。
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentFields {
    pub goal: String,
    pub experience: String,
    pub rules: String,
    pub dependencies: String,
    pub purpose: String,
    pub triggers: String,
    pub preconditions: String,
    pub state_rules: String,
    pub parameters: String,
    pub failure_cases: String,
    pub objective: String,
    pub flow: String,
    pub entry_exit: String,
    pub gates: String,
    pub rewards: String,
    /// 角色新增字段缺省且不输出空值，保持旧对象与设计快照 JSON / 哈希不变。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub character_role: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub character_motivation: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub character_background: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentObject {
    pub id: String,
    pub project_id: String,
    pub object_type: String,
    pub name: String,
    pub slug: String,
    pub summary: String,
    pub parent_object_id: Option<String>,
    pub lifecycle_status: String,
    /// W2：三态分离，均由保存接口单独校验；不能用单一完成度替代。
    pub design_status: String,
    pub implementation_status: String,
    pub verification_status: String,
    pub sort_order: i64,
    pub revision: i64,
    pub created_at: String,
    pub updated_at: String,
    pub fields: GameContentFields,
}

/// W2：机制设计参数（设计值）。观察值不写入本表，避免把引擎采集回写设计。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentParameter {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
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
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentEdge {
    pub id: String,
    pub project_id: String,
    pub source_object_id: String,
    pub target_object_id: String,
    pub relation_type: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentList {
    pub objects: Vec<GameContentObject>,
    pub total: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentDetail {
    pub object: GameContentObject,
    pub relations: Vec<GameContentEdge>,
    pub children: Vec<GameContentObject>,
    /// W2：仅 mechanic 有值；其他类型返回空数组，前端不渲染参数表。
    pub parameters: Vec<GameContentParameter>,
}

// ── 输入模型 ────────────────────────────────────────────────────────────

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentFieldsInput {
    pub goal: Option<String>,
    pub experience: Option<String>,
    pub rules: Option<String>,
    pub dependencies: Option<String>,
    pub purpose: Option<String>,
    pub triggers: Option<String>,
    pub preconditions: Option<String>,
    pub state_rules: Option<String>,
    pub parameters: Option<String>,
    pub failure_cases: Option<String>,
    pub objective: Option<String>,
    pub flow: Option<String>,
    pub entry_exit: Option<String>,
    pub gates: Option<String>,
    pub rewards: Option<String>,
    pub character_role: Option<String>,
    pub character_motivation: Option<String>,
    pub character_background: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentParameterInput {
    pub key: String,
    pub display_name: String,
    pub value_type: String,
    pub unit: Option<String>,
    pub default_value: String,
    pub min_value: Option<String>,
    pub max_value: Option<String>,
    pub formula: Option<String>,
    pub design_reason: Option<String>,
    pub verification_criteria: Option<String>,
    pub sort_order: Option<i64>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentSaveInput {
    pub project_id: String,
    pub id: Option<String>,
    pub object_type: String,
    pub name: String,
    pub slug: Option<String>,
    pub summary: Option<String>,
    pub parent_object_id: Option<String>,
    pub lifecycle_status: Option<String>,
    /// W2：三态均可独立更新；缺省时更新保留原值、新建取默认值。
    pub design_status: Option<String>,
    pub implementation_status: Option<String>,
    pub verification_status: Option<String>,
    pub sort_order: Option<i64>,
    /// 更新时必填；新建时忽略。
    pub expected_revision: Option<i64>,
    #[serde(default)]
    pub fields: GameContentFieldsInput,
    /// W2：mechanic 结构化参数全量替换；缺省表示不修改，空数组表示清空。
    #[serde(default)]
    pub parameter_rows: Option<Vec<GameContentParameterInput>>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentRelationInput {
    pub project_id: String,
    pub source_object_id: String,
    pub target_object_id: String,
    pub relation_type: String,
    pub note: Option<String>,
}
