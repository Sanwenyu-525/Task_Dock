//! Project-level writing instructions, separate from story facts/canon.
//! One current, versioned document per novel; no generated default rules, no
//! manuscript mutation, no path writes and no automatic promotion of AI output.
use crate::{
    agents::now_iso,
    commands::{novel_annotation_revision::current_annotation_revision_restore_epoch,
        novel_revisions::content_hash, novel_workspace::ensure_novel_project},
    db::Db, error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Arc};
use tauri::State;

pub const MIGRATION_183: (i64, &str) = (183, r#"
CREATE TABLE novel_creative_rules (
    project_id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    schema_version INTEGER NOT NULL CHECK (schema_version = 1),
    revision INTEGER NOT NULL CHECK (revision > 0),
    rules_json TEXT NOT NULL CHECK (json_valid(rules_json) AND json_type(rules_json)='array'
        AND length(CAST(rules_json AS BLOB)) <= 65536),
    updated_at TEXT NOT NULL
);
"#);

const MAX_RULES: usize = 80;
const MAX_TITLE_CHARS: usize = 120;
const MAX_BODY_BYTES: usize = 8 * 1024;
const MAX_DOCUMENT_BYTES: usize = 64 * 1024;
const MAX_ORDER: i64 = 1_000_000;
const SCHEMA_VERSION: i64 = 1;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all="snake_case")]
pub enum CreativeRuleCategory { Authority, Forbidden, Style, AiExecution }
impl CreativeRuleCategory {
    fn label(self) -> &'static str { match self {
        Self::Authority => "权威与优先级", Self::Forbidden => "禁止事项", Self::Style => "文风与叙事", Self::AiExecution => "AI 执行",
    } }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct CreativeRuleDraft {
    pub id: String,
    pub category: CreativeRuleCategory,
    pub title: String,
    pub body: String,
    pub enabled: bool,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all="snake_case")]
pub enum CreativeRuleSource {
    #[default]
    Author,
    Cli,
    Agent,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all="camelCase")]
pub struct CreativeRule {
    #[serde(flatten)]
    pub draft: CreativeRuleDraft,
    // Supplied only by the authenticated entry point, never the save input.
    // Local CLI may be human or AI; neither implies author confirmation.
    pub source: CreativeRuleSource,
}

// Strict storage decoding accepts the original v183 draft-only JSON as author
// provenance. Explicit fields avoid flatten + deny_unknown_fields ambiguity.
#[derive(Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct StoredRule {
    id: String, category: CreativeRuleCategory, title: String, body: String,
    enabled: bool, sort_order: i64,
    #[serde(default)]
    source: CreativeRuleSource,
}
impl From<StoredRule> for CreativeRule {
    fn from(row: StoredRule) -> Self {
        Self { draft: CreativeRuleDraft { id:row.id,category:row.category,title:row.title,
            body:row.body,enabled:row.enabled,sort_order:row.sort_order },source:row.source }
    }
}


#[derive(Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct NovelCreativeRules {
    pub project_id: String,
    pub schema_version: i64,
    pub revision: i64,
    pub version_token: String,
    pub updated_at: Option<String>,
    pub rules: Vec<CreativeRule>,
    pub effective_markdown: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct CreativeRulesSaveInput {
    pub project_id: String,
    pub expected_revision: i64,
    pub expected_version_token: String,
    pub rules: Vec<CreativeRuleDraft>,
}

fn validate_project_id(id: &str) -> AppResult<()> {
    if id.is_empty() || id.len()>200 || id.trim()!=id || id.chars().any(char::is_control) {
        return Err(AppError::Validation("小说项目标识无效".into()));
    }
    Ok(())
}

