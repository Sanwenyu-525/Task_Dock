//! Read and explicitly edit project writing rules through the existing CLI
//! project authorization. Storage and Markdown belong to the desktop model.
use super::*;
use super::super::policy::resource_access_error;
use crate::{agent_access::{Identity, Source}, commands::novel_creative_rules::{read_in_conn, save_in_conn, CreativeRuleDraft, CreativeRulesSaveInput, CreativeRuleSource, NovelCreativeRules}};
use serde::Deserialize;
use serde_json::{json, Value};

pub fn get_creative_rules(db: &Db, principal: &Principal, project_ref: &str) -> AppResult<NovelCreativeRules> {
    if principal.source != Source::Cli || principal.import.is_some()
        || !matches!(principal.identity, Identity::LocalHuman | Identity::RegisteredAgent) {
        return Err(resource_access_error());
    }
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, principal, project_ref, DomainKind::Novel, false)?;
        read_in_conn(conn, &project).map_err(hide_missing_resource)
    })
}

/// CLI project is the explicit --project-id. Never accept a second project or
/// actor/source from JSON. All untouched rules must be included for full save.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct SaveCreativeRulesInput {
    pub expected_revision: i64,
    pub expected_version_token: String,
    pub rules: Vec<CreativeRuleDraft>,
}

