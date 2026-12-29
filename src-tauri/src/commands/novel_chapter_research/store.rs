//! 写事务内核验正文与来源，再追加记录；正文和章节版本始终只读。
use super::*;
use crate::commands::novel_workspace::ensure_novel_project;
use crate::commands::project_workspace::{content_sha256, read_chapter_in_project};

pub fn save_chapter_research_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    expected_content_sha256: &str,
    source: ChapterResearchSourceDraft,
    anchor: Option<ChapterResearchAnchor>,
) -> AppResult<ChapterResearchRecord> {
    save_chapter_research_with_request_impl(
        db, project_id, chapter_id, expected_content_sha256, source, anchor, None,
    )
}

pub fn save_chapter_research_with_request_impl(
    db: &Db,
    project_id: &str,
    chapter_id: &str,
    expected_content_sha256: &str,
    source: ChapterResearchSourceDraft,
    anchor: Option<ChapterResearchAnchor>,
    request_id: Option<&str>,
) -> AppResult<ChapterResearchRecord> {
    save_chapter_research_guarded(db,project_id,chapter_id,expected_content_sha256,source,anchor,request_id,None)
}
#[allow(clippy::too_many_arguments)]
pub(super) fn save_chapter_research_guarded(db:&Db,project_id:&str,chapter_id:&str,expected_content_sha256:&str,
    source:ChapterResearchSourceDraft,anchor:Option<ChapterResearchAnchor>,request_id:Option<&str>,
    guard:Option<&crate::commands::novel_pending_operations::DispatchGuard>)->AppResult<ChapterResearchRecord> {
    db.with_transaction(|conn| {
        let kind = source::ResearchKind::Chapter;
        if guard.is_none() { if let Some(id)=request_id {crate::commands::novel_pending_operations::reject_missing_guard_for_reserved(conn,"chapter_research",id)?;} }
        if let Some(g)=guard {
            crate::commands::novel_pending_operations::check_research_dispatch(conn,project_id,"chapter",chapter_id,"chapter_research",
                request_id.ok_or_else(||AppError::Validation("缺少原请求ID".into()))?,g,
                &serde_json::json!({"projectId":project_id,"chapterId":chapter_id,"expectedContentSha256":expected_content_sha256,"source":&source,"anchor":&anchor}))?;
        }
        let request = if let Some(id) = request_id {
            source::validate_id(project_id)?;
            ensure_novel_project(conn, project_id, false)?;
            let request = source::ui_request(conn,kind,id,serde_json::json!({
                "projectId":project_id,"chapterId":chapter_id,
                "expectedContentSha256":expected_content_sha256,"source":&source,"anchor":&anchor,
            }))?;
            if let Some(record_id)=source::previous_ui_record_id(conn,kind,project_id,&request)? {
                return super::reads::read_chapter_research_receipt(conn,project_id,&record_id);
            }
            Some(request)
        }else{None};
        save_chapter_research_request_in_conn(
            conn,
            project_id,
            chapter_id,
            expected_content_sha256,
            source,
            anchor,
            &Principal::local(Source::Ui),
            request.as_ref(),
        )
    })
}

/// Agent 外层负责授权/Operation/冻结响应；此核心只推进新记录自己的资源版本。
#[allow(clippy::too_many_arguments)]
pub fn save_chapter_research_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    expected_content_sha256: &str,
    source: ChapterResearchSourceDraft,
    anchor: Option<ChapterResearchAnchor>,
    actor: &Principal,
) -> AppResult<ChapterResearchRecord> {
    save_chapter_research_request_in_conn(
        conn,project_id,chapter_id,expected_content_sha256,source,anchor,actor,None,
    )
}

#[allow(clippy::too_many_arguments)]
fn save_chapter_research_request_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    expected_content_sha256: &str,
    source: ChapterResearchSourceDraft,
    anchor: Option<ChapterResearchAnchor>,
    actor: &Principal,
    request: Option<&source::UiResearchRequest>,
) -> AppResult<ChapterResearchRecord> {
    source::validate_id(project_id)?;
    source::validate_id(chapter_id)?;
    let expected = expected_content_sha256.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(AppError::Validation("必须提供已存正文的 SHA-256".into()));
    }
    let source = source::normalize_source(source)?;
    ensure_novel_project(conn, project_id, true)?;
    let chapter = read_chapter_in_project(conn, project_id, chapter_id)?;
    source::ensure_research_chapter_available(conn,project_id,chapter_id)?;
    // 不信任可空或过期的缓存列；SHA 口径保持现有正文原始 UTF-8 字节。
    let actual_hash = content_sha256(&chapter.content);
    if actual_hash != expected {
        return Err(AppError::Conflict(
            "content_conflict: 已存正文已变化，请先保存或重新读取后登记调研".into(),
        ));
    }
    let anchor = anchor
        .map(|value| anchor::validate_anchor(&chapter.content, value))
        .transpose()?;
    let note_title = source::read_source_title(conn, project_id, &source)?;
    let id = uuid::Uuid::new_v4().to_string();
    let created_at = crate::agents::now_iso();
    conn.execute(
        "INSERT INTO novel_chapter_research
         (id,project_id,chapter_id,chapter_title,content_sha256,anchor_start,anchor_end,
          anchor_text,link_id,note_id,note_title,note_revision,source_excerpts,applied_text,created_at,
          request_id,request_fingerprint)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
        params![id, project_id, chapter_id, chapter.summary.title, actual_hash,
            anchor.as_ref().map(|value| value.start), anchor.as_ref().map(|value| value.end),
            anchor.as_ref().map(|value| value.text.as_str()), source.link_id, source.note_id,
            note_title, source.note_revision, serde_json::to_string(&source.source_excerpts)?,
            source.applied_text, created_at, request.map(|r|r.id.as_str()),
            request.map(|r|r.fingerprint.as_str())],
    )?;
    crate::agent_access::domains::revision::bump_revision_from(
        conn,
        "novel.chapter_research",
        &id,
        Some(0),
        actor,
        "",
        &created_at,
        "",
    )?;
    Ok(ChapterResearchRecord {
        id,
        chapter_id: chapter_id.into(),
        chapter_title: chapter.summary.title,
        chapter_available: true,
        location_current: true,
        content_sha256: actual_hash,
        anchor,
        link_id: source.link_id,
        note_id: source.note_id,
        note_revision: source.note_revision,
        note_title,
        source_excerpts: source.source_excerpts,
        applied_text: source.applied_text,
        created_at,
        source_available: true,
    })
}
