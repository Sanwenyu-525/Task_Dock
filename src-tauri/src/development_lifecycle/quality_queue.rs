use super::{projection, scope, EntityRef, LifecycleRequest, NativeStatus};
use crate::{collab::util::sha256_bytes, db::Db, error::AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Arc};
use tauri::State;

pub(super) struct ScopeVersions {
    pub head: Option<String>,
    pub hashes: HashMap<String, String>,
}
pub(super) fn versions(conn: &Connection, root: &str, ids: &[String]) -> AppResult<ScopeVersions> {
    let mut hashes = ids
        .iter()
        .cloned()
        .map(|id| (id, Sha256::new()))
        .collect::<HashMap<_, _>>();
    let mut stmt=conn.prepare("WITH requested(id) AS (SELECT value FROM json_each(?2))
       SELECT l.feature_id,'issue',i.id,CAST(i.revision AS TEXT) FROM collab_issue_feature_links l
       JOIN requested q ON q.id=l.feature_id JOIN collab_issues i ON i.id=l.issue_id JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
       WHERE l.workspace_project_id=?1 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
       UNION ALL SELECT l.feature_id,'task',l.id,l.task_id FROM planning_feature_task_links l JOIN requested q ON q.id=l.feature_id WHERE l.workspace_project_id=?1
       UNION SELECT l.feature_id,'build',d.id,d.build_id FROM planning_feature_task_links l JOIN requested q ON q.id=l.feature_id
       JOIN dws_task_links d ON d.project_id=?1 AND d.task_id=l.task_id AND d.build_id<>'' WHERE l.workspace_project_id=?1 ORDER BY 1,2,3,4")?;
    let mut rows = stmt.query(params![root, serde_json::to_string(ids)?])?;
    while let Some(row) = rows.next()? {
        if let Some(hash) = hashes.get_mut(&row.get::<_, String>(0)?) {
            for i in 1..4 {
                let value = row.get::<_, String>(i)?;
                hash.update((value.len() as u64).to_be_bytes());
                hash.update(value.as_bytes());
            }
        }
    }
    let probe = conn
        .query_row(
            "SELECT id,head_sha,dirty_count,changed_files_json FROM dws_workspace_probes
         WHERE project_id=?1 ORDER BY probed_at DESC,rowid DESC LIMIT 1",
            [root],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?;
    let mut head = None;
    let mut probe_bytes = None;
    if let Some((id, sha, dirty, files)) = probe {
        let payload = serde_json::from_str::<serde_json::Value>(&files).ok();
        let all_clean = payload.as_ref().is_some_and(|p| {
            p.is_array()
                || p["repos"].as_array().is_some_and(|repos| {
                    !repos.is_empty()
                        && repos.iter().all(|repo| {
                            repo["dirtyCount"].as_i64() == Some(0)
                                && repo["headSha"].as_str().is_some_and(|s| !s.is_empty())
                        })
                })
        });
        let clean_head =
            sha.as_ref().is_some_and(|s| !s.is_empty()) && dirty == Some(0) && all_clean;
        // Dirty paths and counts can stay the same while file contents change.
        // Each such sample needs its own identity; immutable clean commits can be re-sampled.
        let no_repositories = payload
            .as_ref()
            .and_then(|p| p["repos"].as_array())
            .is_some_and(Vec::is_empty);
        if !no_repositories {
            probe_bytes = Some(serde_json::to_vec(&(
                &sha,
                dirty,
                files,
                (!clean_head).then_some(id),
            ))?);
        }
        head = sha.filter(|_| clean_head);
    }
    let hashes = hashes
        .into_iter()
        .map(|(id, mut hash)| {
            if let Some(probe) = &probe_bytes {
                hash.update(probe);
            }
            (id, format!("{:x}", hash.finalize()))
        })
        .collect();
    Ok(ScopeVersions { head, hashes })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueEntry {
    pub r#ref: EntityRef,
    pub title: String,
    pub native_status: NativeStatus,
    pub quality_state: &'static str,
    pub last_at: Option<String>,
}
#[derive(Serialize)]
pub struct Queue {
    pub features: Vec<QueueEntry>,
    pub total: usize,
    pub truncated: bool,
}

pub fn read(db: &Db, request: &LifecycleRequest) -> AppResult<Queue> {
    db.with_read(|conn| read_transaction(conn, request))
}

fn read_transaction(conn: &rusqlite::Connection, request: &LifecycleRequest) -> AppResult<Queue> {
    let tx = conn.unchecked_transaction()?;

    let scope = scope::resolve(&tx, request)?;
    let limit = request.limit.unwrap_or(100).clamp(1, 100);
    let mut stmt=tx.prepare("SELECT f.id,f.project_id,f.title,f.status,f.revision,f.acceptance_criteria,
            r.feature_revision,r.criteria_version,r.scope_version,r.created_at,count(*) OVER(),r.code_snapshot
          FROM planning_features f
          LEFT JOIN development_feature_reviews r ON r.id=(SELECT v.id FROM development_feature_reviews v
            WHERE v.feature_id=f.id AND v.workspace_project_id=?1 ORDER BY v.created_at DESC,v.rowid DESC LIMIT 1)
          WHERE f.project_id IN(SELECT value FROM json_each(?2))
            AND (?3='' OR instr(lower(f.title||' '||f.description),lower(?3))>0)
            AND (?5='' OR f.status=?5 OR 'feature:'||f.status=?5)
            AND (?6='' OR f.priority=?6 OR 'feature:'||f.priority=?6)
          ORDER BY (f.status='review') DESC,f.updated_at DESC,f.id LIMIT ?4")?;
    let mut rows = stmt.query(params![
        scope.root,
        serde_json::to_string(&scope.selected)?,
        request.query.as_deref().unwrap_or("").trim(),
        limit,
        request.status_filter.as_deref().unwrap_or(""),
        request.priority_filter.as_deref().unwrap_or("")
    ])?;
    let mut entries = Vec::new();
    let mut ids = Vec::new();
    let mut total = 0;
    while let Some(r) = rows.next()? {
        let id: String = r.get(0)?;
        let status: String = r.get(3)?;
        let at: Option<String> = r.get(9)?;
        total = r.get::<_, i64>(10)? as usize;
        let matches_revision = Some(r.get::<_, i64>(4)?) == r.get::<_, Option<i64>>(6)?
            && Some(sha256_bytes(r.get::<_, String>(5)?.as_bytes()))
                == r.get::<_, Option<String>>(7)?;
        let saved: Option<String> = r.get(8)?;
        if matches_revision {
            ids.push(id.clone());
        }
        entries.push((
            QueueEntry {
                r#ref: EntityRef {
                    workspace_project_id: scope.root.clone(),
                    kind: "feature".into(),
                    id,
                    planning_project_id: r.get(1)?,
                },
                title: r.get(2)?,
                native_status: NativeStatus {
                    namespace: "feature".into(),
                    label: projection::status_label(&status).into(),
                    value: status,
                },
                quality_state: if at.is_some() { "stale" } else { "unrecorded" },
                last_at: at,
            },
            saved,
            r.get::<_, Option<String>>(11)?,
        ));
    }
    drop(rows);
    drop(stmt);
    let versions = versions(&tx, &scope.root, &ids)?;
    let features = entries
        .into_iter()
        .map(|(mut e, saved, code)| {
            if saved.is_some()
                && versions.hashes.get(&e.r#ref.id) == saved.as_ref()
                && versions
                    .head
                    .as_ref()
                    .is_none_or(|head| Some(head) == code.as_ref())
            {
                e.quality_state = "current";
            }
            e
        })
        .collect::<Vec<_>>();
    tx.commit()?;
    Ok(Queue {
        truncated: total > features.len(),
        total,
        features,
    })
}

#[tauri::command]
pub fn development_lifecycle_quality_queue(
    db: State<'_, Arc<Db>>,
    request: LifecycleRequest,
) -> AppResult<Queue> {
    read(&db, &request)
}
