//! 固定版本样式应用到现有画布：只改 `sourceContent.stylePreset`，走统一更新事务。
//!
//! 样式 token 的真正渲染仍在 `visual_render`；这里只保存不可变引用，确保之后
//! 版本历史能还原当时使用的样式版本，不因目录最新版本变化而漂移。

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::collab::actor::Actor;
use crate::collab::model::{VisualDocument, VisualPatch};
use crate::collab::visual;
use crate::error::{AppError, AppResult};

use super::{VisualResource, VisualResourceSummary};

const GRAPH_KINDS: &[&str] = &["flowchart", "architecture", "dataflow"];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApplyStyleInput {
    pub style_id: String,
    pub version: String,
    pub expected_revision: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyStyleResult {
    pub document: VisualDocument,
    pub style: VisualResourceSummary,
}

/// 把固定样式版本写入文档并生成新版本；权限、归档、revision 冲突由更新事务统一处理。
pub fn apply_style(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
    input: &ApplyStyleInput,
) -> AppResult<ApplyStyleResult> {
    let style = load_style(&input.style_id, &input.version)?;
    let current = visual::get_document(conn, actor, document_id)?;
    if !GRAPH_KINDS.contains(&current.kind.as_str()) {
        return Err(AppError::Validation("样式应用暂只支持图类画布".to_string()));
    }
    if !style.summary.compatible_kinds.contains(&current.kind) {
        return Err(AppError::Validation(format!(
            "样式 {} 不兼容文档类型 {}",
            style.summary.id, current.kind
        )));
    }

    let content = with_style_reference(&current.source_content, &style)?;
    let patch = VisualPatch {
        source_content: Some(content),
        ..VisualPatch::default()
    };
    let document = visual::update_document(
        conn,
        actor,
        document_id,
        input.expected_revision,
        &patch,
        "应用样式预设",
    )?;
    Ok(ApplyStyleResult {
        document,
        style: style.summary,
    })
}

fn load_style(id: &str, version: &str) -> AppResult<VisualResource> {
    let style = super::get(id, Some(version))?;
    if style.summary.kind != "style_preset" {
        return Err(AppError::Validation(format!("资源 {id} 不是样式预设")));
    }
    Ok(style)
}

fn with_style_reference(source_content: &str, style: &VisualResource) -> AppResult<String> {
    let mut value: Value = serde_json::from_str(source_content)
        .map_err(|_| AppError::Validation("图内容损坏".to_string()))?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| AppError::Validation("图内容必须是对象".to_string()))?;
    object.insert(
        "stylePreset".to_string(),
        json!({
            "id": style.summary.id,
            "version": style.summary.version,
            "sha256": style.summary.content_sha256,
        }),
    );
    Ok(value.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn style() -> VisualResource {
        super::super::get("taskdock-blueprint", Some("1.0.0")).expect("style")
    }

    #[test]
    fn style_reference_is_immutable_and_keeps_other_fields() {
        let source = json!({
            "nodes": [{"id": "n1", "label": "入库"}],
            "edges": [],
            "layout": {"direction": "LR"},
        })
        .to_string();
        let updated = with_style_reference(&source, &style()).expect("apply");
        let value: Value = serde_json::from_str(&updated).expect("json");
        assert_eq!(value["stylePreset"]["id"], "taskdock-blueprint");
        assert_eq!(value["stylePreset"]["version"], "1.0.0");
        assert_eq!(value["stylePreset"]["sha256"].as_str().unwrap().len(), 64);
        assert_eq!(value["layout"]["direction"], "LR");
    }

    #[test]
    fn non_style_resource_is_rejected() {
        let err = load_style("bug-diagnosis", "1.0.0").expect_err("template");
        assert!(format!("{err}").contains("不是样式预设"));
    }
}
