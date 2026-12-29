//! 证据：文件复制入库、sha256 去重、主体归属校验、受控读取。
//!
//! 只存元数据；文件落在 `<data>/collab-evidence/<project>/<subject>/`。
//! 不提供删除命令（归档项目仍保留证据）。

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};

use crate::error::{AppError, AppResult};

use super::actor::{assert_project_scope, conceal_object_existence, Actor, Capability};
use super::model::{
    Evidence, EvidenceInput, Page, EVIDENCE_KINDS, MAX_EVIDENCE_BYTES, MAX_TEXT_EVIDENCE_BYTES,
    PAGE_MAX,
};
use super::util::{
    assert_file_in_root, collab_evidence_root, new_id, now_iso, sanitize_filename, sha256_bytes,
    sha256_file, validate_enum, validate_text,
};

const MAX_EVIDENCE_PER_SUBJECT: i64 = 50;
const EXT_WHITELIST: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "txt", "log", "json", "md", "mp4", "webm", "zip",
];

fn mime_for(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "zip" => "application/zip",
        "json" => "application/json",
        "md" => "text/markdown",
        "txt" | "log" => "text/plain",
        _ => "application/octet-stream",
    }
}

fn subject_owner_project(
    conn: &Connection,
    subject_kind: &str,
    subject_id: &str,
) -> AppResult<Option<String>> {
    let sql = match subject_kind {
        "issue" | "bug" => "SELECT project_id FROM collab_issues WHERE id=?1",
        "plan" => "SELECT project_id FROM collab_plans WHERE id=?1",
        "visual" => "SELECT project_id FROM collab_visual_docs WHERE id=?1",
        // 任务表没有 project_id：只校验存在，项目归属由方案关联决定。
        "task" => "SELECT '' FROM tasks WHERE id=?1",
        _ => return Err(AppError::Validation("证据主体类型非法".to_string())),
    };
    let project: Option<String> = conn
        .query_row(sql, rusqlite::params![subject_id], |r| r.get(0))
        .optional()?;
    Ok(project)
}

fn assert_subject(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    kind: &str,
    id: &str,
) -> AppResult<()> {
    if kind == "visual" {
        let doc = super::visual::load_accessible_document(conn, actor, id, true)?;
        if doc.project_id != project_id {
            return conceal_object_existence(
                actor,
                Err(AppError::Forbidden("证据主体不属于该项目".to_string())),
            );
        }
        return Ok(());
    }
    if kind == "task" {
        // Evidence attachment writes must belong to an actual project task,
        // not a global task ID that merely exists. Historical reads are unchanged.
        return conceal_object_existence(actor, (|| {
            let scope = super::actor::resolve_planning_scope(conn, project_id)?;
            super::actor::assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
            scope.ensure_writable()?;
            crate::development_lifecycle::links::guard::plan(conn, &scope.workspace_project_id, project_id, true)?;
            crate::development_lifecycle::links::guard::target(conn, &scope.workspace_project_id, "task", id, None, true)?;
            Ok(())
        })());
    }
    let project = subject_owner_project(conn, kind, id)?
        .ok_or_else(|| AppError::NotFound("证据主体不存在".to_string()))?;
    if kind != "task" && project != project_id {
        return Err(AppError::Forbidden("证据主体不属于该项目".to_string()));
    }
    Ok(())
}

fn count_for_subject(conn: &Connection, kind: &str, id: &str) -> AppResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM collab_evidence WHERE subject_kind=?1 AND subject_id=?2",
        rusqlite::params![kind, id],
        |r| r.get(0),
    )?)
}

fn dest_dir(project_id: &str, subject_kind: &str, subject_id: &str) -> PathBuf {
    collab_evidence_root()
        .join(sanitize_filename(project_id))
        .join(sanitize_filename(subject_kind))
        .join(sanitize_filename(subject_id))
}

