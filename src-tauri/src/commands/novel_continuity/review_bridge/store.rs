use super::*;

pub(super) fn read_source(
    conn: &Connection,
    project: &str,
    id: &str,
    by_finding: bool,
) -> AppResult<Option<ContinuityReviewSource>> {
    let row = conn.query_row(
        "SELECT b.id,b.project_id,b.finding_id,b.issue_id,b.review_round_id,b.finding_revision,
         b.snapshot_json,b.created_by,b.created_at,
         EXISTS(SELECT 1 FROM novel_continuity_findings f WHERE f.project_id=b.project_id AND f.id=b.finding_id),
         EXISTS(SELECT 1 FROM novel_review_issues i WHERE i.project_id=b.project_id AND i.id=b.issue_id),
         EXISTS(SELECT 1 FROM novel_review_rounds r WHERE r.project_id=b.project_id AND r.id=b.review_round_id)
         FROM novel_continuity_review_links b WHERE b.project_id=?1
         AND ((?3=1 AND b.finding_id=?2) OR (?3=0 AND b.issue_id=?2))",
        params![project, id, by_finding],
        |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?, r.get::<_,String>(2)?,
            r.get::<_,String>(3)?, r.get::<_,String>(4)?, r.get::<_,i64>(5)?, r.get::<_,String>(6)?,
            r.get::<_,String>(7)?, r.get::<_,String>(8)?, r.get::<_,bool>(9)?,
            r.get::<_,bool>(10)?, r.get::<_,bool>(11)?)),
    ).optional()?;
    let Some((
        id,
        project_id,
        finding_id,
        issue_id,
        review_round_id,
        finding_revision,
        raw,
        created_by,
        created_at,
        finding_available,
        issue_available,
        review_round_available,
    )) = row
    else {
        return Ok(None);
    };
    let snapshot: ContinuityReviewSnapshot = serde_json::from_str(&raw)
        .map_err(|_| AppError::Validation("连续性审校来源快照损坏，不能替换为当前证据".into()))?;
    if snapshot.version != 1
        || snapshot.finding["id"].as_str() != Some(finding_id.as_str())
        || snapshot.finding["projectId"].as_str() != Some(project_id.as_str())
    {
        return Err(AppError::Validation("连续性审校来源身份不一致".into()));
    }
    Ok(Some(ContinuityReviewSource {
        id,
        project_id,
        finding_id,
        issue_id,
        review_round_id,
        finding_revision,
        created_by,
        created_at,
        finding_available,
        issue_available,
        review_round_available,
        snapshot,
    }))
}

pub(super) fn insert_source(conn: &Connection, row: &ContinuityReviewSource) -> AppResult<()> {
    conn.execute("INSERT INTO novel_continuity_review_links
        (id,project_id,finding_id,issue_id,review_round_id,finding_revision,snapshot_json,created_by,created_at)
        VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![row.id,row.project_id,row.finding_id,row.issue_id,row.review_round_id,row.finding_revision,
            serde_json::to_string(&row.snapshot)?,row.created_by,row.created_at])?;
    Ok(())
}
