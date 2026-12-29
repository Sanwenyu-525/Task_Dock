//! Project-scoped workflow graph snapshots; storage and validation only.

use super::{ensure_comic_project, now_iso, validate_multiline_text, validate_text};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use tauri::State;

const MAX_WORKFLOWS: i64 = 64;
const MAX_NODES: usize = 100;
const MAX_EDGES: usize = 1024;
const MAX_GRAPH_BYTES: usize = 256 * 1024;
const MAX_COORD: f64 = 1_000_000.0;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WorkflowNodeKind {
    Script,
    Storyboard,
    Character,
    Scene,
    Image,
    Video,
    Audio,
    Review,
    Delivery,
    Note,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowNode {
    id: String,
    kind: WorkflowNodeKind,
    label: String,
    notes: String,
    x: f64,
    y: f64,
    asset_ids: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct WorkflowEdge {
    id: String,
    from: String,
    to: String,
}

#[derive(Debug, Deserialize, Serialize)]
struct WorkflowGraph {
    nodes: Vec<WorkflowNode>,
    edges: Vec<WorkflowEdge>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicWorkflowInput {
    id: Option<String>,
    expected_revision: Option<i64>,
    title: String,
    nodes: Vec<WorkflowNode>,
    edges: Vec<WorkflowEdge>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicWorkflow {
    id: String,
    project_id: String,
    revision: i64,
    updated_at: String,
    title: String,
    #[serde(flatten)]
    graph: WorkflowGraph,
}

#[derive(Debug, Serialize)]
pub struct ComicWorkflowList {
    workflows: Vec<ComicWorkflow>,
}

#[derive(Debug, Serialize)]
pub struct ComicWorkflowSaved {
    workflow: ComicWorkflow,
}

fn valid_id(raw: &str, field: &str) -> AppResult<()> {
    if raw.is_empty() || raw.len() > 128 || raw.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(AppError::Validation(format!("{field}无效")));
    }
    Ok(())
}

fn validate_graph(graph: &mut WorkflowGraph) -> AppResult<()> {
    if graph.nodes.len() > MAX_NODES || graph.edges.len() > MAX_EDGES {
        return Err(AppError::Validation(format!(
            "工作流最多 {MAX_NODES} 个节点及 {MAX_EDGES} 条连线"
        )));
    }
    let node_count = graph.nodes.len();
    let mut node_indexes = HashMap::new();
    for (index, node) in graph.nodes.iter_mut().enumerate() {
        valid_id(&node.id, "节点 ID")?;
        if node_indexes.insert(node.id.as_str(), index).is_some() {
            return Err(AppError::Validation("工作流节点 ID 重复".into()));
        }
        if !(node.x.is_finite() && node.y.is_finite())
            || node.x.abs() > MAX_COORD
            || node.y.abs() > MAX_COORD
        {
            return Err(AppError::Validation("节点坐标超出有效范围".into()));
        }
        node.label = validate_text(&node.label, "节点名称", 120, false)?;
        node.notes =
            validate_multiline_text(&node.notes.replace("\r\n", "\n"), "节点备注", 4000, true)?;
        if node.asset_ids.len() > 32 {
            return Err(AppError::Validation("每个节点最多 32 个素材引用".into()));
        }
        let mut assets = HashSet::new();
        for id in &node.asset_ids {
            valid_id(id, "素材 ID")?;
            if !assets.insert(id) {
                return Err(AppError::Validation("同一节点的素材 ID 重复".into()));
            }
        }
    }

    let mut edge_ids = HashSet::new();
    let mut pairs = HashSet::new();
    let mut outgoing = vec![Vec::new(); node_count];
    let mut incoming = vec![0; node_count];
    for edge in &graph.edges {
        valid_id(&edge.id, "连线 ID")?;
        if !edge_ids.insert(&edge.id) {
            return Err(AppError::Validation("工作流连线 ID 重复".into()));
        }
        let (Some(&from), Some(&to)) = (
            node_indexes.get(edge.from.as_str()),
            node_indexes.get(edge.to.as_str()),
        ) else {
            return Err(AppError::Validation("连线引用了不存在的节点".into()));
        };
        if from == to {
            return Err(AppError::Validation("节点不能连接自身".into()));
        }
        if !pairs.insert((from, to)) {
            return Err(AppError::Validation("节点间存在重复连线".into()));
        }
        outgoing[from].push(to);
        incoming[to] += 1;
    }
    let mut available: VecDeque<_> = incoming
        .iter()
        .enumerate()
        .filter_map(|(index, &degree)| (degree == 0).then_some(index))
        .collect();
    let mut visited = 0;
    while let Some(from) = available.pop_front() {
        visited += 1;
        for &to in &outgoing[from] {
            incoming[to] -= 1;
            if incoming[to] == 0 {
                available.push_back(to);
            }
        }
    }
    if visited != node_count {
        return Err(AppError::Validation("工作流不允许循环连线".into()));
    }
    Ok(())
}

pub fn comic_workflow_list_impl(db: &Db, project_id: &str) -> AppResult<ComicWorkflowList> {
    db.with_read(|conn| list_in_conn(conn, project_id))
}

fn list_in_conn(conn: &Connection, project_id: &str) -> AppResult<ComicWorkflowList> {
    ensure_comic_project(conn, project_id, false)?;
    let mut stmt = conn.prepare(
        "SELECT id, revision, updated_at, title, graph_json FROM comic_workflows
         WHERE project_id = ?1 ORDER BY updated_at DESC, id",
    )?;
    let mut rows = stmt.query(params![project_id])?;
    let mut workflows = Vec::new();
    while let Some(row) = rows.next()? {
        let json: String = row.get(4)?;
        workflows.push(ComicWorkflow {
            id: row.get(0)?,
            project_id: project_id.to_owned(),
            revision: row.get(1)?,
            updated_at: row.get(2)?,
            title: row.get(3)?,
            graph: serde_json::from_str(&json)?,
        });
    }
    Ok(ComicWorkflowList { workflows })
}

pub fn comic_workflow_save_impl(
    db: &Db,
    project_id: &str,
    input: ComicWorkflowInput,
) -> AppResult<ComicWorkflowSaved> {
    let ComicWorkflowInput {
        id,
        expected_revision,
        title,
        nodes,
        edges,
    } = input;
    let title = validate_text(&title, "工作流名称", 100, false)?;
    let mut graph = WorkflowGraph { nodes, edges };
    validate_graph(&mut graph)?;
    let graph_json = serde_json::to_string(&graph)?;
    if graph_json.len() > MAX_GRAPH_BYTES {
        return Err(AppError::Validation("工作流数据超过 256 KiB".into()));
    }

    db.with_transaction(|conn| {
        ensure_comic_project(conn, project_id, true)?;
        // Weak references survive source deletion; present cross-project media is not linkable.
        let mut owner = conn.prepare_cached("SELECT project_id FROM comic_media_versions WHERE id = ?1")?;
        let asset_ids: HashSet<_> = graph.nodes.iter().flat_map(|node| &node.asset_ids).collect();
        for asset_id in asset_ids {
            let asset_owner: Option<String> = owner.query_row(params![asset_id], |row| row.get(0)).optional()?;
            if asset_owner.is_some_and(|owner_id| owner_id != project_id) {
                return Err(AppError::Validation("素材不属于当前漫剧项目".into()));
            }
        }
        drop(owner);
        let updated_at = now_iso();
        let (id, revision) = if let Some(id) = id {
            valid_id(&id, "工作流 ID")?;
            let current_revision: i64 = conn
                .query_row(
                    "SELECT revision FROM comic_workflows WHERE project_id = ?1 AND id = ?2",
                    params![project_id, id],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound("当前项目没有该工作流".into()))?;
            if expected_revision != Some(current_revision) {
                return Err(AppError::Conflict("工作流已改变，请重新读取后再保存".into()));
            }
            let revision = current_revision
                .checked_add(1)
                .ok_or_else(|| AppError::Conflict("工作流修订号已达上限".into()))?;
            let updated = conn.execute(
                "UPDATE comic_workflows SET title = ?1, graph_json = ?2, revision = ?3, updated_at = ?4
                 WHERE project_id = ?5 AND id = ?6 AND revision = ?7",
                params![title, graph_json, revision, updated_at, project_id, id, current_revision],
            )?;
            if updated != 1 {
                return Err(AppError::Conflict("工作流已改变，请重新读取后再保存".into()));
            }
            (id, revision)
        } else {
            if expected_revision.is_some() {
                return Err(AppError::Validation("新建工作流不能指定旧修订号".into()));
            }
            let count: i64 = conn.query_row(
                "SELECT count(*) FROM comic_workflows WHERE project_id = ?1",
                params![project_id],
                |row| row.get(0),
            )?;
            if count >= MAX_WORKFLOWS {
                return Err(AppError::Validation("每个项目最多 64 个工作流".into()));
            }
            let id = uuid::Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO comic_workflows (id, project_id, title, revision, graph_json, updated_at)
                 VALUES (?1, ?2, ?3, 1, ?4, ?5)",
                params![id, project_id, title, graph_json, updated_at],
            )?;
            (id, 1)
        };
        Ok(ComicWorkflowSaved {
            workflow: ComicWorkflow { id, project_id: project_id.to_owned(), revision, updated_at, title, graph },
        })
    })
}

#[tauri::command]
pub fn comic_workflow_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
) -> AppResult<ComicWorkflowList> {
    comic_workflow_list_impl(&db, &project_id)
}

#[tauri::command]
pub fn comic_workflow_save(
    db: State<'_, Arc<Db>>,
    project_id: String,
    input: ComicWorkflowInput,
) -> AppResult<ComicWorkflowSaved> {
    comic_workflow_save_impl(&db, &project_id, input)
}

#[cfg(test)]
mod tests;
