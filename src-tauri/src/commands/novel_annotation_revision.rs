//! Read-only, source-verified annotation evidence for a user-authorized external revision agent.
use crate::{
    commands::novel_revisions::{chapter_version, content_hash, read_chapter_state},
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;
use tauri::State;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationRevisionEvidence {
    pub package_id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub annotation_id: String,
    pub annotation_revision: i64,
    pub chapter_revision: i64,
    pub chapter_sha256: String,
    pub paragraph_index: usize,
    pub quote: String,
    pub note: String,
    pub byte_start: usize,
    pub byte_end: usize,
    pub provider_status: &'static str,
}

// The editor may have normalized all line endings. Accept only the exact raw
// source hash or the complete LF representation, never partial normalization.
fn source_hash_matches(content: &str, claimed: &str) -> bool {
    content_hash(content) == claimed
        || content_hash(&content.replace("\r\n", "\n").replace('\r', "\n")) == claimed
}

// Both annotation clients count nonempty lines using JavaScript String.trim().
// Its whitespace set includes BOM and excludes NEXT LINE, unlike Rust's trim().
fn annotation_whitespace(ch: char) -> bool {
    ch == '\u{feff}' || (ch != '\u{85}' && ch.is_whitespace())
}

/// Capture intent must match both clients' String.trim() without altering
/// the user's literal note (in particular BOM and NEXT LINE differ from Rust trim).
pub(crate) fn annotation_note_has_content(note: &str) -> bool {
    note.chars().any(|ch| !annotation_whitespace(ch))
}

fn unique_literal_range(content: &str, paragraph_index: usize, quote: &str) -> Option<(usize, usize)> {
    if quote.trim().is_empty() || quote.contains(['\r', '\n']) {
        return None;
    }
    // Retain byte provenance in original content; a lone CR is also a line break
    // for the normalized desktop editor. A CRLF contributes one break.
    let mut index = 0;
    let mut line_start = 0;
    let mut chars = content.char_indices().peekable();
    loop {
        let next = chars.next();
        let line_end = match next {
            Some((offset, '\r' | '\n')) => offset,
            None => content.len(),
            Some(_) => continue,
        };
        let line = &content[line_start..line_end];
        if !line.chars().all(annotation_whitespace) {
            if index == paragraph_index {
                let start = line.find(quote)?;
                // Count overlaps as ambiguity, not just non-overlapping matches.
                let after_first_char = start + quote.chars().next()?.len_utf8();
                if line[after_first_char..].contains(quote) { return None; }
                let absolute = line_start + start;
                return Some((absolute, absolute + quote.len()));
            }
            index += 1;
        }
        match next {
            Some((offset, '\r')) => {
                if matches!(chars.peek(), Some((_, '\n'))) { chars.next(); line_start = offset + 2; }
                else { line_start = offset + 1; }
            }
            Some((offset, '\n')) => line_start = offset + 1,
            None => return None,
            _ => unreachable!(),
        }
    }
}

// The reader splits a saved chapter at LF, whereas a textarea also splits at
// lone CR. There is no client tag on a stored annotation. Only veto a possible
// different reader target; never use a collapsed excerpt to choose a byte range.
fn conflicting_reader_target(
    content: &str,
    paragraph_index: usize,
    quote: &str,
    desktop_start: usize,
) -> bool {
    if !content[..desktop_start].contains('\r') {
        return false;
    }
    let mut offset = 0;
    let mut index = 0;
    for line in content.split_inclusive('\n') {
        let span = offset..offset + line.len();
        offset = span.end;
        if line.chars().all(annotation_whitespace) {
            continue;
        }
        if index == paragraph_index {
            if span.contains(&desktop_start) {
                return false;
            }
            // The reader collapses whitespace before hashing its selected text.
            let mut excerpt = String::new();
            for word in line
                .split(annotation_whitespace)
                .filter(|word| !word.is_empty())
            {
                if !excerpt.is_empty() {
                    excerpt.push(' ');
                }
                excerpt.push_str(word);
            }
            return excerpt.contains(quote);
        }
        index += 1;
    }
    false
}

pub fn annotation_revision_evidence_in_conn(
    conn: &Connection,
    project_id: &str,
    chapter_id: &str,
    annotation_id: &str,
    expected_annotation_revision: i64,
    editor_chapter_sha256: &str,
) -> AppResult<AnnotationRevisionEvidence> {
    let active: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM workspace_projects p
         JOIN novel_active_chapters c ON c.project_id=p.id
         WHERE p.id=?1 AND p.kind='novel' AND p.status='active' AND c.id=?2)",
        params![project_id, chapter_id], |row| row.get(0))?;
    if !active {
        return Err(AppError::Validation("当前项目或章节已不可编辑".into()));
    }
    let (fields, annotation_revision): (String, i64) = conn.query_row(
        "SELECT fields_json,revision FROM novel_annotations
         WHERE id=?1 AND project_id=?2 AND chapter_id=?3 AND deleted=0",
        params![annotation_id,project_id,chapter_id], |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional()?.ok_or_else(|| AppError::NotFound("批注不存在或已被删除".into()))?;
    if annotation_revision != expected_annotation_revision {
        return Err(AppError::Conflict("批注已发生变化，请刷新后重试".into()));
    }
    let fields: Value = serde_json::from_str(&fields)
        .map_err(|_| AppError::Validation("批注证据记录损坏".into()))?;
    if fields["projectId"].as_str() != Some(project_id) || fields["chapterId"].as_str() != Some(chapter_id) {
        return Err(AppError::Validation("批注来源不匹配".into()));
    }
    let kind=fields.as_object().ok_or(()).and_then(crate::mobile_sync::sync::parse_annotation_kind);
    match kind {
        Ok(Some("annotation"))=>{},
        Ok(Some("excerpt"))=>return Err(AppError::Validation("摘录及随附想法不是AI修改指令".into())),
        Ok(None)=>return Err(AppError::Validation("旧记录的类型尚未确认，请先确认其为批注".into())),
        _=>return Err(AppError::Validation("批注类型无法核对".into())),
    }
    if crate::mobile_sync::sync::annotation_kind_version(conn)?!=Some(2){
        return Err(AppError::Validation("当前数据库无法核对明确批注类型".into()));
    }
    let (_owner, _title, content, _, updated) = read_chapter_state(conn, project_id, chapter_id)?;
    if !source_hash_matches(&content, editor_chapter_sha256) {
        return Err(AppError::Conflict("编辑器内容与已保存正文不一致，请先保存并刷新".into()));
    }
    let quote = fields["excerpt"].as_str().unwrap_or_default();
    let note = fields["note"].as_str().unwrap_or_default();
    if !annotation_note_has_content(note) {
        return Err(AppError::Validation("请先填写具体修改意见".into()));
    }
    let chapter_hash = fields["chapterHash"].as_str()
        .ok_or_else(|| AppError::Validation("批注没有可核对的正文版本，请重新定位原文".into()))?;
    let anchor_hash = fields["anchorHash"].as_str()
        .ok_or_else(|| AppError::Validation("批注没有可核对的原文指纹，请重新定位原文".into()))?;
    if !source_hash_matches(&content, chapter_hash) || content_hash(quote) != anchor_hash {
        return Err(AppError::Conflict("原文或摘录版本已变化，不能直接生成修改任务".into()));
    }
    let paragraph_index = fields["paragraphIndex"].as_u64()
        .and_then(|i| usize::try_from(i).ok())
        .ok_or_else(|| AppError::Validation("批注段落编号无效".into()))?;
    let (byte_start, byte_end) = unique_literal_range(&content, paragraph_index, quote)
        .ok_or_else(|| AppError::Validation("指定段落没有唯一的原文证据，请重新选择".into()))?;
    let chapter_sha256 = content_hash(&content);
    // A captured LF-only source has the same paragraph boundaries on both clients.
    if chapter_hash == chapter_sha256.as_str()
        && conflicting_reader_target(&content, paragraph_index, quote, byte_start)
    {
        return Err(AppError::Validation(
            "手机与电脑的段落编号可能指向不同原文，请重新选择能唯一定位的文字".into(),
        ));
    }
    let chapter_revision = chapter_version(conn, chapter_id, &updated)?;
    // Restore rotates this server-owned setting in its replacement transaction.
    // A restored pointer must not renew its authority, even when IDs, text and
    // annotation sequence are byte-identical. The epoch is never exposed.
    let restore_epoch=current_annotation_revision_restore_epoch(conn)?;
    let package_id = content_hash(&serde_json::json!([
        "annotation-revision-evidence-v3", "annotation", restore_epoch, project_id, chapter_id, annotation_id,
        annotation_revision, chapter_revision, chapter_sha256, byte_start, byte_end, quote, note
    ]).to_string());
    Ok(AnnotationRevisionEvidence {
        package_id, project_id: project_id.into(), chapter_id: chapter_id.into(),
        annotation_id: annotation_id.into(), annotation_revision, chapter_revision,
        chapter_sha256, paragraph_index, quote: quote.into(), note: note.into(), byte_start, byte_end,
        provider_status: "external_agent_manual",
    })
}

