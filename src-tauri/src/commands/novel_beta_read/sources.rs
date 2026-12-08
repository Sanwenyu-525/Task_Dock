use rusqlite::{params, OptionalExtension};

use crate::commands::novel_workspace::ensure_novel_project;
use crate::db::Db;
use crate::error::AppResult;

use super::{gate, types::BetaReadIssueSource};

pub fn issue_source_impl(
    db: &Db,
    project: &str,
    issue: &str,
) -> AppResult<Option<BetaReadIssueSource>> {
    let issue = gate::id(issue)?;
    db.with_read(|conn| {
        ensure_novel_project(conn, project, false)?;
        // 持久关联是事实来源；审校标题、正文、备注和当前定位允许继续编辑。
        // 不联接当前章节/快照，因此目标删除置空后仍可展示原交付版本。
        let row = conn
            .query_row(
                "SELECT b.id,f.id,b.export_id,b.reader,COALESCE(c.chapter_title,''),c.revision_no,
                    f.chapter_id,c.revision_id,c.content_sha256
             FROM novel_beta_read_feedback f
             JOIN novel_beta_read_rounds b ON b.id=f.round_id AND b.project_id=f.project_id
             JOIN novel_review_issues i ON i.id=f.issue_id AND i.project_id=f.project_id
             LEFT JOIN novel_export_chapters c ON c.export_id=b.export_id
               AND c.project_id=f.project_id AND c.chapter_id=f.chapter_id
             WHERE f.project_id=?1 AND f.issue_id=?2",
                params![project, issue],
                |r| {
                    Ok(BetaReadIssueSource {
                        round_id: r.get(0)?,
                        feedback_id: r.get(1)?,
                        export_id: r.get(2)?,
                        reader: r.get(3)?,
                        chapter_title: r.get(4)?,
                        revision_no: r.get(5)?,
                        chapter_id: r.get(6)?,
                        revision_id: r.get(7)?,
                        content_sha256: r.get(8)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    })
}
