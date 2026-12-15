//! Bounded, authorized neighborhood projection over real persisted domain relationships.
mod artifacts;
mod edges;
mod nodes;
mod types;
use super::{links::guard, scope, types::*};
use crate::collab::actor::{conceal_object_existence, Actor, Capability};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::Arc;
use tauri::State;
pub use types::*;

const RAW_EDGE_BUDGET: usize = 4096;
const RAW_EDGE_BATCH: usize = 64;

fn key(entity: &EntityRef) -> String {
    format!("{}:{}", entity.kind, entity.id)
}
fn missing(error: &AppError) -> bool {
    matches!(error, AppError::NotFound(_) | AppError::Forbidden(_))
}
pub fn graph(db: &Db, actor: &Actor, request: &GraphRequest) -> AppResult<GraphPage> {
    conceal_object_existence(
        actor,
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            guard::root(&tx, actor, &request.workspace_project_id, false)?;
            if request.center.workspace_project_id != request.workspace_project_id {
                return Err(AppError::Forbidden("图谱中心不属于当前项目".into()));
            }
            let depth = request.depth.unwrap_or(1).clamp(1, 2);
            let max_nodes = request.max_nodes.unwrap_or(80).clamp(1, 100);
            let max_edges = request.max_edges.unwrap_or(160).clamp(1, 200);
            let filters = LifecycleRequest {
                workspace_project_id: request.workspace_project_id.clone(),
                plan_scope: request.plan_scope.clone(),
                planning_project_id: request.planning_project_id.clone(),
                query: request.query.clone(),
                type_filter: request.type_filter.clone(),
                status_filter: request.status_filter.clone(),
                priority_filter: request.priority_filter.clone(),
                ..Default::default()
            };
            super::query::validate_filters(&filters, false)?;
            let scope = scope::resolve(&tx, &filters)?;
            let observed = crate::agents::now_iso();
            let (center, description) =
                nodes::load(&tx, actor, &scope, &request.center, &observed)?;
            if !nodes::matches(&scope, &filters, &center, &description) {
                return Err(AppError::NotFound("所选对象不在当前图谱筛选范围".into()));
            }
            let center_ref = center.r#ref.clone();
            let mut found = BTreeMap::from([(key(&center_ref), center)]);
            let mut queue = VecDeque::from([(center_ref.clone(), 0, Vec::<EntityRef>::new())]);
            let mut expanded = BTreeSet::new();
            let mut excluded = BTreeSet::new();
            let mut edge_keys = BTreeSet::new();
            let mut direct = Vec::new();
            let mut derived = Vec::new();
            let mut truncated = false;
            // Bound rows fetched into Rust, including lookahead, not SQL execution work.
            let mut raw_remaining = RAW_EDGE_BUDGET;
            'expand: while let Some((entity, level, path)) = queue.pop_front() {
                if level >= depth || !expanded.insert(key(&entity)) {
                    continue;
                }
                let mut neighbors = Vec::<edges::RawEdge>::new().into_iter();
                let mut after: Option<(String, String)> = None;
                let mut more = true;
                loop {
                    let raw = match neighbors.next() {
                        Some(raw) => raw,
                        None if !more => break,
                        None => {
                            if raw_remaining == 0 {
                                truncated = true;
                                break 'expand;
                            }
                            // Reserve one row for checking whether this is the final page.
                            let cap = RAW_EDGE_BATCH.min(raw_remaining - 1);
                            let cursor = after
                                .as_ref()
                                .map(|(domain, id)| (domain.as_str(), id.as_str()));
                            let (page, has_tail) = edges::neighbors(&tx, &entity, cursor, cap)?;
                            raw_remaining -= page.len() + usize::from(has_tail);
                            if let Some(last) = page.last() {
                                after = Some((last.domain.clone(), last.id.clone()));
                            }
                            neighbors = page.into_iter();
                            more = has_tail;
                            continue;
                        }
                    };
                    let source = EntityRef {
                        workspace_project_id: scope.root.clone(),
                        kind: raw.from_kind,
                        id: raw.from_id,
                        planning_project_id: None,
                    };
                    let target = EntityRef {
                        workspace_project_id: scope.root.clone(),
                        kind: raw.to_kind,
                        id: raw.to_id,
                        planning_project_id: None,
                    };
                    let other = if key(&source) == key(&entity) {
                        &target
                    } else {
                        &source
                    };
                    let other_key = key(other);
                    let edge_key = (key(&source), key(&target), raw.relation.clone());
                    if edge_keys.contains(&edge_key) || excluded.contains(&other_key) {
                        continue;
                    }
                    let new_node = if found.contains_key(&other_key) {
                        None
                    } else {
                        let (node, description) =
                            match nodes::load(&tx, actor, &scope, other, &observed) {
                                Ok(v) => v,
                                Err(e) if missing(&e) => {
                                    excluded.insert(other_key);
                                    continue;
                                }
                                Err(e) => return Err(e),
                            };
                        if !nodes::matches(&scope, &filters, &node, &description) {
                            excluded.insert(other_key);
                            continue;
                        }
                        Some(node)
                    };
                    // Only an eligible edge counts against projected caps. Do not
                    // publish a node or derived path without its persisted edge.
                    if direct.len() >= max_edges || (new_node.is_some() && found.len() >= max_nodes) {
                        truncated = true;
                        continue;
                    }
                    edge_keys.insert(edge_key);
                    if let Some(node) = new_node {
                        let mut via = path.clone();
                        via.push(entity.clone());
                        queue.push_back((node.r#ref.clone(), level + 1, via.clone()));
                        if request.include_derived.unwrap_or(false) && level == 1 {
                            derived.push(TraceEdge {
                                id: format!("derived:{}:{other_key}", key(&center_ref)),
                                from: center_ref.clone(),
                                to: node.r#ref.clone(),
                                relation: "trace_path".into(),
                                origin: "derived_path".into(),
                                source_ref: None,
                                via: via.into_iter().skip(1).collect(),
                                writable: false,
                            });
                        }
                        found.insert(other_key, node);
                    }
                    let from = found
                        .get(&key(&source))
                        .ok_or_else(|| AppError::NotFound("图谱源节点不可读".into()))?;
                    let to = found
                        .get(&key(&target))
                        .ok_or_else(|| AppError::NotFound("图谱目标节点不可读".into()))?;
                    direct.push(TraceEdge {
                        id: format!("{}:{}", raw.domain, raw.id),
                        from: from.r#ref.clone(),
                        to: to.r#ref.clone(),
                        relation: raw.relation,
                        origin: "persisted".into(),
                        source_ref: Some(EdgeSource {
                            domain: raw.domain,
                            relation_id: raw.id,
                        }),
                        via: Vec::new(),
                        writable: raw.editable
                            && !from.archived
                            && !to.archived
                            && actor.allows(Capability::IssuesWrite),
                    });
                }
            }
            for edge in derived {
                if direct.iter().any(|existing| {
                    (key(&existing.from) == key(&edge.from) && key(&existing.to) == key(&edge.to))
                        || (key(&existing.to) == key(&edge.from)
                            && key(&existing.from) == key(&edge.to))
                }) {
                    continue;
                }
                if direct.len() >= max_edges {
                    truncated = true;
                    break;
                }
                direct.push(edge);
            }
            let mut extra = Vec::new();
            if request.include_artifacts == Some(true) && actor.kind == crate::collab::actor::ActorKind::Ui {
                let (artifacts, cut) = artifacts::read(&tx, &center_ref,
                    (max_nodes - found.len()).min(max_edges - direct.len()))?;
                extra = artifacts;
                truncated |= cut;
            }
            let loaded = found.len() + extra.len();
            let page = GraphPage {
                artifacts: extra,
                workspace_project_id: scope.root,
                center: center_ref,
                nodes: found.into_values().collect(),
                edges: direct,
                coverage: LifecycleCoverage {
                    state: if truncated { "partial" } else { "complete" }.into(),
                    loaded,
                    total: None,
                    truncated,
                    observed_at: observed,
                    error_code: None,
                },
            };
            tx.commit()?;
            Ok(page)
        }),
    )
}
#[tauri::command]
pub async fn development_lifecycle_graph(
    db: State<'_, Arc<Db>>,
    request: GraphRequest,
) -> AppResult<GraphPage> {
    let db = Arc::clone(db.inner());
    tauri::async_runtime::spawn_blocking(move || graph(&db, &Actor::ui(), &request))
        .await
        .map_err(|_| AppError::Unavailable("研发关系图查询未完成，请重试".into()))?
}
