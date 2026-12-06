use rusqlite::{params, Connection, OptionalExtension};

use crate::agent_access::{Principal, Source};
use crate::agents::now_iso;
use crate::commands::{
    novel_story_planning as planning, project_workspace as chapters, workspace_resources,
};
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::project_hub::creation::{
    self, AgentAccessPolicy, CreateProjectRequest, DirectoryMode, InitialPlanDraft,
    RequestPrincipal,
};

use super::store::{get_in_conn, identifier, reason};
use super::types::{CandidateDecision, NovelCandidate};

pub fn adopt_impl(
    db: &Db,
    note_id: &str,
    name: &str,
    rationale: &str,
    expected: i64,
) -> AppResult<NovelCandidate> {
    let note_id = identifier(note_id)?;
    let reason = reason(rationale)?;
    if reason.is_empty() {
        return Err(AppError::Validation("正式立项需要填写原因".into()));
    }
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > 120
        || name.chars().any(char::is_control)
        || expected < 1
    {
        return Err(AppError::Validation("作品名或候选版本非法".into()));
    }
    let request_hash = crate::commands::novel_revisions::content_hash(
        &serde_json::json!({
            "noteId":note_id,"projectName":name,"reason":reason,"expectedRevision":expected,
        })
        .to_string(),
    );
    db.with_transaction(|conn| {
        let mut candidate = get_in_conn(conn, &note_id)?.ok_or_else(|| AppError::NotFound("请先保存候选及样稿再立项".into()))?;
        if candidate.status == "adopted" {
            let previous: String = conn.query_row("SELECT adopt_request_hash FROM novel_candidates WHERE note_id=?1", [&note_id], |r| r.get(0))?;
            if previous == request_hash { return Ok(candidate); }
            return Err(AppError::Conflict("候选已立项，不能重复创建作品".into()));
        }
        if candidate.revision != expected {
            return Err(AppError::Conflict("候选已更新，请重新读取并确认立项".into()));
        }
        if candidate.sample.trim().is_empty() {
            return Err(AppError::Validation("请先保存一段非空样稿再立项".into()));
        }
        let created = creation::create_with_conn(conn, CreateProjectRequest {
            client_request_id: format!("novel-candidate-adopt:{request_hash}"), name: name.into(), kind: "novel".into(),
            description: String::new(), goal: String::new(), target_date: None, template_id: None, root_path: None,
            directory_mode: DirectoryMode::MetadataOnly, dev_project_id: None, note: None,
            plan_name: None, plan_description: None, plan_status: Some("planning".into()),
            draft: InitialPlanDraft::default(), agent_access_policy: AgentAccessPolicy::None,
            principal: RequestPrincipal::local_human(),
        })?;
        let project = &created.project.id;
        let actor = Principal::local(Source::Ui);
        let chapter = chapters::novel_chapter_save_in_conn(conn, None, project.clone(), None, "第一章".into(), Some(0))?;
        let (_, saved_at) = chapters::novel_chapter_save_content_in_conn(conn, &chapter.id, candidate.sample.clone())?;
        crate::agent_access::domains::revision::note_ui_write(conn, "novel.chapter", &chapter.id, &chapter.updated_at, &saved_at)?;
        link_notes(conn, project, &candidate)?;
        planning::story_brief_save_in_conn(conn, project, planning::NovelStoryBriefDraft {
            title: name.into(), genre: vec![], audience: String::new(),
            premise: String::new(), logline: String::new(), theme: String::new(),
            synopsis: String::new(), tone: String::new(), pov_strategy: String::new(), tense: String::new(),
            planned_deadline: None, constraints: vec![], status: "draft".into(),
        }, Some(0), &actor)?;
        candidate.history.push(CandidateDecision { status: "adopted".into(), reason: reason.clone() });
        let changed = conn.execute("UPDATE novel_candidates SET status='adopted',reason=?2,project_id=?3,
            revision=revision+1,adopt_request_hash=?4,updated_at=?5,decisions_json=?7 WHERE note_id=?1 AND revision=?6 AND status!='adopted'",
            params![note_id,reason,project,request_hash,now_iso(),expected,serde_json::to_string(&candidate.history)?])?;
        if changed != 1 { return Err(AppError::Conflict("候选已更新，立项未提交".into())); }
        candidate.status = "adopted".into(); candidate.reason = reason.clone();
        candidate.project_id = Some(project.clone()); candidate.revision += 1;
        Ok(candidate)
    })
}

fn link_notes(conn: &Connection, project: &str, candidate: &NovelCandidate) -> AppResult<()> {
    for (index, id) in std::iter::once(&candidate.note_id)
        .chain(&candidate.research_note_ids)
        .enumerate()
    {
        let title: Option<String> = conn
            .query_row("SELECT title FROM notes WHERE id=?1", [id], |r| r.get(0))
            .optional()?;
        let role = if index == 0 {
            "立项灵感"
        } else {
            "立项调研"
        };
        let label = title
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| role.into())
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect::<String>();
        workspace_resources::save_retained_note_in_conn(
            conn,
            project,
            id,
            &label.chars().take(240).collect::<String>(),
            role,
        )?;
    }
    Ok(())
}
