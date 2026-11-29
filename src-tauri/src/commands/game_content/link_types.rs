//! 对象关联及工程实现引用契约。

use serde::{Deserialize, Serialize};
/// 对象→公共事项或已登记资源的跨域关联（W1）。
///
/// 目标由数据库复合外键保证同项目且存在；`targetStatus` 对事项返回事项状态，
/// 对资源返回 `available` / `missing` / `unknown`（相对引用无法安全探测时为 unknown）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentLink {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub target_title: String,
    /// 事项阶段；资源类型（image/model/...）。
    pub target_subtitle: String,
    pub target_status: String,
    /// 资源登记路径；事项为空。只用于展示，不作为新的文件身份。
    pub target_path: String,
    pub role: String,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentLinkList {
    pub links: Vec<GameContentLink>,
    pub total: i64,
}

/// W3：工程实现引用（I0 人工登记 / I1 系统默认程序定位）。
///
/// 文件事实仍由 `game_assets` 持有；本 DTO 只把已登记资源解释为工程实现引用。
/// 设计版本尚未落地，`design_version_id` 始终为 `None`，不伪造版本。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImplementationRef {
    pub id: String,
    pub project_id: String,
    pub object_id: String,
    pub kind: String,
    pub asset_id: String,
    pub target_title: String,
    pub asset_kind: String,
    pub target_path: String,
    pub target_status: String,
    pub role: String,
    pub provider: String,
    pub source: String,
    pub design_version_id: Option<String>,
    pub observed_at: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImplementationList {
    pub refs: Vec<GameContentImplementationRef>,
    pub total: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImplementationOpenResult {
    pub link_id: String,
    pub provider: String,
    /// 系统已接受启动请求，不等于外部程序执行成功或文件内容已验证。
    pub launched: bool,
    pub target_path: String,
    pub target_status: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentLinkInput {
    pub project_id: String,
    pub object_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub role: Option<String>,
    pub note: Option<String>,
}

/// W3：把已登记资源声明为工程实现引用；`role` 是用户可读的角色名。
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct GameContentImplementationInput {
    pub project_id: String,
    pub object_id: String,
    pub kind: String,
    pub asset_id: String,
    pub role: Option<String>,
}
