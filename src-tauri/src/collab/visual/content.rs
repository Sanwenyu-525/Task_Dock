//! 内容校验、静态内容与 Mermaid 解析（自 visual.rs 654–1049 行拆分）。

use super::*;

pub(super) fn number_in_range(
    value: Option<&Value>,
    field: &str,
    min: f64,
    max: f64,
    default: f64,
) -> AppResult<f64> {
    let n = match value {
        Some(v) => v
            .as_f64()
            .ok_or_else(|| AppError::Validation(format!("{field} 必须是数字")))?,
        None => default,
    };
    if !n.is_finite() || n < min || n > max {
        return Err(AppError::Validation(format!(
            "{field} 超出范围 {min}–{max}"
        )));
    }
    Ok(n)
}

/// 节点颜色只允许语义 Token 或 hex；避免把任意 CSS 枚举写成颜色。
pub(super) fn validate_node_color(value: &str) -> AppResult<()> {
    let v = value.trim();
    let token = v.starts_with("var(--") && v.ends_with(')');
    let hex = v.starts_with('#')
        && matches!(v.len(), 4 | 7)
        && v[1..].chars().all(|c| c.is_ascii_hexdigit());
    if token || hex {
        Ok(())
    } else {
        Err(AppError::Validation(format!(
            "节点颜色不合法：{value}（只允许 var(--token) 或 #hex）"
        )))
    }
}

pub(super) fn validate_style_value(value: &str) -> AppResult<()> {
    let v = value.trim();
    if v.is_empty() {
        return Ok(());
    }
    let lower = v.to_ascii_lowercase();
    let ok = (v.starts_with("var(--") && v.ends_with(')'))
        || (v.starts_with('#')
            && (v.len() == 4 || v.len() == 7)
            && v[1..].chars().all(|c| c.is_ascii_hexdigit()))
        || v.ends_with("px") && v[..v.len() - 2].parse::<f64>().is_ok()
        || v.parse::<f64>().is_ok()
        || matches!(
            lower.as_str(),
            "left" | "center" | "right" | "row" | "column" | "bold" | "normal" | "none"
        );
    if !ok {
        return Err(AppError::Validation(format!(
            "样式值不合法：{value}（只允许 var(--token)/hex/Npx/数字/枚举）"
        )));
    }
    Ok(())
}

