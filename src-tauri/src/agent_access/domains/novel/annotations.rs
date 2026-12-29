//! Scoped read-only CLI annotations. Reuse existing project read authority and
//! the exact persisted annotation evidence verifier; no Agent dispatch or writes.
use super::*;
use super::super::policy::resource_access_error;
use crate::{
    agent_access::{Identity,Source},
    commands::novel_annotation_revision::{annotation_note_has_content,annotation_revision_evidence_in_conn,AnnotationRevisionEvidence},
    commands::novel_revisions::content_hash,
};
use rusqlite::params;
use serde_json::Value;

#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct AgentChapterAnnotation{
    pub project_id:String,
    pub chapter_id:String,
    pub annotation_id:String,
    pub annotation_revision:i64,
    pub current_chapter_revision:i64,
    pub current_chapter_sha256:String,
    pub paragraph_index:Option<usize>,
    pub quote:Option<String>,
    pub note:Option<String>,
    pub anchor_hash:Option<String>,
    /// Hash recorded at annotation creation, not silently rebased to current.
    pub chapter_hash:Option<String>,
    /// Explicit user intent or a display-only inference for an old record.
    pub record_kind: &'static str,
    pub kind_source: &'static str,
    pub quality:&'static str,
    pub reason:&'static str,
    /// A real current package from the same production verifier as Workbench,
    /// only when scope, version, phrase and literal position all verify.
    pub evidence:Option<AnnotationRevisionEvidence>,
}

fn hash_field(fields:&Value,key:&str)->Result<Option<String>,()>{
    match fields.get(key){
        None|Some(Value::Null)=>Ok(None),
        Some(Value::String(s)) if s.len()==64&&s.bytes().all(|b|b.is_ascii_digit()||matches!(b,b'a'..=b'f'))=>Ok(Some(s.clone())),
        _=>Err(())
    }
}
fn read_fields(row:&mut AgentChapterAnnotation,raw:Option<String>)->bool{
    let Some(raw)=raw else{return false;};
    let Ok(fields)=serde_json::from_str::<Value>(&raw) else{return false;};
    if row.annotation_revision<=0||fields["projectId"].as_str()!=Some(row.project_id.as_str())||fields["chapterId"].as_str()!=Some(row.chapter_id.as_str()){
        return false;
    }
    let Some(paragraph)=fields["paragraphIndex"].as_u64().filter(|n|*n<=1_000_000).and_then(|n|usize::try_from(n).ok()) else{return false;};
    let Some(quote)=fields["excerpt"].as_str().filter(|s|!s.is_empty()&&s.encode_utf16().count()<=120) else{return false;};
    let Some(note)=fields["note"].as_str().filter(|s|s.encode_utf16().count()<=500) else{return false;};
    let (Ok(anchor),Ok(chapter))=(hash_field(&fields,"anchorHash"),hash_field(&fields,"chapterHash")) else{return false;};
    match fields.as_object().ok_or(()).and_then(crate::mobile_sync::sync::parse_annotation_kind){
        Ok(Some(kind))=>{row.record_kind=kind;row.kind_source="explicit";},
        Ok(None)=>{
            row.record_kind=if annotation_note_has_content(note){"annotation"}else{"excerpt"};
            row.kind_source="legacy_inferred";
        },
        // A future/invalid intent is not evidence, but the independently
        // validated exact owner, chapter, quote and note remain readable.
        Err(())=>{row.record_kind="unknown";row.kind_source="invalid";},
    }
    row.paragraph_index=Some(paragraph);row.quote=Some(quote.into());row.note=Some(note.into());row.anchor_hash=anchor;row.chapter_hash=chapter;
    true
}

