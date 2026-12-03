//! 可视化资源目录（P1）：内置 manifest、类型与只读 Catalog。
//!
//! 边界：
//! - P1 只提供 builtin 资源；global/project 自定义资源在持久化阶段接入。
//! - 资源版本不可变；显式版本不存在必须报 RESOURCE_VERSION_NOT_FOUND，不静默换最新。
//! - 前端 / MCP 只拿摘要或完整资源，不复制 manifest 内容。

mod agent;
pub mod commands;
pub mod create;
pub(crate) use agent::read_for_agent;
mod manifest;
pub mod style_apply;
pub mod style_tokens;
mod templates;

use serde::Serialize;
use serde_json::{json, Value};

use crate::collab::util::sha256_bytes;
use crate::error::{AppError, AppResult};

pub use manifest::builtin_resources;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualResourceSummary {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub content_sha256: String,
    pub scope: String,
    pub workspace_project_id: Option<String>,
    pub compatible_kinds: Vec<String>,
    pub status: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualResource {
    #[serde(flatten)]
    pub summary: VisualResourceSummary,
    pub content: Value,
}

const RESOURCE_KINDS: &[&str] = &[
    "style_preset",
    "template",
    "prompt_recipe",
    "component_pack",
];
const SCOPES: &[&str] = &["builtin", "global", "project"];

fn summary(spec: &manifest::ResourceSpec) -> VisualResourceSummary {
    let bytes = serde_json::to_vec(&spec.content).unwrap_or_default();
    VisualResourceSummary {
        id: spec.id.to_string(),
        kind: spec.kind.to_string(),
        name: spec.name.to_string(),
        description: spec.description.to_string(),
        version: spec.version.to_string(),
        content_sha256: sha256_bytes(&bytes),
        scope: "builtin".to_string(),
        workspace_project_id: None,
        compatible_kinds: spec
            .compatible_kinds
            .iter()
            .map(|kind| kind.to_string())
            .collect(),
        status: "active".to_string(),
        tags: spec.tags.iter().map(|tag| tag.to_string()).collect(),
    }
}

/// 列出内置资源。`compatible_kind` 是文档类型过滤（flowchart/architecture/...）。
pub fn list(
    kind: Option<&str>,
    compatible_kind: Option<&str>,
    query: Option<&str>,
    scope: Option<&str>,
) -> AppResult<Vec<VisualResourceSummary>> {
    if let Some(kind) = kind {
        if !RESOURCE_KINDS.contains(&kind) {
            return Err(AppError::Validation(format!("未知资源类型：{kind}")));
        }
    }
    if let Some(scope) = scope {
        if !SCOPES.contains(&scope) {
            return Err(AppError::Validation(format!("未知资源范围：{scope}")));
        }
    }
    let keyword = query.unwrap_or("").trim().to_lowercase();
    let mut items = Vec::new();
    for spec in builtin_resources() {
        if kind.is_some_and(|value| value != spec.kind) {
            continue;
        }
        if compatible_kind.is_some_and(|value| !spec.compatible_kinds.contains(&value)) {
            continue;
        }
        // P1 只有 builtin；请求其他 scope 时返回空，而不是伪造项目资源。
        if scope.is_some_and(|value| value != "builtin") {
            continue;
        }
        if !keyword.is_empty() {
            let haystack = format!(
                "{} {} {} {}",
                spec.id,
                spec.name,
                spec.description,
                spec.tags.join(" ")
            )
            .to_lowercase();
            if !haystack.contains(&keyword) {
                continue;
            }
        }
        items.push(summary(&spec));
    }
    items.sort_by(|a, b| a.kind.cmp(&b.kind).then(a.id.cmp(&b.id)));
    Ok(items)
}

/// 读取单个资源。`version` 缺省取当前 builtin 版本；显式错误版本直接报错。
pub fn get(id: &str, version: Option<&str>) -> AppResult<VisualResource> {
    let spec = builtin_resources()
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| AppError::NotFound(format!("RESOURCE_NOT_FOUND: {id}")))?;
    if let Some(requested) = version {
        if requested != spec.version {
            return Err(AppError::NotFound(format!(
                "RESOURCE_VERSION_NOT_FOUND: {id}@{requested}"
            )));
        }
    }
    let summary = summary(&spec);
    Ok(VisualResource {
        summary,
        content: spec.content,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collab::visual;

    #[test]
    fn builtin_manifest_has_stable_ids_and_counts() {
        let items = builtin_resources();
        assert_eq!(items.len(), 20);
        assert_eq!(
            items
                .iter()
                .filter(|item| item.kind == "style_preset")
                .count(),
            5
        );
        assert_eq!(
            items.iter().filter(|item| item.kind == "template").count(),
            9
        );
        assert_eq!(
            items
                .iter()
                .filter(|item| item.kind == "prompt_recipe")
                .count(),
            6
        );
        let mut ids = std::collections::BTreeSet::new();
        for item in &items {
            assert!(ids.insert(item.id), "资源 ID 重复：{}", item.id);
            assert_eq!(item.version, "1.0.0");
            assert!(!item.content.is_null());
        }
    }

    #[test]
    fn every_template_content_passes_backend_normalize() {
        for item in builtin_resources()
            .into_iter()
            .filter(|item| item.kind == "template")
        {
            let content = serde_json::to_string(&item.content).expect("序列化模板");
            let kind = item.compatible_kinds[0];
            visual::normalize_content(kind, "json", &content)
                .unwrap_or_else(|e| panic!("模板 {} 未通过 {} 校验：{e}", item.id, kind));
        }
    }

    #[test]
    fn summary_hash_matches_content_and_is_hex() {
        for item in builtin_resources() {
            let summary = summary(&item);
            assert_eq!(summary.content_sha256.len(), 64);
            assert!(summary
                .content_sha256
                .chars()
                .all(|c| c.is_ascii_hexdigit()));
            assert_eq!(summary.scope, "builtin");
            assert_eq!(summary.status, "active");
        }
    }

    #[test]
    fn list_filters_by_kind_compatible_kind_and_query() {
        let templates = list(Some("template"), None, None, None).expect("模板列表");
        assert_eq!(templates.len(), 9);
        let prototypes = list(None, Some("prototype"), None, None).expect("原型资源");
        assert!(prototypes.iter().all(|item| item.kind != "style_preset"
            || item.compatible_kinds.contains(&"prototype".to_string())));
        assert!(prototypes
            .iter()
            .any(|item| item.id == "product-dashboard-wireframe"));
        let bug = list(None, None, Some("bug-diagnosis"), None).expect("搜索");
        assert!(bug.iter().any(|item| item.id == "bug-diagnosis"));
        assert!(bug.iter().any(|item| item.id == "bug-diagnosis-visual"));
        let project = list(None, None, None, Some("project")).expect("项目范围");
        assert!(project.is_empty());
    }

    #[test]
    fn explicit_resource_version_must_match_or_fail() {
        let current = get("bug-diagnosis", Some("1.0.0")).expect("当前版本");
        assert_eq!(current.summary.id, "bug-diagnosis");
        assert_eq!(current.content["kind"], json!("flowchart"));
        let err = get("bug-diagnosis", Some("9.9.9")).expect_err("错误版本必须失败");
        assert!(format!("{err}").contains("RESOURCE_VERSION_NOT_FOUND"));
        let err = get("missing-resource", None).expect_err("未知资源必须失败");
        assert!(format!("{err}").contains("RESOURCE_NOT_FOUND"));
    }

    #[test]
    fn recipes_include_output_contract_and_quality_checks() {
        for item in builtin_resources()
            .into_iter()
            .filter(|item| item.kind == "prompt_recipe")
        {
            assert!(item.content["outputContract"]["format"] == json!("json"));
            assert!(item.content["outputContract"]["requiredTopLevelFields"]
                .as_array()
                .is_some_and(|fields| !fields.is_empty()));
            assert!(item.content["qualityChecklist"]
                .as_array()
                .is_some_and(|checks| !checks.is_empty()));
            assert!(item.content["forbiddenBehaviors"]
                .as_array()
                .is_some_and(|checks| !checks.is_empty()));
        }
    }
}
