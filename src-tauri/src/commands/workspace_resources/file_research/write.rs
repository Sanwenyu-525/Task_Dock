use super::*;
use crate::agents::now_iso;
use crate::notes::store::{self as notes, CreateNoteInput};

const MAX_RESEARCH_TEXT: usize = 20_000;

fn normalize(mut input: FileResearchNoteInput) -> AppResult<FileResearchNoteInput> {
    if input.request_id.is_empty()
        || input.request_id.len() > 128
        || input.request_id.chars().any(char::is_control)
        || input.expected_sha256.len() != 64
        || !input
            .expected_sha256
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return Err(AppError::Validation("调研请求标识或原件摘要非法".into()));
    }
    input.title = input.title.trim().to_string();
    input.excerpt = input.excerpt.replace("\r\n", "\n").replace('\r', "\n");
    input.observation = input.observation.replace("\r\n", "\n").replace('\r', "\n");
    if input.title.is_empty()
        || input.title.chars().count() > notes::MAX_TITLE
        || input.title.chars().any(char::is_control)
        || (input.excerpt.trim().is_empty() && input.observation.trim().is_empty())
        || input.excerpt.chars().count() > MAX_RESEARCH_TEXT
        || input.observation.chars().count() > MAX_RESEARCH_TEXT
        || [&input.excerpt, &input.observation].iter().any(|value| {
            value
                .chars()
                .any(|character| character.is_control() && !matches!(character, '\n' | '\t'))
        })
    {
        return Err(AppError::Validation(
            "请填写有效标题和摘录或调研结论，文字长度超出范围时请分段保存".into(),
        ));
    }
    Ok(input)
}

fn replay(
    conn: &Connection,
    project: &str,
    source: &WorkspaceResourceLink,
    request_id: &str,
    fingerprint: &str,
) -> AppResult<Option<FileResearchNoteCreated>> {
    let row: Option<(String, String, String, String, String, String)> = conn.query_row(
        "SELECT request_sha256,source_link_id,source_target_sha256,note_id,note_link_id,note_title
         FROM novel_file_research_notes WHERE project_id=?1 AND request_id=?2",
        params![project, request_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
    ).optional()?;
    let Some((saved_hash, saved_source, target_hash, note_id, note_link_id, title)) = row else {
        return Ok(None);
    };
    if saved_hash != fingerprint
        || saved_source != source.id
        || target_hash != content_sha256(&source.target)
    {
        return Err(AppError::Conflict(
            "同一调研请求不能改用其他文字或来源，请重新确认后保存".into(),
        ));
    }
    let still_linked = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_resource_links l JOIN notes n ON n.id=l.target
         WHERE l.id=?1 AND l.project_id=?2 AND l.kind='note' AND n.id=?3)",
        params![note_link_id, project, note_id],
        |row| row.get::<_, bool>(0),
    )?;
    if !still_linked {
        return Err(AppError::Conflict(
            "原调研笔记或本书关联已删除，此请求不能重新创建笔记".into(),
        ));
    }
    Ok(Some(FileResearchNoteCreated {
        note_id,
        note_link_id,
        title,
    }))
}

pub(super) fn create(
    db: &Db,
    project: &str,
    source_id: &str,
    input: FileResearchNoteInput,
    protected: &[PathBuf],
) -> AppResult<FileResearchNoteCreated> {
    let input = normalize(input)?;
    let fingerprint = content_sha256(&serde_json::to_string(&(source_id, &input))?);
    let (source, existing) = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let conn = &tx;
        ensure_novel_project(conn, project, true)?;
        let source = source_link(conn, project, source_id)?;
        let existing = replay(conn, project, &source, &input.request_id, &fingerprint)?;
        Ok((source, existing))
    })?;
    read::checked_path(&source, protected)?;
    if let Some(existing) = existing {
        return Ok(existing);
    }
    let preview = read::preview(&source, protected)?;
    if preview.sha256 != input.expected_sha256 {
        return Err(AppError::Conflict(
            "原文件已变化，请重新读取后确认摘录和结论".into(),
        ));
    }
    if !input.excerpt.is_empty() && !preview.text.contains(&input.excerpt) {
        return Err(AppError::Validation(
            "摘录必须来自当前显示的原文件文字".into(),
        ));
    }
    db.with_transaction(|conn| {
        ensure_novel_project(conn, project, true)?;
        let current = source_link(conn, project, source_id)?;
        if current.target != source.target {
            return Err(AppError::Conflict("本地资料的原关联已变化，请重新读取后确认".into()));
        }
        if let Some(saved) = replay(conn, project, &current, &input.request_id, &fingerprint)? {
            return Ok(saved);
        }
        let mut sections = Vec::new();
        if !input.excerpt.is_empty() { sections.push(format!("## 原文摘录\n\n{}", input.excerpt)); }
        if !input.observation.is_empty() { sections.push(format!("## 调研结论\n\n{}", input.observation)); }
        let note = notes::create_in_conn(conn, CreateNoteInput {
            title: Some(input.title.clone()), content: Some(sections.join("\n\n")), category_id: None,
        })?;
        let link = super::super::save_in_conn(conn, project, "note", &note.id, &note.title, "")?;
        conn.execute(
            "INSERT INTO novel_file_research_notes(project_id,request_id,request_sha256,source_link_id,
             source_target_sha256,source_label,source_sha256,note_id,note_link_id,note_title,created_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
            params![project, input.request_id, fingerprint, source.id, content_sha256(&source.target),
                preview.title, preview.sha256, note.id, link.id, note.title, now_iso()],
        )?;
        Ok(FileResearchNoteCreated { note_id: note.id, note_link_id: link.id, title: note.title })
    })
}
