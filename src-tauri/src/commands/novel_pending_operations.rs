//! Device-local author intents. No dispatch route: verify only reads a real business receipt.
use super::{
    novel_annotation_revision::current_annotation_revision_restore_epoch,
    novel_research_source::validate_id, novel_workspace::ensure_novel_project,
};
use crate::{
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
mod annotation;
pub mod project_annotation;
mod research;
#[cfg(test)]
mod tests;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PendingScope {
    pub(super) project_id: String,
    pub(super) target_kind: String,
    pub(super) target_id: String,
    pub(super) parent_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DispatchGuard {
    pub generation: String,
    pub digest: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingEntry {
    action: String,
    request_id: String,
    input: Option<Value>,
    digest: String,
    generation: String,
    current_generation: bool,
    retained: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPage {
    protocol: u8,
    scope: PendingScope,
    generation: String,
    items: Vec<PendingEntry>,
    older_count: i64,
    supports_retain: bool,
    previous: Vec<PreviousIntent>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviousIntent {
    action: String,
    request_id: String,
    created_at: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolution {
    status: &'static str,
    previously_confirmed: bool,
    confirmed_at: Option<String>,
    action: String,
    request_id: String,
    digest: String,
    generation: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetainReceipt {
    status: &'static str,
    retained_at: String,
    action: String,
    request_id: String,
    digest: String,
    generation: String,
}
fn invalid() -> AppError {
    AppError::Validation("待核对操作的身份、输入或作用域无效".into())
}
fn stale() -> AppError {
    AppError::Conflict("本地库或待核对操作已变化，请重新打开此对象核对".into())
}
fn scope_ok(s: &PendingScope) -> AppResult<()> {
    validate_id(&s.project_id)?;
    validate_id(&s.target_id)?;
    match s.target_kind.as_str() {
        "annotation" => validate_id(&s.parent_id),
        "chapter" | "scene" | "worldview" | "timeline_event" if s.parent_id.is_empty() => Ok(()),
        _ => Err(invalid()),
    }
}
fn action_ok(s: &PendingScope, a: &str, id: &str) -> AppResult<()> {
    scope_ok(s)?;
    if !matches!(
        (s.target_kind.as_str(), a),
        ("annotation", "annotation_handoff" | "annotation_apply")
            | ("chapter", "chapter_research")
            | ("scene" | "worldview" | "timeline_event", "object_research")
    ) || !uuid::Uuid::parse_str(id).is_ok_and(|u| !u.is_nil() && u.to_string() == id)
    {
        return Err(invalid());
    }
    Ok(())
}
pub(super) fn available(c: &Connection) -> AppResult<bool> {
    let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 186 {
        return Ok(false);
    }
    let valid:bool=c.query_row("SELECT (SELECT COUNT(*) FROM pragma_table_info('novel_pending_operations') WHERE name IN
        ('project_id','target_kind','target_id','parent_id','action','request_id','generation','digest','input','state','created_at','confirmed_at'))=12
        AND (SELECT COUNT(*) FROM pragma_table_info('novel_pending_origin') WHERE name IN ('singleton','origin'))=2
        AND EXISTS(SELECT 1 FROM pragma_index_list('novel_pending_operations') WHERE name='novel_pending_scope' AND \"unique\"=1 AND partial=1)",
        [],|r|r.get(0))?;
    if !valid {
        return Err(AppError::Unavailable(
            "本机待核对表或唯一索引不完整，请修复后再登记".into(),
        ));
    }
    Ok(true)
}
// v187 is additive. Do not advertise an explicit durable retain decision until
// its real schema exists. A v186 journal is still readable, not permissive.
fn retention_available(c: &Connection) -> AppResult<bool> {
    let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 187 { return Ok(false); }
    let present: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('novel_pending_operations') WHERE name='retained_at' AND type='TEXT')", [], |r|r.get(0))?;
    if !present {
        return Err(AppError::Unavailable("本机待核对保留状态不完整，请修复后再操作".into()));
    }
    Ok(true)
}
fn generation(c: &Connection) -> AppResult<String> {
    if !available(c)? {
        return Err(AppError::Unavailable("当前后端不支持本地待核对".into()));
    }
    let origin: String = c.query_row(
        "SELECT origin FROM novel_pending_origin WHERE singleton=1",
        [],
        |r| r.get(0),
    )?;
    if origin.len() != 32 || !origin.bytes().all(|v| v.is_ascii_hexdigit()) {
        return Err(stale());
    }
    // A copied dev/formal database retains its random row. Bind that row to the actual
    // main database location as well. Never expose that path over IPC or in exports.
    let file: String = c.query_row(
        "SELECT file FROM pragma_database_list WHERE name='main'",
        [],
        |r| r.get(0),
    )?;
    let loc = if file.is_empty() {
        String::new()
    } else {
        std::fs::canonicalize(file)?
            .to_str()
            .ok_or_else(stale)?
            .to_owned()
    };
    Ok(crate::commands::novel_revisions::content_hash(
        &serde_json::to_string(&(
            "novel-local-pending-v1",
            origin,
            loc,
            current_annotation_revision_restore_epoch(c)?,
        ))?,
    ))
}
fn digest(s: &PendingScope, a: &str, id: &str, g: &str, input: &Value) -> AppResult<String> {
    Ok(crate::commands::novel_revisions::content_hash(
        &serde_json::to_string(&("local-intent-v1", s, a, id, g, input))?,
    ))
}
fn list(c: &Connection, s: &PendingScope) -> AppResult<PendingPage> {
    scope_ok(s)?;
    ensure_novel_project(c, &s.project_id, false)?;
    let g = generation(c)?;
    let supports_retain = retention_available(c)?;
    let retained_column = if supports_retain { "retained_at IS NOT NULL" } else { "0" };
    let mut stmt=c.prepare(&format!("SELECT action,request_id,input,digest,{retained_column} FROM novel_pending_operations
       WHERE project_id=?1 AND target_kind=?2 AND target_id=?3 AND parent_id=?4 AND generation=?5 AND state='pending' ORDER BY created_at"))?;
    let rows = stmt.query_map(
        params![s.project_id, s.target_kind, s.target_id, s.parent_id, g],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, bool>(4)?,
            ))
        },
    )?;
    let mut items = Vec::new();
    for row in rows {
        let (action, request_id, raw, stored, retained) = row?;
        let input = serde_json::from_str(&raw)?;
        action_ok(s, &action, &request_id)?;
        if digest(s, &action, &request_id, &g, &input)? != stored {
            return Err(stale());
        }
        items.push(PendingEntry {
            action,
            request_id,
            digest: stored,
            generation: g.clone(),
            current_generation: true,
            retained,
            input: Some(input),
        });
    }
    // Other restore generations are never offered as active/replayable inputs.
    let older_count = c.query_row(
        "SELECT COUNT(*) FROM novel_pending_operations WHERE project_id=?1 AND target_kind=?2
      AND target_id=?3 AND parent_id=?4 AND generation<>?5 AND state='pending'",
        params![s.project_id, s.target_kind, s.target_id, s.parent_id, g],
        |r| r.get(0),
    )?;
    let mut prior=c.prepare("SELECT action,request_id,created_at FROM novel_pending_operations WHERE project_id=?1 AND
      target_kind=?2 AND target_id=?3 AND parent_id=?4 AND generation<>?5 AND state='pending' ORDER BY created_at DESC,request_id LIMIT 16")?;
    let previous = prior
        .query_map(
            params![s.project_id, s.target_kind, s.target_id, s.parent_id, g],
            |r| {
                Ok(PreviousIntent {
                    action: r.get(0)?,
                    request_id: r.get(1)?,
                    created_at: r.get(2)?,
                })
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(PendingPage {
        protocol: 1,
        scope: s.clone(),
        generation: g,
        items,
        older_count,
        supports_retain,
        previous,
    })
}
fn prepare(
    c: &Connection,
    s: &PendingScope,
    g: &str,
    a: &str,
    id: &str,
    v: &Value,
) -> AppResult<PendingEntry> {
    action_ok(s, a, id)?;
    if g != generation(c)? {
        return Err(stale());
    };
    ensure_novel_project(c, &s.project_id, true)?;
    if serde_json::to_vec(v)?.len() > 524288 {
        return Err(invalid());
    }
    let input = if a.starts_with("annotation_") {
        annotation::validate(c, a, s, id, v)?
    } else {
        research::validate(c, a, s, v)?
    };
    let d = digest(s, a, id, g, &input)?;
    let supports_retain = retention_available(c)?;
    let retained_column = if supports_retain { "retained_at IS NOT NULL" } else { "0" };
    let previous: Option<(String, String, bool)> = c
        .query_row(
            &format!("SELECT digest,state,{retained_column} FROM novel_pending_operations WHERE action=?1 AND request_id=?2"),
            params![a, id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let mut retained = false;
    if let Some((old, state, was_retained)) = previous {
        retained = was_retained;
        if old != d || state != "pending" {
            return Err(stale());
        }
    } else {
        let n:i64=c.query_row("SELECT COUNT(*) FROM novel_pending_operations WHERE project_id=?1 AND target_kind=?2 AND target_id=?3 AND parent_id=?4 AND generation=?5 AND state='pending'",params![s.project_id,s.target_kind,s.target_id,s.parent_id,g],|r|r.get(0))?;
        if n >= 16 {
            return Err(AppError::Conflict(
                "此处已有16条待核对原请求，请先处理已有记录".into(),
            ));
        }
        let pkg = match a {
            "annotation_handoff" => input["expectedPackageId"].as_str().ok_or_else(invalid)?,
            "annotation_apply" => input["packageId"].as_str().ok_or_else(invalid)?,
            _ => "",
        };
        let busy:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM novel_pending_operations WHERE project_id=?1 AND target_kind=?2
         AND target_id=?3 AND parent_id=?4 AND generation=?5 AND action=?6 AND state='pending' AND (CASE action WHEN 'annotation_handoff' THEN json_extract(input,'$.expectedPackageId') WHEN 'annotation_apply' THEN json_extract(input,'$.packageId') ELSE '' END)=?7)",
         params![s.project_id,s.target_kind,s.target_id,s.parent_id,g,a,pkg],|r|r.get(0))?;
        if busy {
            return Err(AppError::Conflict(
                "此处已有待核对的原请求，请先处理，不要新建重复操作".into(),
            ));
        }
        // The previous check prevents a new UUID even after the old same-package
        // intent was explicitly retained. A different package is allowed only
        // after every earlier same-action intent has the author's durable decision.
        if a.starts_with("annotation_") {
            let unretained = if supports_retain { " AND retained_at IS NULL" } else { "" };
            let waiting:bool=c.query_row(&format!("SELECT EXISTS(SELECT 1 FROM novel_pending_operations WHERE project_id=?1 AND target_kind=?2 AND target_id=?3 AND parent_id=?4 AND generation=?5 AND action=?6 AND state='pending'{unretained})"),
                params![s.project_id,s.target_kind,s.target_id,s.parent_id,g,a],|r|r.get(0))?;
            if waiting {
                return Err(AppError::Conflict("仍有未明确保留的历史待核对请求，请先核对或保留原请求".into()));
            }
        }
        c.execute("INSERT INTO novel_pending_operations(project_id,target_kind,target_id,parent_id,action,request_id,generation,digest,input,created_at)
          VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![s.project_id,s.target_kind,s.target_id,s.parent_id,a,id,g,d,
          serde_json::to_string(&input)?,crate::agents::now_iso()])?;
    }
    Ok(PendingEntry {
        action: a.into(),
        request_id: id.into(),
        input: Some(input),
        digest: d,
        generation: g.into(),
        current_generation: true,
        retained,
    })
}
fn guarded_input(
    c: &Connection,
    s: &PendingScope,
    g: &str,
    a: &str,
    id: &str,
    d: &str,
) -> AppResult<Value> {
    action_ok(s, a, id)?;
    if g != generation(c)? {
        return Err(stale());
    }
    let raw:Option<String>=c.query_row("SELECT input FROM novel_pending_operations WHERE project_id=?1 AND target_kind=?2 AND target_id=?3
        AND parent_id=?4 AND generation=?5 AND action=?6 AND request_id=?7 AND digest=?8 AND state='pending'",
       params![s.project_id,s.target_kind,s.target_id,s.parent_id,g,a,id,d],|r|r.get(0)).optional()?;
    let v: Value = serde_json::from_str(&raw.ok_or_else(stale)?)?;
    if digest(s, a, id, g, &v)? != d {
        return Err(stale());
    }
    Ok(v)
}
pub(crate) fn reject_missing_guard_for_reserved(
    c: &Connection,
    a: &str,
    id: &str,
) -> AppResult<()> {
    if available(c)? {
        let reserved:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM novel_pending_operations WHERE action=?1 AND request_id=?2)",params![a,id],|r|r.get(0))?;
        if reserved {
            return Err(stale());
        }
    }
    Ok(())
}
pub(crate) fn check_annotation_dispatch(
    c: &Connection,
    project: &str,
    chapter: &str,
    annotation: &str,
    a: &str,
    id: &str,
    guard: &DispatchGuard,
    input: &Value,
) -> AppResult<()> {
    let s = PendingScope {
        project_id: project.into(),
        target_kind: "annotation".into(),
        target_id: annotation.into(),
        parent_id: chapter.into(),
    };
    if guarded_input(c, &s, &guard.generation, a, id, &guard.digest)? != *input {
        return Err(stale());
    }
    // A historical request explicitly retained by the author is read-only;
    // other windows holding its old ticket cannot keep dispatching it.
    // The enclosing business transaction and retain use the same DB writer.
    if retention_available(c)? {
        let retained:bool=c.query_row("SELECT retained_at IS NOT NULL FROM novel_pending_operations WHERE action=?1 AND request_id=?2 AND digest=?3 AND state='pending'",
            params![a,id,guard.digest],|r|r.get(0))?;
        if retained {
            return Err(AppError::Conflict("此历史原请求已明确保留，仅可核对回执".into()));
        }
    }
    Ok(())
}
/// Read-only author evidence may inspect the original retained intent or a
/// consumed confirmation. Recompute the caller's immutable typed input digest
/// for the confirmed tombstone; never recreate private data or permit dispatch.
pub(crate) fn check_annotation_read(
    c:&Connection,project:&str,chapter:&str,annotation:&str,a:&str,id:&str,guard:&DispatchGuard,input:&Value,
)->AppResult<()> {
    let s=PendingScope{project_id:project.into(),target_kind:"annotation".into(),target_id:annotation.into(),parent_id:chapter.into()};
    action_ok(&s,a,id)?;
    ensure_novel_project(c,project,false)?;
    if generation(c)?!=guard.generation || digest(&s,a,id,&guard.generation,input)?!=guard.digest {
        return Err(stale());
    }
    let state:Option<String>=c.query_row("SELECT state FROM novel_pending_operations WHERE project_id=?1 AND target_kind=?2 AND target_id=?3
        AND parent_id=?4 AND generation=?5 AND action=?6 AND request_id=?7 AND digest=?8",params![s.project_id,s.target_kind,s.target_id,s.parent_id,guard.generation,a,id,guard.digest],|r|r.get(0)).optional()?;
    match state.as_deref() {
        Some("pending") => {
            if guarded_input(c,&s,&guard.generation,a,id,&guard.digest)?!=*input { return Err(stale()); }
            Ok(())
        }
        Some("confirmed") => Ok(()),
        _ => Err(stale()),
    }
}
pub(super) fn check_research_dispatch(
    c: &Connection,
    project: &str,
    kind: &str,
    target: &str,
    a: &str,
    id: &str,
    guard: &DispatchGuard,
    input: &Value,
) -> AppResult<()> {
    let s = PendingScope {
        project_id: project.into(),
        target_kind: kind.into(),
        target_id: target.into(),
        parent_id: String::new(),
    };
    if guarded_input(c, &s, &guard.generation, a, id, &guard.digest)? != *input {
        return Err(stale());
    }
    Ok(())
}
fn retain(c: &Connection, s: &PendingScope, g: &str, a: &str, id: &str, d: &str) -> AppResult<RetainReceipt> {
    if !retention_available(c)? || !matches!(a, "annotation_handoff" | "annotation_apply") {
        return Err(AppError::Unavailable("当前后端或操作类型不支持显式保留旧请求".into()));
    }
    ensure_novel_project(c, &s.project_id, true)?;
    // Verifies the original immutable payload, scope, digest, active state and
    // recovery generation. This decision cannot confirm, dismiss or dispatch.
    guarded_input(c, s, g, a, id, d)?;
    let changed = c.execute("UPDATE novel_pending_operations SET retained_at=COALESCE(retained_at,?4) WHERE action=?1 AND request_id=?2 AND digest=?3 AND state='pending'",
        params![a,id,d,crate::agents::now_iso()])?;
    if changed != 1 { return Err(stale()); }
    let at:String=c.query_row("SELECT retained_at FROM novel_pending_operations WHERE action=?1 AND request_id=?2 AND digest=?3 AND state='pending'",params![a,id,d],|r|r.get(0))?;
    Ok(RetainReceipt { status:"retained",retained_at:at,action:a.into(),request_id:id.into(),digest:d.into(),generation:g.into() })
}
fn resolve(
    c: &Connection,
    s: &PendingScope,
    g: &str,
    a: &str,
    id: &str,
    d: &str,
    intent: &str,
) -> AppResult<Resolution> {
    ensure_novel_project(c, &s.project_id, false)?;
    action_ok(s,a,id)?;
    if generation(c)?!=g{return Err(stale())}
    let result = |status| Resolution {
        status, previously_confirmed:false, confirmed_at:None,
        action: a.into(),
        request_id: id.into(),
        digest: d.into(),
        generation: g.into(),
    };
    if intent=="verify" {
        // If our first reconciliation committed but its IPC reply was lost, return that
        // exact observation, not a fresh claim about a different generation/business row.
        let prior:Option<String>=c.query_row("SELECT confirmed_at FROM novel_pending_operations WHERE project_id=?1 AND target_kind=?2
            AND target_id=?3 AND parent_id=?4 AND generation=?5 AND action=?6 AND request_id=?7 AND digest=?8 AND state='confirmed'",
            params![s.project_id,s.target_kind,s.target_id,s.parent_id,g,a,id,d],|r|r.get(0)).optional()?;
        if let Some(at)=prior{return Ok(Resolution{previously_confirmed:true,confirmed_at:Some(at),..result("confirmed")})}
    }
    let input=guarded_input(c,s,g,a,id,d)?;
    if intent == "dismiss" {
        ensure_novel_project(c, &s.project_id, true)?;
        c.execute("UPDATE novel_pending_operations SET state='dismissed',input='null' WHERE action=?1 AND request_id=?2 AND digest=?3 AND state='pending'",params![a,id,d])?;
        return Ok(result("dismissed"));
    }
    if intent != "verify" {
        return Err(invalid());
    }
    let observed = if a.starts_with("annotation_") {
        annotation::observed(c, a, s, id, &input)?
    } else {
        research::observed(c, a, s, id, &input)?
    };
    if !observed {
        return Ok(result("not_observed"));
    }
    let writable: bool = c.query_row(
        "SELECT status='active' FROM workspace_projects WHERE id=?1",
        [&s.project_id],
        |r| r.get(0),
    )?;
    if !writable {
        return Ok(result("confirmed"));
    } // An archived book remains strictly read-only.
    let at=crate::agents::now_iso();
    c.execute("UPDATE novel_pending_operations SET state='confirmed',input='null',confirmed_at=?4 WHERE action=?1 AND request_id=?2 AND digest=?3 AND state='pending'",params![a,id,d,at])?;
    Ok(Resolution{confirmed_at:Some(at),..result("confirmed")})
}
#[tauri::command]
pub fn novel_pending_list<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: tauri::State<'_, Arc<Db>>,
    scope: PendingScope,
) -> AppResult<PendingPage> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "本地待核对记录")?;
    db.with_read(|c| {
        let tx = c.unchecked_transaction()?;
        list(&tx, &scope)
    })
}
#[tauri::command]
pub fn novel_pending_prepare<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: tauri::State<'_, Arc<Db>>,
    scope: PendingScope,
    generation: String,
    action: String,
    request_id: String,
    input: Value,
) -> AppResult<PendingEntry> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "保存本地待核对原请求")?;
    db.with_transaction(|c| prepare(c, &scope, &generation, &action, &request_id, &input))
}
#[tauri::command]
pub fn novel_pending_retain<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: tauri::State<'_, Arc<Db>>,
    scope: PendingScope,
    generation: String,
    action: String,
    request_id: String,
    digest: String,
) -> AppResult<RetainReceipt> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "保留本地旧待核对请求")?;
    db.with_transaction(|c| retain(c,&scope,&generation,&action,&request_id,&digest))
}
#[tauri::command]
pub fn novel_pending_resolve<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    db: tauri::State<'_, Arc<Db>>,
    scope: PendingScope,
    generation: String,
    action: String,
    request_id: String,
    digest: String,
    intent: String,
) -> AppResult<Resolution> {
    crate::development_lifecycle::links::require_receipt_webview(&webview, "核对本地原请求")?;
    db.with_transaction(|c| {
        resolve(
            c,
            &scope,
            &generation,
            &action,
            &request_id,
            &digest,
            &intent,
        )
    })
}
