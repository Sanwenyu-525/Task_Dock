//! Single SVG contract for the editable draft preview and persisted graph export.
//! Only known shapes/tokens and escaped text enter the image; this renderer never lays out nodes.

use std::collections::BTreeMap;
use std::fmt::Write;

use serde::Serialize;
use serde_json::Value;

use crate::collab::model::VisualDocument;
use crate::collab::visual_resources::style_tokens::{
    resolve_for_content, resolve_optional_reference, StyleTokens,
};
use crate::error::{AppError, AppResult};

const NODE_W: f64 = 160.0;
const NODE_H: f64 = 56.0;

const GRID_SIZE: u32 = 20;
const GRID_DOT: u32 = 1;
const MARKER_PATH: &str = "M0 0 L8 4 L0 8 Z";
const EDGE_LABEL_X: f64 = 6.0;
const EDGE_LABEL_Y: f64 = -4.0;
const NODE_KINDS: [&str; 12] = [
    "start", "end", "decision", "store", "note", "external", "source", "sink", "module", "service",
    "ui", "process",
];

#[derive(Debug, Serialize)]
#[serde(tag = "element", rename_all = "lowercase")]
enum NodeShape {
    Rect { width: f64, height: f64, rx: f64 },
    Polygon { points: &'static str },
    Path { d: &'static str },
}

impl NodeShape {
    fn tag_and_attributes(&self) -> (&'static str, String) {
        match self {
            Self::Rect { width, height, rx } => (
                "rect",
                format!(r#"width="{width}" height="{height}" rx="{rx}""#),
            ),
            Self::Polygon { points } => ("polygon", format!(r#"points="{points}""#)),
            Self::Path { d } => ("path", format!(r#"d="{d}""#)),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEditorTheme {
    tokens: StyleTokens,
    node_width: f64,
    node_height: f64,
    grid_size: u32,
    grid_dot: u32,
    marker_path: &'static str,
    horizontal: [[f64; 2]; 2],
    vertical: [[f64; 2]; 2],
    label_offset: [f64; 2],
    shapes: BTreeMap<&'static str, NodeShape>,
    palette: BTreeMap<&'static str, String>,
}

/// Immutable theme and graph geometry only. Clients fetch on preset change,
/// then reposition existing SVG shapes locally while the pointer moves.
#[tauri::command]
pub fn collab_graph_editor_theme(style_preset: Option<Value>) -> AppResult<GraphEditorTheme> {
    let tokens = resolve_optional_reference(style_preset.as_ref())?;
    let shapes = NODE_KINDS
        .iter()
        .map(|&kind| Ok((kind, node_shape(kind, tokens.radius)?)))
        .collect::<AppResult<BTreeMap<_, _>>>()?;
    let mut palette: BTreeMap<_, _> = SEMANTIC_COLORS
        .iter()
        .map(|&(name, color)| (name, color.to_string()))
        .collect();
    palette.insert(ACCENT, tokens.primary.clone());
    Ok(GraphEditorTheme {
        tokens,
        shapes,
        palette,
        node_width: NODE_W,
        node_height: NODE_H,
        grid_size: GRID_SIZE,
        grid_dot: GRID_DOT,
        marker_path: MARKER_PATH,
        horizontal: edge_anchors(true),
        vertical: edge_anchors(false),
        label_offset: [EDGE_LABEL_X, EDGE_LABEL_Y],
    })
}

fn edge_anchors(horizontal: bool) -> [[f64; 2]; 2] {
    if horizontal {
        [[NODE_W, NODE_H / 2.0], [0.0, NODE_H / 2.0]]
    } else {
        [[NODE_W / 2.0, NODE_H], [NODE_W / 2.0, 0.0]]
    }
}

pub fn render_svg(doc: &VisualDocument) -> AppResult<String> {
    render_graph_svg(&doc.source_content)
}

/// Input is graph DSL only; no document lookup, database context, or local resource paths.
#[tauri::command]
pub fn collab_graph_render_preview(source_content: String) -> AppResult<String> {
    render_graph_svg(&source_content)
}

fn render_graph_svg(source: &str) -> AppResult<String> {
    if source.len() > 512 * 1024 {
        return Err(AppError::Validation("图内容超过 512 KiB".into()));
    }
    let graph: Value =
        serde_json::from_str(source).map_err(|_| AppError::Validation("图内容损坏".into()))?;
    let style = resolve_for_content(&graph)?;
    let nodes = graph
        .get("nodes")
        .and_then(Value::as_array)
        .ok_or_else(|| AppError::Validation("图缺少 nodes".into()))?;
    let edges = graph
        .get("edges")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    if nodes.len() > 200 || edges.len() > 400 {
        return Err(AppError::Validation("图超过节点或连线数量上限".into()));
    }

    let layout = &graph["layout"];
    let direction = layout["direction"].as_str().unwrap_or("TB");
    let horizontal = match direction {
        "TB" => false,
        "LR" => true,
        _ => return Err(AppError::Validation("不支持的布局方向".into())),
    };

    let mut positions = BTreeMap::new();
    let mut render_nodes = Vec::with_capacity(nodes.len());
    let (mut max_x, mut max_y) = (0.0_f64, 0.0_f64);
    for (index, node) in nodes.iter().enumerate() {
        let id = node["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| AppError::Validation("缺少节点 id".into()))?;
        // The deterministic fallback is only for legacy/template DSL without coordinates.
        let x = dimension(&node["x"], 0.0, 5000.0, 60.0 + (index % 3) as f64 * 220.0)?;
        let y = dimension(&node["y"], 0.0, 5000.0, 80.0 + (index / 3) as f64 * 140.0)?;
        if positions.insert(id, (x, y)).is_some() {
            return Err(AppError::Validation("重复节点 id".into()));
        }
        max_x = max_x.max(x);
        max_y = max_y.max(y);
        render_nodes.push((node, id, x, y));
    }
    let width = dimension(&layout["width"], 320.0, 6000.0, (max_x + 260.0).max(720.0))?;
    let height = dimension(&layout["height"], 320.0, 6000.0, (max_y + 180.0).max(360.0))?;

    let mut svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\" viewBox=\"0 0 {width} {height}\" data-direction=\"{direction}\" role=\"img\">\n\
        <style>text{{font-family:{font};font-size:{body}px;fill:{text}}}\
        .vwb-bg{{fill:{background}}}\
        .vwb-node{{fill:{surface};stroke:{border};stroke-width:{border_width};}}\
        .vwb-edge{{stroke:{border};stroke-width:{border_width};}}</style>\n\
        <defs><pattern id=\"grid\" width=\"{GRID_SIZE}\" height=\"{GRID_SIZE}\" patternUnits=\"userSpaceOnUse\"><circle cx=\"{GRID_DOT}\" cy=\"{GRID_DOT}\" r=\"{GRID_DOT}\" fill=\"{grid}\"/></pattern>\
        <marker id=\"arrow\" markerWidth=\"8\" markerHeight=\"8\" refX=\"7\" refY=\"4\" orient=\"auto\"><path d=\"{MARKER_PATH}\" fill=\"{border}\"/></marker></defs>\n\
        <rect class=\"vwb-bg\" width=\"{width}\" height=\"{height}\"/>\n\
        <rect fill=\"url(#grid)\" width=\"{width}\" height=\"{height}\"/>\n",
        font = style.font_family, body = style.body_size, text = style.text,
        background = style.background, surface = style.surface, border = style.border,
        border_width = style.border_width, grid = style.grid,
    );

    for edge in edges {
        let from = edge["from"].as_str().and_then(|id| positions.get(id));
        let to = edge["to"].as_str().and_then(|id| positions.get(id));
        let (Some(&(fx, fy)), Some(&(tx, ty))) = (from, to) else {
            return Err(AppError::Validation("连线引用了不存在的节点".into()));
        };
        let [[from_x, from_y], [to_x, to_y]] = edge_anchors(horizontal);
        let (x1, y1, x2, y2) = (fx + from_x, fy + from_y, tx + to_x, ty + to_y);
        let _ = writeln!(svg, "<line class=\"vwb-edge\" x1=\"{x1}\" y1=\"{y1}\" x2=\"{x2}\" y2=\"{y2}\" marker-end=\"url(#arrow)\"/>");
        if let Some(label) = edge["label"].as_str().filter(|text| !text.is_empty()) {
            let _ = writeln!(
                svg,
                "<text class=\"vwb-edge-label\" x=\"{}\" y=\"{}\">{}</text>",
                (x1 + x2) / 2.0 + EDGE_LABEL_X,
                (y1 + y2) / 2.0 + EDGE_LABEL_Y,
                escape_xml(label)
            );
        }
    }

    for (node, id, x, y) in render_nodes {
        let kind = node["kind"].as_str().unwrap_or("process");
        let shape = node_shape(kind, style.radius)?;
        let (element, attrs) = shape.tag_and_attributes();
        let fill = node["color"]
            .as_str()
            .and_then(|color| resolve_node_fill(color, &style))
            .map(|color| format!(" style=\"fill:{color}\""))
            .unwrap_or_default();
        let label = escape_xml(node["label"].as_str().unwrap_or(id));
        let _ = writeln!(svg,
            "<g data-kind=\"{kind}\" transform=\"translate({x},{y})\">\n<{element} class=\"vwb-node\" {attrs}{fill}/>\n<text x=\"80\" y=\"28\" text-anchor=\"middle\" dominant-baseline=\"middle\">{label}</text>\n</g>",
            );
    }
    svg.push_str("</svg>");
    Ok(svg)
}

fn dimension(value: &Value, min: f64, max: f64, fallback: f64) -> AppResult<f64> {
    if value.is_null() {
        return Ok(fallback.clamp(min, max));
    }
    value
        .as_f64()
        .filter(|n| (min..=max).contains(n))
        .ok_or_else(|| AppError::Validation(format!("图坐标或尺寸须在 {min} 至 {max} 之间")))
}

fn node_shape(kind: &str, radius: f64) -> AppResult<NodeShape> {
    let rect = |rx| NodeShape::Rect {
        width: NODE_W,
        height: NODE_H,
        rx,
    };
    Ok(match kind {
        "start" | "end" => rect(NODE_H / 2.0),
        "decision" => NodeShape::Polygon {
            points: "80,0 160,28 80,56 0,28",
        },
        "store" => NodeShape::Path {
            d: "M0 10 C0 -2 160 -2 160 10 V46 C160 58 0 58 0 46 Z M0 10 C0 22 160 22 160 10",
        },
        "note" => NodeShape::Path {
            d: "M0 0 H142 L160 18 V56 H0 Z M142 0 V18 H160",
        },
        "external" => NodeShape::Polygon {
            points: "16,0 144,0 160,28 144,56 16,56 0,28",
        },
        "source" => NodeShape::Polygon {
            points: "16,0 160,0 144,56 0,56",
        },
        "sink" => NodeShape::Polygon {
            points: "0,0 144,0 160,56 16,56",
        },
        "module" | "service" | "ui" | "process" => rect(radius),
        _ => return Err(AppError::Validation("不支持的图节点类型".into())),
    })
}

const SEMANTIC_COLORS: &[(&str, &str)] = &[
    ("var(--status-success)", "#1a7f37"),
    ("var(--status-warning)", "#bf8700"),
    ("var(--status-danger)", "#cf222e"),
    ("var(--text-tertiary)", "#8c959f"),
];
const ACCENT: &str = "var(--accent)";

fn semantic_color<'a>(name: &str, style: &'a StyleTokens) -> Option<&'a str> {
    if name == ACCENT {
        return Some(&style.primary);
    }
    SEMANTIC_COLORS
        .iter()
        .find_map(|&(token, color)| (name == token).then_some(color))
}

// Only these palette entries or literal short/long hex colors pass through.
// Legacy unrecognized CSS variables fall back to the preset surface.
fn resolve_node_fill<'a>(color: &'a str, style: &'a StyleTokens) -> Option<&'a str> {
    let color = color.trim();
    semantic_color(color, style).or_else(|| {
        (matches!(color.len(), 4 | 7)
            && color
                .strip_prefix('#')
                .is_some_and(|h| h.bytes().all(|byte| byte.is_ascii_hexdigit())))
        .then_some(color)
    })
}

fn escape_xml(text: &str) -> String {
    text.chars()
        .filter(|&c| matches!(c, '\t' | '\n' | '\r' | '\u{20}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}'))
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
