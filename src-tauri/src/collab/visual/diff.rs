//! 快照差异计算（自 visual.rs 1960–2208 行拆分）。

use super::*;

pub(super) fn value_text(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    }
}

pub(super) fn summarize_content(raw: &str) -> String {
    let chars: String = raw.chars().take(120).collect();
    if raw.chars().count() > 120 {
        format!("{chars}…")
    } else {
        chars
    }
}

fn content_obj(snapshot: &Value) -> Value {
    let raw = snapshot
        .get("sourceContent")
        .and_then(|v| v.as_str())
        .unwrap_or("{}");
    serde_json::from_str(raw).unwrap_or_else(|_| json!({}))
}

pub(super) fn diff_graph(left: &Value, right: &Value, items: &mut Vec<DiffItem>) {
    let lg = content_obj(left);
    let rg = content_obj(right);
    let ln = lg
        .get("nodes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let rn = rg
        .get("nodes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut lmap = BTreeMap::new();
    for n in &ln {
        if let Some(id) = n.get("id").and_then(|v| v.as_str()) {
            lmap.insert(id.to_string(), n.clone());
        }
    }
    let mut rmap = BTreeMap::new();
    for n in &rn {
        if let Some(id) = n.get("id").and_then(|v| v.as_str()) {
            rmap.insert(id.to_string(), n.clone());
        }
    }
    for (id, node) in &lmap {
        match rmap.get(id) {
            None => items.push(DiffItem {
                path: format!("node:{id}"),
                change: "removed".to_string(),
                before: node
                    .get("label")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                after: None,
            }),
            Some(other) => {
                let before = node.get("label").and_then(|v| v.as_str()).unwrap_or("");
                let after = other.get("label").and_then(|v| v.as_str()).unwrap_or("");
                if before != after {
                    items.push(DiffItem {
                        path: format!("node:{id}"),
                        change: "changed".to_string(),
                        before: Some(before.to_string()),
                        after: Some(after.to_string()),
                    });
                }
            }
        }
    }
    for (id, node) in &rmap {
        if !lmap.contains_key(id) {
            items.push(DiffItem {
                path: format!("node:{id}"),
                change: "added".to_string(),
                before: None,
                after: node
                    .get("label")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
            });
        }
    }
    let le = lg
        .get("edges")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let re = rg
        .get("edges")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut l_edges: BTreeSet<String> = BTreeSet::new();
    for e in &le {
        l_edges.insert(format!(
            "{}->{}",
            e.get("from").and_then(|v| v.as_str()).unwrap_or(""),
            e.get("to").and_then(|v| v.as_str()).unwrap_or("")
        ));
    }
    let mut r_edges: BTreeSet<String> = BTreeSet::new();
    for e in &re {
        r_edges.insert(format!(
            "{}->{}",
            e.get("from").and_then(|v| v.as_str()).unwrap_or(""),
            e.get("to").and_then(|v| v.as_str()).unwrap_or("")
        ));
    }
    for e in l_edges.difference(&r_edges) {
        items.push(DiffItem {
            path: format!("edge:{e}"),
            change: "removed".to_string(),
            before: Some(e.clone()),
            after: None,
        });
    }
    for e in r_edges.difference(&l_edges) {
        items.push(DiffItem {
            path: format!("edge:{e}"),
            change: "added".to_string(),
            before: None,
            after: Some(e.clone()),
        });
    }
}

pub(super) fn diff_prototype(left: &Value, right: &Value, items: &mut Vec<DiffItem>) {
    let lp = content_obj(left);
    let rp = content_obj(right);
    let lpages = lp
        .get("pages")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let rpages = rp
        .get("pages")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let lmap: BTreeMap<String, Value> = lp_pages(&lpages).into_iter().collect();
    let rmap: BTreeMap<String, Value> = lp_pages(&rpages).into_iter().collect();
    for id in lmap.keys() {
        if !rmap.contains_key(id) {
            items.push(DiffItem {
                path: format!("page:{id}"),
                change: "removed".to_string(),
                before: None,
                after: None,
            });
        }
    }
    for id in rmap.keys() {
        if !lmap.contains_key(id) {
            items.push(DiffItem {
                path: format!("page:{id}"),
                change: "added".to_string(),
                before: None,
                after: None,
            });
        }
    }
    let keys: Vec<String> = lmap.keys().cloned().collect();
    for page_id in keys {
        let Some(lpage) = lmap.get(&page_id).cloned() else {
            continue;
        };
        let Some(rpage) = rmap.get(&page_id).cloned() else {
            continue;
        };
        let lc = lpage
            .get("components")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let rc = rpage
            .get("components")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut lcomps = BTreeMap::new();
        for c in &lc {
            if let Some(id) = c.get("id").and_then(|v| v.as_str()) {
                lcomps.insert(id.to_string(), c.clone());
            }
        }
        let mut rcomps = BTreeMap::new();
        for c in &rc {
            if let Some(id) = c.get("id").and_then(|v| v.as_str()) {
                rcomps.insert(id.to_string(), c.clone());
            }
        }
        for (cid, comp) in &lcomps {
            match rcomps.get(cid) {
                None => items.push(DiffItem {
                    path: format!("page:{page_id}/component:{cid}"),
                    change: "removed".to_string(),
                    before: comp
                        .get("type")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    after: None,
                }),
                Some(other) => {
                    let before = comp.to_string();
                    let after = other.to_string();
                    if before != after {
                        items.push(DiffItem {
                            path: format!("page:{page_id}/component:{cid}"),
                            change: "changed".to_string(),
                            before: Some(before),
                            after: Some(after),
                        });
                    }
                }
            }
        }
        for (cid, comp) in &rcomps {
            if !lcomps.contains_key(cid) {
                items.push(DiffItem {
                    path: format!("page:{page_id}/component:{cid}"),
                    change: "added".to_string(),
                    before: None,
                    after: comp
                        .get("type")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                });
            }
        }
    }
}

fn lp_pages(pages: &[Value]) -> Vec<(String, Value)> {
    pages
        .iter()
        .filter_map(|p| {
            p.get("id")
                .and_then(|v| v.as_str())
                .map(|id| (id.to_string(), p.clone()))
        })
        .collect()
}