/// CLI-only, exact project and active catalog chapter; no list-all-projects
/// mode. Archived project annotations may be read but cannot become an
/// actionable current evidence package.
pub fn list_chapter_annotations(
    db:&Db,principal:&Principal,project_ref:&str,chapter_id:&str,limit:Option<i64>,offset:Option<i64>
)->AppResult<(Vec<AgentChapterAnnotation>,Page)>{
    if principal.source!=Source::Cli||principal.import.is_some()||
        !matches!(principal.identity,Identity::LocalHuman|Identity::RegisteredAgent){
        return Err(resource_access_error());
    }
    if chapter_id.is_empty()||chapter_id.trim()!=chapter_id{return Err(resource_access_error());}
    let (limit,offset)=page_window(limit,offset);
    let limit=limit.min(50); // bounded opaque evidence pages even when callers request more
    read_snapshot(db,|conn|{
        let project=resolve_authorized_project(conn,principal,project_ref,DomainKind::Novel,false)?;
        let active_chapter:bool=conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_active_chapters WHERE project_id=?1 AND id=?2)",params![project,chapter_id],|r|r.get(0))?;
        if !active_chapter{return Err(resource_access_error());}
        let chapter=read_chapter_in_project(conn,&project,chapter_id).map_err(hide_missing_resource)?;
        let snapshot=read_revision_snapshot(conn,"novel.chapter",chapter_id,&chapter.summary.updated_at)?;
        let current_hash=content_hash(&chapter.content);
        let writable:bool=conn.query_row("SELECT status='active' FROM workspace_projects WHERE id=?1",[&project],|r|r.get(0))?;
        let total:i64=conn.query_row(
            "SELECT COUNT(*) FROM novel_annotations WHERE project_id=?1 AND chapter_id=?2 AND deleted=0",
            params![project,chapter_id],|r|r.get(0))?;
        // Same stable order as desktop annotations. Never return a corrupt
        // foreign fields_json or an unbounded raw JSON payload.
        let mut stmt=conn.prepare("SELECT id,revision,CASE WHEN length(CAST(fields_json AS BLOB))<=8192 THEN fields_json ELSE NULL END
             FROM novel_annotations WHERE project_id=?1 AND chapter_id=?2 AND deleted=0 ORDER BY revision,id LIMIT ?3 OFFSET ?4")?;
        let raw=stmt.query_map(params![project,chapter_id,limit,offset],
            |r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,Option<String>>(2)?)))?.collect::<Result<Vec<_>,_>>()?;
        let mut rows=Vec::with_capacity(raw.len());
        for (annotation_id,annotation_revision,fields) in raw{
            let mut row=AgentChapterAnnotation{
                project_id:project.clone(),chapter_id:chapter_id.into(),annotation_id,annotation_revision,
                current_chapter_revision:snapshot.revision,current_chapter_sha256:current_hash.clone(),
                paragraph_index:None,quote:None,note:None,anchor_hash:None,chapter_hash:None,
                record_kind:"unknown",kind_source:"unknown",quality:"invalid",reason:"invalid_annotation_record",evidence:None,
            };
            if !read_fields(&mut row,fields){rows.push(row);continue;}
            if row.kind_source=="invalid"{row.quality="invalid";row.reason="invalid_annotation_kind";}
            else if row.kind_source=="legacy_inferred"{row.quality="unverified";row.reason="legacy_kind_unconfirmed";}
            else if row.record_kind=="excerpt"{row.quality="unverified";row.reason="reference_only";}
            else if row.note.as_deref().is_none_or(|s|!annotation_note_has_content(s)){row.quality="unverified";row.reason="missing_annotation_instruction";}
            else if !writable{row.quality="unverified";row.reason="read_only_project";}
            else if row.anchor_hash.is_none()||row.chapter_hash.is_none(){
                row.quality="unverified";row.reason="missing_source_fingerprint";
            }else{
                match annotation_revision_evidence_in_conn(conn,&project,chapter_id,&row.annotation_id,annotation_revision,&current_hash){
                    Ok(evidence)=>{
                        if evidence.chapter_revision!=snapshot.revision||evidence.chapter_sha256!=current_hash{
                            return Err(AppError::Conflict("批注与正文版本快照不一致，请重试".into()));
                        }
                        row.quality="verified_current";row.reason="source_verified";row.evidence=Some(evidence);
                    },
                    Err(AppError::Conflict(_))=>{row.quality="stale";row.reason="source_changed";},
                    Err(AppError::Validation(_)|AppError::NotFound(_))=>{row.quality="unverified";row.reason="source_not_verified";},
                    Err(error)=>return Err(error),
                }
            }
            rows.push(row);
        }
        Ok((rows,Page::new(limit,offset,total.min(i64::from(u32::MAX)) as u32)))
    })
}

