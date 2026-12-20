//! 图 / 原型 / 组件内容的规范化（自 visual.rs 299–653 行拆分）。

use super::*;

pub(super) fn normalize_graph(kind: &str, value: Value) -> AppResult<String> {
    let obj = required_object(&value, "图内容")?;
    let style_preset = obj
        .get("stylePreset")
        .map(crate::collab::visual_resources::style_tokens::normalize_reference)
        .transpose()?;
    let nodes = obj
        .get("nodes")
        .and_then(|v| v.as_array())
        .ok_or_else(|| AppError::Validation("缺少 nodes 数组".to_string()))?;
    if nodes.is_empty() {
        return Err(AppError::Validation("至少需要一个节点".to_string()));
    }
    if nodes.len() > MAX_NODES {
        return Err(AppError::Validation(format!("节点数超过 {MAX_NODES} 上限")));
    }
    let direction = obj
        .get("layout")
        .and_then(|v| v.get("direction"))
        .and_then(|v| v.as_str())
        .unwrap_or("TB");
    let direction = validate_enum(direction, "布局方向", &["TB", "LR"])?;
    let node_kinds: &[&str] = match kind {
        "architecture" => &["module", "service", "store", "ui", "external"],
        "dataflow" => &["source", "process", "store", "sink"],
        _ => &["start", "process", "decision", "end", "note"],
    };
    let mut out_nodes = Vec::new();
    let mut ids = BTreeSet::new();
    for (index, node) in nodes.iter().enumerate() {
        let node_obj = required_object(node, "节点")?;
        let id = node_obj
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if id.is_empty() {
            return Err(AppError::Validation("节点 id 不能为空".to_string()));
        }
        if !ids.insert(id.to_string()) {
            return Err(AppError::Validation(format!("节点 id 重复：{id}")));
        }
        let label = node_obj.get("label").and_then(|v| v.as_str()).unwrap_or(id);
        let label = validate_text(label, "节点标题", 200, true)?;
        let nkind = node_obj
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("process");
        let nkind = validate_enum(nkind, "节点类型", node_kinds)?;
        let config = node_obj.get("config").cloned().unwrap_or_else(|| json!({}));
        if !config.is_object() {
            return Err(AppError::Validation("节点 config 必须是对象".to_string()));
        }
        scan_value(&config)?;
        // 人工编辑的位置必须原样保留；缺失时才生成确定性默认坐标。
        let default_x = 60.0 + (index % 3) as f64 * 220.0;
        let default_y = 80.0 + (index / 3) as f64 * 140.0;
        let x = number_in_range(node_obj.get("x"), "节点 x", 0.0, 5000.0, default_x)?;
        let y = number_in_range(node_obj.get("y"), "节点 y", 0.0, 5000.0, default_y)?;
        let color = match node_obj.get("color").and_then(|v| v.as_str()) {
            Some(raw) if !raw.trim().is_empty() => {
                let raw = raw.trim();
                validate_node_color(raw)?;
                Some(raw.to_string())
            }
            _ => None,
        };
        let mut node_value = json!({
            "id": id, "label": label, "kind": nkind, "config": config,
            "x": x, "y": y
        });
        if let Some(color) = color {
            node_value["color"] = Value::String(color);
        }
        out_nodes.push(node_value);
    }

    let edges = obj
        .get("edges")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if edges.len() > MAX_EDGES {
        return Err(AppError::Validation(format!("连线数超过 {MAX_EDGES} 上限")));
    }
    let mut out_edges = Vec::new();
    let mut edge_ids = BTreeSet::new();
    for (i, edge) in edges.iter().enumerate() {
        let edge_obj = required_object(edge, "连线")?;
        let from = edge_obj.get("from").and_then(|v| v.as_str()).unwrap_or("");
        let to = edge_obj.get("to").and_then(|v| v.as_str()).unwrap_or("");
        if !ids.contains(from) || !ids.contains(to) {
            return Err(AppError::Validation(format!(
                "连线引用了不存在的节点：{from} → {to}"
            )));
        }
        let eid = edge_obj
            .get("id")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("e{}", i + 1));
        if !edge_ids.insert(eid.clone()) {
            return Err(AppError::Validation(format!("连线 id 重复：{eid}")));
        }
        let label = edge_obj.get("label").and_then(|v| v.as_str()).unwrap_or("");
        let label = validate_text(label, "连线标题", 200, false)?;
        out_edges.push(json!({"id": eid, "from": from, "to": to, "label": label}));
    }

    // 画布尺寸：显式值优先（320–6000），否则按节点包围盒推导并留出余量。
    let max_x = out_nodes
        .iter()
        .filter_map(|n| n.get("x").and_then(|v| v.as_f64()))
        .fold(0.0_f64, f64::max);
    let max_y = out_nodes
        .iter()
        .filter_map(|n| n.get("y").and_then(|v| v.as_f64()))
        .fold(0.0_f64, f64::max);
    let layout_obj = obj.get("layout").cloned().unwrap_or_else(|| json!({}));
    let layout_map = layout_obj.as_object();
    let width = number_in_range(
        layout_map.and_then(|m| m.get("width")),
        "画布宽度",
        320.0,
        6000.0,
        (max_x + 260.0).max(720.0),
    )?;
    let height = number_in_range(
        layout_map.and_then(|m| m.get("height")),
        "画布高度",
        320.0,
        6000.0,
        (max_y + 180.0).max(360.0),
    )?;
    let mut normalized = json!({
        "nodes": out_nodes,
        "edges": out_edges,
        "layout": {
            "direction": direction,
            "width": width,
            "height": height
        }
    });
    if let Some(style) = style_preset {
        normalized["stylePreset"] = style;
    }
    Ok(normalized.to_string())
}

