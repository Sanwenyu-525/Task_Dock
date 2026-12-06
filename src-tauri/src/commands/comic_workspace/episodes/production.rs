//! 按集制作检查：汇总已保存剧集中的问题，供创作者逐项核对。

use super::*;

const ISSUE_LIMIT: i64 = 100;
// 与 Rust str::trim 的空白语义保持一致，剧本和描述正文只在 SQLite 内判断。
const WHITESPACE: &str = "\u{0009}\u{000A}\u{000B}\u{000C}\u{000D}\u{0020}\u{0085}\u{00A0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}";
const ISSUE_KINDS: [(&str, &str); 6] = [
    ("script_empty", "尚未填写剧本"),
    ("shots_empty", "尚未建立分镜"),
    ("shot_description_missing", "镜头尚未填写画面描述"),
    ("shot_duration_missing", "镜头尚未设置正数时长"),
    ("shot_blocked", "镜头处于阻塞状态"),
    ("shot_media_not_adopted", "镜头尚无采用素材"),
];

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicProductionIssue {
    pub code: &'static str,
    pub message: &'static str,
    pub shot_id: Option<String>,
    pub shot_no: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ComicEpisodeProductionCheck {
    pub project_id: String,
    pub episode_id: String,
    pub shot_count: i64,
    pub total_duration_sec: f64,
    /// 全量问题项数；同一镜头的不同问题分别计数。
    pub issue_count: i64,
    /// 最多 100 条，剧集问题优先，其后按镜头排序和检查项顺序返回。
    pub issues: Vec<ComicProductionIssue>,
}

const PRODUCTION_CHECK_SQL: &str = "
WITH scoped_shots AS (
    SELECT s.id, s.shot_no, s.sort_order, s.created_at, s.duration_sec,
           TRIM(s.description, ?3) = '' AS missing_description,
           s.duration_sec <= 0 AS missing_duration,
           s.status = 'blocked' AS blocked,
           NOT EXISTS (
               SELECT 1 FROM comic_media_versions m
               WHERE m.project_id = ?1 AND m.shot_id = s.id AND m.status = 'adopted'
           ) AS missing_media
    FROM comic_shots s WHERE s.project_id = ?1 AND s.episode_id = ?2
), issue_rows AS (
    SELECT 0 AS code, NULL AS shot_id, NULL AS shot_no,
           0 AS scope_order, 0 AS sort_order, '' AS created_at
    WHERE EXISTS (
        SELECT 1 FROM comic_episodes
        WHERE project_id = ?1 AND id = ?2 AND TRIM(script, ?3) = ''
    )
    UNION ALL
    SELECT 1, NULL, NULL, 0, 0, '' WHERE NOT EXISTS (SELECT 1 FROM scoped_shots)
    UNION ALL
    SELECT reasons.code, s.id, CAST(s.shot_no AS TEXT), 1, s.sort_order, s.created_at
    FROM scoped_shots s
    JOIN (SELECT 2 AS code UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5) reasons
      ON CASE reasons.code
          WHEN 2 THEN s.missing_description WHEN 3 THEN s.missing_duration
          WHEN 4 THEN s.blocked WHEN 5 THEN s.missing_media
         END
), limited_issues AS (
    SELECT * FROM issue_rows
    ORDER BY scope_order, sort_order, created_at, shot_id, code LIMIT ?4
)
SELECT (SELECT COUNT(*) FROM scoped_shots),
       (SELECT COALESCE(SUM(duration_sec), 0) FROM scoped_shots),
       (SELECT COUNT(*) FROM issue_rows), i.code, i.shot_id, i.shot_no
FROM (SELECT 1) summary LEFT JOIN limited_issues i ON 1 = 1
ORDER BY i.scope_order, i.sort_order, i.created_at, i.shot_id, i.code";

pub fn comic_episode_production_check_impl(
    db: &Db,
    project_id: &str,
    episode_id: &str,
) -> AppResult<ComicEpisodeProductionCheck> {
    let project_id = project_id.trim();
    let episode_id = episode_id.trim();
    if project_id.is_empty() || episode_id.is_empty() {
        return Err(AppError::Validation("项目 ID 和剧集 ID 不能为空".into()));
    }
    db.with_read(|conn| {
        // 门禁、归属和检查使用同一读快照，避免并发修改造成摘要与问题不一致。
        let tx = conn.unchecked_transaction()?;
        ensure_comic_project(&tx, project_id, false)?;
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM comic_episodes WHERE project_id = ?1 AND id = ?2)",
            params![project_id, episode_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(AppError::NotFound("剧集不存在或已被删除".into()));
        }
        let report = read_production_check(&tx, project_id, episode_id)?;
        tx.commit()?;
        Ok(report)
    })
}

fn read_production_check(
    conn: &Connection,
    project_id: &str,
    episode_id: &str,
) -> AppResult<ComicEpisodeProductionCheck> {
    let mut report = ComicEpisodeProductionCheck {
        project_id: project_id.into(),
        episode_id: episode_id.into(),
        shot_count: 0,
        total_duration_sec: 0.0,
        issue_count: 0,
        issues: Vec::new(),
    };
    let mut stmt = conn.prepare(PRODUCTION_CHECK_SQL)?;
    let mut rows = stmt.query(params![project_id, episode_id, WHITESPACE, ISSUE_LIMIT])?;
    while let Some(row) = rows.next()? {
        report.shot_count = row.get(0)?;
        report.total_duration_sec = row.get(1)?;
        report.issue_count = row.get(2)?;
        if let Some(code) = row.get::<_, Option<usize>>(3)? {
            // code 仅来自上方固定 SQL 的 0..=5，不接受数据库或客户端输入。
            let (code, message) = ISSUE_KINDS[code];
            report.issues.push(ComicProductionIssue {
                code,
                message,
                shot_id: row.get(4)?,
                shot_no: row.get(5)?,
            });
        }
    }
    Ok(report)
}

#[tauri::command]
pub async fn comic_episode_production_check(
    db: State<'_, Arc<Db>>,
    project_id: String,
    episode_id: String,
) -> AppResult<ComicEpisodeProductionCheck> {
    let db = db.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        comic_episode_production_check_impl(&db, &project_id, &episode_id)
    })
    .await
    .map_err(std::io::Error::other)?
}
