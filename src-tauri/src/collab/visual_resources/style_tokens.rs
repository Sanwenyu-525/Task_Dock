//! P1 Renderer Token：把样式预设的受控 token 映射为 SVG 渲染参数。
//!
//! 安全边界：只接受 hex 颜色、受控字体族与夹取后的数值；资源内容永远不能
//! 直接拼进 SVG 的 CSS/属性，未知版本仍按 RESOURCE_VERSION_NOT_FOUND 失败。

use serde::Serialize;
use serde_json::{json, Value};

use crate::collab::model::VisualDocument;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleTokens {
    pub background: String,
    pub grid: String,
    pub primary: String,
    pub surface: String,
    pub border: String,
    pub text: String,
    pub font_family: String,
    pub title_size: f64,
    pub body_size: f64,
    pub radius: f64,
    pub border_width: f64,
}

impl Default for StyleTokens {
    fn default() -> Self {
        Self {
            background: "#ffffff".to_string(),
            grid: "#eaeef2".to_string(),
            primary: "#0969da".to_string(),
            surface: "#f6f8fa".to_string(),
            border: "#8c959f".to_string(),
            text: "#1f2328".to_string(),
            font_family: "Segoe UI,sans-serif".to_string(),
            title_size: 16.0,
            body_size: 12.0,
            radius: 8.0,
            border_width: 1.0,
        }
    }
}

/// 校验精确版本和可选 hash。既有无 hash 引用可读；显式错误 hash 不能静默降级。
pub fn validate_reference(reference: &Value) -> AppResult<()> {
    resolve_reference(reference)?;
    Ok(())
}

/// 新写入只保存规范结构，缺失 hash 时补齐目录的真实摘要。
pub fn normalize_reference(reference: &Value) -> AppResult<Value> {
    let (resource, _) = resolve_reference(reference)?;
    Ok(json!({
        "id": resource.summary.id,
        "version": resource.summary.version,
        "sha256": resource.summary.content_sha256,
    }))
}

pub(super) fn resolve_reference(
    reference: &Value,
) -> AppResult<(super::VisualResource, StyleTokens)> {
    let object = reference
        .as_object()
        .ok_or_else(|| AppError::Validation("样式引用必须是对象".into()))?;
    let id = object
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::Validation("样式引用缺少 id".into()))?;
    let version = object
        .get("version")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::Validation("样式引用缺少 version".into()))?;
    let resource = super::get(id, Some(version))?;
    if resource.summary.kind != "style_preset" {
        return Err(AppError::Validation(format!("资源 {id} 不是样式预设")));
    }
    if let Some(supplied) = object.get("sha256") {
        if !supplied
            .as_str()
            .is_some_and(|hash| hash.eq_ignore_ascii_case(&resource.summary.content_sha256))
        {
            return Err(AppError::Validation(format!(
                "RESOURCE_HASH_MISMATCH: {id}@{version} 样式资源哈希不匹配"
            )));
        }
    }
    let tokens = from_content(&resource.content)?;
    Ok((resource, tokens))
}

/// 从文档内嵌的 `stylePreset` 引用解析 token；没有引用时返回旧默认样式。
pub fn resolve_for_document(doc: &VisualDocument) -> AppResult<StyleTokens> {
    let content: Value = serde_json::from_str(&doc.source_content).unwrap_or(Value::Null);
    resolve_for_content(&content)
}

/// Used by both the document exporter and the stateless draft preview renderer.
pub(in crate::collab) fn resolve_for_content(content: &Value) -> AppResult<StyleTokens> {
    resolve_optional_reference(content.get("stylePreset"))
}

pub(in crate::collab) fn resolve_optional_reference(
    reference: Option<&Value>,
) -> AppResult<StyleTokens> {
    reference
        .map(|value| resolve_reference(value).map(|(_, tokens)| tokens))
        .transpose()
        .map(Option::unwrap_or_default)
}

fn from_content(content: &Value) -> AppResult<StyleTokens> {
    let tokens = content
        .get("tokens")
        .ok_or_else(|| AppError::Validation("样式预设缺少 tokens".to_string()))?;
    let canvas = object(tokens, "canvas")?;
    let color = object(tokens, "color")?;
    let typography = object(tokens, "typography")?;
    let shape = object(tokens, "shape")?;

    Ok(StyleTokens {
        background: hex_color(canvas, "background")?,
        grid: hex_color(canvas, "grid")?,
        primary: hex_color(color, "primary")?,
        surface: hex_color(color, "surface")?,
        border: hex_color(color, "border")?,
        text: hex_color(color, "text")?,
        font_family: font_family(typography.get("fontFamily").and_then(Value::as_str))?,
        title_size: number(typography, "titleSize", 12.0, 28.0)?,
        body_size: number(typography, "bodySize", 10.0, 20.0)?,
        radius: number(shape, "radius", 0.0, 24.0)?,
        border_width: number(shape, "borderWidth", 1.0, 3.0)?,
    })
}

fn object<'a>(parent: &'a Value, key: &str) -> AppResult<&'a Value> {
    parent
        .get(key)
        .filter(|value| value.is_object())
        .ok_or_else(|| AppError::Validation(format!("样式预设缺少 {key}")))
}

