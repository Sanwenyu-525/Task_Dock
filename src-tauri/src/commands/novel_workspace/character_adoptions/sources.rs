//! 来源身份、原文选区及实际人物字段的校验与快照写入。
use super::super::character_text::normalize_newlines;
use super::*;

pub(super) fn validate_id(value: &str) -> AppResult<()> {
    if value.trim().is_empty() || value.len() > 128 || value.chars().any(char::is_control) {
        return Err(AppError::Validation("人物来源标识非法".into()));
    }
    Ok(())
}

pub(super) fn normalize_adoption(
    mut adoption: CharacterAdoptionDraft,
) -> AppResult<CharacterAdoptionDraft> {
    validate_id(&adoption.link_id)?;
    validate_id(&adoption.note_id)?;
    if adoption.note_revision < 1 {
        return Err(AppError::Validation("来源笔记版本非法".into()));
    }
    if !matches!(
        adoption.field.as_str(),
        "intro" | "appearance" | "background" | "motivation" | "faction" | "notes"
    ) {
        return Err(AppError::Validation("人物采纳目标字段不受支持".into()));
    }
    adoption.applied_text = normalize_newlines(&adoption.applied_text);
    if adoption.applied_text.trim().is_empty()
        || adoption.applied_text.contains('\0')
        || adoption.applied_text.chars().count() > MAX_LONG_TEXT_CHARS
    {
        return Err(AppError::Validation(
            "采纳文字为空或超过人物字段限制".into(),
        ));
    }
    if adoption.source_excerpts.len() > MAX_EXCERPTS {
        return Err(AppError::Validation(
            "每条来源最多保留 30 个原文选区".into(),
        ));
    }
    let mut total = 0;
    for excerpt in &mut adoption.source_excerpts {
        *excerpt = normalize_newlines(excerpt);
        total += excerpt.chars().count();
        if excerpt.trim().is_empty() || excerpt.contains('\0') {
            return Err(AppError::Validation(
                "来源原文选区不能为空或含空字符".into(),
            ));
        }
    }
    if total > MAX_EXCERPT_CHARS {
        return Err(AppError::Validation(
            "每条来源原文选区合计最多 20000 字符".into(),
        ));
    }
    Ok(adoption)
}

pub(super) fn record_adoption(
    conn: &Connection,
    project_id: &str,
    character: &NovelCharacter,
    adoption: CharacterAdoptionDraft,
) -> AppResult<()> {
    let (title, content, revision): (String, String, i64) = conn
        .query_row(
            "SELECT n.title,n.content,n.revision
         FROM workspace_resource_links l JOIN notes n ON n.id=l.target
         WHERE l.id=?1 AND l.project_id=?2 AND l.kind='note' AND n.id=?3",
            params![adoption.link_id, project_id, adoption.note_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::Conflict("来源已解除本书关联或笔记已删除，请重新选择".into()))?;
    if revision != adoption.note_revision {
        return Err(AppError::Conflict(
            "来源笔记已变化，请重新读取后确认".into(),
        ));
    }
    let content = normalize_newlines(&content);
    if adoption
        .source_excerpts
        .iter()
        .any(|excerpt| !content.contains(excerpt))
    {
        return Err(AppError::Conflict(
            "原文选区与当前笔记不一致，请重新选择".into(),
        ));
    }
    let target = match adoption.field.as_str() {
        "intro" => &character.intro,
        "appearance" => &character.appearance,
        "background" => &character.background,
        "motivation" => &character.motivation,
        "faction" => &character.faction,
        "notes" => &character.notes,
        _ => return Err(AppError::Validation("人物采纳目标字段不受支持".into())),
    };
    if !target.contains(&adoption.applied_text) {
        return Err(AppError::Validation("采纳文字未写入对应人物字段".into()));
    }
    conn.execute(
        "INSERT INTO novel_character_adoptions
         (id,project_id,character_id,character_name,character_revision,link_id,note_id,
          note_title,note_revision,field,source_excerpts,applied_text,created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
        params![
            uuid::Uuid::new_v4().to_string(),
            project_id,
            character.id,
            character.name,
            character.revision,
            adoption.link_id,
            adoption.note_id,
            title,
            revision,
            adoption.field,
            serde_json::to_string(&adoption.source_excerpts)?,
            adoption.applied_text,
            character.updated_at
        ],
    )?;
    Ok(())
}