pub(crate) fn annotation_revision_restore_epoch(conn:&Connection)->AppResult<String> {
    Ok(conn.query_row(
        "SELECT value FROM application_settings WHERE key=?1",
        [crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY], |row| row.get::<_,String>(0),
    ).optional()?.unwrap_or_default())
}

/// Only new actionable packages/current-version checks require a settled
/// restore. Old receipt/history comparisons continue using the raw helper
/// above, including the legacy empty epoch. Preserve the exact serialized
/// valid value as the hash input so existing version tokens remain compatible.
pub(crate) fn current_annotation_revision_restore_epoch(conn: &Connection) -> AppResult<String> {
    let (pending, raw): (bool, Option<String>) = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM application_settings WHERE key=?1),
                (SELECT value FROM application_settings WHERE key=?2)",
        params![crate::commands::backup::RESTORE_COMMIT_KEY, crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    if pending {
        return Err(AppError::Validation("备份恢复尚未完成，请在恢复结束后重新读取当前创作资料".into()));
    }
    if let Some(value) = raw {
        let valid = serde_json::from_str::<String>(&value).ok().is_some_and(|v| !v.trim().is_empty());
        if !valid {
            return Err(AppError::Validation("备份恢复代次无法核对，请修复恢复状态后重新读取当前创作资料".into()));
        }
        Ok(value)
    } else {
        Ok(String::new())
    }
}