pub(super) fn normalize_prototype(value: Value) -> AppResult<String> {
    let obj = required_object(&value, "原型内容")?;
    let pages = obj
        .get("pages")
        .and_then(|v| v.as_array())
        .ok_or_else(|| AppError::Validation("缺少 pages 数组".to_string()))?;
    if pages.is_empty() {
        return Err(AppError::Validation("至少需要一个页面".to_string()));
    }
    if pages.len() > MAX_PAGES {
        return Err(AppError::Validation(format!("页面数超过 {MAX_PAGES} 上限")));
    }
    let mut page_ids = BTreeSet::new();
    let mut all_pages = Vec::new();
    for page in pages {
        let p = required_object(page, "页面")?;
        let id = p.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
        if id.is_empty() || !page_ids.insert(id.to_string()) {
            return Err(AppError::Validation(format!("页面 id 为空或重复：{id}")));
        }
        let name = validate_text(
            p.get("name").and_then(|v| v.as_str()).unwrap_or(id),
            "页面名称",
            200,
            true,
        )?;
        let components = p
            .get("components")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        if components.len() > MAX_COMPONENTS_PER_PAGE {
            return Err(AppError::Validation(format!(
                "单页组件数超过 {MAX_COMPONENTS_PER_PAGE} 上限"
            )));
        }
        let mut comp_ids = BTreeSet::new();
        let mut out_components = Vec::new();
        for comp in &components {
            out_components.push(normalize_component(comp, &mut comp_ids)?);
        }
        all_pages.push(json!({"id": id, "name": name, "components": out_components}));
    }

    let viewport = obj.get("viewport").cloned().unwrap_or_else(|| json!({}));
    let vp = required_object(&viewport, "viewport")?;
    let width = vp.get("width").and_then(|v| v.as_f64()).unwrap_or(400.0);
    let height = vp.get("height").and_then(|v| v.as_f64()).unwrap_or(640.0);
    if !(280.0..=3840.0).contains(&width) || !(320.0..=2160.0).contains(&height) {
        return Err(AppError::Validation(
            "viewport 尺寸超出允许范围（宽 280–3840，高 320–2160）".to_string(),
        ));
    }
    let state = obj
        .get("state")
        .map(|v| -> AppResult<Value> {
            if !v.is_object() {
                return Err(AppError::Validation("state 必须是对象".to_string()));
            }
            scan_value(v)?;
            Ok(v.clone())
        })
        .transpose()?
        .unwrap_or_else(|| json!({}));

    // 事件目标必须真实存在：避免保存后出现死链（页面删除/改名后的常见问题）。
    let page_ids: BTreeSet<String> = all_pages
        .iter()
        .filter_map(|p| p.get("id").and_then(|v| v.as_str()).map(str::to_string))
        .collect();
    let component_ids: BTreeSet<String> = all_pages
        .iter()
        .flat_map(|p| {
            p.get("components")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default()
        })
        .filter_map(|c| c.get("id").and_then(|v| v.as_str()).map(str::to_string))
        .collect();
    for page in &all_pages {
        let page_id = page.get("id").and_then(|v| v.as_str()).unwrap_or("");
        for comp in page
            .get("components")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let comp_id = comp.get("id").and_then(|v| v.as_str()).unwrap_or("");
            for (key, event) in comp
                .get("events")
                .and_then(|v| v.as_object())
                .into_iter()
                .flatten()
            {
                let action = event.get("action").and_then(|v| v.as_str()).unwrap_or("");
                let target = event.get("target").and_then(|v| v.as_str()).unwrap_or("");
                let ok = match action {
                    "navigate" => page_ids.contains(target),
                    "openModal" => component_ids.contains(target),
                    _ => true,
                };
                if !ok {
                    return Err(AppError::Validation(format!(
                        "页面 {page_id} 组件 {comp_id} 的 {key} 指向不存在的目标：{target}"
                    )));
                }
            }
        }
    }

    Ok(json!({
        "schemaVersion": 1,
        "viewport": {"width": width.round(), "height": height.round()},
        "pages": all_pages,
        "state": state
    })
    .to_string())
}

