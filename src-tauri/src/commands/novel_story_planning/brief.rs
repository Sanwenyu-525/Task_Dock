//! 故事企划保存：UI/CLI 共用校验、业务与资源版本事务核心。
use super::*;

pub fn read_story_brief_in_conn(conn: &Connection, project: &str) -> AppResult<NovelStoryBrief> {
    ensure_novel_project(conn, project, false)?;
    read_brief(conn, project)?.ok_or_else(|| AppError::NotFound("故事企划不存在".into()))
}
pub fn story_brief_revision_in_conn(conn: &Connection, project: &str) -> AppResult<i64> {
    let at = read_brief(conn, project)?
        .map(|row| row.updated_at)
        .unwrap_or_default();
    Ok(
        crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "novel.story_brief",
            project,
            &at,
        )?
        .revision,
    )
}
pub fn story_brief_save_impl(
    db: &Db,
    project: &str,
    draft: NovelStoryBriefDraft,
) -> AppResult<NovelStoryBrief> {
    story_brief_save_checked_impl(db, project, draft, None)
}
pub fn story_brief_save_checked_impl(
    db: &Db,
    project: &str,
    draft: NovelStoryBriefDraft,
    expected: Option<i64>,
) -> AppResult<NovelStoryBrief> {
    let actor = crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
    db.with_transaction(|conn| story_brief_save_in_conn(conn, project, draft, expected, &actor))
}

fn validate_brief_paragraphs(value: &str, field: &str, max_chars: usize) -> AppResult<String> {
    let normalized = value.trim().replace("\r\n", "\n").replace('\r', "\n");
    if normalized.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{field}超过 {max_chars} 字符"
        )));
    }
    if normalized
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\t'))
    {
        return Err(AppError::Validation(format!("{field}含非法控制字符")));
    }
    Ok(normalized)
}

pub fn story_brief_save_in_conn(
    conn: &Connection,
    project_id: &str,
    draft: NovelStoryBriefDraft,
    expected_revision: Option<i64>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelStoryBrief> {
    let project_id = project_id.trim().to_string();
    if project_id.is_empty() {
        return Err(AppError::Validation("项目 ID 不能为空".to_string()));
    }
    let title = validate_text(&draft.title, "作品名", MAX_TITLE_CHARS, false)?;
    let audience = validate_text(&draft.audience, "目标读者", MAX_TITLE_CHARS, true)?;
    let premise = validate_brief_paragraphs(&draft.premise, "核心卖点", MAX_SHORT_TEXT_CHARS)?;
    let logline = validate_text(&draft.logline, "Logline", MAX_SHORT_TEXT_CHARS, true)?;
    let theme = validate_text(&draft.theme, "主题", MAX_SHORT_TEXT_CHARS, true)?;
    let synopsis = validate_brief_paragraphs(&draft.synopsis, "故事梗概", MAX_SYNOPSIS_CHARS)?;
    let tone = validate_text(&draft.tone, "基调", MAX_TITLE_CHARS, true)?;
    let pov = validate_text(&draft.pov_strategy, "视角策略", MAX_TITLE_CHARS, true)?;
    let tense = validate_text(&draft.tense, "叙事时态", MAX_TITLE_CHARS, true)?;
    let deadline = validate_deadline(draft.planned_deadline)?;
    let status = validate_enum(&draft.status, "企划状态", BRIEF_STATUSES)?;
    let genre = normalize_list(draft.genre, "题材", MAX_GENRE, 50)?;
    let constraints = normalize_list(draft.constraints, "创作约束", MAX_CONSTRAINTS, 200)?;
    let genre_json = serde_json::to_string(&genre)?;
    let constraints_json = serde_json::to_string(&constraints)?;

    ensure_novel_project(conn, &project_id, true)?;
    let before = read_brief(conn, &project_id)?
        .map(|row| row.updated_at)
        .unwrap_or_default();
    let actual = story_brief_revision_in_conn(conn, &project_id)?;
    if expected_revision.is_some_and(|expected| expected != actual) {
        return Err(AppError::Conflict(
            "故事企划已变化，请重新读取后确认".into(),
        ));
    }
    let now = now_iso();
    conn.execute(
        "INSERT INTO novel_story_briefs
             (project_id, title, genre, audience, premise, logline, theme, synopsis,
              tone, pov_strategy, tense, planned_deadline, constraints, status,
              created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)
             ON CONFLICT(project_id) DO UPDATE SET
               title = excluded.title,
               genre = excluded.genre,
               audience = excluded.audience,
               premise = excluded.premise,
               logline = excluded.logline,
               theme = excluded.theme,
               synopsis = excluded.synopsis,
               tone = excluded.tone,
               pov_strategy = excluded.pov_strategy,
               tense = excluded.tense,
               planned_deadline = excluded.planned_deadline,
               constraints = excluded.constraints,
               status = excluded.status,
               updated_at = excluded.updated_at",
        params![
            project_id,
            title,
            genre_json,
            audience,
            premise,
            logline,
            theme,
            synopsis,
            tone,
            pov,
            tense,
            deadline,
            constraints_json,
            status,
            now
        ],
    )?;
    crate::agent_access::domains::revision::bump_revision_from(
        conn,
        "novel.story_brief",
        &project_id,
        expected_revision,
        actor,
        &before,
        &now,
        "",
    )?;
    read_brief(conn, &project_id)?.ok_or_else(|| AppError::Agent("企划保存后读取失败".to_string()))
}