#[cfg(test)]
mod tests{
    use super::*;
    use crate::commands::project_workspace as projects;
    use serde_json::json;
    fn make_project(db:&Db,name:&str)->(String,String){
        let project=projects::workspace_project_save_impl(db,None,name.into(),"novel".into(),None,None,None).unwrap().id;
        let chapter=projects::novel_chapter_save_impl(db,None,project.clone(),None,"fixture chapter".into(),None).unwrap().id;
        projects::novel_chapter_save_content_impl(db,&chapter,"甲🌊乙".into()).unwrap();
        (project,chapter)
    }
    fn insert(db:&Db,project:&str,chapter:&str,rev:i64,fields:Value,deleted:bool)->String{
        let id=uuid::Uuid::new_v4().to_string();
        db.with_transaction(|c|{c.execute("INSERT INTO novel_annotations(id,project_id,chapter_id,fields_json,revision,deleted,updated_at)
            VALUES(?1,?2,?3,?4,?5,?6,1)",params![id,project,chapter,fields.to_string(),rev,deleted])?;Ok(())}).unwrap();
        id
    }
    fn fields(project:&str,chapter:&str)->Value{
        json!({"projectId":project,"chapterId":chapter,"paragraphIndex":0,"excerpt":"🌊","note":"合成意见","kind":"annotation",
            "anchorHash":content_hash("🌊"),"chapterHash":content_hash("甲🌊乙"),"timestamp":1})
    }
    fn cli(db:&Db,p:&Principal,project:&str,chapter:&str,limit:Option<i64>,offset:Option<i64>)->AppResult<(Value,Option<Page>)>{
        let mut args=vec!["annotations".into(),"--project-id".into(),project.into(),"--chapter-id".into(),chapter.into()];
        crate::agent_access::domain_cli::execute(db,p,"novel","chapter",&mut args,"annotation-read",limit,offset,&crate::agent_access::store::NoGuard)
    }
    #[test]fn actual_cli_scoped_paginated_verified_and_unverified(){
        let db=Db::open_in_memory().unwrap();let (project,chapter)=make_project(&db,"local fixture");
        let (foreign,foreign_chapter)=make_project(&db,"outside fixture");
        let valid=insert(&db,&project,&chapter,1,fields(&project,&chapter),false);
        let mut stale=fields(&project,&chapter);stale["chapterHash"]=json!(content_hash("old"));
        insert(&db,&project,&chapter,2,stale,false);
        let mut missing=fields(&project,&chapter);missing["anchorHash"]=Value::Null;
        insert(&db,&project,&chapter,3,missing,false);
        insert(&db,&project,&chapter,4,fields(&foreign,&foreign_chapter),false); // corrupt source row, no foreign text
        insert(&db,&project,&chapter,5,fields(&project,&chapter),true);
        insert(&db,&foreign,&foreign_chapter,1,fields(&foreign,&foreign_chapter),false);
        let p=Principal::local(Source::Cli);
        let (first,page)=cli(&db,&p,&project,&chapter,Some(2),Some(0)).unwrap();
        assert_eq!(page.unwrap().total,4);
        assert_eq!(first.as_array().unwrap().len(),2);
        assert_eq!(first[0]["annotationId"],valid);assert_eq!(first[0]["quality"],"verified_current");
        assert_eq!(first[0]["note"],"合成意见");assert_eq!(first[0]["quote"],"🌊");
        assert_eq!(first[0]["evidence"]["byteStart"],3);assert_eq!(first[0]["evidence"]["byteEnd"],7);
        assert_eq!(first[0]["evidence"]["packageId"].as_str().unwrap().len(),64);
        assert_eq!(first[1]["quality"],"stale");assert!(first[1]["evidence"].is_null());
        let (next,_)=cli(&db,&p,&project,&chapter,Some(2),Some(2)).unwrap();
        assert_eq!(next[0]["quality"],"unverified");assert!(next[0]["evidence"].is_null());
        assert_eq!(next[1]["quality"],"invalid");assert!(next[1]["note"].is_null());assert!(next[1]["quote"].is_null());
        assert!(cli(&db,&p,&project,&foreign_chapter,None,None).is_err());
        assert!(cli(&db,&p,&foreign,&chapter,None,None).is_err());
        let content=read_snapshot(&db,|c|read_chapter_in_project(c,&project,&chapter)).unwrap();
        assert_eq!(content.content,"甲🌊乙");
    }
    #[test]fn excerpt_is_readable_but_never_an_ai_modification_package(){
        let db=Db::open_in_memory().unwrap();let (project,chapter)=make_project(&db,"excerpt fixture");
        for (revision,note) in [(1,""),(2," \t\n"),(3,"合成修订意见")] {
            let mut f=fields(&project,&chapter);f["note"]=json!(note);
            f["kind"]=json!(if revision<3{"excerpt"}else{"annotation"});
            insert(&db,&project,&chapter,revision,f,false);
        }
        let (rows,_)=cli(&db,&Principal::local(Source::Cli),&project,&chapter,None,None).unwrap();
        for row in [&rows[0],&rows[1]]{
            assert_eq!(row["recordKind"],"excerpt");assert_eq!(row["quote"],"🌊");
            assert_eq!(row["quality"],"unverified");assert_eq!(row["reason"],"reference_only");assert!(row["evidence"].is_null());
        }
        assert_eq!(rows[2]["recordKind"],"annotation");assert_eq!(rows[2]["quality"],"verified_current");
        assert_eq!(rows[2]["evidence"]["quote"],"🌊");
    }
    #[test]fn legacy_js_whitespace_display_inference_preserves_notes_without_current_evidence(){
        let db=Db::open_in_memory().unwrap();let (project,chapter)=make_project(&db,"whitespace fixture");
        let notes=[""," \t\n","\u{feff}"," \u{feff}\n","\u{85}","合成修订意见"];
        for (index,note) in notes.iter().enumerate(){
            let mut f=fields(&project,&chapter);f["note"]=json!(note);
            f.as_object_mut().unwrap().remove("kind");
            insert(&db,&project,&chapter,index as i64+1,f,false);
        }
        let (rows,_)=cli(&db,&Principal::local(Source::Cli),&project,&chapter,None,None).unwrap();
        for (index,note) in notes.iter().enumerate(){
            let row=&rows[index];
            assert_eq!(row["note"],*note);
            assert_eq!(row["quote"],"🌊");
            assert_eq!(row["recordKind"],if index<4{"excerpt"}else{"annotation"});
            assert_eq!(row["kindSource"],"legacy_inferred");
            assert_eq!(row["quality"],"unverified");
            assert_eq!(row["reason"],"legacy_kind_unconfirmed");
            assert!(row["evidence"].is_null());
        }
    }
    #[test]fn unsettled_restore_keeps_annotation_readable_but_never_issues_current_evidence(){
        use crate::commands::backup::{NOVEL_PREVIEW_EPOCH_KEY,RESTORE_COMMIT_KEY};
        use crate::commands::novel_annotation_revision::{annotation_revision_restore_epoch,current_annotation_revision_restore_epoch};
        let db=Db::open_in_memory().unwrap();let (project,chapter)=make_project(&db,"restore fixture");
        let (foreign,foreign_chapter)=make_project(&db,"foreign fixture");
        let id=insert(&db,&project,&chapter,1,fields(&project,&chapter),false);
        insert(&db,&foreign,&foreign_chapter,1,fields(&foreign,&foreign_chapter),false);
        let p=Principal::local(Source::Cli);
        let hash=content_hash("甲🌊乙");
        let read=||cli(&db,&p,&project,&chapter,None,None).unwrap().0;
        let raw_fields=|| db.with_read(|c|Ok(c.query_row("SELECT fields_json FROM novel_annotations WHERE id=?1",[&id],|r|r.get::<_,String>(0))?)).unwrap();
        let original_fields=raw_fields();
        let initial=read();
        assert_eq!(initial[0]["quality"],"verified_current");
        assert_eq!(db.with_read(current_annotation_revision_restore_epoch).unwrap(),"");
        db.set_setting(NOVEL_PREVIEW_EPOCH_KEY,json!("settled-fixture-epoch")).unwrap();
        let settled=read();
        assert_eq!(settled[0]["quality"],"verified_current");
        assert_ne!(initial[0]["evidence"]["packageId"],settled[0]["evidence"]["packageId"]);
        let raw_epoch=db.with_read(annotation_revision_restore_epoch).unwrap();
        assert_eq!(raw_epoch,"\"settled-fixture-epoch\"");
        assert_eq!(db.with_read(current_annotation_revision_restore_epoch).unwrap(),raw_epoch);
        let expected=content_hash(&json!(["annotation-revision-evidence-v3","annotation",raw_epoch,project,chapter,id,1,
            settled[0]["currentChapterRevision"],hash,3,7,"🌊","合成意见"]).to_string());
        assert_eq!(settled[0]["evidence"]["packageId"],expected);