/// 资产引用：既支持平台资产 ID（`va_…`），也兼容旧版受控路径。
fn is_asset_id(value: &str) -> bool {
    value.starts_with("va_")
        && value.len() > 3
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub(super) fn validate_asset_ref(raw: &str) -> AppResult<String> {
    let value = raw.trim();
    if is_asset_id(value) {
        return Ok(value.to_string());
    }
    validate_asset_path(value)
}

/// Collect only the image slots defined by the DSL, not arbitrary labels or
/// prompt text. Stable page/component IDs stop a legacy path being copied into
/// another slot while modifying the rest of a legacy UI document.
fn asset_reference_slots(
    kind: &str,
    content: &str,
    preview_asset: Option<&str>,
) -> BTreeMap<Vec<String>, String> {
    let mut references = BTreeMap::new();
    if let Some(reference) = preview_asset.filter(|v| !v.trim().is_empty()) {
        references.insert(vec!["previewAsset".into()], reference.trim().to_string());
    }
    let Ok(value) = serde_json::from_str::<Value>(content) else {
        return references;
    };
    match kind {
        "static_image" | "bug_annotation" => {
            let alternate = if kind == "static_image" {
                "asset"
            } else {
                "image"
            };
            for key in ["assetId", alternate] {
                if let Some(reference) = value
                    .get(key)
                    .and_then(Value::as_str)
                    .filter(|v| !v.trim().is_empty())
                {
                    references.insert(vec![key.into()], reference.trim().to_string());
                }
            }
        }
        "prototype" => {
            if let Some(pages) = value.get("pages").and_then(Value::as_array) {
                for page in pages {
                    let page_id = page.get("id").and_then(Value::as_str).unwrap_or_default();
                    if let Some(components) = page.get("components").and_then(Value::as_array) {
                        for component in components {
                            let id = component
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or_default();
                            if let Some(reference) = component
                                .get("props")
                                .and_then(|p| p.get("assetId"))
                                .and_then(Value::as_str)
                                .filter(|v| !v.trim().is_empty())
                            {
                                references.insert(
                                    vec![
                                        "prototype".into(),
                                        page_id.into(),
                                        id.into(),
                                        "assetId".into(),
                                    ],
                                    reference.trim().to_string(),
                                );
                            }
                        }
                    }
                }
            }
        }
        _ => {}
    }
    references
}

pub(crate) fn validate_asset_references(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    kind: &str,
    content: &str,
    preview_asset: Option<&str>,
    current: Option<&VisualDocument>,
    historical_snapshot: bool,
) -> AppResult<()> {
    let previous = current
        .map(|doc| {
            asset_reference_slots(&doc.kind, &doc.source_content, doc.preview_asset.as_deref())
        })
        .unwrap_or_default();
    // Merge repeated IDs conservatively: a new slot must not be hidden by an
    // earlier valid existing slot referencing the same archived asset.
    let mut checked: BTreeMap<String, bool> = BTreeMap::new();
    let mut legacy_paths = BTreeSet::new();
    for (slot, reference) in asset_reference_slots(kind, content, preview_asset) {
        let retained = previous.get(&slot) == Some(&reference);
        if is_asset_id(&reference) {
            let allow_archived = historical_snapshot || retained;
            checked
                .entry(reference)
                .and_modify(|allowed| *allowed &= allow_archived)
                .or_insert(allow_archived);
        } else if actor.kind != ActorKind::Ui || !retained {
            return Err(AppError::Validation(
                "新图片引用必须是本项目的受控资产 ID；旧路径不能新建或迁移".into(),
            ));
        } else {
            legacy_paths.insert(reference);
        }
    }
    if checked.len() + legacy_paths.len() > MAX_VISUAL_DOCUMENT_ASSET_REFS {
        return Err(AppError::Validation(format!(
            "单文档最多引用 {MAX_VISUAL_DOCUMENT_ASSET_REFS} 个不同的图片资产"
        )));
    }
    super::super::assets::validate_references(conn, actor, project_id, checked)
}

pub(crate) fn ensure_document_writable(doc: &VisualDocument) -> AppResult<()> {
    if doc.status == "archived" {
        return Err(AppError::Forbidden("归档文档只读".into()));
    }
    Ok(())
}

fn image_axis(obj: &Map<String, Value>, key: &str) -> AppResult<Option<f64>> {
    match obj.get(key).filter(|value| !value.is_null()) {
        Some(value) => {
            number_in_range(Some(value), key, 1.0, 16_384.0, 1.0).map(|number| Some(number.round()))
        }
        None => Ok(None),
    }
}

pub(super) fn normalize_annotation(value: Value) -> AppResult<String> {
    let obj = required_object(&value, "标注内容")?;
    let asset_id = obj
        .get("assetId")
        .and_then(|v| v.as_str())
        .map(validate_asset_ref)
        .transpose()?;
    let image = obj
        .get("image")
        .and_then(|v| v.as_str())
        .map(validate_asset_ref)
        .transpose()?;
    if asset_id.is_none() && image.is_none() {
        return Err(AppError::Validation(
            "缺少图片来源（assetId 或 image）".to_string(),
        ));
    }
    let width = image_axis(obj, "width")?;
    let height = image_axis(obj, "height")?;
    let annotations = obj
        .get("annotations")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if annotations.len() > 200 {
        return Err(AppError::Validation("标注最多 200 条".to_string()));
    }
    let mut out = Vec::new();
    for a in &annotations {
        let o = required_object(a, "标注")?;
        let shape = validate_enum(
            o.get("shape").and_then(|v| v.as_str()).unwrap_or("rect"),
            "标注形状",
            &["rect", "circle", "arrow", "text", "highlight"],
        )?;
        let x = number_in_range(o.get("x"), "x", 0.0, 16_384.0, 0.0)?;
        let y = number_in_range(o.get("y"), "y", 0.0, 16_384.0, 0.0)?;
        let minimum = if shape == "arrow" { -16_384.0 } else { 0.0 };
        let w = number_in_range(o.get("w"), "w", minimum, 16_384.0, 50.0)?;
        let h = number_in_range(o.get("h"), "h", minimum, 16_384.0, 50.0)?;
        let note = validate_text(
            o.get("note").and_then(|v| v.as_str()).unwrap_or(""),
            "标注说明",
            500,
            false,
        )?;
        let severity = validate_enum(
            o.get("severity")
                .and_then(|v| v.as_str())
                .unwrap_or("medium"),
            "严重程度",
            &["low", "medium", "high", "critical"],
        )?;
        let color = match o.get("color").and_then(|v| v.as_str()) {
            Some(raw) if !raw.trim().is_empty() => {
                let raw = raw.trim();
                validate_style_value(raw)?;
                Some(raw.to_string())
            }
            _ => None,
        };
        let mut item = json!({
            "shape": shape,
            "x": x.round(), "y": y.round(), "w": w.round(), "h": h.round(),
            "note": note, "severity": severity
        });
        if let Some(color) = color {
            item["color"] = Value::String(color);
        }
        out.push(item);
    }
    let mut doc = json!({
        "annotations": out
    });
    if let (Some(width), Some(height)) = (width, height) {
        doc["width"] = json!(width);
        doc["height"] = json!(height);
    }
    if let Some(asset_id) = asset_id {
        doc["assetId"] = Value::String(asset_id);
    }
    if let Some(image) = image {
        doc["image"] = Value::String(image);
    }
    Ok(doc.to_string())
}

pub(super) fn normalize_static(value: Value) -> AppResult<String> {
    let obj = required_object(&value, "图片内容")?;
    let asset_id = obj
        .get("assetId")
        .and_then(|v| v.as_str())
        .map(validate_asset_ref)
        .transpose()?;
    let asset = obj
        .get("asset")
        .and_then(|v| v.as_str())
        .map(validate_asset_ref)
        .transpose()?;
    if asset_id.is_none() && asset.is_none() {
        return Err(AppError::Validation(
            "缺少图片资产（assetId 或 asset）".to_string(),
        ));
    }
    let width = image_axis(obj, "width")?;
    let height = image_axis(obj, "height")?;
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));
    scan_value(&params)?;
    let mut doc = json!({"params": params});
    if let (Some(width), Some(height)) = (width, height) {
        doc["width"] = json!(width);
        doc["height"] = json!(height);
    }
    if let Some(asset_id) = asset_id {
        doc["assetId"] = Value::String(asset_id);
    }
    if let Some(asset) = asset {
        doc["asset"] = Value::String(asset);
    }
    Ok(doc.to_string())
}

