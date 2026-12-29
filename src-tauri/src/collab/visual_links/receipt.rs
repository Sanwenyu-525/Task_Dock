use super::*;
use crate::{collab::{assets, model::AssetContent, util::sha256_bytes, visual::get_version}, db::Db};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScreenshotReceipt {
    pub schema_version: u8,
    pub link_id: String,
    pub workspace_project_id: String,
    pub planning_project_id: String,
    pub document_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub relation: String,
    pub document_revision: i64,
    pub version_id: String,
    pub version: i64,
    pub snapshot_sha256: String,
    pub asset_id: String,
    pub asset_sha256: String,
    pub asset_size_bytes: i64,
    pub asset_mime: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScreenshotReceiptRequest {
    pub workspace_project_id: String,
    pub document_id: String,
    pub link_id: String,
    #[serde(default)]
    pub include_image: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReceiptStatus {
    LegacyUnbound,
    FrozenMetadata,
    VerifiedImage,
    Unavailable,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotReceiptRead {
    pub status: ReceiptStatus,
    pub receipt: Option<ScreenshotReceipt>,
    pub source_content: Option<String>,
    pub image: Option<AssetContent>,
    pub reason: Option<String>,
}

impl ScreenshotReceiptRead {
    fn unavailable(why: &str) -> Self {
        Self { status: ReceiptStatus::Unavailable, receipt: None, source_content: None, image: None, reason: Some(why.into()) }
    }
    fn without_image(&mut self, why: &str) {
        self.status = ReceiptStatus::Unavailable;
        self.image = None;
        self.reason = Some(why.into());
    }
}

fn invalid() -> AppError {
    AppError::Conflict("截图证据的历史版本或图片身份无法核对".into())
}

fn valid_hash(value: &str) -> bool {
    value.len()==64 && value.bytes().all(|b|b.is_ascii_hexdigit())
}

fn screenshot_source(snapshot: &str) -> AppResult<(String,String)> {
    let snap:Value=serde_json::from_str(snapshot)?;
    if snap["kind"]!="bug_annotation" || snap["normalized"]!=true { return Err(invalid()); }
    let source=snap["sourceContent"].as_str().ok_or_else(invalid)?;
    let parsed:Value=serde_json::from_str(source)?;
    let asset=parsed["assetId"].as_str().filter(|v|!v.is_empty() && v.trim()==*v).ok_or_else(invalid)?;
    // Do not silently choose one of conflicting historical image slots.
    if parsed.get("image").is_some_and(|v| !v.is_null() && v.as_str()!=Some("") && v.as_str()!=Some(asset)) {
        return Err(invalid());
    }
    Ok((source.to_owned(),asset.to_owned()))
}

fn asset_fact(conn:&Connection,root:&str,plan:&str,id:&str)->AppResult<(String,i64,String)>{
    let row:Option<(String,i64,String,String,String)>=conn.query_row(
        "SELECT a.sha256,a.size_bytes,a.mime,a.status,a.path FROM collab_visual_assets a
         JOIN planning_projects p ON p.id=a.project_id
         WHERE a.id=?1 AND p.id=?2 AND p.workspace_project_id=?3
           AND (a.workspace_project_id='' OR a.workspace_project_id=?3)",
        rusqlite::params![id,plan,root],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))
    ).optional()?;
    let (sha,size,mime,status,path)=row.ok_or_else(invalid)?;
    if !valid_hash(&sha) || size<=0 || !mime.starts_with("image/") || status=="missing" || path.trim().is_empty(){
        return Err(invalid());
    }
    Ok((sha.to_ascii_lowercase(),size,mime))
}

/// Called only for a new, revision-checked screenshot evidence link within
/// the same write transaction as link insertion and its original create audit.
pub(super) fn freeze(conn:&Connection,doc:&VisualDocument,link:&VisualLink)->AppResult<ScreenshotReceipt>{
    let version=get_version(conn,&doc.id,doc.version)?;
    let (content,asset)=screenshot_source(&version.snapshot)?;
    if content!=doc.source_content || version.document_id!=doc.id || version.version!=doc.version{
        return Err(invalid());
    }
    let (sha,size,mime)=asset_fact(conn,&link.workspace_project_id,&doc.project_id,&asset)?;
    Ok(ScreenshotReceipt{
        schema_version:1,link_id:link.id.clone(),workspace_project_id:link.workspace_project_id.clone(),
        planning_project_id:doc.project_id.clone(),document_id:doc.id.clone(),target_kind:link.target_kind.clone(),
        target_id:link.target_id.clone(),relation:link.relation.clone(),document_revision:doc.revision,
        version_id:version.id,version:version.version,snapshot_sha256:sha256_bytes(version.snapshot.as_bytes()),
        asset_id:asset,asset_sha256:sha,asset_size_bytes:size,asset_mime:mime,
    })
}

fn read_verified_metadata(conn:&Connection,doc:&VisualDocument,link:&VisualLink)->AppResult<ScreenshotReceiptRead>{
    // Only the original create record. A later audit cannot relabel a legacy link.
    let mut stmt=conn.prepare("SELECT project_id,detail_json FROM collab_audit
        WHERE entity_kind='visual_link' AND entity_id=?1 AND action='create' ORDER BY id LIMIT 2")?;
    let audits=stmt.query_map([&link.id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?
        .collect::<Result<Vec<_>,_>>()?;
    if audits.len()!=1 { return Err(invalid()); }
    let (plan,raw)=&audits[0];
    if plan!=&doc.project_id { return Err(invalid()); }
    let parsed:Value=serde_json::from_str(raw)?;
    for (key,expected) in [("documentId",link.document_id.as_str()),("targetKind",link.target_kind.as_str()),
        ("targetId",link.target_id.as_str()),("relation",link.relation.as_str())]{
        if parsed[key].as_str()!=Some(expected){return Err(invalid());}
    }
    let Some(value)=parsed.get("screenshotReceipt") else {
        return Ok(ScreenshotReceiptRead{status:ReceiptStatus::LegacyUnbound,receipt:None,source_content:None,image:None,
            reason:Some("此历史关联未固定截图版本，不能将当前截图作为原证据".into())});
    };
    let receipt:ScreenshotReceipt=serde_json::from_value(value.clone())?;
    if receipt.schema_version!=1 || receipt.link_id!=link.id || receipt.workspace_project_id!=link.workspace_project_id
       || receipt.planning_project_id!=doc.project_id || receipt.document_id!=doc.id
       || receipt.target_kind!=link.target_kind || receipt.target_id!=link.target_id || receipt.relation!=link.relation
       || receipt.document_revision<1 || receipt.version<1 || !valid_hash(&receipt.snapshot_sha256)
       || !valid_hash(&receipt.asset_sha256) {
        return Err(invalid());
    }
    let version=get_version(conn,&doc.id,receipt.version)?;
    if version.id!=receipt.version_id || version.document_id!=receipt.document_id || version.version!=receipt.version
       || sha256_bytes(version.snapshot.as_bytes())!=receipt.snapshot_sha256 { return Err(invalid()); }
    let (source,asset)=screenshot_source(&version.snapshot)?;
    if asset!=receipt.asset_id {return Err(invalid());}
    let (sha,size,mime)=asset_fact(conn,&receipt.workspace_project_id,&receipt.planning_project_id,&asset)?;
    if sha!=receipt.asset_sha256 || size!=receipt.asset_size_bytes || mime!=receipt.asset_mime {return Err(invalid());}
    Ok(ScreenshotReceiptRead{status:ReceiptStatus::FrozenMetadata,receipt:Some(receipt),source_content:Some(source),image:None,reason:None})
}

pub fn read_receipt_metadata(conn:&Connection,actor:&Actor,request:&ScreenshotReceiptRequest)->AppResult<ScreenshotReceiptRead>{
    actor.require(Capability::VisualRead)?;
    let doc=get_document_in_workspace(conn,actor,&request.workspace_project_id,&request.document_id)?;
    let (_,scope)=link_document(conn,actor,&doc.id,false)?;
    let link=conceal_object_existence(actor,load_link(conn,&request.link_id))?;
    if scope.workspace_project_id!=request.workspace_project_id || link.workspace_project_id!=scope.workspace_project_id
       || link.document_id!=doc.id || link.relation!="evidence_for" || doc.kind!="bug_annotation"
       || find_target(conn,&link.target_kind,&link.target_id,&scope.workspace_project_id)?.is_none() {
        return Err(AppError::Forbidden("截图证据不属于当前关联范围".into()));
    }
    Ok(read_verified_metadata(conn,&doc,&link).unwrap_or_else(|_|ScreenshotReceiptRead::unavailable("历史截图证据缺失、损坏或身份不一致")))
}

/// Image bytes are read through the existing verified, controlled asset API,
/// never from a supplied path. Recheck the original receipt after filesystem IO.
pub fn read_receipt(db:&Db,actor:&Actor,request:&ScreenshotReceiptRequest)->AppResult<ScreenshotReceiptRead>{
    let mut initial=db.with_read(|conn|read_receipt_metadata(conn,actor,request))?;
    if !request.include_image || initial.status!=ReceiptStatus::FrozenMetadata {return Ok(initial);}
    let frozen=initial.receipt.as_ref().ok_or_else(invalid)?;
    let image=db.with_read(|conn|assets::read_asset(conn,actor,&frozen.asset_id,Some(&request.document_id)));
    let current=db.with_read(|conn|read_receipt_metadata(conn,actor,request))?;
    if current.status!=ReceiptStatus::FrozenMetadata || current.receipt!=initial.receipt || current.source_content!=initial.source_content {
        return Ok(ScreenshotReceiptRead::unavailable("读取期间历史截图证据发生变化，请刷新"));
    }
    match image {
        Ok(image) if image.id==frozen.asset_id && image.sha256.eq_ignore_ascii_case(&frozen.asset_sha256)
            && image.size_bytes==frozen.asset_size_bytes && image.mime==frozen.asset_mime => {
            initial.status=ReceiptStatus::VerifiedImage;
            initial.image=Some(image);
        }
        _=>initial.without_image("原截图文件缺失或无法核验，不使用当前截图代替"),
    }
    Ok(initial)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn source(asset:&str,text:&str)->String {
        json!({"assetId":asset,"annotations":[{"id":"mark","x":0.1,"y":0.1,"text":text}]}).to_string()
    }
    fn snapshot(asset:&str,text:&str)->String{
        json!({"kind":"bug_annotation","normalized":true,"sourceContent":source(asset,text)}).to_string()
    }
    fn seed()->Db{
        let db=Db::open_in_memory().unwrap();
        db.with_transaction(|conn|{
            conn.execute_batch("
              INSERT INTO workspace_projects(id,name,kind,status,created_at,updated_at) VALUES
                ('r50-root','Root','development','active','t','t'),('r50-other','Other','development','active','t','t');
              INSERT INTO planning_projects(id,name,workspace_project_id,is_active,archived,created_at,updated_at) VALUES
                ('r50-plan','Plan','r50-root',1,0,'t','t'),('r50-foreign','Foreign','r50-other',1,0,'t','t');
              UPDATE workspace_projects SET active_plan_id='r50-plan' WHERE id='r50-root';
              UPDATE workspace_projects SET active_plan_id='r50-foreign' WHERE id='r50-other';
              INSERT INTO tasks(id,title,status,created_at,updated_at) VALUES
                ('task-a','Repair','pending','t','t'),('task-legacy','Legacy','pending','t','t'),('task-b','Other','pending','t','t');
              INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES
                ('r50-root','task-a','t'),('r50-root','task-legacy','t'),('r50-other','task-b','t');
              INSERT INTO collab_visual_docs(id,project_id,workspace_project_id,title,kind,source_format,renderer,created_at,updated_at)
                VALUES ('doc','r50-plan','r50-root','Shot','bug_annotation','json','annotation','t','t'),
                       ('other-doc','r50-foreign','r50-other','Foreign','bug_annotation','json','annotation','t','t');
            ")?;
            conn.execute("UPDATE collab_visual_docs SET source_content=?1 WHERE id='doc'",[source("asset-before","old mark")])?;
            for (id,plan,root,sha) in [("asset-before","r50-plan","r50-root","a"),("asset-after","r50-plan","r50-root","b"),("asset-foreign","r50-foreign","r50-other","c")]{
                conn.execute("INSERT INTO collab_visual_assets(id,project_id,workspace_project_id,path,sha256,size_bytes,mime,ext,created_at)
                    VALUES(?1,?2,?3,'fixture-r50-nonexistent-image.png',?4,10,'image/png','png','t')",
                    rusqlite::params![id,plan,root,sha.repeat(64)])?;
            }
            conn.execute("INSERT INTO collab_visual_versions(id,document_id,version,snapshot_json,created_at) VALUES('v1','doc',1,?1,'t')",
                [snapshot("asset-before","old mark")])?;
            Ok(())
        }).unwrap();
        db
    }
    fn link(db:&Db,target:&str,revision:i64)->AppResult<VisualLink>{
        db.with_transaction(|c|add_link_checked(c,&Actor::ui(),"r50-root","doc",revision,"task",target,Some("evidence_for")))
    }
    fn request(link:&VisualLink,include_image:bool)->ScreenshotReceiptRequest{
        ScreenshotReceiptRequest{workspace_project_id:"r50-root".into(),document_id:"doc".into(),link_id:link.id.clone(),include_image}
    }
    fn advance(db:&Db){
        db.with_transaction(|c|{
            c.execute("UPDATE collab_visual_docs SET source_content=?1,version=2,revision=2 WHERE id='doc'",[source("asset-after","new mark")])?;
            c.execute("INSERT INTO collab_visual_versions(id,document_id,version,snapshot_json,created_at) VALUES('v2','doc',2,?1,'t')",[snapshot("asset-after","new mark")])?;
            Ok(())
        }).unwrap();
    }
    fn read(db:&Db,link:&VisualLink)->ScreenshotReceiptRead{
        read_receipt(db,&Actor::ui(),&request(link,false)).unwrap()
    }

    #[test]
    fn checked_link_freezes_original_version_and_retry_does_not_refreeze() {
        let db=seed();
        let original=link(&db,"task-a",1).unwrap();
        let first=read(&db,&original);
        assert_eq!(first.status,ReceiptStatus::FrozenMetadata);
        let frozen=first.receipt.unwrap();
        assert_eq!((frozen.version_id.as_str(),frozen.version,frozen.document_revision),("v1",1,1));
        assert_eq!(frozen.asset_id,"asset-before");
        assert_eq!(first.source_content.as_deref(),Some(source("asset-before","old mark").as_str()));
        advance(&db);
        assert!(link(&db,"task-a",1).is_err(),"stale revision must not bypass checked path");
        let replay=link(&db,"task-a",2).unwrap();
        assert_eq!(replay.id,original.id);
        let current=read(&db,&replay);
        assert_eq!(current.receipt,Some(frozen));
        assert!(current.source_content.unwrap().contains("old mark"));
        assert_eq!(db.with_read(|c|Ok(c.query_row("SELECT COUNT(*) FROM collab_audit WHERE entity_kind='visual_link' AND action='create' AND entity_id=?1",[&replay.id],|r|r.get::<_,i64>(0))?)).unwrap(),1);
        let absent=read_receipt(&db,&Actor::ui(),&request(&replay,true)).unwrap();
        assert_eq!(absent.status,ReceiptStatus::Unavailable);
        assert!(absent.image.is_none());
        assert_eq!(absent.receipt.unwrap().asset_id,"asset-before");
    }

    #[test]
    fn legacy_unbound_never_uses_latest_version_and_foreign_targets_fail_closed(){
        let db=seed();
        let old=db.with_transaction(|c|add_link(c,&Actor::ui(),"doc","task","task-legacy",Some("evidence_for"))).unwrap();
        advance(&db);
        let replay=link(&db,"task-legacy",2).unwrap();
        assert_eq!(old.id,replay.id);
        let legacy=read_receipt(&db,&Actor::ui(),&request(&replay,true)).unwrap();
        assert_eq!(legacy.status,ReceiptStatus::LegacyUnbound);
        assert!(legacy.source_content.is_none()&&legacy.image.is_none()&&legacy.receipt.is_none());
        assert!(link(&db,"task-b",2).is_err());
        let current=link(&db,"task-a",2).unwrap();
        let mut wrong=request(&current,false);wrong.workspace_project_id="r50-other".into();
        assert!(read_receipt(&db,&Actor::ui(),&wrong).is_err());
        wrong.document_id="other-doc".into();
        assert!(read_receipt(&db,&Actor::ui(),&wrong).is_err());
    }

    #[test]
    fn corrupt_snapshot_asset_scope_or_duplicate_audit_cannot_look_verified(){
        let db=seed();let item=link(&db,"task-a",1).unwrap();
        db.with_transaction(|c|{c.execute("UPDATE collab_visual_versions SET snapshot_json=?1 WHERE id='v1'",[snapshot("asset-after","substitute")])?;Ok(())}).unwrap();
        assert_eq!(read(&db,&item).status,ReceiptStatus::Unavailable);
        db.with_transaction(|c|{c.execute("UPDATE collab_visual_versions SET snapshot_json=?1 WHERE id='v1'",[snapshot("asset-before","old mark")])?;
            c.execute("UPDATE collab_visual_assets SET workspace_project_id='r50-other' WHERE id='asset-before'",[])?;Ok(())}).unwrap();
        assert_eq!(read(&db,&item).status,ReceiptStatus::Unavailable);
        db.with_transaction(|c|{c.execute("UPDATE collab_visual_assets SET workspace_project_id='r50-root' WHERE id='asset-before'",[])?;
            c.execute("INSERT INTO collab_audit(id,project_id,entity_kind,entity_id,action,actor,actor_kind,source,detail_json,created_at)
             SELECT 'fake-duplicate',project_id,entity_kind,entity_id,action,actor,actor_kind,source,detail_json,created_at
             FROM collab_audit WHERE entity_id=?1 AND action='create'",[&item.id])?;Ok(())}).unwrap();
        assert_eq!(read(&db,&item).status,ReceiptStatus::Unavailable);
    }

    #[test]
    fn invalid_asset_version_and_audit_failure_do_not_leave_partial_link(){
        let db=seed();
        db.with_transaction(|c|{c.execute("UPDATE collab_visual_docs SET source_content=?1 WHERE id='doc'",[source("asset-foreign","changed")])?;Ok(())}).unwrap();
        assert!(link(&db,"task-a",1).is_err());
        db.with_transaction(|c|{c.execute("UPDATE collab_visual_docs SET source_content=?1 WHERE id='doc'",[source("asset-before","old mark")])?;
            c.execute_batch("CREATE TRIGGER reject_r50_create BEFORE INSERT ON collab_audit WHEN NEW.entity_kind='visual_link' AND NEW.action='create' BEGIN SELECT RAISE(ABORT,'fixture-audit-failure'); END;")?;Ok(())}).unwrap();
        assert!(link(&db,"task-a",1).is_err());
        let count=db.with_read(|c|Ok(c.query_row("SELECT COUNT(*) FROM collab_visual_links",[],|r|r.get::<_,i64>(0))?)).unwrap();
        assert_eq!(count,0);
    }
}
