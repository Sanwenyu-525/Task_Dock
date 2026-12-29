//! 作者将项目调研采纳到企划时，原子保存企划和不可变的来源记录。
use super::*;
use crate::notes::store::Note;

const MAX_ADOPTIONS: usize = 30;
const MAX_EXCERPTS: usize = 30;
const MAX_EXCERPT_CHARS: usize = 20_000;
const MAX_HISTORY_LIMIT: i64 = 201;
const MAX_HISTORY_OFFSET: i64 = 1_000_000;

#[tauri::command]
pub fn novel_story_brief_save_with_adoptions(
    db: State<'_, Arc<Db>>,
    project_id: String,
    draft: NovelStoryBriefDraft,
    expected_revision: i64,
    adoptions: Vec<BriefAdoptionDraft>,
) -> AppResult<NovelStoryBrief> {
    save_brief_with_adoptions_impl(&db, &project_id, draft, expected_revision, adoptions)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefAdoptionPage {
    pub items: Vec<BriefAdoption>,
    pub has_more: bool,
}

#[tauri::command]
pub fn novel_story_brief_adoptions_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    limit: i64,
    offset: i64,
) -> AppResult<BriefAdoptionPage> {
    if !(1..MAX_HISTORY_LIMIT).contains(&limit) {
        return Err(AppError::Validation("采纳记录分页大小超出范围".into()));
    }
    db.with_read(|conn| {
        let mut items = list_brief_adoptions_in_conn(conn, &project_id, limit + 1, offset)?;
        let has_more = items.len() > limit as usize;
        items.truncate(limit as usize);
        Ok(BriefAdoptionPage { items, has_more })
    })
}