fn normalize_component(comp: &Value, ids: &mut BTreeSet<String>) -> AppResult<Value> {
    let c = required_object(comp, "组件")?;
    let id = c.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
    if id.is_empty() || !ids.insert(id.to_string()) {
        return Err(AppError::Validation(format!("组件 id 为空或重复：{id}")));
    }
    let ty = c.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let ty = validate_enum(ty, "组件类型", COMPONENT_TYPES)?;
    let x = number_in_range(c.get("x"), "x", 0.0, 5000.0, 0.0)?;
    let y = number_in_range(c.get("y"), "y", 0.0, 5000.0, 0.0)?;
    let w = number_in_range(c.get("w"), "w", 1.0, 2000.0, 120.0)?;
    let h = number_in_range(c.get("h"), "h", 1.0, 2000.0, 40.0)?;

    let props = c.get("props").cloned().unwrap_or_else(|| json!({}));
    let props_obj = required_object(&props, "props")?;
    let mut out_props = Map::new();
    for (k, v) in props_obj {
        scan_text(k)?;
        match v {
            Value::String(s) => {
                out_props.insert(
                    k.clone(),
                    Value::String(validate_text(s, "组件属性", 500, false)?),
                );
            }
            Value::Number(_) | Value::Bool(_) => {
                out_props.insert(k.clone(), v.clone());
            }
            _ => {
                return Err(AppError::Validation(
                    "props 只允许字符串/数字/布尔值".to_string(),
                ))
            }
        };
    }

    let style = c.get("style").cloned().unwrap_or_else(|| json!({}));
    let style_obj = required_object(&style, "style")?;
    let mut out_style = Map::new();
    for (k, v) in style_obj {
        if !STYLE_KEYS.contains(&k.as_str()) {
            return Err(AppError::Validation(format!("不支持的样式键：{k}")));
        }
        let s = v.as_str().ok_or_else(|| {
            AppError::Validation("样式值必须是字符串（px/hex/var token）".to_string())
        })?;
        validate_style_value(s)?;
        out_style.insert(k.clone(), Value::String(s.to_string()));
    }

    let events = c.get("events").cloned().unwrap_or_else(|| json!({}));
    let events_obj = required_object(&events, "events")?;
    let mut out_events = Map::new();
    for (k, v) in events_obj {
        if !EVENT_KEYS.contains(&k.as_str()) {
            return Err(AppError::Validation(format!("不支持的事件：{k}")));
        }
        let e = required_object(v, "事件")?;
        let action = e.get("action").and_then(|x| x.as_str()).unwrap_or("");
        let action = validate_enum(action, "事件动作", ACTIONS)?;
        let target = e.get("target").and_then(|x| x.as_str()).unwrap_or("");
        if action != "closeModal" && action != "toggle" && target.is_empty() {
            return Err(AppError::Validation(format!("事件 {action} 需要 target")));
        }
        let mut ev = Map::new();
        ev.insert("action".to_string(), Value::String(action));
        if !target.is_empty() {
            ev.insert(
                "target".to_string(),
                Value::String(validate_text(target, "事件目标", 200, true)?),
            );
        }
        if let Some(value) = e.get("value") {
            scan_value(value)?;
            ev.insert("value".to_string(), value.clone());
        }
        out_events.insert(k.clone(), Value::Object(ev));
    }

    Ok(json!({
        "id": id, "type": ty,
        "x": x.round(), "y": y.round(), "w": w.round(), "h": h.round(),
        "props": out_props, "style": out_style, "events": out_events
    }))
}

