use super::{artifact_tests::review, item_quality, projection, scope, EntityRef, LifecycleRequest, NativeStatus};
use crate::{collab::util::sha256_bytes, db::Db, error::AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use tauri::State;

pub(super) struct ScopeVersions {
    pub head: Option<String>,
    pub hashes: HashMap<String, String>,
    pub builds: HashSet<String>,
}
pub(super) fn versions(conn: &Connection, root: &str, ids: &[String]) -> AppResult<ScopeVersions> {
    let mut hashes = ids
        .iter()
        .cloned()
        .map(|id| (id, Sha256::new()))
        .collect::<HashMap<_, _>>();
    let mut stmt=conn.prepare("WITH requested(id) AS (SELECT value FROM json_each(?2))
       SELECT f.id,'feature',f.project_id,json_array(f.title,f.description,f.status,f.priority,f.milestone_id,f.target_date)
       FROM planning_features f JOIN requested q ON q.id=f.id
       UNION ALL SELECT s.feature_id,'step',s.id,json_array(s.title,s.done,s.sort_order)
       FROM planning_feature_steps s JOIN requested q ON q.id=s.feature_id
       UNION ALL SELECT l.feature_id,'issue',i.id,json_array(i.revision,l.id,l.relation) FROM collab_issue_feature_links l
       JOIN requested q ON q.id=l.feature_id JOIN collab_issues i ON i.id=l.issue_id JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
       WHERE l.workspace_project_id=?1 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
       UNION ALL SELECT l.feature_id,'task',l.id,json_array(l.task_id,l.relation) FROM planning_feature_task_links l JOIN requested q ON q.id=l.feature_id WHERE l.workspace_project_id=?1
       UNION SELECT l.feature_id,'build',d.id,json_array(d.task_id,d.dev_project_id,d.build_id) FROM planning_feature_task_links l JOIN requested q ON q.id=l.feature_id
       JOIN dws_task_links d ON d.project_id=?1 AND d.task_id=l.task_id AND d.build_id<>'' WHERE l.workspace_project_id=?1 ORDER BY 1,2,3,4")?;
    let mut rows = stmt.query(params![root, serde_json::to_string(ids)?])?;
    let mut builds = HashSet::new();
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(1)? == "build" {
            builds.insert(row.get::<_, String>(0)?);
        }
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
    Ok(ScopeVersions {
        head,
        hashes,
        builds,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueEntry {
    pub r#ref: EntityRef,
    pub title: String,
    pub native_status: NativeStatus,
    pub quality_state: &'static str,
    pub last_at: Option<String>,
    pub revision: i64,
    pub reviewed_revision: Option<i64>,
    pub artifact_name: Option<String>,
    pub stale_reason: Option<String>,
    #[serde(skip)]
    target: Option<review::Artifact>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueStatistics {
    pub average_delivery_hours: Option<f64>,
    pub delivery_sample: usize,
    pub rework_count: Option<i64>,
    pub rework_sample: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemQueueEntry {
    pub r#ref: EntityRef,
    pub title: String,
    pub native_status: NativeStatus,
    pub quality_state: &'static str,
    pub last_at: Option<String>,
    pub revision: String,
    pub reviewed_revision: Option<String>,
    pub stale_reason: Option<String>,
}

#[derive(Serialize)]
pub struct Queue {
    pub statistics: QueueStatistics,
    pub features: Vec<QueueEntry>,
    pub total: usize,
    pub truncated: bool,
    /// 开发事项验收（v168）：项目级，不随计划范围变化。
    pub items: Vec<ItemQueueEntry>,
    pub items_total: usize,
    pub items_truncated: bool,
}

pub fn read(db: &Db, request: &LifecycleRequest) -> AppResult<Queue> {
    let mut page = db.with_read(|conn| read_transaction(conn, request))?;
    let mut inspection = review::Inspection::default();
    for entry in &mut page.features {
        if entry.quality_state == "current" {
            if let Some(target) = &entry.target {
                match inspection.recheck(
                    db,
                    &entry.r#ref.workspace_project_id,
                    &entry.r#ref.id,
                    target,
                ) {
                    review::Status::Verified => {}
                    review::Status::Unavailable(reason) => {
                        entry.quality_state = "stale";
                        entry.stale_reason = Some(reason);
                    }
                    review::Status::Pending => {
                        entry.quality_state = "unverified";
                        entry.stale_reason = Some("本页核验量已达上限，请打开功能核对".into());
                    }
                }
            }
        }
    }
    Ok(page)
}

fn read_transaction(conn: &rusqlite::Connection, request: &LifecycleRequest) -> AppResult<Queue> {
    let tx = conn.unchecked_transaction()?;

    let scope = scope::resolve(&tx, request)?;
    let limit = request.limit.unwrap_or(100).clamp(1, 100);
    let mut stmt=tx.prepare("SELECT f.id,f.project_id,f.title,f.status,f.revision,f.acceptance_criteria,
            r.feature_revision,r.criteria_version,r.scope_version,r.created_at,count(*) OVER(),r.code_snapshot,
            r.observed_head,json_extract(r.results_json,'$[0].artifact')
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
        let target = r
            .get::<_, Option<String>>(13)?
            .map(|raw| serde_json::from_str::<review::Artifact>(&raw))
            .transpose()?;
        let saved: Option<String> = r.get(8)?;
        if saved.is_some() {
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
                revision: r.get(4)?,
                reviewed_revision: r.get(6)?,
                artifact_name: target.as_ref().map(|t| t.artifact_name.clone()),
                stale_reason: None,
                target,
            },
            saved,
            r.get::<_, Option<String>>(11)?,
            r.get::<_, Option<String>>(12)?,
            Some(sha256_bytes(r.get::<_, String>(5)?.as_bytes()))
                == r.get::<_, Option<String>>(7)?,
        ));
    }
    drop(rows);
    drop(stmt);
    let versions = versions(&tx, &scope.root, &ids)?;
    let features = entries
        .into_iter()
        .map(|(mut e, saved, code, observed, criteria_match)| {
            if let Some(revision) = e.reviewed_revision {
                e.stale_reason = review::reason(
                    revision == e.revision,
                    criteria_match,
                    versions.hashes.get(&e.r#ref.id) == saved.as_ref() && observed == versions.head,
                    versions.builds.contains(&e.r#ref.id),
                    e.target.as_ref(),
                    code.as_deref(),
                    versions.head.as_deref(),
                );
                if e.stale_reason.is_none() {
                    e.quality_state = "current";
                }
            }
            e
        })
        .collect::<Vec<_>>();
    let statistics = statistics(&tx, &features)?;
    let (items, items_total, items_truncated) = item_entries(&tx, &scope.root, limit as usize)?;
    tx.commit()?;
    Ok(Queue {
        statistics,
        truncated: total > features.len(),
        total,
        features,
        items,
        items_total,
        items_truncated,
    })
}

fn item_entries(
    conn: &Connection,
    root: &str,
    limit: usize,
) -> AppResult<(Vec<ItemQueueEntry>, usize, bool)> {
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM workspace_items WHERE project_id=?1 AND status<>'archived'",
        [root],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT i.id,i.title,i.stage,i.status,i.updated_at,r.item_revision,r.scope_version,r.created_at
         FROM workspace_items i
         LEFT JOIN development_item_reviews r ON r.id=(SELECT v.id FROM development_item_reviews v
           WHERE v.item_id=i.id AND v.workspace_project_id=?1 ORDER BY v.created_at DESC,v.rowid DESC LIMIT 1)
         WHERE i.project_id=?1 AND i.status<>'archived'
         ORDER BY (i.status='done') ASC,i.updated_at DESC,i.id LIMIT ?2",
    )?;
    let mut rows = stmt.query(params![root, limit as i64])?;
    let mut items = Vec::new();
    while let Some(r) = rows.next()? {
        let id: String = r.get(0)?;
        let title: String = r.get(1)?;
        let stage: String = r.get(2)?;
        let status: String = r.get(3)?;
        let updated_at: String = r.get(4)?;
        let reviewed_revision: Option<String> = r.get(5)?;
        let saved_scope: Option<String> = r.get(6)?;
        let last_at: Option<String> = r.get(7)?;
        let scope_now = item_quality::scope_version(&title, &stage, &status, &updated_at);
        let current = reviewed_revision.as_deref() == Some(updated_at.as_str())
            && saved_scope.as_deref() == Some(scope_now.as_str());
        let quality_state = if reviewed_revision.is_none() {
            "unrecorded"
        } else if current {
            "current"
        } else {
            "stale"
        };
        items.push(ItemQueueEntry {
            r#ref: EntityRef {
                workspace_project_id: root.to_string(),
                kind: "item".into(),
                id,
                planning_project_id: None,
            },
            title,
            native_status: NativeStatus {
                namespace: "item".into(),
                label: item_quality::status_label(&status).into(),
                value: status,
            },
            quality_state,
            last_at,
            revision: updated_at,
            reviewed_revision,
            stale_reason: if quality_state == "stale" {
                Some("事项内容或修订已变化，待复验".into())
            } else {
                None
            },
        });
    }
    let items_total = total as usize;
    let items_truncated = items_total > items.len();
    Ok((items, items_total, items_truncated))
}

fn statistics(conn: &Connection, entries: &[QueueEntry]) -> AppResult<QueueStatistics> {
    let ids = entries
        .iter()
        .map(|entry| &entry.r#ref.id)
        .collect::<Vec<_>>();
    conn.query_row(
        "WITH history AS (
             SELECT f.id,f.status,julianday(f.completed_at) AS completed,
               MIN(CASE WHEN a.new_status='in_progress' THEN julianday(a.created_at) END) AS started,
               COUNT(a.id) AS samples,
               SUM(CASE WHEN a.old_status IN ('review','completed') AND a.new_status IN ('planned','in_progress') THEN 1 ELSE 0 END) AS reworks
             FROM json_each(?1) j JOIN planning_features f ON f.id=j.value
             LEFT JOIN planning_activity a ON a.feature_id=f.id AND a.project_id=f.project_id
               AND a.kind='status_change' AND julianday(a.created_at) IS NOT NULL
             GROUP BY f.id
         ), measured AS (
             SELECT CASE WHEN status='completed' AND completed>=started THEN (completed-started)*24 END AS hours,
               CASE WHEN samples>0 THEN reworks END AS reworks FROM history
         ) SELECT avg(hours),count(hours),sum(reworks),count(reworks) FROM measured",
        [serde_json::to_string(&ids)?],
        |row| Ok(QueueStatistics {
            average_delivery_hours: row.get(0)?,
            delivery_sample: row.get(1)?,
            rework_count: row.get(2)?,
            rework_sample: row.get(3)?,
        }),
    ).map_err(Into::into)
}

#[tauri::command]
pub async fn development_lifecycle_quality_queue<R: tauri::Runtime>(
    window: tauri::Window<R>,
    db: State<'_, Arc<Db>>,
    request: LifecycleRequest,
) -> AppResult<Queue> {
    super::artifact_tests::desktop(window, db, move |db| read(db, &request)).await
}