fn normalize(mut rules: Vec<CreativeRuleDraft>) -> AppResult<Vec<CreativeRuleDraft>> {
    if rules.len()>MAX_RULES { return Err(AppError::Validation(format!("最多保存 {MAX_RULES} 条创作规范"))); }
    let mut ids=HashSet::new();let mut orders=HashSet::new();
    for rule in &rules {
        if !uuid::Uuid::parse_str(&rule.id).is_ok_and(|id|!id.is_nil()&&id.to_string()==rule.id)
            || !ids.insert(rule.id.clone()) {
            return Err(AppError::Validation("创作规范标识无效或重复".into()));
        }
        if !(0..=MAX_ORDER).contains(&rule.sort_order)||!orders.insert(rule.sort_order) {
            return Err(AppError::Validation("创作规范顺序无效或重复".into()));
        }
        if rule.title.trim().is_empty()||rule.title.chars().count()>MAX_TITLE_CHARS||rule.title.chars().any(char::is_control) {
            return Err(AppError::Validation("创作规范标题为空、过长或含非法字符".into()));
        }
        if rule.body.trim().is_empty()||rule.body.len()>MAX_BODY_BYTES
            ||rule.body.chars().any(|c|c.is_control()&&!matches!(c,'\n'|'\r'|'\t')) {
            return Err(AppError::Validation("创作规范正文为空、超过 8 KiB 或含非法字符".into()));
        }
    }
    rules.sort_by(|a,b|a.sort_order.cmp(&b.sort_order).then_with(||a.id.cmp(&b.id)));
    if serde_json::to_string(&rules)?.len()>MAX_DOCUMENT_BYTES {
        return Err(AppError::Validation("全部创作规范超过 64 KiB".into()));
    }
    Ok(rules)
}

// Keep author-only v183 storage and version tokens byte-compatible; mixed
// provenance is part of the persisted payload and token. The total cap also
// applies to provenance metadata.
fn storage_payload(rules: &[CreativeRule]) -> AppResult<String> {
    let payload=if rules.iter().all(|r|r.source==CreativeRuleSource::Author) {
        serde_json::to_string(&rules.iter().map(|r|&r.draft).collect::<Vec<_>>())?
    } else { serde_json::to_string(rules)? };
    if payload.len()>MAX_DOCUMENT_BYTES {
        return Err(AppError::Validation("全部创作规范超过 64 KiB".into()));
    }
    Ok(payload)
}

fn markdown(rules: &[CreativeRuleDraft]) -> String {
    if !rules.iter().any(|r|r.enabled){return String::new()}
    let mut out=String::from("# 作者创作规范\n\n");
    for rule in rules.iter().filter(|r|r.enabled) {
        out.push_str("## ");out.push_str(rule.category.label());out.push_str(" · ");out.push_str(&rule.title);
        out.push_str("\n\n");out.push_str(&rule.body);out.push_str("\n\n");
    }
    out
}

/// Caller must already hold exact authenticated project scope (CLI) or trusted
/// local WebView (desktop). This helper also validates actual project kind;
/// archived projects may be read but not edited. All fields use one snapshot.
pub fn read_in_conn(conn:&Connection,project_id:&str)->AppResult<NovelCreativeRules> {
    validate_project_id(project_id)?;
    ensure_novel_project(conn,project_id,false)?;
    let stored=conn.query_row("SELECT schema_version,revision,rules_json,updated_at FROM novel_creative_rules WHERE project_id=?1",[project_id],
        |row|Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,String>(2)?,row.get::<_,String>(3)?))).optional()?;
    let (revision,raw,updated)=match stored {
        None=>(0,Vec::new(),None),
        Some((version,revision,raw,updated))=>{
            if version!=SCHEMA_VERSION||revision<=0||raw.len()>MAX_DOCUMENT_BYTES||updated.is_empty(){
                return Err(AppError::Validation("创作规范记录版本或内容损坏".into()));
            }
            let rows=serde_json::from_str::<Vec<StoredRule>>(&raw)
                .map_err(|_|AppError::Validation("创作规范记录无法解析".into()))?;
            let mut rules=rows.into_iter().map(CreativeRule::from).collect::<Vec<_>>();
            normalize(rules.iter().map(|r|r.draft.clone()).collect())?;
            rules.sort_by_key(|r|r.draft.sort_order);
            (revision,rules,Some(updated))
        }
    };
    // The existing restore epoch invalidates stale author editors even when an
    // older backup restores an identical numeric revision and project ID.
    let epoch=current_annotation_revision_restore_epoch(conn)?;
    let drafts=raw.iter().map(|r|r.draft.clone()).collect::<Vec<_>>();
    let token=if raw.iter().all(|r|r.source==CreativeRuleSource::Author) {
        content_hash(&serde_json::to_string(&("novel-creative-rules-v1",project_id,SCHEMA_VERSION,revision,&drafts,&epoch))?)
    } else {
        content_hash(&serde_json::to_string(&("novel-creative-rules-v1",project_id,SCHEMA_VERSION,revision,&raw,&epoch))?)
    };
    let mut effective_markdown=markdown(&drafts);
    if raw.iter().any(|r|r.source!=CreativeRuleSource::Author) {
        effective_markdown=effective_markdown.replacen("# 作者创作规范","# 项目创作规范",1);
    }
    Ok(NovelCreativeRules{project_id:project_id.into(),schema_version:SCHEMA_VERSION,revision,version_token:token,updated_at:updated,
        rules:raw,effective_markdown})
}