#[tauri::command]
pub fn novel_annotation_revision_evidence<R:tauri::Runtime>(
    webview:tauri::Webview<R>, db: State<'_, Arc<Db>>, project_id: String, chapter_id: String, annotation_id: String,
    expected_annotation_revision: i64, editor_chapter_sha256: String,
) -> AppResult<AnnotationRevisionEvidence> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "批注修改证据")?;
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let result = annotation_revision_evidence_in_conn(
            &tx, &project_id, &chapter_id, &annotation_id, expected_annotation_revision, &editor_chapter_sha256,
        )?;
        tx.commit()?;
        Ok(result)
    })
}

/// A proposal pasted by the author is untrusted external output, not evidence
/// of an AI invocation. Validate it against the current persisted package and
/// exact original text before showing a read-only comparison.
#[derive(Debug, serde::Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ExternalProposal {
    package_id:String,
    before:String,
    after:String,
    reason:String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationRevisionProposalPreview {
    pub package_id:String,
    pub project_id:String,
    pub chapter_id:String,
    pub annotation_id:String,
    pub annotation_revision:i64,
    pub chapter_revision:i64,
    pub chapter_sha256:String,
    pub byte_start:usize,
    pub byte_end:usize,
    pub before:String,
    pub after:String,
    pub reason:String,
    pub status:&'static str,
}
pub(crate) fn parse_external_proposal(proposal_json:&str)->AppResult<ExternalProposal> {
    if proposal_json.len()>32*1024 {
        return Err(AppError::Validation("修改建议超过大小限制".into()));
    }
    let proposal:ExternalProposal=serde_json::from_str(proposal_json)
        .map_err(|_|AppError::Validation("修改建议必须包含 packageId、before、after、reason 四个唯一字段".into()))?;
    if proposal.after.trim().is_empty() || proposal.after==proposal.before || proposal.after.len()>16*1024
        || proposal.reason.trim().is_empty() || proposal.reason.len()>4096
        || proposal.after.contains('\0') || proposal.reason.contains('\0') {
        return Err(AppError::Validation("修改建议必须包含有效替换文本和理由，不得为空或与原文相同".into()));
    }
    Ok(proposal)
}

