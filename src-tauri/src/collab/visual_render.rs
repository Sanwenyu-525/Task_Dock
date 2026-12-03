//! 服务端 SVG 生成：把已校验的 GraphContent 渲染为可导出的 SVG。
//!
//! 独立于 `visual.rs` 的文档/版本事务，便于规模门禁与渲染测试；
//! 样式只来自 `visual_resources::style_tokens` 的白名单 token。

use std::collections::BTreeMap;

use serde_json::Value;

use crate::collab::model::VisualDocument;
use crate::error::{AppError, AppResult};

/// 按边的层级做简单分层布局（不依赖前端 canvas）。
pub fn render_svg(doc: &VisualDocument) -> AppResult<String> {
    let style = crate::collab::visual_resources::style_tokens::resolve_for_document(doc)?;
    let graph: Value = serde_json::from_str(&doc.source_content)
        .map_err(|_| AppError::Validation("图内容损坏".to_string()))?;
    let nodes = graph
        .get("nodes")
        .and_then(|v| v.as_array())
        .ok_or_else(|| AppError::Validation("图缺少 nodes".to_string()))?;
    let edges = graph
        .get("edges")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let direction = graph
        .get("layout")
        .and_then(|v| v.get("direction"))
        .and_then(|v| v.as_str())
        .unwrap_or("TB");

    let mut layers: BTreeMap<String, usize> = BTreeMap::new();
    for node in nodes {
        let id = node.get("id").and_then(|v| v.as_str()).unwrap_or("");
        layers.insert(id.to_string(), 0);
    }
    // 最多迭代 N 次，避免异常图导致死循环。
    for _ in 0..nodes.len().min(200) {
        let mut changed = false;
        for e in &edges {
            let from = e.get("from").and_then(|v| v.as_str()).unwrap_or("");
            let to = e.get("to").and_then(|v| v.as_str()).unwrap_or("");
            if let (Some(&lf), Some(&lt)) = (layers.get(from), layers.get(to)) {
                if lf + 1 > lt {
                    layers.insert(to.to_string(), lf + 1);
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }

    let mut per_layer: BTreeMap<usize, Vec<(String, String)>> = BTreeMap::new();
    for node in nodes {
        let id = node.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let label = node.get("label").and_then(|v| v.as_str()).unwrap_or(id);
        let layer = *layers.get(id).unwrap_or(&0);
        per_layer
            .entry(layer)
            .or_default()
            .push((id.to_string(), label.to_string()));
    }

    let node_w = 170.0;
    let node_h = 46.0;
    let gap_x = 210.0;
    let gap_y = 70.0;
    let max_layer = per_layer.keys().copied().max().unwrap_or(0);
    let max_rows = per_layer.values().map(|v| v.len()).max().unwrap_or(1);
    let (width, height) = if direction == "LR" {
        (
            (max_layer + 1) as f64 * gap_x + 40.0,
            max_rows as f64 * gap_y + 40.0,
        )
    } else {
        (
            max_rows as f64 * 200.0 + 40.0,
            (max_layer + 1) as f64 * gap_y + 40.0,
        )
    };

    let mut positions: BTreeMap<String, (f64, f64)> = BTreeMap::new();
    for (layer, items) in &per_layer {
        for (i, (id, _)) in items.iter().enumerate() {
            let (x, y) = if direction == "LR" {
                (40.0 + *layer as f64 * gap_x, 40.0 + i as f64 * gap_y)
            } else {
                (40.0 + i as f64 * 200.0, 40.0 + *layer as f64 * gap_y)
            };
            positions.insert(id.clone(), (x, y));
        }
    }

    let mut svg = String::new();
    svg.push_str(&format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\" viewBox=\"0 0 {width} {height}\" role=\"img\">\n"
    ));
    svg.push_str(&format!(
        "<style>text{{font-family:{font};font-size:{body}px;fill:{text}}}\
         .vwb-bg{{fill:{background}}}\
         .vwb-node{{fill:{surface};stroke:{border};stroke-width:{border_width};}}\
         .vwb-edge{{stroke:{border};}}</style>\n\
         <rect class=\"vwb-bg\" x=\"0\" y=\"0\" width=\"{width}\" height=\"{height}\"/>\n",
        font = &style.font_family,
        body = style.body_size,
        text = &style.text,
        background = &style.background,
        surface = &style.surface,
        border = &style.border,
        border_width = style.border_width,
    ));
    for e in &edges {
        let from = e.get("from").and_then(|v| v.as_str()).unwrap_or("");
        let to = e.get("to").and_then(|v| v.as_str()).unwrap_or("");
        let (fx, fy) = positions.get(from).copied().unwrap_or((0.0, 0.0));
        let (tx, ty) = positions.get(to).copied().unwrap_or((0.0, 0.0));
        let x1 = if direction == "LR" {
            fx + node_w
        } else {
            fx + node_w / 2.0
        };
        let y1 = if direction == "LR" {
            fy + node_h / 2.0
        } else {
            fy + node_h
        };
        let x2 = if direction == "LR" {
            tx
        } else {
            tx + node_w / 2.0
        };
        let y2 = if direction == "LR" {
            ty + node_h / 2.0
        } else {
            ty
        };
        svg.push_str(&format!(
            "<line class=\"vwb-edge\" x1=\"{x1:.1}\" y1=\"{y1:.1}\" x2=\"{x2:.1}\" y2=\"{y2:.1}\" marker-end=\"url(#arrow)\"/>\n"
        ));
    }
    let mut labels: BTreeMap<String, String> = BTreeMap::new();
    for node in nodes {
        let id = node.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let label = node.get("label").and_then(|v| v.as_str()).unwrap_or(id);
        labels.insert(id.to_string(), label.to_string());
    }
    for (id, label) in &labels {
        let (x, y) = positions.get(id).copied().unwrap_or((0.0, 0.0));
        svg.push_str(&format!(
            "<rect class=\"vwb-node\" x=\"{x:.1}\" y=\"{y:.1}\" width=\"{node_w}\" height=\"{node_h}\" rx=\"{radius}\"/>\n",
            radius = style.radius,
        ));
        svg.push_str(&format!(
            "<text x=\"{:.1}\" y=\"{:.1}\">{}</text>\n",
            x + 10.0,
            y + 27.0,
            escape_xml(label)
        ));
    }
    svg.push_str(&format!(
        "<defs><marker id=\"arrow\" markerWidth=\"8\" markerHeight=\"8\" refX=\"6\" refY=\"3\" orient=\"auto\"><path d=\"M0,0 L6,3 L0,6\" fill=\"{}\"/></marker></defs>\n",
        style.border
    ));
    svg.push_str("</svg>");
    Ok(svg)
}

fn escape_xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
