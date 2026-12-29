use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ItemRef {
    pub kind: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_id: Option<String>,
}
#[derive(Serialize, Deserialize)]
pub struct Trace {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub detail: String,
}
#[derive(Serialize, Deserialize)]
pub struct ManifestItem {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub detail: String,
    pub trace: Vec<Trace>,
    #[serde(
        default,
        rename = "requiresArtifact",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub requires_artifact: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<super::releases::artifacts::ReleaseReview>,
    // Delivery records have their own CAS revision. The displayed summary omits
    // fields such as kind, phase, and review timestamps, so it is not an identity.
    // Older published/withdrawn manifests deserialize without inventing a revision.
    #[serde(default, rename = "sourceRevision", skip_serializing_if = "Option::is_none")]
    pub source_revision: Option<i64>,
    // A development item's timestamp is display-only, not a unique version.
    // Reuse the content-bound acceptance scope (identity, fields, effective revision).
    #[serde(default, rename = "sourceScopeVersion", skip_serializing_if = "Option::is_none")]
    pub source_scope_version: Option<String>,
}

pub fn candidates(conn: &Connection, root: &str, kind: &str) -> AppResult<(Vec<Trace>, bool)> {
    let sql=match kind{
        "deliverable"=>"SELECT id,title,status FROM project_deliverables WHERE project_id=?1 ORDER BY updated_at DESC,id LIMIT 201",
        "build"=>"SELECT l.id,l.build_id,coalesce(d.name,'') FROM dws_task_links l JOIN workspace_projects w ON w.id=l.project_id LEFT JOIN dev_projects d ON d.id=COALESCE(l.dev_project_id,w.dev_project_id) WHERE l.project_id=?1 AND l.build_id<>'' ORDER BY l.updated_at DESC,l.id LIMIT 201",
        _=>return Err(AppError::Validation("不支持的候选对象".into())),
    };
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt
        .query_map([root], |r| {
            Ok(Trace {
                kind: kind.into(),
                id: r.get(0)?,
                title: r.get(1)?,
                detail: r.get(2)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let truncated = rows.len() > 200;
    rows.truncate(200);
    Ok((rows, truncated))
}

pub fn snapshot(conn: &Connection, root: &str, refs: &[ItemRef]) -> AppResult<Vec<ManifestItem>> {
    if refs.is_empty() || refs.len() > 100 {
        return Err(AppError::Validation("版本清单需要 1 至 100 个对象".into()));
    }
    let mut seen = HashSet::new();
    let mut manifest = Vec::new();
    for item in refs {
        if !seen.insert((&item.kind, &item.id)) {
            return Err(AppError::Validation("清单中有重复对象".into()));
        }
        let sql=match item.kind.as_str(){
            "feature"=>"SELECT f.title,f.status||' · r'||f.revision,NULL FROM planning_features f JOIN planning_projects p ON p.id=f.project_id WHERE f.id=?2 AND p.workspace_project_id=?1 AND p.archived=0",
            "bug"=>"SELECT i.title,i.status||' · r'||i.revision,NULL FROM collab_issues i JOIN planning_projects p ON p.id=i.project_id WHERE i.id=?2 AND i.kind='bug' AND i.status<>'archived' AND p.archived=0 AND p.workspace_project_id=?1 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)",
            "deliverable"=>"SELECT title,status||CASE WHEN target_path<>'' THEN ' · '||target_path ELSE '' END||CASE WHEN external_url<>'' THEN ' · '||external_url ELSE '' END||CASE WHEN evidence<>'' THEN ' · '||evidence ELSE '' END,revision FROM project_deliverables WHERE id=?2 AND project_id=?1",
            "build"=>"SELECT l.build_id,'构建关联 '||coalesce(d.name,'')||' · '||l.note,NULL FROM dws_task_links l JOIN workspace_projects w ON w.id=l.project_id LEFT JOIN dev_projects d ON d.id=COALESCE(l.dev_project_id,w.dev_project_id) WHERE l.id=?2 AND l.project_id=?1 AND l.build_id<>''",
            "item"=>"SELECT title, status||CASE WHEN stage<>'' THEN ' · '||stage ELSE '' END||' · 更新 '||updated_at,NULL FROM workspace_items WHERE id=?2 AND project_id=?1 AND status<>'archived'",
            _=>return Err(AppError::Validation("不支持的版本清单对象".into())),
        };
        let (title, detail, source_revision) = conn
            .query_row(sql, params![root, item.id], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, Option<i64>>(2)?)))
            .optional()?
            .ok_or_else(|| AppError::NotFound("清单对象已失效或不属于当前可写项目".into()))?;
        let source_scope_version = if item.kind == "item" {
            let source = crate::commands::project_workspace::workspace_item_get_in_conn(
                conn, root, &item.id,
            )?;
            Some(super::item_quality::scope_version(&source)?)
        } else {
            None
        };
        let trace = trace(conn, root, item)?;
        let (requires_artifact, review) = super::releases::artifacts::binding(conn, root, item)?;
        manifest.push(ManifestItem {
            kind: item.kind.clone(),
            id: item.id.clone(),
            title,
            detail,
            trace,
            requires_artifact,
            review,
            source_revision,
            source_scope_version,
        });
    }
    Ok(manifest)
}

fn trace(conn: &Connection, root: &str, item: &ItemRef) -> AppResult<Vec<Trace>> {
    let sql=match item.kind.as_str(){
        "feature"=>"SELECT CASE WHEN i.kind='bug' THEN 'bug' ELSE 'requirement' END,i.id,i.title,l.relation||' · r'||i.revision FROM collab_issue_feature_links l
            JOIN collab_issues i ON i.id=l.issue_id JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
            WHERE l.workspace_project_id=?1 AND l.feature_id=?2 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
          UNION ALL SELECT 'task',t.id,t.title,l.relation FROM planning_feature_task_links l JOIN tasks t ON t.id=l.task_id WHERE l.workspace_project_id=?1 AND l.feature_id=?2
          UNION ALL SELECT 'review',v.id,'功能验收 r'||v.feature_revision,
            v.code_snapshot||' · '||v.actor||' · '||v.created_at||char(10)||
            COALESCE('历史制品证据 · 仓库 '||json_extract(v.results_json,'$[0].artifact.devProjectId')
              ||' · 构建 '||json_extract(v.results_json,'$[0].artifact.buildId')
              ||' · '||json_extract(v.results_json,'$[0].artifact.artifactName')
              ||' · SHA-256 '||json_extract(v.results_json,'$[0].artifact.artifactSha256')
              ||' · 测试执行 '||json_extract(v.results_json,'$[0].artifact.runId')
              ||' · 报告 SHA-256 '||json_extract(v.results_json,'$[0].artifact.reportSha256')||char(10),'')||COALESCE((
              SELECT group_concat(
                json_extract(j.value,'$.criterion')||'：'||CASE json_extract(j.value,'$.verdict')
                  WHEN 'pass' THEN '通过' WHEN 'fail' THEN '未通过' WHEN 'blocked' THEN '阻塞' WHEN 'waived' THEN '豁免' END||
                CASE WHEN COALESCE(json_extract(j.value,'$.evidenceId'),'')<>'' THEN
                  ' · '||COALESCE(json_extract(j.value,'$.evidenceTitle'),'证据')||' ['||json_extract(j.value,'$.evidenceId')||']' ELSE '' END||
                CASE WHEN COALESCE(json_extract(j.value,'$.note'),'')<>'' THEN ' · '||json_extract(j.value,'$.note') ELSE '' END,
                char(10)) FROM json_each(v.results_json) j),'')
            FROM development_feature_reviews v
            WHERE v.workspace_project_id=?1 AND v.feature_id=?2 ORDER BY 1,2 LIMIT 1001",
        "bug"=>"SELECT 'task',t.id,t.title,l.relation FROM collab_issue_task_links l JOIN tasks t ON t.id=l.task_id WHERE l.workspace_project_id=?1 AND l.issue_id=?2
          UNION ALL SELECT 'feature',f.id,f.title,l.relation FROM collab_issue_feature_links l JOIN planning_features f ON f.id=l.feature_id JOIN planning_projects p ON p.id=f.project_id AND p.workspace_project_id=?1 WHERE l.workspace_project_id=?1 AND l.issue_id=?2
          UNION ALL SELECT 'evidence',e.id,e.title,e.kind||' · '||e.sha256 FROM collab_evidence e JOIN collab_issues i ON i.id=e.subject_id AND i.project_id=e.project_id
            WHERE e.subject_kind IN('issue','bug') AND i.id=?2 AND (e.workspace_project_id='' OR e.workspace_project_id=?1) ORDER BY 1,2 LIMIT 1001",
        "item"=>"SELECT CASE WHEN i.kind='bug' THEN 'bug' ELSE 'requirement' END,i.id,i.title,l.relation||' · r'||i.revision FROM collab_issue_item_links l
            JOIN collab_issues i ON i.id=l.issue_id JOIN planning_projects p ON p.id=i.project_id AND p.workspace_project_id=?1
            WHERE l.workspace_project_id=?1 AND l.item_id=?2 AND (i.workspace_project_id='' OR i.workspace_project_id=?1)
          UNION ALL SELECT 'item_review',v.id,'事项验收 · 更新 '||v.item_revision,
            v.code_snapshot||' · '||v.actor||' · '||v.created_at||char(10)||COALESCE((
              SELECT group_concat(
                json_extract(j.value,'$.criterion')||'：'||CASE json_extract(j.value,'$.verdict')
                  WHEN 'pass' THEN '通过' WHEN 'fail' THEN '未通过' WHEN 'blocked' THEN '阻塞' WHEN 'waived' THEN '豁免' END||
                CASE WHEN COALESCE(json_extract(j.value,'$.note'),'')<>'' THEN ' · '||json_extract(j.value,'$.note') ELSE '' END,
                char(10)) FROM json_each(v.results_json) j),'')
            FROM development_item_reviews v
            WHERE v.workspace_project_id=?1 AND v.item_id=?2 ORDER BY 1,2 LIMIT 1001",
        _=>return Ok(Vec::new()),
    };
    let mut stmt = conn.prepare(sql)?;
    let trace = stmt
        .query_map(params![root, item.id], |r| {
            Ok(Trace {
                kind: r.get(0)?,
                id: r.get(1)?,
                title: r.get(2)?,
                detail: r.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    if trace.len() > 1000 {
        return Err(AppError::Validation(
            "单个对象的追溯记录超过此版本清单的上限".into(),
        ));
    }
    Ok(trace)
}