pub(crate) fn save_impl(db:&Db,input:CreativeRulesSaveInput)->AppResult<NovelCreativeRules>{
    db.with_transaction(|conn|save_in_conn(conn,input,CreativeRuleSource::Author))
}

/// The caller owns an authenticated, exact-project write transaction (desktop
/// author or CLI mutation) and derives source from that trusted entry point.
pub fn save_in_conn(conn:&Connection,input:CreativeRulesSaveInput,source:CreativeRuleSource)->AppResult<NovelCreativeRules>{
    if conn.is_autocommit() { return Err(AppError::Forbidden("创作规范写入需要事务".into())); }
    validate_project_id(&input.project_id)?;
    if input.expected_revision<0||input.expected_version_token.len()!=64||!input.expected_version_token.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)){
        return Err(AppError::Validation("创作规范版本标识无效".into()));
    }
    let rules=normalize(input.rules)?;
    ensure_novel_project(conn,&input.project_id,false)?;
    let active:bool=conn.query_row("SELECT status='active' FROM workspace_projects WHERE id=?1",[&input.project_id],|r|r.get(0))?;
    if !active {return Err(AppError::Forbidden("归档小说的创作规范只读".into()));}
    let current=read_in_conn(conn,&input.project_id)?;
    if current.revision!=input.expected_revision||current.version_token!=input.expected_version_token {
        return Err(AppError::Conflict("创作规范已更新或恢复，请重新读取后再保存".into()));
    }
    if current.rules.iter().map(|r|&r.draft).eq(rules.iter()){return Ok(current)}
    let revision=current.revision.checked_add(1).ok_or_else(||AppError::Conflict("创作规范修订号已达上限".into()))?;
    let stored=rules.into_iter().map(|draft|{
        let previous=current.rules.iter().find(|r|r.draft==draft);
        CreativeRule{source:previous.map_or(source,|r|r.source),draft}
    }).collect::<Vec<_>>();
    let payload=storage_payload(&stored)?;
    if current.revision==0 {
        conn.execute("INSERT INTO novel_creative_rules(project_id,schema_version,revision,rules_json,updated_at) VALUES(?1,?2,?3,?4,?5)",
            params![input.project_id,SCHEMA_VERSION,revision,payload,now_iso()])?;
    }else{
        let changed=conn.execute("UPDATE novel_creative_rules SET revision=?2,rules_json=?3,updated_at=?4 WHERE project_id=?1 AND revision=?5",
            params![input.project_id,revision,payload,now_iso(),current.revision])?;
        if changed!=1{return Err(AppError::Conflict("创作规范已更新，请重新读取".into()));}
    }
    read_in_conn(conn,&input.project_id)
}

#[tauri::command]
pub fn novel_creative_rules_get<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,project_id:String)->AppResult<NovelCreativeRules>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"小说创作规范")?;
    db.with_read(|conn|{
        let tx=conn.unchecked_transaction()?;
        let result=read_in_conn(&tx,&project_id)?;
        tx.commit()?;
        Ok(result)
    })
}