pub fn save_creative_rules(
    db: &Db, principal: &Principal, project_ref: &str, input: SaveCreativeRulesInput,
    request_id: &str, guard: &dyn WriteGuard,
) -> AppResult<Value> {
    if principal.source != Source::Cli || principal.import.is_some() { return Err(resource_access_error()); }
    let source = match principal.identity {
        Identity::LocalHuman => CreativeRuleSource::Cli,
        Identity::RegisteredAgent => CreativeRuleSource::Agent,
        _ => return Err(resource_access_error()),
    };
    let payload = json!({"projectId":project_ref,"input":&input});
    super::super::idempotency::execute_atomic(db,principal,"novel.rules.save",project_ref,request_id,&payload,guard,
        |_,_,_|Err(AppError::Conflict("创作规范保存结果必须从完整响应缓存恢复".into())),
        |conn,stacked|{
            let project=resolve_authorized_project(conn,principal,project_ref,DomainKind::Novel,true)?;
            let saved=save_in_conn(conn,CreativeRulesSaveInput{
                project_id:project.clone(),expected_revision:input.expected_revision,
                expected_version_token:input.expected_version_token,rules:input.rules,
            },source)?;
            // The shared model owns its CAS revision; no duplicate domain revision
            // counter. Operation/frozen response describe this exact commit.
            stacked.record_operation_at_revision(conn,"novel.creative_rules",&project,saved.revision)?;
            Ok(serde_json::to_value(saved)?)
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::novel_creative_rules::{save_impl, CreativeRuleCategory};

    fn project(db: &Db, kind: &str) -> String {
        crate::commands::project_workspace::workspace_project_save_impl(db,None,format!("synthetic rule project {}",uuid::Uuid::new_v4().simple()),kind.into(),None,None,None).unwrap().id
    }
    fn cli(db: &Db, principal: &Principal, project_id: &str, action: &str) -> AppResult<(Value,Option<Page>)> {
        let mut args = vec![action.into(),"--project-id".into(),project_id.into()];
        crate::agent_access::domain_cli::execute(db,principal,"novel","rules",&mut args,"rules-read-fixture",None,None,&crate::agent_access::store::NoGuard)
    }
    fn draft(category: CreativeRuleCategory, title: &str, body: &str, enabled: bool, order: i64) -> CreativeRuleDraft {
        CreativeRuleDraft{id:uuid::Uuid::new_v4().to_string(),category,title:title.into(),body:body.into(),enabled,sort_order:order}
    }

    #[test]
    fn actual_cli_reads_exact_author_document_and_enabled_markdown_without_default_or_write() {
        let db=Db::open_in_memory().unwrap();let novel=project(&db,"novel");let p=Principal::local(Source::Cli);
        let (empty,page)=cli(&db,&p,&novel,"get").unwrap();
        assert!(page.is_none());assert_eq!(empty["projectId"],novel);assert_eq!(empty["revision"],0);
        assert_eq!(empty["effectiveMarkdown"],"");assert_eq!(empty["rules"].as_array().unwrap().len(),0);
        let current=db.with_read(|c|read_in_conn(c,&novel)).unwrap();
        let author=save_impl(&db,CreativeRulesSaveInput{project_id:novel.clone(),expected_revision:current.revision,
            expected_version_token:current.version_token,rules:vec![
                draft(CreativeRuleCategory::Style,"禁用示例","不得放入有效 Markdown",false,30),
                draft(CreativeRuleCategory::AiExecution,"修改要求","先查人工批注后输出建议",true,20),
                draft(CreativeRuleCategory::Authority,"权威顺序","以正式正文为先",true,10),
            ]}).unwrap();
        let expected=serde_json::to_value(author).unwrap();
        let (actual,_)=cli(&db,&p,&novel,"get").unwrap();
        let (alias,_)=cli(&db,&p,&novel,"list").unwrap();
        assert_eq!(actual,expected);assert_eq!(alias,actual);
        assert_eq!(actual["rules"][0]["sortOrder"],10);assert_eq!(actual["rules"][0]["source"],"author");
        assert_eq!(actual["rules"][2]["enabled"],false);
        assert_eq!(actual["effectiveMarkdown"],"# 作者创作规范\n\n## 权威与优先级 · 权威顺序\n\n以正式正文为先\n\n## AI 执行 · 修改要求\n\n先查人工批注后输出建议\n\n");
        assert!(!actual["effectiveMarkdown"].as_str().unwrap().contains("禁用示例"));
        assert!(cli(&db,&p,&novel,"save").is_err());
        assert_eq!(serde_json::to_value(db.with_read(|c|read_in_conn(c,&novel)).unwrap()).unwrap(),actual);
        db.with_transaction(|c|{c.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&novel])?;Ok(())}).unwrap();
        assert_eq!(cli(&db,&p,&novel,"get").unwrap().0,actual);
    }

    #[test]
    fn exact_project_read_grant_and_cli_only_no_cross_scope() {
        let db=Db::open_in_memory().unwrap();let allowed=project(&db,"novel");let outside=project(&db,"novel");
        let general=project(&db,"general");let local=Principal::local(Source::Cli);
        assert!(cli(&db,&local,&general,"get").is_err());
        let agent=crate::mcp::auth::create_agent(&db,"creative-rules-cli-fixture","fixture").unwrap();
        crate::mcp::auth::set_agent_scope(&db,&agent.info.id,"project_rw").unwrap();
        let p=Principal::agent(agent.info.id.clone(),agent.info.agent_id.clone(),Source::Cli);
        assert!(cli(&db,&p,&allowed,"get").is_err());
        crate::mcp::permissions::grant(&db,&agent.info.id,"projects.read","").unwrap();
        crate::mcp::auth::grant_project(&db,&agent.info.id,&allowed).unwrap();
        assert_eq!(cli(&db,&p,&allowed,"get").unwrap().0["projectId"],allowed);
        assert!(cli(&db,&p,&outside,"get").is_err());
        let rest=Principal::agent(agent.info.id.clone(),agent.info.agent_id,Source::Rest);
        assert!(get_creative_rules(&db,&rest,&allowed).is_err());
        let op=OPERATIONS.iter().find(|o|o.id=="novel.rules.get").unwrap();
        assert_eq!(op.interfaces,&[crate::agent_access::domains::registry::Interface::Cli]);
        db.with_transaction(|c|{c.execute("DELETE FROM mcp_agent_capabilities WHERE agent_row_id=?1 AND capability='projects.read'",[&agent.info.id])?;Ok(())}).unwrap();
        assert!(cli(&db,&p,&allowed,"list").is_err());
    }

    fn save_cli(db:&Db,p:&Principal,project:&str,request:&str,input:&Value)->AppResult<Value>{
        let mut args=vec!["save".into(),"--project-id".into(),project.into(),"--payload".into(),input.to_string()];
        crate::agent_access::domain_cli::execute(db,p,"novel","rules",&mut args,request,None,None,&crate::agent_access::store::NoGuard).map(|(v,_)|v)
    }
    fn full_payload(current:&Value,rules:Vec<CreativeRuleDraft>)->Value {
        json!({"expectedRevision":current["revision"],"expectedVersionToken":current["versionToken"],"rules":rules})
    }

    #[test]
    fn authorized_agent_save_is_scoped_cas_provenance_atomic_replay_and_no_forged_fields(){
        let db=Db::open_in_memory().unwrap();let allowed=project(&db,"novel");let outside=project(&db,"novel");
        let local=Principal::local(Source::Cli);
        let empty=cli(&db,&local,&allowed,"get").unwrap().0;
        let original=draft(CreativeRuleCategory::Authority,"原规则","保留作者内容",true,10);
        let current=db.with_read(|c|read_in_conn(c,&allowed)).unwrap();
        save_impl(&db,CreativeRulesSaveInput{project_id:allowed.clone(),expected_revision:current.revision,expected_version_token:current.version_token,rules:vec![original.clone()]}).unwrap();
        let author=cli(&db,&local,&allowed,"get").unwrap().0;
        let agent=crate::mcp::auth::create_agent(&db,"creative-rules-write-fixture","fixture").unwrap();
        crate::mcp::auth::set_agent_scope(&db,&agent.info.id,"project_rw").unwrap();
        crate::mcp::permissions::grant(&db,&agent.info.id,"projects.read","").unwrap();
        crate::mcp::auth::grant_project(&db,&agent.info.id,&allowed).unwrap();
        let p=Principal::agent(agent.info.id.clone(),agent.info.agent_id.clone(),Source::Cli);
        let added=draft(CreativeRuleCategory::AiExecution,"AI 建议","先阅读上下文",true,20);
        let payload=full_payload(&author,vec![original.clone(),added.clone()]);
        assert!(save_cli(&db,&p,&allowed,"without-write",&payload).is_err());
        crate::mcp::permissions::grant(&db,&agent.info.id,"projects.write","").unwrap();
        let foreign=full_payload(&cli(&db,&local,&outside,"get").unwrap().0,vec![added.clone()]);
        assert!(save_cli(&db,&p,&outside,"outside",&foreign).is_err());
        let mut forged=payload.clone();forged["rules"][1]["source"]=json!("author");
        assert!(save_cli(&db,&p,&allowed,"forged",&forged).is_err());
        let saved=save_cli(&db,&p,&allowed,"same-save",&payload).unwrap();
        assert_eq!(saved["revision"],2);assert_eq!(saved["rules"][0]["source"],"author");assert_eq!(saved["rules"][1]["source"],"agent");
        assert_eq!(save_cli(&db,&p,&allowed,"same-save",&payload).unwrap(),saved);
        assert!(save_cli(&db,&p,&allowed,"stale-new-request",&payload).is_err());
        assert!(save_cli(&db,&p,&allowed,"same-save",&full_payload(&saved,vec![added.clone()])).is_err());
        let mut changed=added.clone();changed.body="人工 CLI 更新".into();
        let local_save=save_cli(&db,&local,&allowed,"local-update",&full_payload(&saved,vec![original.clone(),changed.clone()])).unwrap();
        assert_eq!(local_save["rules"][0]["source"],"author");assert_eq!(local_save["rules"][1]["source"],"cli");
        assert_eq!(save_cli(&db,&p,&allowed,"same-save",&payload).unwrap(),saved,"retry only cached original response, no rewrite");
        assert_eq!(cli(&db,&local,&allowed,"get").unwrap().0,local_save);
        assert_eq!(cli(&db,&local,&outside,"get").unwrap().0["revision"],0);
        assert_eq!(empty["revision"],0);
        let argv=vec!["novel".into(),"rules".into(),"save".into(),"--project-id".into(),allowed.clone()];
        assert_eq!(crate::agent_access::cli::write_classification::classify_cli_write(&argv),Some(("novel.rules.save","novel.creative_rules",allowed.clone())));
        let operation=OPERATIONS.iter().find(|o|o.id=="novel.rules.save").unwrap();
        assert!(operation.revision_required&&operation.request_id_required);
        assert_eq!(operation.permission,crate::mcp::permissions::Capability::ProjectsWrite);
        // Archive protects even a current full document, and wrong channel
        // cannot reach the shared write core.
        let rest=Principal::agent(agent.info.id.clone(),agent.info.agent_id.clone(),Source::Rest);
        assert!(save_creative_rules(&db,&rest,&allowed,SaveCreativeRulesInput{expected_revision:3,expected_version_token:local_save["versionToken"].as_str().unwrap().into(),rules:vec![original.clone()]},"foreign-channel",&crate::agent_access::store::NoGuard).is_err());
        db.with_transaction(|c|{c.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&allowed])?;Ok(())}).unwrap();
        assert!(save_cli(&db,&p,&allowed,"archived",&full_payload(&local_save,vec![original.clone()])).is_err());
        db.with_transaction(|c|{c.execute("UPDATE workspace_projects SET status='active' WHERE id=?1",[&allowed])?;Ok(())}).unwrap();
        db.with_read(|c|{let count:i64=c.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.rules.save' AND status='committed' AND resource_kind='novel.creative_rules' AND project_id=?1 AND resource_id=?1",[&allowed],|r|r.get(0))?;assert_eq!(count,1);Ok(())}).unwrap();
        // Restore epoch rebases the token even for the same numeric revision.
        db.set_setting(crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,json!("creative-rule-test-epoch")).unwrap();
        assert!(save_cli(&db,&p,&allowed,"restore-stale",&full_payload(&local_save,vec![original.clone(),changed])).is_err());
        db.with_transaction(|c|{c.execute("DELETE FROM mcp_agent_capabilities WHERE agent_row_id=?1 AND capability='projects.write'",[&agent.info.id])?;Ok(())}).unwrap();
        assert!(save_cli(&db,&p,&allowed,"same-save",&payload).is_err(),"permission revoked before replay");
    }

    #[test]
    fn current_rules_reads_and_fresh_saves_require_settled_restore_epoch(){
        use crate::commands::backup::{NOVEL_PREVIEW_EPOCH_KEY,RESTORE_COMMIT_KEY};
        use crate::commands::novel_annotation_revision::{annotation_revision_restore_epoch,current_annotation_revision_restore_epoch};
        use crate::commands::novel_revisions::content_hash;
        let db=Db::open_in_memory().unwrap();
        let id=project(&db,"novel");let foreign=project(&db,"novel");
        let p=Principal::local(Source::Cli);
        let empty=cli(&db,&p,&id,"get").unwrap().0;
        assert_eq!(empty["revision"],0);
        assert_eq!(db.with_read(current_annotation_revision_restore_epoch).unwrap(),"");
        let original=draft(CreativeRuleCategory::Authority,"原规则","保留原始资料",true,10);
        let saved=save_cli(&db,&p,&id,"restore-rules-initial",&full_payload(&empty,vec![original.clone()])).unwrap();
        assert_eq!(saved["revision"],1);assert_eq!(saved["rules"][0]["source"],"cli");
        let raw=||db.with_read(|c|Ok(c.query_row(
            "SELECT revision,rules_json,updated_at FROM novel_creative_rules WHERE project_id=?1",
            [&id],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?))
        )?)).unwrap();
        let unchanged=raw();
        let mut changed=original.clone();changed.body="新的合成规则".into();
        let pending_payload=full_payload(&saved,vec![changed.clone()]);

        db.set_setting(RESTORE_COMMIT_KEY,json!({"fixture":"pending"})).unwrap();
        for action in ["get","list"]{
            assert!(matches!(cli(&db,&p,&id,action),Err(AppError::Validation(reason)) if reason.contains("恢复尚未完成")));
        }
        assert!(save_cli(&db,&p,&id,"restore-rules-pending",&pending_payload).is_err());
        assert_eq!(raw(),unchanged);
        assert!(cli(&db,&p,&foreign,"get").is_err());
        db.with_transaction(|c|{c.execute("DELETE FROM application_settings WHERE key=?1",[RESTORE_COMMIT_KEY])?;Ok(())}).unwrap();
        assert_eq!(cli(&db,&p,&id,"get").unwrap().0,saved);
        assert_eq!(cli(&db,&p,&foreign,"get").unwrap().0["revision"],0);

        db.set_setting(NOVEL_PREVIEW_EPOCH_KEY,json!("settled-fixture")).unwrap();
        for (index,malformed) in ["not-json","null","1","\"\"","\"  \""].iter().enumerate(){
            db.with_transaction(|c|{
                c.execute("UPDATE application_settings SET value=?1 WHERE key=?2",rusqlite::params![malformed,NOVEL_PREVIEW_EPOCH_KEY])?;
                Ok(())
            }).unwrap();
            for action in ["get","list"]{
                assert!(matches!(cli(&db,&p,&id,action),Err(AppError::Validation(reason)) if reason.contains("代次无法核对")));
            }
            assert!(save_cli(&db,&p,&id,&format!("restore-rules-malformed-{index}"),&pending_payload).is_err());
            assert_eq!(raw(),unchanged);
            assert_eq!(db.with_read(annotation_revision_restore_epoch).unwrap(),*malformed);
        }
        db.set_setting(NOVEL_PREVIEW_EPOCH_KEY,json!("settled-fixture")).unwrap();
        let current=db.with_read(|c|read_in_conn(c,&id)).unwrap();
        let raw_epoch=db.with_read(annotation_revision_restore_epoch).unwrap();
        assert_eq!(db.with_read(current_annotation_revision_restore_epoch).unwrap(),raw_epoch);
        let compatible=content_hash(&serde_json::to_string(&("novel-creative-rules-v1",&id,current.schema_version,current.revision,&current.rules,&raw_epoch)).unwrap());
        assert_eq!(current.version_token,compatible);
        let fresh=cli(&db,&p,&id,"get").unwrap().0;
        assert_eq!(fresh["revision"],saved["revision"]);
        assert_ne!(fresh["versionToken"],saved["versionToken"]);
        assert!(save_cli(&db,&p,&id,"restore-rules-stale",&pending_payload).is_err());
        assert_eq!(raw(),unchanged);
        let updated=save_cli(&db,&p,&id,"restore-rules-resumed",&full_payload(&fresh,vec![changed])).unwrap();
        assert_eq!(updated["revision"],2);
        assert_eq!(updated["rules"][0]["body"],"新的合成规则");
        assert_eq!(updated["rules"][0]["source"],"cli");
        assert_eq!(cli(&db,&p,&id,"get").unwrap().0,updated);
        assert_eq!(cli(&db,&p,&foreign,"get").unwrap().0["revision"],0);
    }
}