#[tauri::command]
pub fn novel_story_brief_adoption_note(
    db: State<'_, Arc<Db>>,
    project_id: String,
    adoption_id: String,
) -> AppResult<Note> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        read_brief_adoption_note_in_conn(&tx, &project_id, &adoption_id)
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BriefAdoptionDraft {
    pub link_id: String,
    pub note_id: String,
    pub note_revision: i64,
    pub field: String,
    #[serde(default)]
    pub source_excerpts: Vec<String>,
    pub applied_text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefAdoption {
    pub id: String,
    pub project_id: String,
    pub link_id: String,
    pub note_id: String,
    pub note_title: String,
    pub note_revision: i64,
    pub field: String,
    pub source_excerpts: Vec<String>,
    pub applied_text: String,
    pub brief_revision: i64,
    pub created_at: String,
    pub source_available: bool,
}

fn normalize_newlines(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

fn normalize_adoption(mut adoption: BriefAdoptionDraft) -> AppResult<BriefAdoptionDraft> {
    for id in [&adoption.link_id, &adoption.note_id] {
        if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
            return Err(AppError::Validation("采纳来源标识非法".into()));
        }
    }
    if adoption.note_revision < 1 {
        return Err(AppError::Validation("采纳来源笔记版本非法".into()));
    }
    let max_applied = match adoption.field.as_str() {
        "audience" => MAX_TITLE_CHARS,
        "premise" => MAX_SHORT_TEXT_CHARS,
        "synopsis" => MAX_SYNOPSIS_CHARS,
        _ => return Err(AppError::Validation("采纳目标字段不受支持".into())),
    };
    adoption.applied_text = normalize_newlines(&adoption.applied_text);
    if adoption.applied_text.trim().is_empty()
        || adoption.applied_text.contains('\0')
        || adoption.applied_text.chars().count() > max_applied
    {
        return Err(AppError::Validation(
            "采纳文字为空或超出目标字段限制".into(),
        ));
    }
    if adoption.source_excerpts.len() > MAX_EXCERPTS {
        return Err(AppError::Validation(
            "每条采纳最多保留 30 个原文选区".into(),
        ));
    }
    let mut excerpt_chars = 0;
    for excerpt in &mut adoption.source_excerpts {
        *excerpt = normalize_newlines(excerpt);
        excerpt_chars += excerpt.chars().count();
        if excerpt.trim().is_empty() || excerpt.contains('\0') {
            return Err(AppError::Validation(
                "采纳原文选区不能为空或含空字符".into(),
            ));
        }
    }
    if excerpt_chars > MAX_EXCERPT_CHARS {
        return Err(AppError::Validation(
            "每条采纳原文选区合计最多 20000 字符".into(),
        ));
    }
    Ok(adoption)
}

pub fn save_brief_with_adoptions_impl(
    db: &Db,
    project_id: &str,
    draft: NovelStoryBriefDraft,
    expected_revision: i64,
    adoptions: Vec<BriefAdoptionDraft>,
) -> AppResult<NovelStoryBrief> {
    let actor = crate::agent_access::Principal::local(crate::agent_access::Source::Ui);
    db.with_transaction(|conn| {
        save_brief_with_adoptions_in_conn(
            conn,
            project_id,
            draft,
            expected_revision,
            adoptions,
            &actor,
        )
    })
}

pub fn save_brief_with_adoptions_in_conn(
    conn: &Connection,
    project_id: &str,
    draft: NovelStoryBriefDraft,
    expected_revision: i64,
    adoptions: Vec<BriefAdoptionDraft>,
    actor: &crate::agent_access::Principal,
) -> AppResult<NovelStoryBrief> {
    if expected_revision < 0 || adoptions.is_empty() || adoptions.len() > MAX_ADOPTIONS {
        return Err(AppError::Validation(
            "企划版本非法或单次采纳来源不在 1–30 条范围内".into(),
        ));
    }
    // One entity version should not acquire duplicate immutable provenance
    // rows for the same normalized evidence. Keep different fields, notes and
    // excerpts, as well as later explicit adoptions in other versions.
    let mut unique_adoptions = Vec::with_capacity(adoptions.len());
    for adoption in adoptions {
        let adoption = normalize_adoption(adoption)?;
        if !unique_adoptions.contains(&adoption) {
            unique_adoptions.push(adoption);
        }
    }
    let project_id = project_id.trim();
    let brief = story_brief_save_in_conn(conn, project_id, draft, Some(expected_revision), actor)?;
    let revision = story_brief_revision_in_conn(conn, project_id)?;
    for adoption in unique_adoptions {
        record_adoption(conn, &brief, revision, adoption)?;
    }
    Ok(brief)
}

fn record_adoption(
    conn: &Connection,
    brief: &NovelStoryBrief,
    revision: i64,
    adoption: BriefAdoptionDraft,
) -> AppResult<()> {
    let (title, content, note_revision): (String, String, i64) = conn
        .query_row(
            "SELECT n.title,n.content,n.revision
         FROM workspace_resource_links l JOIN notes n ON n.id=l.target
         WHERE l.id=?1 AND l.project_id=?2 AND l.kind='note' AND n.id=?3",
            params![adoption.link_id, brief.project_id, adoption.note_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::Conflict("采纳来源已解除关联或笔记已删除，请重新选择".into()))?;
    if note_revision != adoption.note_revision {
        return Err(AppError::Conflict(
            "采纳来源笔记已变化，请重新读取后确认".into(),
        ));
    }
    let content = normalize_newlines(&content);
    if adoption
        .source_excerpts
        .iter()
        .any(|excerpt| !content.contains(excerpt))
    {
        return Err(AppError::Conflict(
            "采纳原文选区与当前笔记不一致，请重新选择".into(),
        ));
    }
    let target = match adoption.field.as_str() {
        "audience" => &brief.audience,
        "premise" => &brief.premise,
        "synopsis" => &brief.synopsis,
        _ => return Err(AppError::Validation("采纳目标字段不受支持".into())),
    };
    if !normalize_newlines(target).contains(&adoption.applied_text) {
        return Err(AppError::Validation("采纳文字未写入对应企划字段".into()));
    }
    conn.execute(
        "INSERT INTO novel_brief_adoptions
         (id,project_id,link_id,note_id,note_title,note_revision,field,source_excerpts,
          applied_text,brief_revision,created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
        params![
            uuid::Uuid::new_v4().to_string(),
            brief.project_id,
            adoption.link_id,
            adoption.note_id,
            title,
            note_revision,
            adoption.field,
            serde_json::to_string(&adoption.source_excerpts)?,
            adoption.applied_text,
            revision,
            brief.updated_at
        ],
    )?;
    Ok(())
}

pub fn list_brief_adoptions_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<BriefAdoption>> {
    list_brief_adoptions_for_notes_in_conn(conn, project_id, limit, offset, None)
}

/// CLI 在同一授权快照中传入可读笔记 ID；None 保留本机作者的完整历史。
pub fn list_brief_adoptions_for_notes_in_conn(
    conn: &Connection,
    project_id: &str,
    limit: i64,
    offset: i64,
    readable_notes_json: Option<&str>,
) -> AppResult<Vec<BriefAdoption>> {
    ensure_novel_project(conn, project_id, false)?;
    if !(1..=MAX_HISTORY_LIMIT).contains(&limit) || !(0..=MAX_HISTORY_OFFSET).contains(&offset) {
        return Err(AppError::Validation("采纳历史分页范围非法".into()));
    }
    let mut statement = conn.prepare(
        "SELECT a.id,a.project_id,a.link_id,a.note_id,a.note_title,a.note_revision,
            a.field,a.source_excerpts,a.applied_text,a.brief_revision,a.created_at,
            EXISTS(SELECT 1 FROM workspace_resource_links l JOIN notes n ON n.id=l.target
                WHERE l.id=a.link_id AND l.project_id=a.project_id
                    AND l.kind='note' AND n.id=a.note_id)
         FROM novel_brief_adoptions a WHERE a.project_id=?1
             AND (?4 IS NULL OR a.note_id IN (SELECT value FROM json_each(?4)))
         ORDER BY a.brief_revision DESC,a.created_at DESC,a.id DESC LIMIT ?2 OFFSET ?3",
    )?;
    let rows = statement.query_map(
        params![project_id, limit, offset, readable_notes_json],
        |row| {
            let excerpts: String = row.get(7)?;
            let source_excerpts = serde_json::from_str(&excerpts).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    7,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
            Ok(BriefAdoption {
                id: row.get(0)?,
                project_id: row.get(1)?,
                link_id: row.get(2)?,
                note_id: row.get(3)?,
                note_title: row.get(4)?,
                note_revision: row.get(5)?,
                field: row.get(6)?,
                source_excerpts,
                applied_text: row.get(8)?,
                brief_revision: row.get(9)?,
                created_at: row.get(10)?,
                source_available: row.get(11)?,
            })
        },
    )?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// 调用方应放在只读快照事务内，使关联门禁和完整笔记读取保持同一时点。
pub fn read_brief_adoption_note_in_conn(
    conn: &Connection,
    project_id: &str,
    adoption_id: &str,
) -> AppResult<Note> {
    ensure_novel_project(conn, project_id, false)?;
    let note_id: String = conn
        .query_row(
            "SELECT a.note_id FROM novel_brief_adoptions a
         JOIN workspace_resource_links l ON l.id=a.link_id AND l.project_id=a.project_id
             AND l.kind='note' AND l.target=a.note_id
         JOIN notes n ON n.id=a.note_id
         WHERE a.project_id=?1 AND a.id=?2",
            params![project_id, adoption_id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("该采纳来源已不可用".into()))?;
    crate::notes::store::get_in_conn(conn, &note_id)
}

#[cfg(test)]
#[path = "brief_adoptions_tests.rs"]
mod tests;