fn insert_row(conn: &Connection, row: &Evidence) -> AppResult<()> {
    conn.execute(
        "INSERT INTO collab_evidence
         (id, project_id, subject_kind, subject_id, kind, title, path, sha256, size_bytes,
          mime, meta_json, created_by, source, created_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
        rusqlite::params![
            row.id,
            row.project_id,
            row.subject_kind,
            row.subject_id,
            row.kind,
            row.title,
            row.path,
            row.sha256,
            row.size_bytes,
            row.mime,
            row.meta_json,
            row.created_by,
            row.source,
            row.created_at
        ],
    )?;
    Ok(())
}

fn find_existing(
    conn: &Connection,
    project_id: &str,
    sha: &str,
    subject_kind: &str,
    subject_id: &str,
) -> AppResult<Option<Evidence>> {
    let mut stmt = conn.prepare(
        "SELECT id, project_id, subject_kind, subject_id, kind, title, path, sha256, size_bytes,
                mime, meta_json, created_by, source, created_at
         FROM collab_evidence WHERE project_id=?1 AND sha256=?2 AND subject_kind=?3
         AND subject_id=?4 LIMIT 1",
    )?;
    let mut rows = stmt.query(rusqlite::params![project_id, sha, subject_kind, subject_id])?;
    if let Some(r) = rows.next()? {
        return Ok(Some(map_row(r)?));
    }
    Ok(None)
}

fn map_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Evidence> {
    Ok(Evidence {
        id: r.get(0)?,
        project_id: r.get(1)?,
        subject_kind: r.get(2)?,
        subject_id: r.get(3)?,
        kind: r.get(4)?,
        title: r.get(5)?,
        path: r.get(6)?,
        sha256: r.get(7)?,
        size_bytes: r.get(8)?,
        mime: r.get(9)?,
        meta_json: r.get(10)?,
        created_by: r.get(11)?,
        source: r.get(12)?,
        created_at: r.get(13)?,
    })
}

pub fn attach_path(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    input: &EvidenceInput,
) -> AppResult<Evidence> {
    actor.require(Capability::EvidenceWrite)?;
    assert_project_scope(conn, actor, project_id)?;
    assert_subject(
        conn,
        actor,
        project_id,
        &input.subject_kind,
        &input.subject_id,
    )?;
    let kind = validate_enum(&input.kind, "证据类型", EVIDENCE_KINDS)?;

    let source = input
        .path
        .as_deref()
        .ok_or_else(|| AppError::Validation("缺少证据文件路径".to_string()))?;
    let src = Path::new(source);
    let meta = std::fs::metadata(src)
        .map_err(|_| AppError::Validation("证据文件不存在或不可访问".to_string()))?;
    if !meta.is_file() {
        return Err(AppError::Validation("证据必须是普通文件".to_string()));
    }
    if meta.len() > MAX_EVIDENCE_BYTES {
        return Err(AppError::Validation("证据文件超过 32 MiB 上限".to_string()));
    }
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !EXT_WHITELIST.contains(&ext.as_str()) {
        return Err(AppError::Validation(format!(
            "不支持的文件类型：{ext}（允许 {}）",
            EXT_WHITELIST.join("/")
        )));
    }

    if count_for_subject(conn, &input.subject_kind, &input.subject_id)? >= MAX_EVIDENCE_PER_SUBJECT
    {
        return Err(AppError::Validation(format!(
            "单个主体最多 {MAX_EVIDENCE_PER_SUBJECT} 份证据"
        )));
    }

    let sha = sha256_file(src)?;
    if let Some(existing) = find_existing(
        conn,
        project_id,
        &sha,
        &input.subject_kind,
        &input.subject_id,
    )? {
        return Ok(existing);
    }

    let dir = dest_dir(project_id, &input.subject_kind, &input.subject_id);
    std::fs::create_dir_all(&dir)?;
    let base = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("evidence");
    let name = format!("{}-{}", &sha[..12], sanitize_filename(base));
    let dest = dir.join(name);
    std::fs::copy(src, &dest)?;

    let title = validate_text(
        if input.title.trim().is_empty() {
            base
        } else {
            input.title.as_str()
        },
        "证据标题",
        200,
        false,
    )?;
    let row = Evidence {
        id: new_id("ev"),
        project_id: project_id.to_string(),
        subject_kind: input.subject_kind.clone(),
        subject_id: input.subject_id.clone(),
        kind,
        title,
        path: dest.to_string_lossy().to_string(),
        sha256: sha,
        size_bytes: meta.len() as i64,
        mime: mime_for(&ext).to_string(),
        meta_json: input
            .meta
            .as_ref()
            .map(|v| v.to_string())
            .unwrap_or_else(|| "{}".to_string()),
        created_by: actor.id.clone(),
        source: actor.source.clone(),
        created_at: now_iso(),
    };
    insert_row(conn, &row)?;
    Ok(row)
}

/// Dedicated checked manual screenshot path. The caller owns the outer immediate
/// transaction and commits the pending file guard only after SQLite COMMIT.
/// Generic evidence attachment behavior is deliberately unchanged.
pub(crate) fn insert_checked_task_screenshot(
    conn:&Connection, actor:&Actor, root_id:&str, plan_id:&str, task_id:&str,
    root_dir:&Path, image:&super::assets::PreparedVisualImage,
    pending:&mut super::assets::PendingVisualFiles,
)->AppResult<(Evidence,bool)> {
    use std::io::Write;
    if conn.is_autocommit(){return Err(AppError::Validation("任务截图必须在事务中保存".into()));}
    actor.require(Capability::EvidenceWrite)?;
    assert_project_scope(conn,actor,plan_id)?;
    assert_subject(conn,actor,plan_id,"task",task_id)?;
    let (name,bytes,ext,mime,sha)=image.evidence_parts();
    let title=validate_text(name,"截图标题",200,false)?;
    let mut stmt=conn.prepare("SELECT id,project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,mime,meta_json,created_by,source,created_at,workspace_project_id
      FROM collab_evidence WHERE project_id=?1 AND subject_kind='task' AND subject_id=?2 AND sha256=?3 LIMIT 2")?;
    let existing=stmt.query_map(rusqlite::params![plan_id,task_id,sha],|r|Ok((map_row(r)?,r.get::<_,String>(14)?)))?.collect::<Result<Vec<_>,_>>()?;
    if existing.len()>1{return Err(AppError::Conflict("相同图片存在多份历史附件，需先核对".into()));}
    if let Some((row,stored_root))=existing.into_iter().next(){
        if row.kind!="screenshot"||row.mime!=mime||row.size_bytes!=bytes.len() as i64||(!stored_root.is_empty()&&stored_root!=root_id){
            return Err(AppError::Conflict("相同图片已作为其他类型或范围的附件保存，不能冒充修复截图".into()));
        }
        return Ok((row,true)); // caller must verify its actual rooted bytes before reporting success
    }
    if count_for_subject(conn,"task",task_id)? >= MAX_EVIDENCE_PER_SUBJECT{
        return Err(AppError::Validation(format!("单个主体最多 {MAX_EVIDENCE_PER_SUBJECT} 份证据")));
    }
    std::fs::create_dir_all(root_dir)?;
    let root=root_dir.canonicalize()?;
    let mut dir=root.clone();
    for component in [sanitize_filename(plan_id),"task".into(),sanitize_filename(task_id)]{
        let next=dir.join(component);
        match std::fs::create_dir(&next){Ok(())=>{},Err(e) if e.kind()==std::io::ErrorKind::AlreadyExists=>{},Err(e)=>return Err(e.into())}
        let canonical=next.canonicalize()?;
        if canonical.parent()!=Some(dir.as_path())||!canonical.is_dir(){return Err(AppError::Forbidden("证据目录身份不一致".into()));}
        dir=canonical;
    }
    let id=new_id("ev");
    let path=dir.join(format!("{id}.{ext}"));
    let mut file=std::fs::OpenOptions::new().write(true).create_new(true).open(&path)?;
    pending.track_created(path.clone());
    file.write_all(bytes)?;file.sync_all()?;drop(file);
    let row=Evidence{id,project_id:plan_id.into(),subject_kind:"task".into(),subject_id:task_id.into(),kind:"screenshot".into(),title,
        path:path.to_string_lossy().into_owned(),sha256:sha.into(),size_bytes:bytes.len() as i64,mime:mime.into(),meta_json:"{}".into(),
        created_by:actor.id.clone(),source:actor.source.clone(),created_at:now_iso()};
    insert_row(conn,&row)?;
    conn.execute("UPDATE collab_evidence SET workspace_project_id=?1 WHERE id=?2",rusqlite::params![root_id,row.id])?;
    Ok((row,false))
}

pub fn attach_text(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    input: &EvidenceInput,
) -> AppResult<Evidence> {
    actor.require(Capability::EvidenceWrite)?;
    assert_project_scope(conn, actor, project_id)?;
    assert_subject(
        conn,
        actor,
        project_id,
        &input.subject_kind,
        &input.subject_id,
    )?;
    let kind = validate_enum(&input.kind, "证据类型", EVIDENCE_KINDS)?;
    let text = input
        .text
        .as_deref()
        .ok_or_else(|| AppError::Validation("缺少证据文本".to_string()))?;
    if text.len() > MAX_TEXT_EVIDENCE_BYTES {
        return Err(AppError::Validation("文本证据超过 1 MiB 上限".to_string()));
    }
    if text.trim().is_empty() {
        return Err(AppError::Validation("证据文本不能为空".to_string()));
    }
    if count_for_subject(conn, &input.subject_kind, &input.subject_id)? >= MAX_EVIDENCE_PER_SUBJECT
    {
        return Err(AppError::Validation(format!(
            "单个主体最多 {MAX_EVIDENCE_PER_SUBJECT} 份证据"
        )));
    }

    let sha = sha256_bytes(text.as_bytes());
    if let Some(existing) = find_existing(
        conn,
        project_id,
        &sha,
        &input.subject_kind,
        &input.subject_id,
    )? {
        return Ok(existing);
    }

    let dir = dest_dir(project_id, &input.subject_kind, &input.subject_id);
    std::fs::create_dir_all(&dir)?;
    let ext = if kind == "log" { "log" } else { "txt" };
    let name = format!("{}-evidence.{ext}", &sha[..12]);
    let dest = dir.join(&name);
    std::fs::write(&dest, text)?;

    let row = Evidence {
        id: new_id("ev"),
        project_id: project_id.to_string(),
        subject_kind: input.subject_kind.clone(),
        subject_id: input.subject_id.clone(),
        kind,
        title: validate_text(
            if input.title.trim().is_empty() {
                "文本证据"
            } else {
                input.title.as_str()
            },
            "证据标题",
            200,
            false,
        )?,
        path: dest.to_string_lossy().to_string(),
        sha256: sha,
        size_bytes: text.len() as i64,
        mime: "text/plain".to_string(),
        meta_json: input
            .meta
            .as_ref()
            .map(|v| v.to_string())
            .unwrap_or_else(|| "{}".to_string()),
        created_by: actor.id.clone(),
        source: actor.source.clone(),
        created_at: now_iso(),
    };
    insert_row(conn, &row)?;
    Ok(row)
}

// Bug 沿用 Issue 身份。早期证据使用两种 subject_kind，必须同时核对真实计划和项目根。
pub(super) const ISSUE_EVIDENCE_SCOPE: &str = "FROM collab_evidence e
    JOIN collab_issues i ON i.id=e.subject_id AND i.project_id=e.project_id
    JOIN planning_projects p ON p.id=i.project_id
    WHERE i.id=?1 AND i.project_id=?2
      AND (i.workspace_project_id='' OR i.workspace_project_id=p.workspace_project_id)
      AND (e.workspace_project_id='' OR e.workspace_project_id=p.workspace_project_id)
      AND (e.subject_kind='issue' OR (i.kind='bug' AND e.subject_kind='bug'))";

pub(super) fn list_issue_evidence(conn: &Connection, actor: &Actor, issue: &super::model::Issue) -> AppResult<Vec<Evidence>> {
    actor.require(Capability::VisualRead)?;
    let sql = format!("SELECT e.id,e.project_id,e.subject_kind,e.subject_id,e.kind,e.title,e.path,e.sha256,e.size_bytes,
        e.mime,e.meta_json,e.created_by,e.source,e.created_at {ISSUE_EVIDENCE_SCOPE} ORDER BY e.created_at DESC,e.id");
    let mut stmt = conn.prepare(&sql)?;
    let result = stmt.query_map(rusqlite::params![issue.id, issue.project_id], map_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(result)
}

// Task evidence may be shared by the same task ID across multiple roots or
// plans. This legacy plan-scoped entry must never return a combined list.
pub(super) fn list_task_evidence_for_plan(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    task_id: &str,
) -> AppResult<Vec<Evidence>> {
    actor.require(Capability::VisualRead)?;
    conceal_object_existence(actor, (|| {
        assert_project_scope(conn, actor, project_id)?;
        let scope=super::actor::resolve_planning_scope(conn,project_id)?;
        super::actor::assert_workspace_scope(conn,actor,&scope.workspace_project_id)?;
        crate::development_lifecycle::links::guard::plan(conn,&scope.workspace_project_id,project_id,false)?;
        crate::development_lifecycle::links::guard::target(conn,&scope.workspace_project_id,"task",task_id,None,false)?;
        let mut stmt=conn.prepare(
            "SELECT id,project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,mime,meta_json,created_by,source,created_at
             FROM collab_evidence WHERE project_id=?1 AND subject_kind='task' AND subject_id=?2
               AND (workspace_project_id='' OR workspace_project_id=?3)
             ORDER BY created_at DESC,id"
        )?;
        let rows=stmt.query_map(rusqlite::params![project_id,task_id,scope.workspace_project_id],map_row)?
            .collect::<Result<Vec<_>,_>>()?;
        Ok(rows)
    })())
}

pub fn list_evidence(
    conn: &Connection,
    actor: &Actor,
    subject_kind: &str,
    subject_id: &str,
) -> AppResult<Vec<Evidence>> {
    actor.require(Capability::VisualRead)?;
    if subject_kind == "task" {
        return Err(AppError::Validation("任务证据查询必须提供所属项目计划".into()));
    }
    if subject_kind == "visual" {
        super::visual::load_accessible_document(conn, actor, subject_id, false)?;
    } else {
        let project = subject_owner_project(conn, subject_kind, subject_id)?
            .ok_or_else(|| AppError::NotFound("证据主体不存在".to_string()))?;
        if subject_kind != "task" {
            assert_project_scope(conn, actor, &project)?;
        }
    }
    let mut stmt = conn.prepare(
        "SELECT id, project_id, subject_kind, subject_id, kind, title, path, sha256, size_bytes,
                mime, meta_json, created_by, source, created_at
         FROM collab_evidence WHERE subject_kind=?1 AND subject_id=?2
         ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map(rusqlite::params![subject_kind, subject_id], map_row)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn list_for_project(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    page: Option<i64>,
    page_size: Option<i64>,
) -> AppResult<Page<Evidence>> {
    actor.require(Capability::VisualRead)?;
    assert_project_scope(conn, actor, project_id)?;
    let (page, size, offset) = super::util::page_bounds(page, page_size, PAGE_MAX);
    let total: i64 = conn.query_row(
        "SELECT COUNT(*) FROM collab_evidence WHERE project_id=?1",
        rusqlite::params![project_id],
        |r| r.get(0),
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, subject_kind, subject_id, kind, title, path, sha256, size_bytes,
                mime, meta_json, created_by, source, created_at
         FROM collab_evidence WHERE project_id=?1
         ORDER BY created_at DESC LIMIT ?2 OFFSET ?3",
    )?;
    let items = stmt
        .query_map(rusqlite::params![project_id, size, offset], map_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Page::new(items, total, page, size))
}

/// 校验证据文件仍存在且位于证据根目录内（读取前调用，防路径被替换）。
pub fn assert_evidence_readable(evidence: &Evidence) -> AppResult<()> {
    let root = collab_evidence_root();
    assert_file_in_root(Path::new(&evidence.path), &root, "证据文件").map(|_| ())
}

/// 供 MCP/前端展示证据时使用的安全路径（只返回文件名，不暴露绝对目录）。
pub fn display_path(evidence: &Evidence) -> String {
    Path::new(&evidence.path)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "evidence".to_string())
}

#[cfg(test)]
mod task_attachment_scope_tests {
    use super::*;
    use crate::{collab::actor::ActorKind, db::Db};

    fn seed() -> Db {
        let db=Db::open_in_memory().unwrap();
        db.with_transaction(|c|{
            c.execute_batch("
                INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES
                  ('root-a','A','development','active','t','t'),('root-b','B','development','active','t','t');
                INSERT INTO planning_projects(id,name,workspace_project_id,is_active,archived,created_at,updated_at) VALUES
                  ('plan-a','A','root-a',1,0,'t','t'),('plan-b','B','root-b',1,0,'t','t'),
                  ('plan-archived','Archived','root-a',0,1,'t','t');
                INSERT INTO planning_projects(id,name,created_at,updated_at) VALUES('unmapped','Unmapped','t','t');
                UPDATE workspace_projects SET active_plan_id='plan-a' WHERE id='root-a';
                UPDATE workspace_projects SET active_plan_id='plan-b' WHERE id='root-b';
                INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES
                  ('task-a','A','pending','t','t'),('task-plan','Plan source','pending','t','t'),
                  ('task-b','B','pending','t','t'),('task-weak','Weak','pending','t','t');
                INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES
                  ('root-a','task-a','t'),('root-b','task-b','t');
                INSERT INTO task_plan_links(id,task_id,project_id,created_at) VALUES('link-plan','task-plan','root-a','t');
                INSERT INTO dws_task_links(id,project_id,task_id,created_at,updated_at) VALUES('weak','root-a','task-weak','t','t');
                INSERT INTO mcp_agents(id,agent_id,display_name,token_hash,scope,created_at,updated_at)
                  VALUES('agent-a','a','A','hash','project_rw','t','t'),('agent-b','b','B','hash','project_rw','t','t');
                INSERT INTO mcp_agent_grants(id,agent_row_id,project_id,created_at) VALUES
                  ('grant-a','agent-a','root-a','t'),('grant-b','agent-b','root-b','t');
            ")?;
            Ok(())
        }).unwrap();
        db
    }

    fn agent(id:&str,write:bool)->Actor {
        Actor{id:format!("mcp:{id}"),name:id.into(),kind:ActorKind::Agent,source:"mcp".into(),
            agent_row_id:Some(id.into()),can_read:true,can_write:write,can_review:false}
    }
    fn assert_owned(db:&Db,actor:&Actor,plan:&str,task:&str)->AppResult<()>{
        db.with_read(|c|assert_subject(c,actor,plan,"task",task))
    }
    #[test]
    fn task_attachment_scope_requires_real_root_sources_and_writable_plan(){
        let db=seed();let ui=Actor::ui();
        assert!(assert_owned(&db,&ui,"plan-a","task-a").is_ok());
        assert!(assert_owned(&db,&ui,"plan-a","task-plan").is_ok());
        for (plan,task) in [("plan-a","task-b"),("plan-a","task-weak"),("plan-a","missing"),
            ("plan-archived","task-a"),("unmapped","task-a")]{
            assert!(assert_owned(&db,&ui,plan,task).is_err());
        }
        db.with_transaction(|c|{c.execute("UPDATE workspace_projects SET status='archived' WHERE id='root-a'",[])?;Ok(())}).unwrap();
        assert!(assert_owned(&db,&ui,"plan-a","task-a").is_err());
        assert!(assert_owned(&db,&ui,"plan-b","task-b").is_ok());
    }
    #[test]
    fn authorized_agent_task_membership_and_outer_write_gate_precede_file_or_text_access(){
        let db=seed();let a=agent("agent-a",true);let b=agent("agent-b",true);
        assert!(assert_owned(&db,&a,"plan-a","task-a").is_ok());
        assert!(assert_owned(&db,&b,"plan-a","task-a").is_err());
        // Existing task in a different root and an absent ID are concealed alike.
        let denied=assert_owned(&db,&a,"plan-a","task-b").unwrap_err().to_string();
        let missing=assert_owned(&db,&a,"plan-a","missing").unwrap_err().to_string();
        assert_eq!(denied,missing);
        let input=EvidenceInput{subject_kind:"task".into(),subject_id:"task-b".into(),kind:"screenshot".into(),
            path:Some("fixture-not-read.png".into()),text:Some("fixture text".into()),..Default::default()};
        db.with_transaction(|c|{
            assert!(matches!(attach_path(c,&a,"plan-a",&input),Err(AppError::Forbidden(_))));
            assert!(matches!(attach_text(c,&a,"plan-a",&input),Err(AppError::Forbidden(_))));
            let mut owned=input.clone();owned.subject_id="task-a".into();
            assert!(matches!(attach_path(c,&agent("agent-a",false),"plan-a",&owned),Err(AppError::Forbidden(_))));
            assert!(matches!(attach_text(c,&agent("agent-a",false),"plan-a",&owned),Err(AppError::Forbidden(_))));
            let count:i64=c.query_row("SELECT COUNT(*) FROM collab_evidence",[],|r|r.get(0))?;
            assert_eq!(count,0);
            Ok(())
        }).unwrap();
    }
    fn list(db:&Db,actor:&Actor,plan:&str,task:&str)->AppResult<Vec<Evidence>>{
        db.with_read(|c|{
            let result=super::super::service::Core::new(c).list_evidence(actor,plan,Some("task"),Some(task),Some(1),Some(20))?;
            Ok(result.items)
        })
    }

    #[test]
    fn task_evidence_list_uses_exact_plan_and_compatible_root_for_shared_task_id(){
        let db=seed();
        db.with_transaction(|c|{
            c.execute_batch("
              INSERT INTO planning_projects(id,name,workspace_project_id,is_active,archived,created_at,updated_at)
                VALUES('plan-a-other','Other A plan','root-a',0,0,'t','t');
              INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES('root-b','task-a','t');
              INSERT INTO collab_evidence(id,project_id,workspace_project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,mime,created_at)
                VALUES('owned','plan-a','root-a','task','task-a','screenshot','Owned','fixture','sha-a',1,'image/png','t'),
                      ('legacy','plan-a','','task','task-a','screenshot','Legacy','fixture','sha-l',1,'image/png','t'),
                      ('wrong-root','plan-a','root-b','task','task-a','screenshot','Mismatch','fixture','sha-x',1,'image/png','t'),
                      ('other-plan','plan-a-other','root-a','task','task-a','screenshot','Other A','fixture','sha-o',1,'image/png','t'),
                      ('other-project','plan-b','root-b','task','task-a','screenshot','Other B','fixture','sha-b',1,'image/png','t'),
                      ('weak','plan-a','root-a','task','task-weak','screenshot','Weak','fixture','sha-w',1,'image/png','t');
            ")?;
            Ok(())
        }).unwrap();
        let ui=Actor::ui();
        let ids=|rows:Vec<Evidence>|rows.into_iter().map(|e|e.id).collect::<Vec<_>>();
        assert_eq!(ids(list(&db,&ui,"plan-a","task-a").unwrap()),vec!["legacy","owned"]);
        assert_eq!(ids(list(&db,&ui,"plan-a-other","task-a").unwrap()),vec!["other-plan"]);
        assert_eq!(ids(list(&db,&ui,"plan-b","task-a").unwrap()),vec!["other-project"]);
        let a=agent("agent-a",true);let b=agent("agent-b",true);
        assert_eq!(ids(list(&db,&a,"plan-a","task-a").unwrap()),vec!["legacy","owned"]);
        assert!(list(&db,&a,"plan-b","task-a").is_err());
        assert!(list(&db,&b,"plan-a","task-a").is_err());
        assert!(list(&db,&ui,"plan-a","task-weak").is_err());
        assert!(list(&db,&ui,"unmapped","task-a").is_err());
        assert!(db.with_read(|c|list_evidence(c,&ui,"task","task-a")).is_err());
        // Read-only archive history remains accessible in its exact plan.
        db.with_transaction(|c|{
            c.execute("UPDATE planning_projects SET archived=1 WHERE id='plan-a'",[])?;
            c.execute("UPDATE workspace_projects SET status='archived' WHERE id='root-a'",[])?;
            Ok(())
        }).unwrap();
        assert_eq!(ids(list(&db,&ui,"plan-a","task-a").unwrap()),vec!["legacy","owned"]);
        assert_eq!(ids(list(&db,&agent("agent-a",false),"plan-a","task-a").unwrap()),vec!["legacy","owned"]);
    }

    #[test]
    fn task_evidence_list_never_treats_orphaned_task_attachment_as_owned(){
        let db=seed();let ui=Actor::ui();
        db.with_transaction(|c|{
            c.execute("INSERT INTO collab_evidence(id,project_id,workspace_project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,mime,created_at)
              VALUES('orphan','plan-a','root-a','task','task-a','screenshot','Historical','fixture','sha',1,'image/png','t')",[])?;
            Ok(())
        }).unwrap();
        assert_eq!(list(&db,&ui,"plan-a","task-a").unwrap().len(),1);
        db.with_transaction(|c|{c.execute("DELETE FROM workspace_task_links WHERE project_id='root-a' AND task_id='task-a'",[])?;Ok(())}).unwrap();
        assert!(list(&db,&ui,"plan-a","task-a").is_err());
        assert!(list(&db,&ui,"plan-a","missing-task").is_err());
        // The historical record remains stored; scope fix does not delete it.
        assert_eq!(db.with_read(|c|Ok(c.query_row("SELECT COUNT(*) FROM collab_evidence WHERE id='orphan'",[],|r|r.get::<_,i64>(0))?)).unwrap(),1);
    }
}
