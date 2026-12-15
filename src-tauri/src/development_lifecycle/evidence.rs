use crate::collab::util::{assert_file_in_root, collab_evidence_root};
use crate::commands::development_workspace::read_linked_build_record;
use crate::error::AppResult;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub subject_id: String,
    pub at: String,
    pub detail: String,
    pub available: bool,
    #[serde(skip)]
    location: Option<String>,
}

// Only scoped direct links contribute evidence. The link ID disambiguates identically named builds in different repositories.
const TASKS: &str = "WITH linked_tasks AS (
  SELECT DISTINCT l.task_id,t.title FROM planning_feature_task_links l JOIN tasks t ON t.id=l.task_id
  WHERE l.workspace_project_id=?1 AND l.feature_id=?2
) ";
const SOURCES: &[(&str, &str)] = &[
    ("人工验收", "SELECT 'acceptance',a.id,a.summary,a.subject_id,a.created_at,
        CASE a.subject_kind WHEN 'task' THEN '任务「'||(SELECT title FROM linked_tasks WHERE task_id=a.subject_id)||'」'
        ELSE '功能「'||(SELECT title FROM planning_features WHERE id=?2)||'」' END||' · 人工验收 '||
        CASE a.verdict WHEN 'pass' THEN '通过' WHEN 'fail' THEN '失败' WHEN 'blocked' THEN '阻塞' ELSE a.verdict END,NULL
        FROM dev_acceptance_records a WHERE (a.subject_kind='planning_feature' AND a.subject_id=?2)
          OR (a.subject_kind='task' AND a.subject_id IN(SELECT task_id FROM linked_tasks))"),
    ("任务交接", "SELECT 'handoff',h.id,h.title,h.task_id,h.created_at,
        '任务「'||(SELECT title FROM linked_tasks WHERE task_id=h.task_id)||'」 · 交接包 v'||h.version,NULL
        FROM dev_handoff_packs h WHERE h.task_id IN(SELECT task_id FROM linked_tasks)"),
    ("协作证据", "SELECT 'collab',e.id,e.title,e.subject_id,e.created_at,
        CASE e.subject_kind WHEN 'task' THEN '任务「'||(SELECT title FROM linked_tasks WHERE task_id=e.subject_id)||'」'
        ELSE '工作项「'||(SELECT title FROM collab_issues WHERE id=e.subject_id AND project_id=e.project_id)||'」' END,e.path FROM collab_evidence e
        JOIN planning_projects p ON p.id=e.project_id AND p.workspace_project_id=?1
        WHERE (e.workspace_project_id='' OR e.workspace_project_id=?1)
        AND ((e.subject_kind='task' AND e.subject_id IN(SELECT task_id FROM linked_tasks))
          OR (e.subject_kind IN ('bug','issue') AND EXISTS(
            SELECT 1 FROM collab_issue_feature_links l JOIN collab_issues i ON i.id=l.issue_id AND i.project_id=e.project_id
            WHERE l.workspace_project_id=?1 AND l.feature_id=?2 AND l.issue_id=e.subject_id
              AND (i.workspace_project_id='' OR i.workspace_project_id=?1))))"),
    ("构建台账", "SELECT 'build',l.id,l.build_id,l.task_id,l.updated_at,'任务「'||t.title||'」'||
        CASE WHEN l.dev_project_id IS NOT NULL AND d.id IS NOT NULL THEN ' · 已绑定仓库「'||d.name||'」'
             WHEN l.dev_project_id IS NOT NULL THEN ' · 已绑定仓库登记不可用'
             WHEN d.id IS NOT NULL THEN ' · 未绑定来源（按当前默认仓库「'||d.name||'」尝试）'
             ELSE ' · 来源未知（未绑定仓库）' END,d.root_path FROM dws_task_links l
        JOIN linked_tasks t ON t.task_id=l.task_id JOIN workspace_projects w ON w.id=l.project_id
        LEFT JOIN dev_projects d ON d.id=COALESCE(l.dev_project_id,w.dev_project_id)
        WHERE l.project_id=?1 AND l.build_id<>''"),
];

pub struct EvidencePage {
    pub items: Vec<Evidence>,
    pub truncated: bool,
    pub unavailable_sources: Vec<String>,
}

fn source_rows(
    conn: &Connection,
    root: &str,
    feature: &str,
    select: &str,
) -> rusqlite::Result<Vec<Evidence>> {
    let sql = format!("{TASKS}{select} ORDER BY 5 DESC,2 LIMIT 201");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params![root, feature], |r| {
            Ok(Evidence {
                kind: r.get(0)?,
                id: r.get(1)?,
                title: r.get(2)?,
                subject_id: r.get(3)?,
                at: r.get(4)?,
                detail: r.get(5)?,
                location: r.get(6)?,
                available: true,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn records(conn: &Connection, root: &str, feature: &str) -> EvidencePage {
    let mut items = Vec::new();
    let mut unavailable_sources = Vec::new();
    for (name, select) in SOURCES {
        match source_rows(conn, root, feature, select) {
            Ok(mut records) => items.append(&mut records),
            Err(error) => {
                tracing::warn!(source=*name,%error,"读取开发项目证据失败");
                unavailable_sources.push((*name).to_owned());
            }
        }
    }
    items.sort_by(|a, b| {
        b.at.cmp(&a.at)
            .then_with(|| a.kind.cmp(&b.kind))
            .then_with(|| a.id.cmp(&b.id))
    });
    let truncated = items.len() > 200;
    items.truncate(200);
    EvidencePage {
        items,
        truncated,
        unavailable_sources,
    }
}

// Filesystem evidence is sampled outside SQLite write transactions.
pub fn inspect(rows: &mut [Evidence]) -> AppResult<()> {
    let mut budget = 2 * 1024 * 1024;
    for row in rows {
        match row.kind.as_str() {
            "collab" => {
                row.available = row.location.as_ref().is_some_and(|path| {
                    assert_file_in_root(Path::new(path), &collab_evidence_root(), "证据")
                        .is_ok_and(|p| p.is_file())
                });
            }
            "build" => {
                let record = row
                    .location
                    .as_deref()
                    .and_then(|repo| read_linked_build_record(repo, &row.title, &mut budget));
                row.available = record.is_some();
                if let Some(build) = record {
                    let value = serde_json::to_value(build)?;
                    let exit_code = value["exitCode"].as_i64();
                    let status = build_status_label(value["status"].as_str(), exit_code);
                    let mut info = vec![row.detail.clone(), status.into()];
                    if let Some(code) = exit_code {
                        info.push(format!("退出码 {code}"));
                    }
                    if let Some(commit) = value["commit"].as_str() {
                        info.push(commit.into());
                    }
                    row.detail = info.join(" · ");
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn build_status_label(status: Option<&str>, exit_code: Option<i64>) -> &'static str {
    match (status, exit_code) {
        (Some("succeeded"), Some(0)) => "构建成功",
        (Some("succeeded"), None) => "台账标记成功，但未记录退出码，证据不足",
        (Some("succeeded"), Some(_)) | (Some("failed"), Some(0)) => {
            "构建状态与退出码不一致"
        }
        (Some("failed"), _) => "构建失败",
        (Some("running"), _) => "构建中",
        (Some("interrupted"), _) => "构建已中断",
        _ => "构建状态未知",
    }
}

#[cfg(test)]
mod tests {
    use super::build_status_label;

    #[test]
    fn build_evidence_checks_exit_code_without_promoting_unknown_states() {
        let cases = [
            (Some("succeeded"), Some(0), "构建成功"),
            (Some("succeeded"), Some(1), "构建状态与退出码不一致"),
            (
                Some("succeeded"),
                None,
                "台账标记成功，但未记录退出码，证据不足",
            ),
            (Some("failed"), Some(0), "构建状态与退出码不一致"),
            (Some("failed"), Some(1), "构建失败"),
            (Some("failed"), None, "构建失败"),
            (Some("running"), Some(0), "构建中"),
            (Some("interrupted"), Some(0), "构建已中断"),
            (None, Some(0), "构建状态未知"),
        ];
        for (status, exit_code, expected) in cases {
            assert_eq!(build_status_label(status, exit_code), expected);
        }
    }
}