#[tauri::command]
pub fn novel_creative_rules_save<R:tauri::Runtime>(webview:tauri::Webview<R>,db:State<'_,Arc<Db>>,input:CreativeRulesSaveInput)->AppResult<NovelCreativeRules>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"保存小说创作规范")?;
    save_impl(&db,input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::project_workspace::workspace_project_save_impl;
    fn project(db:&Db,kind:&str)->String{
        workspace_project_save_impl(db,None,"synthetic creative rules".into(),kind.into(),None,None,None).unwrap().id
    }
    fn read(db:&Db,id:&str)->NovelCreativeRules{db.with_read(|c|read_in_conn(c,id)).unwrap()}
    fn draft(category:CreativeRuleCategory,order:i64,enabled:bool)->CreativeRuleDraft{
        CreativeRuleDraft{id:uuid::Uuid::new_v4().to_string(),category,title:format!("规则 {order}"),body:format!("作者要求 {order}"),enabled,sort_order:order}
    }
    fn input(doc:&NovelCreativeRules,rules:Vec<CreativeRuleDraft>)->CreativeRulesSaveInput{
        CreativeRulesSaveInput{project_id:doc.project_id.clone(),expected_revision:doc.revision,expected_version_token:doc.version_token.clone(),rules}
    }
    #[test]
    fn v182_upgrade_creates_only_rules_table_and_preserves_project() {
        let conn=Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE workspace_projects(id TEXT PRIMARY KEY); INSERT INTO workspace_projects VALUES('existing'); PRAGMA user_version=182;").unwrap();
        crate::db::apply_migrations(&conn,182,&[MIGRATION_183]).unwrap();
        crate::db::apply_migrations(&conn,183,&[MIGRATION_183]).unwrap();
        assert_eq!(conn.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).unwrap(),183);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM workspace_projects",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM novel_creative_rules",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        assert!(conn.execute("INSERT INTO novel_creative_rules VALUES('foreign',1,1,'[]','now')",[]).is_err());
        assert!(conn.execute("INSERT INTO novel_creative_rules VALUES('existing',1,0,'[]','now')",[]).is_err());
    }
    #[test]
    fn current_schema_empty_cas_order_and_enabled_projection_are_author_only(){
        let db=Db::open_in_memory().unwrap();let id=project(&db,"novel");let empty=read(&db,&id);
        assert_eq!(empty.schema_version,1);assert_eq!(empty.revision,0);assert!(empty.rules.is_empty());assert!(empty.effective_markdown.is_empty());assert!(empty.updated_at.is_none());
        let first=draft(CreativeRuleCategory::Authority,0,true);let second=draft(CreativeRuleCategory::Style,1,false);
        let saved=save_impl(&db,input(&empty,vec![second.clone(),first.clone()])).unwrap();
        assert_eq!(saved.revision,1);assert_eq!(saved.rules[0].draft,first);assert_eq!(saved.rules[1].draft,second);
        assert!(saved.rules.iter().all(|r|r.source==CreativeRuleSource::Author));assert!(saved.effective_markdown.contains(&first.body));assert!(!saved.effective_markdown.contains(&second.body));
        let same=save_impl(&db,input(&saved,vec![second.clone(),first.clone()])).unwrap();assert_eq!(same.revision,saved.revision);assert_eq!(same.version_token,saved.version_token);
        assert!(save_impl(&db,input(&empty,vec![first.clone()])).is_err());
        let cleared=save_impl(&db,input(&saved,vec![])).unwrap();assert_eq!(cleared.revision,2);assert!(cleared.rules.is_empty());
    }
    #[test]
    fn cli_and_agent_edits_preserve_unchanged_provenance_and_author_cas(){
        let db=Db::open_in_memory().unwrap();let id=project(&db,"novel");let initial=read(&db,&id);
        let author=draft(CreativeRuleCategory::Authority,0,true);
        let saved=save_impl(&db,input(&initial,vec![author.clone()])).unwrap();
        let cli=draft(CreativeRuleCategory::Style,1,true);
        let direct=db.with_transaction(|c|save_in_conn(c,input(&saved,vec![author.clone(),cli.clone()]),CreativeRuleSource::Cli)).unwrap();
        assert_eq!(direct.revision,2);assert_ne!(direct.version_token,saved.version_token);
        assert_eq!(direct.rules[0].source,CreativeRuleSource::Author);
        assert_eq!(direct.rules[1].source,CreativeRuleSource::Cli);
        assert!(direct.effective_markdown.starts_with("# 项目创作规范"));
        let original_token=db.with_read(|c|Ok(content_hash(&serde_json::to_string(&(
            "novel-creative-rules-v1",&id,SCHEMA_VERSION,saved.revision,vec![author.clone()],
            crate::commands::novel_annotation_revision::annotation_revision_restore_epoch(c)?))?))).unwrap();
        assert_eq!(saved.version_token,original_token);
        assert!(save_impl(&db,input(&saved,vec![])).is_err());
        let mut agent=cli.clone();agent.body.push_str(" 修订");
        let changed=db.with_transaction(|c|save_in_conn(c,input(&direct,vec![author.clone(),agent.clone()]),CreativeRuleSource::Agent)).unwrap();
        assert_eq!(changed.rules[1].source,CreativeRuleSource::Agent);
        let unchanged=save_impl(&db,input(&changed,vec![author.clone(),agent.clone()])).unwrap();
        assert_eq!(unchanged.version_token,changed.version_token);assert_eq!(unchanged.rules[1].source,CreativeRuleSource::Agent);
        agent.title.push_str(" 作者修改");
        let confirmed=save_impl(&db,input(&unchanged,vec![author,agent])).unwrap();
        assert!(confirmed.rules.iter().all(|r|r.source==CreativeRuleSource::Author));
        let failed:AppResult<()>=db.with_transaction(|c|{
            save_in_conn(c,input(&confirmed,vec![]),CreativeRuleSource::Cli)?;
            Err(AppError::Conflict("synthetic rollback".into()))
        });
        assert!(failed.is_err());
        assert_eq!(read(&db,&id).version_token,confirmed.version_token);
        assert!(db.with_read(|c|save_in_conn(c,input(&confirmed,vec![]),CreativeRuleSource::Cli)).is_err());
        assert!(serde_json::from_value::<CreativeRuleDraft>(serde_json::json!({"id":uuid::Uuid::new_v4().to_string(),"category":"style","title":"x","body":"x","enabled":true,"sortOrder":1,"source":"agent"})).is_err());
    }
    #[test]
    fn malformed_duplicate_scope_and_restore_epoch_are_rejected_without_writes(){
        let db=Db::open_in_memory().unwrap();let id=project(&db,"novel");let other=project(&db,"novel");let nonnovel=project(&db,"development");
        let doc=read(&db,&id);let one=draft(CreativeRuleCategory::Forbidden,0,true);let two=draft(CreativeRuleCategory::Style,0,true);
        assert!(save_impl(&db,input(&doc,vec![one.clone(),one.clone()])).is_err());assert!(save_impl(&db,input(&doc,vec![one.clone(),two])).is_err());
        let mut malformed=one.clone();malformed.body="x".repeat(MAX_BODY_BYTES+1);assert!(save_impl(&db,input(&doc,vec![malformed])).is_err());
        let mut foreign=input(&doc,vec![one.clone()]);foreign.project_id=other.clone();assert!(save_impl(&db,foreign).is_err());
        assert!(db.with_read(|c|read_in_conn(c,&nonnovel)).is_err());
        let saved=save_impl(&db,input(&doc,vec![one.clone()])).unwrap();
        db.with_transaction(|c|{c.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,'\"changed\"','now') ON CONFLICT(key) DO UPDATE SET value=excluded.value",[crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY])?;Ok(())}).unwrap();
        let changed=read(&db,&id);assert_eq!(changed.revision,saved.revision);assert_ne!(changed.version_token,saved.version_token);
        assert!(save_impl(&db,input(&saved,vec![])).is_err());
        db.with_transaction(|c|{c.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&id])?;Ok(())}).unwrap();
        let archived=read(&db,&id);assert_eq!(archived.rules[0].draft,one);assert!(save_impl(&db,input(&archived,vec![])).is_err());
        assert_eq!(read(&db,&other).revision,0);
    }
}