/// 受限 Mermaid 解析：只支持 `graph TD/LR` + `A[Label] --> B[Label]`。
/// 不支持样式、点击事件、子图；解析失败明确报错，不静默降级。
pub(super) fn parse_mermaid(source: &str) -> AppResult<Value> {
    let mut nodes: BTreeMap<String, String> = BTreeMap::new();
    let mut edges = Vec::new();
    let mut direction = "TB";
    for raw in source.lines() {
        let line = raw.trim().trim_end_matches(';');
        if line.is_empty() || line.starts_with("%%") {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("graph ") || lower.starts_with("flowchart ") {
            let d = line.split_whitespace().nth(1).unwrap_or("TD");
            direction = if d.eq_ignore_ascii_case("LR") {
                "LR"
            } else {
                "TB"
            };
            continue;
        }
        let parts: Vec<&str> = line.split("-->").collect();
        if parts.len() != 2 {
            return Err(AppError::Validation(format!(
                "不支持的 Mermaid 语法：{line}（仅支持 A[标签] --> B[标签]）"
            )));
        }
        let left = parse_mermaid_node(parts[0].trim())?;
        let right = parse_mermaid_node(parts[1].trim())?;
        nodes.insert(left.0.clone(), left.1.clone());
        nodes.insert(right.0.clone(), right.1.clone());
        edges.push(json!({"from": left.0, "to": right.0, "label": ""}));
    }
    if nodes.is_empty() {
        return Err(AppError::Validation(
            "Mermaid 内容为空或没有连线".to_string(),
        ));
    }
    let list: Vec<Value> = nodes
        .into_iter()
        .map(|(id, label)| json!({"id": id, "label": label, "kind": "process", "config": {}}))
        .collect();
    Ok(json!({"nodes": list, "edges": edges, "layout": {"direction": direction}}))
}

fn parse_mermaid_node(raw: &str) -> AppResult<(String, String)> {
    let raw = raw.trim();
    let (id, label) = if let Some(open) = raw.find('[') {
        let close = raw
            .rfind(']')
            .ok_or_else(|| AppError::Validation("Mermaid 节点缺少 ]".to_string()))?;
        let id = raw[..open].trim();
        let label = raw[open + 1..close].trim().trim_matches('"');
        (id, label)
    } else {
        (raw, raw)
    };
    if id.is_empty() {
        return Err(AppError::Validation("Mermaid 节点 id 为空".to_string()));
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(AppError::Validation(format!("Mermaid 节点 id 非法：{id}")));
    }
    Ok((id.to_string(), label.to_string()))
}