        db.set_setting(RESTORE_COMMIT_KEY,json!({"fixture":"pending"})).unwrap();
        let blocked=read();
        assert_eq!(blocked[0]["recordKind"],"annotation");
        assert_eq!(blocked[0]["quality"],"unverified");
        assert_eq!(blocked[0]["reason"],"source_not_verified");
        assert_eq!(blocked[0]["note"],"合成意见");assert_eq!(blocked[0]["quote"],"🌊");
        assert!(blocked[0]["evidence"].is_null());
        let evidence=||db.with_read(|c|annotation_revision_evidence_in_conn(c,&project,&chapter,&id,1,&hash));
        assert!(matches!(evidence(),Err(AppError::Validation(reason)) if reason.contains("恢复尚未完成")));
        assert_eq!(db.with_read(annotation_revision_restore_epoch).unwrap(),raw_epoch);
        assert!(cli(&db,&p,&project,&foreign_chapter,None,None).is_err());
        db.with_transaction(|c|{c.execute("DELETE FROM application_settings WHERE key=?1",[RESTORE_COMMIT_KEY])?;Ok(())}).unwrap();
        assert_eq!(read(),settled);
        for malformed in ["not-json","null","1","\"\"","\"  \""]{
            db.with_transaction(|c|{
                c.execute("UPDATE application_settings SET value=?1 WHERE key=?2",params![malformed,NOVEL_PREVIEW_EPOCH_KEY])?;
                Ok(())
            }).unwrap();
            let blocked=read();
            assert_eq!(blocked[0]["quality"],"unverified");
            assert_eq!(blocked[0]["note"],"合成意见");
            assert!(blocked[0]["evidence"].is_null());
            assert!(matches!(evidence(),Err(AppError::Validation(reason)) if reason.contains("代次无法核对")));
            assert_eq!(db.with_read(annotation_revision_restore_epoch).unwrap(),malformed);
        }
        db.set_setting(NOVEL_PREVIEW_EPOCH_KEY,json!("settled-fixture-epoch")).unwrap();
        assert_eq!(read(),settled);
        assert_eq!(raw_fields(),original_fields);
    }
    #[test]fn explicit_kind_not_note_text_controls_current_ai_evidence(){
        let db=Db::open_in_memory().unwrap();let (project,chapter)=make_project(&db,"typed fixture");
        let p=Principal::local(Source::Cli);
        let hash=content_hash("甲🌊乙");
        let cases=[
            (Some("excerpt"),"保留的读书感想","reference_only"),
            (Some("annotation")," \u{feff}\n","missing_annotation_instruction"),
            (None,"旧记录的原始想法","legacy_kind_unconfirmed"),
            (Some("annotation"),"可执行的修改意见","source_verified"),
            (Some("unknown"),"未识别类型","invalid_annotation_kind"),
        ];
        let mut ids=Vec::new();
        for (index,(kind,note,_)) in cases.iter().enumerate(){
            let mut f=fields(&project,&chapter);f["note"]=json!(note);
            if let Some(kind)=kind{f["kind"]=json!(kind);}else{f.as_object_mut().unwrap().remove("kind");}
            ids.push(insert(&db,&project,&chapter,index as i64+1,f,false));
        }
        let (rows,_)=cli(&db,&p,&project,&chapter,None,None).unwrap();
        for (index,(_,note,reason)) in cases.iter().enumerate(){
            let row=&rows[index];assert_eq!(row["reason"],*reason);
            assert_eq!(row["note"],*note);
            assert_eq!(row["quote"],"🌊");
            let evidence=db.with_read(|c|annotation_revision_evidence_in_conn(c,&project,&chapter,&ids[index],index as i64+1,&hash));
            if index==3{
                assert_eq!(row["kindSource"],"explicit");
                assert_eq!(row["quality"],"verified_current");
                assert_eq!(row["evidence"]["note"],*note);
                assert!(evidence.is_ok());
            }else{
                assert!(row["evidence"].is_null());
                assert!(evidence.is_err());
            }
        }
        assert_eq!(rows[0]["recordKind"],"excerpt");
        assert_eq!(rows[0]["kindSource"],"explicit");
        assert_eq!(rows[4]["recordKind"],"unknown");
        assert_eq!(rows[4]["kindSource"],"invalid");
        assert_eq!(rows[4]["quality"],"invalid");
    }
    #[test]fn registered_cli_existing_project_grant_only_and_no_other_interfaces(){
        let db=Db::open_in_memory().unwrap();let (project,chapter)=make_project(&db,"allowed");
        let (foreign,foreign_chapter)=make_project(&db,"not allowed");
        insert(&db,&project,&chapter,1,fields(&project,&chapter),false);
        insert(&db,&foreign,&foreign_chapter,1,fields(&foreign,&foreign_chapter),false);
        let agent=crate::mcp::auth::create_agent(&db,"annotation-cli-fixture","fixture").unwrap();
        crate::mcp::auth::set_agent_scope(&db,&agent.info.id,"project_rw").unwrap();
        let p=Principal::agent(agent.info.id.clone(),agent.info.agent_id.clone(),Source::Cli);
        assert!(cli(&db,&p,&project,&chapter,None,None).is_err());
        crate::mcp::permissions::grant(&db,&agent.info.id,"projects.read","").unwrap();
        crate::mcp::auth::grant_project(&db,&agent.info.id,&project).unwrap();
        let (rows,_)=cli(&db,&p,&project,&chapter,None,None).unwrap();
        assert_eq!(rows[0]["quality"],"verified_current");
        assert!(cli(&db,&p,&foreign,&foreign_chapter,None,None).is_err());
        assert!(cli(&db,&p,&project,&foreign_chapter,None,None).is_err());
        let rest=Principal::agent(agent.info.id.clone(),agent.info.agent_id,Source::Rest);
        assert!(list_chapter_annotations(&db,&rest,&project,&chapter,None,None).is_err());
        let op=crate::agent_access::domains::novel::OPERATIONS.iter().find(|o|o.id=="novel.chapter.annotations.read").unwrap();
        assert_eq!(op.interfaces,&[crate::agent_access::domains::registry::Interface::Cli]);
        db.with_transaction(|c|{c.execute("DELETE FROM mcp_agent_capabilities WHERE agent_row_id=?1 AND capability='projects.read'",[&agent.info.id])?;Ok(())}).unwrap();
        assert!(cli(&db,&p,&project,&chapter,None,None).is_err());
    }
}
