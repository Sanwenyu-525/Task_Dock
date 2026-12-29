//! 人物字段与不可变调研来源在同一事务保存；原笔记仍由笔记系统管理。
use super::*;
use crate::notes::store::Note;
use serde::Deserialize;

mod reads;
mod sources;
pub use reads::*;

const MAX_ADOPTIONS: usize = 30;
const MAX_EXCERPTS: usize = 30;
const MAX_EXCERPT_CHARS: usize = 20_000;
const MAX_HISTORY_LIMIT: i64 = 200;
const MAX_HISTORY_OFFSET: i64 = 1_000_000;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CharacterAdoptionDraft {
    pub link_id: String,
    pub note_id: String,
    pub note_revision: i64,
    pub field: String,
    #[serde(default)]
    pub source_excerpts: Vec<String>,
    pub applied_text: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CharacterResearchDraft {
    pub name: String,
    pub aliases: String,
    pub intro: String,
    pub appearance: String,
    pub background: String,
    pub motivation: String,
    pub faction: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub faction_binding: Option<FactionBinding>,
    pub status: String,
    pub notes: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterAdoption {
    pub id: String,
    pub character_id: String,
    pub character_name: String,
    pub character_revision: i64,
    pub character_available: bool,
    pub link_id: String,
    pub note_id: String,
    pub note_revision: i64,
    pub note_title: String,
    pub field: String,
    pub source_excerpts: Vec<String>,
    pub applied_text: String,
    pub created_at: String,
    pub source_available: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterAdoptionPage {
    pub items: Vec<CharacterAdoption>,
    pub has_more: bool,
}

#[tauri::command]
pub fn novel_character_save_with_adoptions(
    db: State<'_, Arc<Db>>,
    project_id: String,
    character_id: Option<String>,
    expected_revision: i64,
    draft: CharacterResearchDraft,
    adoptions: Vec<CharacterAdoptionDraft>,
) -> AppResult<NovelCharacterSaved> {
    Ok(NovelCharacterSaved {
        character: save_character_with_adoptions_impl(
            &db,
            &project_id,
            character_id,
            expected_revision,
            draft,
            adoptions,
        )?,
    })
}

#[tauri::command]
pub fn novel_character_adoptions_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    character_id: Option<String>,
    limit: i64,
    offset: i64,
) -> AppResult<CharacterAdoptionPage> {
    character_adoptions_list_impl(&db, &project_id, character_id.as_deref(), limit, offset)
}

#[tauri::command]
pub fn novel_character_adoption_note(
    db: State<'_, Arc<Db>>,
    project_id: String,
    adoption_id: String,
) -> AppResult<Note> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        read_character_adoption_note_in_conn(&tx, &project_id, &adoption_id)
    })
}

pub fn save_character_with_adoptions_impl(
    db: &Db,
    project_id: &str,
    character_id: Option<String>,
    expected_revision: i64,
    draft: CharacterResearchDraft,
    adoptions: Vec<CharacterAdoptionDraft>,
) -> AppResult<NovelCharacter> {
    db.with_transaction(|conn| {
        save_character_with_adoptions_in_conn(
            conn,
            project_id,
            character_id,
            expected_revision,
            draft,
            adoptions,
        )
    })
}

/// 调用方持有写事务；来源校验失败同时回滚人物、版本和先前已追加的历史。
pub fn save_character_with_adoptions_in_conn(
    conn: &Connection,
    project_id: &str,
    character_id: Option<String>,
    expected_revision: i64,
    draft: CharacterResearchDraft,
    adoptions: Vec<CharacterAdoptionDraft>,
) -> AppResult<NovelCharacter> {
    save_character_with_adoptions_as_actor_in_conn(
        conn,
        project_id,
        character_id,
        expected_revision,
        draft,
        adoptions,
        &Principal::local(Source::Ui),
    )
}

/// UI/CLI 复用事务内核心；Agent 授权、幂等与 Operation 由外层 Agent Access 管线负责。
pub fn save_character_with_adoptions_as_actor_in_conn(
    conn: &Connection,
    project_id: &str,
    character_id: Option<String>,
    expected_revision: i64,
    draft: CharacterResearchDraft,
    adoptions: Vec<CharacterAdoptionDraft>,
    actor: &Principal,
) -> AppResult<NovelCharacter> {
    if expected_revision < 0 || adoptions.is_empty() || adoptions.len() > MAX_ADOPTIONS {
        return Err(AppError::Validation(
            "人物版本非法或单次来源不在 1–30 条范围内".into(),
        ));
    }
    if let Some(id) = character_id.as_deref() {
        sources::validate_id(id)?;
        if id.trim() != id {
            return Err(AppError::Validation("人物标识不能包含首尾空白".into()));
        }
    }
    // One entity version should not acquire duplicate immutable provenance
    // rows for the same normalized evidence. Keep different fields, notes and
    // excerpts, as well as later explicit adoptions in other versions.
    let mut unique_adoptions = Vec::with_capacity(adoptions.len());
    for adoption in adoptions {
        let adoption = sources::normalize_adoption(adoption)?;
        if !unique_adoptions.contains(&adoption) {
            unique_adoptions.push(adoption);
        }
    }
    let project_id = project_id.trim();
    ensure_novel_project(conn, project_id, true)?;
    let before = character_id
        .as_deref()
        .map(|id| novel_character_get_in_project(conn, project_id, id))
        .transpose()?
        .map(|row| row.updated_at)
        .unwrap_or_default();
    check_entity_save_expected(
        conn,
        "novel.character",
        character_id.as_deref(),
        &before,
        Some(expected_revision),
    )?;
    let mut saved = novel_character_save_with_faction_in_conn(
        conn,
        character_id,
        project_id.into(),
        draft.name,
        draft.aliases,
        draft.intro,
        draft.appearance,
        draft.background,
        draft.motivation,
        draft.faction,
        draft.status,
        draft.notes,
        draft.tags,
        None,
        draft.faction_binding,
    )?;
    saved.revision = crate::agent_access::domains::revision::bump_revision_from(
        conn,
        "novel.character",
        &saved.id,
        Some(expected_revision),
        actor,
        &before,
        &saved.updated_at,
        "",
    )?;
    for adoption in unique_adoptions {
        sources::record_adoption(conn, project_id, &saved, adoption)?;
    }
    Ok(saved)
}

#[cfg(test)]
mod tests;