pub(crate) fn validate_external_proposal(
    ev:AnnotationRevisionEvidence,
    proposal:ExternalProposal,
)->AppResult<AnnotationRevisionProposalPreview> {
    if proposal.package_id!=ev.package_id || proposal.before!=ev.quote {
        return Err(AppError::Conflict("修改建议不属于当前批注或正文版本，请重新生成建议".into()));
    }
    Ok(AnnotationRevisionProposalPreview {
        package_id:ev.package_id,project_id:ev.project_id,chapter_id:ev.chapter_id,annotation_id:ev.annotation_id,
        annotation_revision:ev.annotation_revision,chapter_revision:ev.chapter_revision,chapter_sha256:ev.chapter_sha256,
        byte_start:ev.byte_start,byte_end:ev.byte_end,before:proposal.before,after:proposal.after,reason:proposal.reason,
        status:"external_proposal_needs_author_review",
    })
}
pub fn annotation_revision_proposal_preview_in_conn(conn:&Connection,project_id:&str,chapter_id:&str,
    annotation_id:&str,expected_annotation_revision:i64,editor_chapter_sha256:&str,
    proposal_json:&str)->AppResult<AnnotationRevisionProposalPreview> {
    let proposal=parse_external_proposal(proposal_json)?;
    let ev=annotation_revision_evidence_in_conn(conn,project_id,chapter_id,annotation_id,expected_annotation_revision,editor_chapter_sha256)?;
    validate_external_proposal(ev,proposal)
}
#[tauri::command]
pub fn novel_annotation_revision_proposal_preview<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,project_id:String,chapter_id:String,
    annotation_id:String,expected_annotation_revision:i64,editor_chapter_sha256:String,proposal_json:String)->AppResult<AnnotationRevisionProposalPreview> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "私有修改建议")?;
    db.with_read(|conn| {
        let tx=conn.unchecked_transaction()?;
        let result=annotation_revision_proposal_preview_in_conn(&tx,&project_id,&chapter_id,&annotation_id,
            expected_annotation_revision,&editor_chapter_sha256,&proposal_json)?;
        tx.commit()?;
        Ok(result)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_source_and_unique_byte_ranges_do_not_guess() {
        let content = "甲\r\n\r\n  杜衡与乙\r尾";
        assert!(source_hash_matches(content, &content_hash(content)));
        assert!(source_hash_matches(content, &content_hash("甲\n\n  杜衡与乙\n尾")));
        assert!(!source_hash_matches(content, &content_hash("甲\n\n  杜衡与乙\r尾")));
        let (start, end) = unique_literal_range(content, 1, "杜衡").unwrap();
        assert_eq!(&content[start..end], "杜衡");
        assert_eq!(unique_literal_range(content, 0, "杜衡"),None);
        assert_eq!(unique_literal_range("甲甲甲", 0, "甲甲"),None);
        assert_eq!(unique_literal_range("甲 乙", 0, "甲乙"),None);
        assert_eq!(unique_literal_range("甲\n乙", 0, "甲\n乙"),None);
    }

    #[test]
    fn reader_normalization_can_only_block_an_ambiguous_literal_range() {
        let raw = "开场\r甲 乙\n甲　\t乙";
        let (start, _) = unique_literal_range(raw, 1, "甲 乙").unwrap();
        assert!(conflicting_reader_target(raw, 1, "甲 乙", start));
        assert_eq!(unique_literal_range(raw, 2, "甲 乙"), None);
        let distinct = "开场\r甲 乙\n另一段";
        assert!(!conflicting_reader_target(distinct, 1, "甲 乙", start));
        let common = "开场\r\n甲 乙\r尾声";
        let (same, _) = unique_literal_range(common, 1, "甲 乙").unwrap();
        assert!(!conflicting_reader_target(common, 1, "甲 乙", same));
    }

    #[test]
    fn evidence_read_requires_exact_persisted_annotation_and_current_source() {
        use crate::commands::project_workspace::{
            novel_chapter_save_content_impl, novel_chapter_save_impl, novel_volume_save_impl,
            workspace_project_save_impl,
        };
        let db = Db::open_in_memory().unwrap();
        let p = workspace_project_save_impl(&db,None,"证据测试".into(),"novel".into(),None,None,None).unwrap();
        let vol = novel_volume_save_impl(&db,None,p.id.clone(),"卷".into(),Some(0)).unwrap();
        let ch = novel_chapter_save_impl(&db,None,p.id.clone(),Some(vol.id),"章".into(),Some(0)).unwrap();
        let content = "甲\n\n杜衡到场";
        novel_chapter_save_content_impl(&db,&ch.id,content.into()).unwrap();
        let hash = content_hash(content);
        let id = "00000000-0000-4000-8000-000000000001";
        let mut fields = serde_json::json!({
            "projectId":p.id, "chapterId": ch.id, "paragraphIndex":1, "excerpt":"杜衡",
            "note":"改写动作", "kind":"annotation", "anchorHash":content_hash("杜衡"), "chapterHash":hash, "timestamp":1,
        });
        db.with_transaction(|conn| {
            conn.execute("INSERT INTO novel_annotations(id,project_id,chapter_id,fields_json,revision,deleted,updated_at)
                VALUES(?1,?2,?3,?4,9,0,1)",params![id,p.id,ch.id,fields.to_string()])?;
            Ok(())
        }).unwrap();
        db.with_read(|conn| {
            let ev = annotation_revision_evidence_in_conn(conn,&p.id,&ch.id,id,9,&hash)?;
            assert_eq!(ev.quote,"杜衡");
            assert_eq!(&content[ev.byte_start..ev.byte_end],"杜衡");
            assert_eq!(ev.chapter_sha256,hash);
            let again = annotation_revision_evidence_in_conn(conn,&p.id,&ch.id,id,9,&hash)?;
            assert_eq!(again.package_id,ev.package_id);
            let proposal=serde_json::json!({"packageId":ev.package_id,"before":"杜衡","after":"杜衡抬手","reason":"补足动作"}).to_string();
            let preview=annotation_revision_proposal_preview_in_conn(conn,&p.id,&ch.id,id,9,&hash,&proposal)?;
            assert_eq!(preview.status,"external_proposal_needs_author_review");
            assert_eq!(preview.before,"杜衡");assert_eq!(preview.after,"杜衡抬手");
            assert_eq!(&content[preview.byte_start..preview.byte_end],"杜衡");
            assert!(annotation_revision_proposal_preview_in_conn(conn,&p.id,&ch.id,id,8,&hash,&proposal).is_err());
            assert!(annotation_revision_proposal_preview_in_conn(conn,"foreign",&ch.id,id,9,&hash,&proposal).is_err());
            assert!(annotation_revision_proposal_preview_in_conn(conn,&p.id,&ch.id,id,9,&content_hash("改过正文"),&proposal).is_err());
            assert!(annotation_revision_proposal_preview_in_conn(conn,&p.id,&ch.id,id,9,&hash,&proposal.replace("杜衡","其他对象")).is_err());
            let duplicate=format!("{{\"packageId\":\"wrong\",{}", &proposal[1..]);
            assert!(annotation_revision_proposal_preview_in_conn(conn,&p.id,&ch.id,id,9,&hash,&duplicate).is_err());
            assert!(annotation_revision_evidence_in_conn(conn,&p.id,&ch.id,id,8,&hash).is_err());
            assert!(annotation_revision_evidence_in_conn(conn,"foreign",&ch.id,id,9,&hash).is_err());
            assert!(annotation_revision_evidence_in_conn(conn,&p.id,&ch.id,id,9,&content_hash("未保存正文")).is_err());
            assert_eq!(read_chapter_state(conn,&p.id,&ch.id)?.2,content);
            Ok(())
        }).unwrap();
        db.with_transaction(|conn| {
            let prior=annotation_revision_evidence_in_conn(conn,&p.id,&ch.id,id,9,&hash)?;
            let original_proposal=serde_json::json!({"packageId":prior.package_id,"before":"杜衡","after":"杜衡抬手","reason":"补足动作"}).to_string();
            conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,?2,?3)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,"\"new-epoch\"","now"])?;
            let after=annotation_revision_evidence_in_conn(conn,&p.id,&ch.id,id,9,&hash)?;
            assert_eq!(after.chapter_sha256,prior.chapter_sha256);
            assert_eq!(after.annotation_revision,prior.annotation_revision);
            assert_ne!(after.package_id,prior.package_id);
            assert!(annotation_revision_proposal_preview_in_conn(conn,&p.id,&ch.id,id,9,&hash,&original_proposal).is_err());
            Ok(())
        }).unwrap();
        fields["chapterHash"] = Value::Null;
        db.with_transaction(|conn| {
            conn.execute("UPDATE novel_annotations SET fields_json=?1,revision=10 WHERE id=?2",params![fields.to_string(),id])?;
            assert!(annotation_revision_evidence_in_conn(conn,&p.id,&ch.id,id,10,&hash).is_err());
            conn.execute("UPDATE novel_annotations SET deleted=1 WHERE id=?1",[id])?;
            assert!(annotation_revision_evidence_in_conn(conn,&p.id,&ch.id,id,10,&hash).is_err());
            Ok(())
        }).unwrap();
    }
}