fn hex_color(parent: &Value, key: &str) -> AppResult<String> {
    let value = parent
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::Validation(format!("样式预设缺少颜色 {key}")))?;
    let bytes = value.as_bytes();
    if bytes.len() != 7
        || bytes[0] != b'#'
        || !bytes[1..].iter().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(AppError::Validation(format!(
            "样式颜色 {key} 必须是 #RRGGBB"
        )));
    }
    Ok(value.to_ascii_lowercase())
}

fn font_family(value: Option<&str>) -> AppResult<String> {
    match value.unwrap_or("system") {
        "system" => Ok("Segoe UI,sans-serif".to_string()),
        "mono" => Ok("Consolas,monospace".to_string()),
        other => Err(AppError::Validation(format!("不支持的字体族：{other}"))),
    }
}

fn number(parent: &Value, key: &str, min: f64, max: f64) -> AppResult<f64> {
    let value = parent
        .get(key)
        .and_then(Value::as_f64)
        .ok_or_else(|| AppError::Validation(format!("样式预设缺少数值 {key}")))?;
    if !value.is_finite() {
        return Err(AppError::Validation(format!("样式数值 {key} 非法")));
    }
    Ok(value.clamp(min, max))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn document(style: Option<Value>) -> VisualDocument {
        let mut content = json!({"nodes": [], "edges": []});
        if let Some(style) = style {
            content["stylePreset"] = style;
        }
        VisualDocument {
            template_origin: None,
            id: "vd_test".into(),
            project_id: "pp_test".into(),
            workspace_project_id: "wp_test".into(),
            plan_id: None,
            title: "测试".into(),
            description: String::new(),
            kind: "flowchart".into(),
            authoring_mode: "manual".into(),
            schema_version: 1,
            source_format: "json".into(),
            source_content: content.to_string(),
            renderer: "graph".into(),
            preview_asset: None,
            status: "draft".into(),
            version: 1,
            revision: 1,
            created_by: "user".into(),
            updated_by: "user".into(),
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-01T00:00:00Z".into(),
        }
    }

    #[test]
    fn missing_reference_keeps_legacy_tokens() {
        let tokens = resolve_for_document(&document(None)).expect("默认样式");
        assert_eq!(tokens, StyleTokens::default());
    }

    #[test]
    fn builtin_style_tokens_are_normalized() {
        let tokens = resolve_for_document(&document(Some(json!({
            "id": "taskdock-blueprint", "version": "1.0.0"
        }))))
        .expect("蓝图样式");
        assert!(tokens.background.starts_with('#'));
        assert_eq!(tokens.font_family, "Consolas,monospace");
        assert!((0.0..=24.0).contains(&tokens.radius));
    }

    #[test]
    fn explicit_bad_version_and_non_style_are_rejected() {
        let err = resolve_for_document(&document(Some(json!({
            "id": "taskdock-default", "version": "9.9.9"
        }))))
        .expect_err("错误版本");
        assert!(format!("{err}").contains("RESOURCE_VERSION_NOT_FOUND"));

        let err = resolve_for_document(&document(Some(json!({
            "id": "bug-diagnosis", "version": "1.0.0"
        }))))
        .expect_err("模板不是样式");
        assert!(format!("{err}").contains("不是样式预设"));
    }

    #[test]
    fn unsafe_colors_and_fonts_are_rejected() {
        let mut content = json!({
            "tokens": {
                "canvas": {"background": "url(javascript:alert(1))", "grid": "#E4EAF2"},
                "color": {"primary": "#315B91", "surface": "#FFFFFF", "border": "#D8E0EA", "text": "#182536"},
                "typography": {"fontFamily": "system", "titleSize": 18, "bodySize": 14},
                "shape": {"radius": 10, "borderWidth": 1}
            }
        });
        assert!(from_content(&content).is_err());

        content["tokens"]["canvas"]["background"] = json!("#F7F9FC");
        content["tokens"]["typography"]["fontFamily"] = json!("Comic Sans");
        assert!(from_content(&content).is_err());
    }

    #[test]
    fn render_svg_uses_style_tokens() {
        let mut doc = document(None);
        doc.source_content = json!({
            "nodes": [{"id": "n1", "label": "入库"}],
            "edges": [],
            "stylePreset": {"id": "taskdock-blueprint", "version": "1.0.0"},
        })
        .to_string();
        let svg = crate::collab::visual::render_svg(&doc).expect("渲染");
        assert!(svg.contains(".vwb-bg{fill:#0f2742}"));
        assert!(svg.contains(".vwb-node{fill:#12395c;stroke:#3c7fb1"));
        assert!(svg.contains("font-family:Consolas,monospace"));
        assert!(svg.contains("rx=\"6\""));
    }

    #[test]
    fn numeric_tokens_are_clamped() {
        let content = json!({
            "tokens": {
                "canvas": {"background": "#F7F9FC", "grid": "#E4EAF2"},
                "color": {"primary": "#315B91", "surface": "#FFFFFF", "border": "#D8E0EA", "text": "#182536"},
                "typography": {"fontFamily": "mono", "titleSize": 999, "bodySize": -1},
                "shape": {"radius": 999, "borderWidth": 0}
            }
        });
        let tokens = from_content(&content).expect("夹取数值");
        assert_eq!(tokens.title_size, 28.0);
        assert_eq!(tokens.body_size, 10.0);
        assert_eq!(tokens.radius, 24.0);
        assert_eq!(tokens.border_width, 1.0);
    }
}
