//! Author-controlled semantic material analysis package and strict return validation.
//! No provider, dispatch or canon mutation. Caller must use a read snapshot
//! (or the future author-review transaction) and authorize the project before export/import.
use crate::{agent_access::domains::revision::read_revision_snapshot, agents::now_iso,
    commands::novel_revisions::content_hash, error::{AppError, AppResult}};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const MIGRATION_182: (i64, &str) = (182, include_str!("../db/migrations/novel_material_proposals.sql"));
const MAX_BODY_BYTES: usize = 512 * 1024;
const MAX_RETURN_BYTES: usize = 64 * 1024;
const MAX_TARGETS: usize = 256;
const MAX_PROPOSALS: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProposalKind { Event, PersonState, Foreshadow }
impl ProposalKind {
    fn resource(self) -> &'static str {
        match self { Self::Event => "novel.timeline_event", Self::PersonState => "novel.character", Self::Foreshadow => "novel.story_thread" }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisSource {
    pub project_id: String, pub chapter_id: String, pub revision_id: String,
    pub revision_no: i64, pub content_sha256: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogTarget {
    pub kind: ProposalKind, pub id: String, pub label: String, pub status: String,
    pub revision: i64, pub updated_at: String,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisPackage {
    pub schema_version: u32, pub package_id: String, pub source: AnalysisSource,
    pub body: String, pub targets: Vec<CatalogTarget>, pub catalog_complete: bool,
    pub provider_status: &'static str,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum TargetBinding {
    Unbound {},
    Existing {
        #[serde(rename = "targetId")] target_id: String,
        #[serde(rename = "expectedRevision")] expected_revision: i64,
        #[serde(rename = "expectedUpdatedAt")] expected_updated_at: String,
    },
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReturnedProposal {
    pub kind: ProposalKind, pub target: TargetBinding, pub title: String, pub explanation: String,
    pub byte_start: usize, pub byte_end: usize, pub quote: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisReturn {
    pub schema_version: u32, pub package_id: String, pub source: AnalysisSource,
    pub proposals: Vec<ReturnedProposal>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedProposal {
    pub id: String, pub proposal: ReturnedProposal, pub provenance: &'static str,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedReturn {
    pub package_id: String, pub source: AnalysisSource, pub candidates: Vec<ValidatedProposal>,
}
fn validation(message: &str) -> AppError { AppError::Validation(message.into()) }
fn conflict(message: &str) -> AppError { AppError::Conflict(message.into()) }
fn valid_id(s: &str) -> bool { !s.is_empty() && s.len() <= 200 && s.trim() == s && !s.chars().any(char::is_control) }
fn bounded_text(s: &str, max: usize) -> bool { !s.trim().is_empty() && s.len() <= max && !s.contains('\0') }

/// The original milestone must be active and currently identical to its saved bytes.
/// No current chapter or guessed name may substitute for the immutable revision.
pub fn analysis_package_in_conn(conn: &Connection, project: &str, chapter: &str, revision: &str) -> AppResult<AnalysisPackage> {
    if ![project,chapter,revision].iter().all(|id|valid_id(id)) { return Err(validation("Invalid analysis scope")); }
    require_restore_idle(conn)?;
    let status = project_status(conn, project)?;
    if status != "active" { return Err(validation("Archived project is read-only")); }
    let (body, hash, number, source): (String,String,i64,String) = conn.query_row(
        "SELECT content,content_sha256,revision_no,source FROM novel_manuscript_revisions WHERE project_id=?1 AND chapter_id=?2 AND id=?3",
        params![project,chapter,revision], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))
        .optional()?.ok_or_else(||AppError::NotFound("Milestone unavailable".into()))?;
    if source != "milestone" || number < 1 || body.len() > MAX_BODY_BYTES || body.trim().is_empty() || content_hash(&body) != hash {
        return Err(validation("Invalid, oversized or non-milestone source"));
    }
    let current: String = conn.query_row("SELECT content FROM novel_active_chapters WHERE project_id=?1 AND id=?2",
        params![project,chapter], |r|r.get(0)).optional()?.ok_or_else(||conflict("Chapter no longer active"))?;
    if content_hash(&current) != hash { return Err(conflict("Milestone is no longer current")); }
    let rows = conn.prepare("SELECT 'event',id,title,status,updated_at FROM novel_timeline_events WHERE project_id=?1
        UNION ALL SELECT 'person_state',id,name,status,updated_at FROM novel_characters WHERE project_id=?1
        UNION ALL SELECT 'foreshadow',id,title,status,updated_at FROM novel_story_threads WHERE project_id=?1
        ORDER BY 1,2 LIMIT 257")?.query_map([project], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?)))?.collect::<Result<Vec<_>,_>>()?;
    let complete = rows.len() <= MAX_TARGETS;
    let mut targets = Vec::new();
    for (kind,id,label,status,at) in rows.into_iter().take(MAX_TARGETS) {
        let kind = match kind.as_str() { "event"=>ProposalKind::Event, "person_state"=>ProposalKind::PersonState, "foreshadow"=>ProposalKind::Foreshadow, _=>return Err(validation("Unknown catalog kind")) };
        if !valid_id(&id) || !bounded_text(&label,2048) || !bounded_text(&status,128) || !bounded_text(&at,128) { return Err(validation("Invalid catalog target")); }
        let version = read_revision_snapshot(conn,kind.resource(),&id,&at)?;
        targets.push(CatalogTarget{kind,id,label,status,revision:version.revision,updated_at:version.updated_at});
    }
    let source = AnalysisSource{project_id:project.into(),chapter_id:chapter.into(),revision_id:revision.into(),revision_no:number,content_sha256:hash};
    let package_id = content_hash(&serde_json::to_string(&("material-analysis-v1",epoch_hash(conn)?,&source,&targets,complete))?);
    Ok(AnalysisPackage{schema_version:1,package_id,source,body,targets,catalog_complete:complete,provider_status:"ai_unavailable"})
}

/// Parse a bounded return. Struct deserialization rejects unknown/duplicate fields;
/// enum bindings forbid carrying a guessed ID for an unbound suggestion.
pub fn parse_analysis_return(json: &str) -> AppResult<AnalysisReturn> {
    if json.len() > MAX_RETURN_BYTES { return Err(validation("Analysis return too large")); }
    let value: AnalysisReturn = serde_json::from_str(json).map_err(|_|validation("Invalid analysis return schema"))?;
    if value.schema_version != 1 || value.proposals.is_empty() || value.proposals.len() > MAX_PROPOSALS {
        return Err(validation("Unsupported analysis version or proposal count"));
    }
    Ok(value)
}

/// Exact source and catalog readback, not a semantic truth assertion. The caller
/// supplies the selected scope independently of any untrusted returned JSON.
pub fn validate_analysis_return_in_conn(conn:&Connection, project:&str, chapter:&str, revision:&str, json:&str) -> AppResult<ValidatedReturn> {
    let returned = parse_analysis_return(json)?;
    let package = analysis_package_in_conn(conn,project,chapter,revision)?;
    validate_return_against_package(returned,&package)
}
fn validate_return_against_package(returned:AnalysisReturn,package:&AnalysisPackage)->AppResult<ValidatedReturn>{
    if returned.source != package.source || returned.package_id != package.package_id {
        return Err(conflict("Analysis source or catalog has changed"));
    }
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();
    for proposal in returned.proposals {
        if !bounded_text(&proposal.title,512) || !bounded_text(&proposal.explanation,4096)
            || !bounded_text(&proposal.quote,8192) || proposal.byte_start >= proposal.byte_end
            || package.body.get(proposal.byte_start..proposal.byte_end) != Some(proposal.quote.as_str()) {
            return Err(validation("Proposal text or UTF-8 source quote does not match"));
        }
        if let TargetBinding::Existing{target_id,expected_revision,expected_updated_at} = &proposal.target {
            if !package.targets.iter().any(|t| t.kind==proposal.kind && t.id==*target_id
                && t.revision==*expected_revision && t.updated_at==*expected_updated_at) {
                return Err(conflict("Proposal target is missing, wrong kind or changed"));
            }
        }
        let id = proposal_id(&package.package_id,&proposal)?;
        if !seen.insert(id.clone()) { return Err(validation("Duplicate proposal")); }
        candidates.push(ValidatedProposal{id,proposal,provenance:"external_import_unverified"});
    }
    Ok(ValidatedReturn{package_id:package.package_id.clone(),source:package.source.clone(),candidates})
}

/// Author acceptance only validates a proposal record; does not imply canon update.
/// The authorized review transaction persists the immutable receipt separately.
pub fn validate_author_acceptance_in_conn(conn:&Connection, project:&str,chapter:&str,revision:&str,json:&str,candidate_id:&str) -> AppResult<ValidatedProposal> {
    validate_analysis_return_in_conn(conn,project,chapter,revision,json)?.candidates.into_iter()
        .find(|candidate|candidate.id==candidate_id).ok_or_else(||validation("Unknown proposal selection"))
}


// Durable author-owned history. Public wrappers must enforce trusted author
// webview/project scope and place every mutation in Db::with_transaction.
fn project_status(conn:&Connection, project:&str)->AppResult<String>{
    conn.query_row("SELECT status FROM workspace_projects WHERE id=?1 AND kind='novel'",[project],|r|r.get(0))
        .optional()?.ok_or_else(||AppError::NotFound("小说项目不存在".into()))
}
fn require_restore_idle(conn:&Connection)->AppResult<()> {
    let busy:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM application_settings WHERE key=?1)",[crate::commands::backup::RESTORE_COMMIT_KEY],|r|r.get(0))?;
    if busy {return Err(conflict("备份恢复尚未结束，请稍后重新核对资料建议"));} Ok(())
}
fn epoch_hash(conn:&Connection)->AppResult<String>{
    let epoch:String=conn.query_row("SELECT value FROM application_settings WHERE key=?1",[crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY],|r|r.get(0)).optional()?.unwrap_or_default();
    Ok(content_hash(&epoch))
}
fn valid_operation(s:&str)->bool {uuid::Uuid::parse_str(s).is_ok_and(|id|!id.is_nil() && id.to_string()==s)}
fn valid_digest(s:&str)->bool {s.len()==64 && s.bytes().all(|b|b.is_ascii_digit() || (b'a'..=b'f').contains(&b))}
fn validate_scope(project:&str,chapter:&str)->AppResult<()> {if !valid_id(project)||!valid_id(chapter){Err(validation("无效项目或章节"))}else{Ok(())}}
fn canonical_return(raw:&str)->AppResult<(AnalysisReturn,String)> {
    let parsed=parse_analysis_return(raw)?;let normalized=serde_json::to_string(&parsed)?;
    if normalized.len()>MAX_RETURN_BYTES{return Err(validation("分析建议超出存储上限"));}Ok((parsed,normalized))
}
fn import_digest(project:&str,chapter:&str,revision:&str,canonical:&str)->AppResult<String>{
    Ok(content_hash(&serde_json::to_string(&("material-import-v1",project,chapter,revision,canonical))?))
}
fn proposal_id(package:&str,proposal:&ReturnedProposal)->AppResult<String>{
    Ok(content_hash(&serde_json::to_string(&("material-proposal-v1",package,proposal))?))
}
#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct MaterialProposalImportReceipt {
    pub seq:i64,pub id:String,pub source:AnalysisSource,pub package_id:String,pub payload_sha256:String,
    pub received_at:String,pub candidates:Vec<ValidatedProposal>,pub stale:bool,
}
struct StoredImport {seq:i64,id:String,source:AnalysisSource,package_id:String,payload_sha256:String,request_sha256:String,epoch_sha256:String,return_json:String,received_at:String}
const IMPORT_FIELDS:&str="seq,id,project_id,chapter_id,revision_id,revision_no,content_sha256,package_id,payload_sha256,request_sha256,epoch_sha256,return_json,received_at";
fn import_row(r:&rusqlite::Row<'_>)->rusqlite::Result<StoredImport>{Ok(StoredImport{seq:r.get(0)?,id:r.get(1)?,source:AnalysisSource{project_id:r.get(2)?,chapter_id:r.get(3)?,revision_id:r.get(4)?,revision_no:r.get(5)?,content_sha256:r.get(6)?},package_id:r.get(7)?,payload_sha256:r.get(8)?,request_sha256:r.get(9)?,epoch_sha256:r.get(10)?,return_json:r.get(11)?,received_at:r.get(12)?})}
fn load_import(conn:&Connection,project:&str,chapter:&str,id:&str)->AppResult<StoredImport>{
    let sql=format!("SELECT {IMPORT_FIELDS} FROM novel_material_proposal_imports WHERE id=?1 AND project_id=?2 AND chapter_id=?3");
    conn.query_row(&sql,params![id,project,chapter],import_row).optional()?.ok_or_else(||AppError::NotFound("资料建议导入记录不存在".into()))
}
impl StoredImport {
    fn candidates(&self)->AppResult<Vec<ValidatedProposal>>{
        let (parsed,canonical)=canonical_return(&self.return_json)?;
        if !valid_operation(&self.id) || !valid_id(&self.source.project_id) || !valid_id(&self.source.chapter_id)
            || !valid_id(&self.source.revision_id) || self.source.revision_no<1
            || ![&self.source.content_sha256,&self.package_id,&self.payload_sha256,&self.request_sha256,&self.epoch_sha256].iter().all(|v|valid_digest(v))
            || canonical!=self.return_json || content_hash(&canonical)!=self.payload_sha256 || parsed.package_id!=self.package_id || parsed.source!=self.source
            || import_digest(&self.source.project_id,&self.source.chapter_id,&self.source.revision_id,&canonical)?!=self.request_sha256 {
            return Err(validation("历史资料建议身份校验失败"));
        }
        let mut ids=HashSet::new();let mut out=Vec::new();
        for proposal in parsed.proposals {
            if !bounded_text(&proposal.title,512) || !bounded_text(&proposal.explanation,4096) || !bounded_text(&proposal.quote,8192)
                || proposal.byte_end.checked_sub(proposal.byte_start)!=Some(proposal.quote.len()) {
                return Err(validation("历史资料建议字段不合法"));
            }
            if let TargetBinding::Existing{target_id,expected_revision,expected_updated_at}=&proposal.target {
                if !valid_id(target_id)||*expected_revision<0||!bounded_text(expected_updated_at,128){return Err(validation("历史资料建议目标无效"));}
            }
            let id=proposal_id(&self.package_id,&proposal)?;
            if !ids.insert(id.clone()){return Err(validation("历史资料建议重复"));}
            out.push(ValidatedProposal{id,proposal,provenance:"external_import_unverified"});}
        Ok(out)
    }
    fn receipt(&self,conn:&Connection)->AppResult<MaterialProposalImportReceipt>{
        let candidates=self.candidates()?;
        let stale=if self.epoch_sha256!=epoch_hash(conn)? {true} else {
            match validate_analysis_return_in_conn(conn,&self.source.project_id,&self.source.chapter_id,&self.source.revision_id,&self.return_json) {
                Ok(_)=>false,Err(AppError::Conflict(_) | AppError::Validation(_) | AppError::NotFound(_))=>true,Err(error)=>return Err(error)
            }
        };
        Ok(self.receipt_with_status(candidates,stale))
    }
    fn receipt_with_status(&self,candidates:Vec<ValidatedProposal>,stale:bool)->MaterialProposalImportReceipt{
        MaterialProposalImportReceipt{seq:self.seq,id:self.id.clone(),source:self.source.clone(),package_id:self.package_id.clone(),payload_sha256:self.payload_sha256.clone(),received_at:self.received_at.clone(),candidates,stale}
    }
}
/// Idempotent author import, caller owns transaction and local authorization.
pub fn material_proposal_import_in_conn(conn:&Connection,project:&str,chapter:&str,revision:&str,operation:&str,raw:&str)->AppResult<MaterialProposalImportReceipt>{
    require_restore_idle(conn)?;validate_scope(project,chapter)?;
    if !valid_id(revision)||!valid_operation(operation){return Err(validation("导入标识无效"));}
    let status=project_status(conn,project)?;let (_,canonical)=canonical_return(raw)?;let digest=import_digest(project,chapter,revision,&canonical)?;
    let sql=format!("SELECT {IMPORT_FIELDS} FROM novel_material_proposal_imports WHERE id=?1");
    if let Some(old)=conn.query_row(&sql,[operation],import_row).optional()? {
        if old.source.project_id!=project||old.source.chapter_id!=chapter||old.source.revision_id!=revision||old.request_sha256!=digest||old.return_json!=canonical{return Err(conflict("导入操作标识已被使用"));}
        return old.receipt(conn);
    }
    if status!="active"{return Err(validation("归档项目只能查看资料建议历史"));}
    let valid=validate_analysis_return_in_conn(conn,project,chapter,revision,&canonical)?;
    let payload=content_hash(&canonical);let duplicate:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM novel_material_proposal_imports WHERE project_id=?1 AND package_id=?2 AND payload_sha256=?3)",params![project,valid.package_id,payload],|r|r.get(0))?;
    if duplicate{return Err(conflict("这份分析结果已导入，请查看原记录"));}
    conn.execute("INSERT INTO novel_material_proposal_imports(id,project_id,chapter_id,revision_id,revision_no,content_sha256,package_id,payload_sha256,request_sha256,epoch_sha256,return_json,received_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",params![operation,project,chapter,revision,valid.source.revision_no,valid.source.content_sha256,valid.package_id,payload,digest,epoch_hash(conn)?,canonical,now_iso()])?;
    load_import(conn,project,chapter,operation)?.receipt(conn)
}
#[derive(Clone,Copy,Debug,PartialEq,Eq,Serialize,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum MaterialProposalDecision {AcceptedProposal,Dismissed}
impl MaterialProposalDecision {fn as_str(self)->&'static str{match self{Self::AcceptedProposal=>"accepted_proposal",Self::Dismissed=>"dismissed"}}}
#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct MaterialProposalReviewReceipt{pub id:String,pub import_id:String,pub project_id:String,pub chapter_id:String,pub candidate_id:String,pub decision:String,pub reason:String,pub created_at:String}
fn review_digest(project:&str,chapter:&str,import:&str,candidate:&str,decision:&str,reason:&str)->AppResult<String>{
    Ok(content_hash(&serde_json::to_string(&("material-review-v1",project,chapter,import,candidate,decision,reason))?))
}
const REVIEW_FIELDS:&str="id,import_id,project_id,chapter_id,candidate_id,decision,reason,created_at,request_sha256";
fn review_row(r:&rusqlite::Row<'_>)->rusqlite::Result<(MaterialProposalReviewReceipt,String)>{Ok((MaterialProposalReviewReceipt{id:r.get(0)?,import_id:r.get(1)?,project_id:r.get(2)?,chapter_id:r.get(3)?,candidate_id:r.get(4)?,decision:r.get(5)?,reason:r.get(6)?,created_at:r.get(7)?},r.get(8)?))}
fn verify_review(receipt:&MaterialProposalReviewReceipt,digest:&str,stored:&StoredImport)->AppResult<()>{
    if !valid_operation(&receipt.id)||!valid_digest(&receipt.candidate_id)||receipt.reason.len()>500||receipt.reason.contains('\0')
        || receipt.import_id!=stored.id||receipt.project_id!=stored.source.project_id||receipt.chapter_id!=stored.source.chapter_id
        || !matches!(receipt.decision.as_str(),"accepted_proposal"|"dismissed") || !stored.candidates()?.iter().any(|c|c.id==receipt.candidate_id)
        || review_digest(&receipt.project_id,&receipt.chapter_id,&receipt.import_id,&receipt.candidate_id,&receipt.decision,&receipt.reason)?!=digest{return Err(validation("历史审阅回执身份校验失败"));} Ok(())
}
/// Accept means an immutable *proposal receipt*, not a timeline/person/thread mutation.
pub fn material_proposal_review_in_conn(conn:&Connection,project:&str,chapter:&str,import:&str,candidate:&str,operation:&str,decision:MaterialProposalDecision,reason:&str)->AppResult<MaterialProposalReviewReceipt>{
    require_restore_idle(conn)?;validate_scope(project,chapter)?;let status=project_status(conn,project)?;
    if !valid_operation(import)||!valid_operation(operation)||!valid_digest(candidate)||reason.len()>500||reason.contains('\0'){return Err(validation("审阅参数无效"));}
    let stored=load_import(conn,project,chapter,import)?;let digest=review_digest(project,chapter,import,candidate,decision.as_str(),reason)?;
    let sql=format!("SELECT {REVIEW_FIELDS} FROM novel_material_proposal_reviews WHERE id=?1");
    if let Some((old,hash))=conn.query_row(&sql,[operation],review_row).optional()? {
        if old.import_id!=import||old.project_id!=project||old.chapter_id!=chapter||old.candidate_id!=candidate||old.decision!=decision.as_str()||old.reason!=reason||hash!=digest{return Err(conflict("审阅操作标识已被使用"));}
        verify_review(&old,&hash,&stored)?;return Ok(old);
    }
    if status!="active"{return Err(validation("归档项目只能查看资料建议历史"));}
    if !stored.candidates()?.iter().any(|c|c.id==candidate){return Err(validation("未知资料建议"));}
    if decision==MaterialProposalDecision::AcceptedProposal{
        if stored.epoch_sha256!=epoch_hash(conn)?{return Err(conflict("恢复后资料建议已过期，请重新分析"));}
        validate_author_acceptance_in_conn(conn,project,chapter,&stored.source.revision_id,&stored.return_json,candidate)?;
    }
    let decided:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM novel_material_proposal_reviews WHERE import_id=?1 AND candidate_id=?2)",params![import,candidate],|r|r.get(0))?;
    if decided{return Err(conflict("该资料建议已有审阅结果"));}
    conn.execute("INSERT INTO novel_material_proposal_reviews(id,import_id,project_id,chapter_id,candidate_id,decision,reason,created_at,request_sha256) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![operation,import,project,chapter,candidate,decision.as_str(),reason,now_iso(),digest])?;
    let (saved,hash)=conn.query_row(&sql,[operation],review_row)?;verify_review(&saved,&hash,&stored)?;Ok(saved)
}
#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct MaterialProposalHistoryItem {pub imported:MaterialProposalImportReceipt,pub reviews:Vec<MaterialProposalReviewReceipt>}
#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct MaterialProposalHistory {pub items:Vec<MaterialProposalHistoryItem>,pub next_before_seq:Option<i64>}
// Only share successful immutable packages within one history read snapshot.
// The key includes every scope component and restore epoch; eviction is bounded.
struct HistoryPackageCache { entries:Vec<((String,String,String,String),AnalysisPackage)> }
impl HistoryPackageCache {
    fn get_or_load(&mut self,key:(String,String,String,String),load:impl FnOnce()->AppResult<AnalysisPackage>)->AppResult<&AnalysisPackage>{
        if let Some(index)=self.entries.iter().position(|(stored,_)|stored==&key){return Ok(&self.entries[index].1);}
        let package=load()?; // errors, including stale-domain results, are never cached
        if self.entries.len()>=8{self.entries.remove(0);}
        self.entries.push((key,package));Ok(&self.entries.last().expect("inserted package").1)
    }
}
pub fn material_proposal_history_in_conn(conn:&Connection,project:&str,chapter:&str,before_seq:Option<i64>)->AppResult<MaterialProposalHistory>{
    material_proposal_history_with_loader(conn,project,chapter,before_seq,analysis_package_in_conn)
}
fn material_proposal_history_with_loader(conn:&Connection,project:&str,chapter:&str,before_seq:Option<i64>,mut load:impl FnMut(&Connection,&str,&str,&str)->AppResult<AnalysisPackage>)->AppResult<MaterialProposalHistory>{
    require_restore_idle(conn)?;validate_scope(project,chapter)?;let status=project_status(conn,project)?;
    let epoch=epoch_hash(conn)?;
    let mut cache=HistoryPackageCache{entries:Vec::new()};
    if before_seq.is_some_and(|n|n<1){return Err(validation("历史分页标识无效"));}
    let sql=format!("SELECT {IMPORT_FIELDS} FROM novel_material_proposal_imports WHERE project_id=?1 AND chapter_id=?2 AND (?3 IS NULL OR seq<?3) ORDER BY seq DESC LIMIT 51");
    let rows=conn.prepare(&sql)?.query_map(params![project,chapter,before_seq],import_row)?.collect::<Result<Vec<_>,_>>()?;
    let more=rows.len()>50;let mut items=Vec::new();
    for item in rows.into_iter().take(50){
        let sql=format!("SELECT {REVIEW_FIELDS} FROM novel_material_proposal_reviews WHERE import_id=?1 AND project_id=?2 AND chapter_id=?3 ORDER BY created_at,id");
        let rows=conn.prepare(&sql)?.query_map(params![item.id,project,chapter],review_row)?.collect::<Result<Vec<_>,_>>()?;
        let mut reviews=Vec::new();for (receipt,hash) in rows{verify_review(&receipt,&hash,&item)?;reviews.push(receipt);}
        let candidates=item.candidates()?;
        let stale=if item.epoch_sha256!=epoch||status!="active"{true}else{
            let key=(item.source.project_id.clone(),item.source.chapter_id.clone(),item.source.revision_id.clone(),epoch.clone());
            match cache.get_or_load(key,||load(conn,&item.source.project_id,&item.source.chapter_id,&item.source.revision_id))
                .and_then(|package|validate_return_against_package(parse_analysis_return(&item.return_json)?,package)) {
                    Ok(_)=>false,Err(AppError::Conflict(_) | AppError::Validation(_) | AppError::NotFound(_))=>true,Err(error)=>return Err(error)
                }
        };
        items.push(MaterialProposalHistoryItem{imported:item.receipt_with_status(candidates,stale),reviews});
    }
    Ok(MaterialProposalHistory{next_before_seq:if more{items.last().map(|i|i.imported.seq)}else{None},items})
}


// Restore integration: old backups without these sections retain exact surviving
// source history only. Explicit sections (including empty) remain authoritative.
#[derive(PartialEq,Eq)]
enum HistoricalSource { Missing, Exact, Mismatch }
fn historical_source(conn:&Connection,stored:&StoredImport)->AppResult<HistoricalSource>{
    let candidates=stored.candidates()?;
    let source=&stored.source;
    let row:Option<(String,String,i64,String,String,String)>=conn.query_row(
        "SELECT project_id,chapter_id,revision_no,source,content_sha256,content FROM novel_manuscript_revisions WHERE id=?1",
        [&source.revision_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional()?;
    let Some((project,chapter,number,kind,hash,body))=row else{return Ok(HistoricalSource::Missing)};
    if project!=source.project_id||chapter!=source.chapter_id||number!=source.revision_no||kind!="milestone"||hash!=source.content_sha256
        || content_hash(&body)!=hash || candidates.iter().any(|c|body.get(c.proposal.byte_start..c.proposal.byte_end)!=Some(c.proposal.quote.as_str())) {
        return Ok(HistoricalSource::Mismatch);
    }
    let chapter_exists:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM novel_chapters WHERE id=?1 AND project_id=?2)",params![source.chapter_id,source.project_id],|r|r.get(0))?;
    Ok(if chapter_exists{HistoricalSource::Exact}else{HistoricalSource::Missing})
}
/// Call before replacement in the same restore transaction. Both tables were
/// introduced together; review rows cannot be supplied without their parent section.
pub(crate) fn prepare_proposal_restore(conn:&Connection, preserve_imports:bool,preserve_reviews:bool)->AppResult<()> {
    if preserve_imports&&!preserve_reviews{return Err(validation("备份缺少资料建议导入区段"));}
    if preserve_imports||preserve_reviews {conn.execute_batch("CREATE TEMP TABLE td_restore_old_material_imports AS SELECT * FROM novel_material_proposal_imports;")?;}
    if preserve_reviews {conn.execute_batch("CREATE TEMP TABLE td_restore_old_material_proposal_reviews AS SELECT * FROM novel_material_proposal_reviews;")?;}
    Ok(())
}
pub(crate) fn finish_proposal_restore(conn:&Connection,preserve_imports:bool,preserve_reviews:bool)->AppResult<()> {
    if preserve_imports {
        let sql=format!("SELECT {IMPORT_FIELDS} FROM temp.td_restore_old_material_imports ORDER BY seq");
        let mut stmt=conn.prepare(&sql)?;let mut rows=stmt.query_map([],import_row)?;
        for row in &mut rows {let item=row?;
            let surviving:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM workspace_projects WHERE id=?1 AND kind='novel')",[&item.source.project_id],|r|r.get(0))?;
            if surviving&&historical_source(conn,&item)?==HistoricalSource::Exact{conn.execute("INSERT INTO novel_material_proposal_imports SELECT * FROM temp.td_restore_old_material_imports WHERE id=?1",[&item.id])?;}
        }
    }
    if preserve_reviews {
        let sql=format!("SELECT {REVIEW_FIELDS} FROM temp.td_restore_old_material_proposal_reviews");
        let mut stmt=conn.prepare(&sql)?;let mut rows=stmt.query_map([],review_row)?;
        for row in &mut rows {let (review,digest)=row?;
            let old_sql=format!("SELECT {IMPORT_FIELDS} FROM temp.td_restore_old_material_imports WHERE id=?1 AND project_id=?2 AND chapter_id=?3");
            let old=conn.query_row(&old_sql,params![review.import_id,review.project_id,review.chapter_id],import_row).optional()?;
            let new_sql=format!("SELECT {IMPORT_FIELDS} FROM novel_material_proposal_imports WHERE id=?1 AND project_id=?2 AND chapter_id=?3");
            let new=conn.query_row(&new_sql,params![review.import_id,review.project_id,review.chapter_id],import_row).optional()?;
            if let (Some(old),Some(new))=(old,new){
                if old.source==new.source&&old.package_id==new.package_id&&old.payload_sha256==new.payload_sha256&&old.request_sha256==new.request_sha256&&old.epoch_sha256==new.epoch_sha256&&old.return_json==new.return_json
                    && historical_source(conn,&new)?==HistoricalSource::Exact {
                    verify_review(&review,&digest,&new)?;
                    conn.execute("INSERT INTO novel_material_proposal_reviews SELECT * FROM temp.td_restore_old_material_proposal_reviews WHERE id=?1",[&review.id])?;
                }
            }
        }
    }
    if preserve_reviews {conn.execute_batch("DROP TABLE temp.td_restore_old_material_proposal_reviews;")?;}
    if preserve_imports||preserve_reviews {conn.execute_batch("DROP TABLE temp.td_restore_old_material_imports;")?;}
    // Validate even explicitly supplied backup history; no rebind to another source.
    let sql=format!("SELECT {IMPORT_FIELDS} FROM novel_material_proposal_imports");
    let mut stmt=conn.prepare(&sql)?;let mut rows=stmt.query_map([],import_row)?;
    for row in &mut rows {let item=row?;project_status(conn,&item.source.project_id)?;
        if historical_source(conn,&item)?==HistoricalSource::Mismatch{return Err(validation("恢复的资料建议与原始正文证据不符"));}
        let sql=format!("SELECT {REVIEW_FIELDS} FROM novel_material_proposal_reviews WHERE import_id=?1");
        let mut reviews=conn.prepare(&sql)?;let rows=reviews.query_map([&item.id],review_row)?;
        for review in rows {let (review,digest)=review?;verify_review(&review,&digest,&item)?;}
    }
    Ok(())
}

#[tauri::command]
pub fn novel_material_proposal_package<R:tauri::Runtime>(webview:tauri::Webview<R>,db:tauri::State<'_,std::sync::Arc<crate::db::Db>>,project_id:String,chapter_id:String,revision_id:String)->AppResult<AnalysisPackage>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"小说资料分析包")?;
    db.with_read(|conn|{let tx=conn.unchecked_transaction()?;let value=analysis_package_in_conn(&tx,&project_id,&chapter_id,&revision_id)?;tx.commit()?;Ok(value)})
}
#[tauri::command]
pub fn novel_material_proposal_import<R:tauri::Runtime>(webview:tauri::Webview<R>,db:tauri::State<'_,std::sync::Arc<crate::db::Db>>,project_id:String,chapter_id:String,revision_id:String,operation_id:String,raw_json:String)->AppResult<MaterialProposalImportReceipt>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"小说资料建议")?;
    db.with_transaction(|conn|material_proposal_import_in_conn(conn,&project_id,&chapter_id,&revision_id,&operation_id,&raw_json))
}
#[tauri::command]
pub fn novel_material_proposal_review<R:tauri::Runtime>(webview:tauri::Webview<R>,db:tauri::State<'_,std::sync::Arc<crate::db::Db>>,project_id:String,chapter_id:String,import_id:String,candidate_id:String,operation_id:String,decision:MaterialProposalDecision,reason:String)->AppResult<MaterialProposalReviewReceipt>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"小说资料建议审阅")?;
    db.with_transaction(|conn|material_proposal_review_in_conn(conn,&project_id,&chapter_id,&import_id,&candidate_id,&operation_id,decision,&reason))
}
#[tauri::command]
pub fn novel_material_proposal_history<R:tauri::Runtime>(webview:tauri::Webview<R>,db:tauri::State<'_,std::sync::Arc<crate::db::Db>>,project_id:String,chapter_id:String,before_seq:Option<i64>)->AppResult<MaterialProposalHistory>{
    crate::development_lifecycle::links::require_receipt_webview(&webview,"小说资料建议历史")?;
    db.with_read(|conn|{let tx=conn.unchecked_transaction()?;let value=material_proposal_history_in_conn(&tx,&project_id,&chapter_id,before_seq)?;tx.commit()?;Ok(value)})
}

#[cfg(test)]
mod tests;
