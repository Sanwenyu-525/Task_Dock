//! Append-only human review of milestone evidence; never edits novel canon.
use crate::{
    agents::now_iso,
    commands::novel_revisions::{content_hash, material_evidence_preview_in_conn},
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::State;

pub const MIGRATION_177: (i64, &str) = (177, r#"
CREATE TABLE novel_material_evidence_reviews (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE CHECK(length(id)=36),
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL CHECK(length(chapter_id) BETWEEN 1 AND 200),
  revision_id TEXT NOT NULL CHECK(length(revision_id) BETWEEN 1 AND 200),
  revision_no INTEGER NOT NULL CHECK(revision_no>=1),
  content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
  candidate_id TEXT NOT NULL CHECK(length(candidate_id)=64 AND candidate_id NOT GLOB '*[^0-9a-f]*'),
  target_type TEXT NOT NULL CHECK(target_type IN ('character','worldview')),
  target_id TEXT NOT NULL CHECK(length(target_id) BETWEEN 1 AND 200),
  target_name TEXT NOT NULL CHECK(length(target_name)>0),
  target_revision INTEGER NOT NULL CHECK(target_revision>=0),
  target_updated_at TEXT NOT NULL,
  quote TEXT NOT NULL CHECK(length(quote)>0),
  byte_start INTEGER NOT NULL CHECK(byte_start>=0),
  byte_end INTEGER NOT NULL CHECK(byte_end>byte_start),
  evidence_status TEXT NOT NULL CHECK(evidence_status IN ('candidate','unknown','stale')),
  decision TEXT NOT NULL CHECK(decision IN ('reviewed','dismissed')),
  reason TEXT NOT NULL CHECK(length(reason)<=500),
  created_at TEXT NOT NULL,
  request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^0-9a-f]*'),
  CHECK(decision!='reviewed' OR evidence_status='candidate')
);
CREATE INDEX idx_novel_material_review_scope ON novel_material_evidence_reviews(project_id,chapter_id,seq DESC);
CREATE INDEX idx_novel_material_review_candidate ON novel_material_evidence_reviews(project_id,candidate_id,seq DESC);
CREATE TRIGGER novel_material_evidence_reviews_immutable BEFORE UPDATE ON novel_material_evidence_reviews
BEGIN SELECT RAISE(ABORT,'材料证据审查历史不可修改'); END;
"#);

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MaterialReviewInput {
    pub operation_id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub revision_id: String,
    pub expected_content_sha256: String,
    pub candidate_id: String,
    pub expected_target_revision: i64,
    pub decision: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialEvidenceReview {
    pub seq: i64,
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub revision_id: String,
    pub revision_no: i64,
    pub content_sha256: String,
    pub candidate_id: String,
    pub target_type: String,
    pub target_id: String,
    pub target_name: String,
    pub target_revision: i64,
    pub target_updated_at: String,
    pub quote: String,
    pub byte_start: i64,
    pub byte_end: i64,
    pub evidence_status: String,
    pub decision: String,
    pub reason: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialReviewHistory {
    pub reviews: Vec<MaterialEvidenceReview>,
    pub next_cursor: Option<i64>,
}

const FIELDS: &str = "seq,id,project_id,chapter_id,revision_id,revision_no,content_sha256,candidate_id,target_type,target_id,target_name,target_revision,target_updated_at,quote,byte_start,byte_end,evidence_status,decision,reason,created_at";

fn row_review(row: &Row<'_>) -> rusqlite::Result<MaterialEvidenceReview> {
    Ok(MaterialEvidenceReview {
        seq: row.get(0)?, id: row.get(1)?, project_id: row.get(2)?, chapter_id: row.get(3)?,
        revision_id: row.get(4)?, revision_no: row.get(5)?, content_sha256: row.get(6)?,
        candidate_id: row.get(7)?, target_type: row.get(8)?, target_id: row.get(9)?,
        target_name: row.get(10)?, target_revision: row.get(11)?, target_updated_at: row.get(12)?,
        quote: row.get(13)?, byte_start: row.get(14)?, byte_end: row.get(15)?,
        evidence_status: row.get(16)?, decision: row.get(17)?, reason: row.get(18)?,
        created_at: row.get(19)?,
    })
}

fn project_status(conn: &Connection, project_id: &str) -> AppResult<String> {
    let status = conn.query_row(
        "SELECT status FROM workspace_projects WHERE id=?1 AND kind='novel'",
        [project_id], |row| row.get::<_, String>(0),
    ).optional()?.ok_or_else(|| AppError::NotFound("小说项目不存在".into()))?;
    Ok(status)
}
fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 200 && value.trim() == value && !value.chars().any(char::is_control)
}
fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}
fn validate(input: &MaterialReviewInput) -> AppResult<()> {
    let uuid = uuid::Uuid::parse_str(&input.operation_id)
        .map_err(|_| AppError::Validation("证据记录操作标识无效".into()))?;
    if uuid.is_nil() || uuid.to_string() != input.operation_id
        || ![&input.project_id, &input.chapter_id, &input.revision_id].iter().all(|id| valid_id(id))
        || !valid_hash(&input.expected_content_sha256) || !valid_hash(&input.candidate_id)
        || input.expected_target_revision < 0 || !matches!(input.decision.as_str(),"reviewed"|"dismissed")
        || input.reason.chars().count()>500 || input.reason.chars().any(char::is_control) {
        return Err(AppError::Validation("材料证据审查参数无效".into()));
    }
    Ok(())
}
fn request_hash(input: &MaterialReviewInput) -> String {
    content_hash(&serde_json::json!([
        "material-review-v1", input.project_id,input.chapter_id,input.revision_id,
        input.expected_content_sha256,input.candidate_id,input.expected_target_revision,
        input.decision,input.reason
    ]).to_string())
}

pub fn material_review_record_impl(db: &Db, input: MaterialReviewInput) -> AppResult<MaterialEvidenceReview> {
    db.with_transaction(|conn| material_review_record_in_conn(conn,&input))
}
pub fn material_review_record_in_conn(conn: &Connection, input: &MaterialReviewInput) -> AppResult<MaterialEvidenceReview> {
    validate(input)?;
    let status = project_status(conn,&input.project_id)?;
    let digest = request_hash(input);
    // Exact opId receipt replay is read-only; check scope before returning.
    // Even after the snapshot/target changes, repeat of a committed action
    // must recover its original history row, not create another decision.
    let sql = format!("SELECT {FIELDS},request_sha256 FROM novel_material_evidence_reviews WHERE id=?1");
    if let Some((row, old_digest)) = conn.query_row(&sql,[&input.operation_id], |r| {
        Ok((row_review(r)?,r.get::<_,String>(20)?))
    }).optional()? {
        if row.project_id != input.project_id || row.chapter_id != input.chapter_id || old_digest != digest
            || row.revision_id != input.revision_id || row.content_sha256 != input.expected_content_sha256
            || row.candidate_id != input.candidate_id || row.target_revision != input.expected_target_revision
            || row.decision != input.decision || row.reason != input.reason {
            return Err(AppError::Conflict("操作标识已用于其他证据审查".into()));
        }
        return Ok(row);
    }
    if status != "active" {
        return Err(AppError::Validation("归档项目只能查看证据历史".into()));
    }
    crate::commands::project_workspace::chapter_merge::ensure_active_chapter_in_conn(
        conn,&input.project_id,&input.chapter_id)?;
    let preview = material_evidence_preview_in_conn(conn,&input.project_id,&input.revision_id)?;
    if preview.chapter_id != input.chapter_id || preview.content_sha256 != input.expected_content_sha256 {
        return Err(AppError::Conflict("材料证据来源已变化，请重新读取".into()));
    }
    let candidate = preview.candidates.into_iter().find(|item| item.id == input.candidate_id)
        .ok_or_else(|| AppError::Conflict("候选或资料版本已变化，请重新读取".into()))?;
    if candidate.target_revision != input.expected_target_revision {
        return Err(AppError::Conflict("目标资料版本已变化".into()));
    }
    if input.decision == "reviewed" && candidate.status != "candidate" {
        return Err(AppError::Validation("身份歧义或过期证据不能标为已核查".into()));
    }
    conn.execute(
        "INSERT INTO novel_material_evidence_reviews
          (id,project_id,chapter_id,revision_id,revision_no,content_sha256,candidate_id,target_type,target_id,target_name,
           target_revision,target_updated_at,quote,byte_start,byte_end,evidence_status,decision,reason,created_at,request_sha256)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)",
        params![input.operation_id,input.project_id,input.chapter_id,input.revision_id,preview.revision_no,
            preview.content_sha256,input.candidate_id,candidate.target_type,candidate.target_id,candidate.target_name,
            candidate.target_revision,candidate.target_updated_at,candidate.quote,candidate.byte_start as i64,
            candidate.byte_end as i64,candidate.status,input.decision,input.reason,now_iso(),digest],
    )?;
    let sql = format!("SELECT {FIELDS} FROM novel_material_evidence_reviews WHERE id=?1");
    Ok(conn.query_row(&sql,[&input.operation_id],row_review)?)
}

pub fn material_review_history_impl(db: &Db,project_id: &str,chapter_id: &str,before_seq: Option<i64>) -> AppResult<MaterialReviewHistory> {
    db.with_read(|conn| {
        let tx=conn.unchecked_transaction()?;
        let history=material_review_history_in_conn(&tx,project_id,chapter_id,before_seq)?;
        tx.commit()?;
        Ok(history)
    })
}
pub fn material_review_history_in_conn(conn: &Connection,project_id: &str,chapter_id: &str,before_seq: Option<i64>) -> AppResult<MaterialReviewHistory> {
    project_status(conn,project_id)?;
    if !valid_id(chapter_id) || before_seq.is_some_and(|cursor| cursor<=0) {
        return Err(AppError::Validation("材料历史读取参数无效".into()));
    }
    // Chapter and snapshot IDs are historical weak references, so reads remain
    // available after deletion. The project ID is always an exact scope.
    let sql = format!("SELECT {FIELDS} FROM novel_material_evidence_reviews
        WHERE project_id=?1 AND chapter_id=?2 AND (?3 IS NULL OR seq<?3)
        ORDER BY seq DESC LIMIT 51");
    let mut stmt=conn.prepare(&sql)?;
    let mut reviews=stmt.query_map(params![project_id,chapter_id,before_seq],row_review)?
        .collect::<Result<Vec<_>,_>>()?;
    let more=reviews.len()>50;
    reviews.truncate(50);
    let next_cursor=if more {reviews.last().map(|row|row.seq)} else {None};
    Ok(MaterialReviewHistory{reviews,next_cursor})
}

#[tauri::command]
pub fn novel_material_review_record(db: State<'_, Arc<Db>>,input: MaterialReviewInput) -> AppResult<MaterialEvidenceReview> {
    material_review_record_impl(&db,input)
}
#[tauri::command]
pub fn novel_material_review_history(db: State<'_, Arc<Db>>,project_id:String,chapter_id:String,before_seq:Option<i64>) -> AppResult<MaterialReviewHistory> {
    material_review_history_impl(&db,&project_id,&chapter_id,before_seq)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{
        novel_revisions::{revision_create_impl,NovelManuscriptRevisionDraft},
        project_workspace::{workspace_project_save_impl,novel_volume_save_impl,novel_chapter_save_impl,novel_chapter_save_content_impl},
    };

    fn fixture(db:&Db,name:&str)->(String,String) {
        let project=workspace_project_save_impl(db,None,name.into(),"novel".into(),None,None,None).unwrap();
        let volume=novel_volume_save_impl(db,None,project.id.clone(),"卷".into(),Some(0)).unwrap();
        let chapter=novel_chapter_save_impl(db,None,project.id.clone(),Some(volume.id),"章".into(),Some(0)).unwrap();
        (project.id,chapter.id)
    }
    fn input_for(db:&Db,p:&str,c:&str)->MaterialReviewInput {
        db.with_transaction(|conn|{
            conn.execute("INSERT INTO novel_characters(id,project_id,name,created_at,updated_at) VALUES('review-char',?1,'杜衡','2026-12-28','2026-12-28')",[p])?;
            Ok(())
        }).unwrap();
        novel_chapter_save_content_impl(db,c,"杜衡走向浮田。".into()).unwrap();
        let revision=revision_create_impl(db,p,c,NovelManuscriptRevisionDraft{source:"milestone".into(),note:"".into()}).unwrap();
        let preview=db.with_read(|conn|material_evidence_preview_in_conn(conn,p,&revision.id)).unwrap();
        let candidate=&preview.candidates[0];
        MaterialReviewInput {
            operation_id:uuid::Uuid::new_v4().to_string(),project_id:p.into(),chapter_id:c.into(),
            revision_id:revision.id,expected_content_sha256:preview.content_sha256,
            candidate_id:candidate.id.clone(),expected_target_revision:candidate.target_revision,
            decision:"reviewed".into(),reason:"作者已核对提及证据".into(),
        }
    }

    #[test]
    fn review_receipt_is_exact_append_only_and_historical() {
        let db=Db::open_in_memory().unwrap();
        let (p,c)=fixture(&db,"甲");
        let (other,oc)=fixture(&db,"乙");
        let input=input_for(&db,&p,&c);
        let saved=material_review_record_impl(&db,input.clone()).unwrap();
        assert_eq!(saved.quote,"杜衡");
        assert_eq!(saved.decision,"reviewed");
        assert_eq!(saved.target_updated_at,"2026-12-28");
        let replay=material_review_record_impl(&db,input.clone()).unwrap();
        assert_eq!(saved.seq,replay.seq);
        assert_eq!(saved.id,replay.id);
        let mut tampered=input.clone();tampered.reason="其他".into();
        assert!(material_review_record_impl(&db,tampered).is_err());
        let mut cross=input.clone();cross.project_id=other.clone();cross.chapter_id=oc.clone();
        assert!(material_review_record_impl(&db,cross).is_err());
        assert!(material_review_history_impl(&db,&other,&c,None).unwrap().reviews.is_empty());
        assert!(material_review_history_impl(&db,&p,&oc,None).unwrap().reviews.is_empty());
        let mut wrong_rev=input.clone();wrong_rev.operation_id=uuid::Uuid::new_v4().to_string();wrong_rev.expected_target_revision+=1;
        assert!(material_review_record_impl(&db,wrong_rev).is_err());
        let mut adopt=input.clone();adopt.operation_id=uuid::Uuid::new_v4().to_string();adopt.decision="adopted".into();
        assert!(material_review_record_impl(&db,adopt).is_err());
        // A failed transaction cannot leave a receipt or a partial canonical write.
        let mut rolled=input.clone();rolled.operation_id=uuid::Uuid::new_v4().to_string();
        let aborted:AppResult<()> = db.with_transaction(|conn|{
            material_review_record_in_conn(conn,&rolled)?;
            Err(AppError::Validation("rollback fixture".into()))
        });
        assert!(aborted.is_err());
        assert_eq!(material_review_history_impl(&db,&p,&c,None).unwrap().reviews.len(),1);
        db.with_transaction(|conn|{
            assert!(conn.execute("UPDATE novel_material_evidence_reviews SET decision='dismissed' WHERE id=?1",[&saved.id]).is_err());
            let n:i64=conn.query_row("SELECT COUNT(*) FROM novel_entity_refs WHERE project_id=?1",[&p],|r|r.get(0))?;
            assert_eq!(n,0);
            let name:String=conn.query_row("SELECT name FROM novel_characters WHERE id='review-char'",[],|r|r.get(0))?;
            assert_eq!(name,"杜衡");
            Ok(())
        }).unwrap();
        novel_chapter_save_content_impl(&db,&c,"后来改稿。".into()).unwrap();
        let mut stale=input.clone();stale.operation_id=uuid::Uuid::new_v4().to_string();
        assert!(material_review_record_impl(&db,stale.clone()).is_err());
        stale.decision="dismissed".into();
        let discarded=material_review_record_impl(&db,stale.clone()).unwrap();
        assert_eq!(discarded.evidence_status,"stale");
        assert_eq!(material_review_record_impl(&db,input.clone()).unwrap().seq,saved.seq);
        // Snapshot and target are weak historical references by design.
        db.with_transaction(|conn|{
            conn.execute("DELETE FROM novel_manuscript_revisions WHERE id=?1",[&input.revision_id])?;
            conn.execute("DELETE FROM novel_characters WHERE id='review-char'",[])?;
            conn.execute("UPDATE workspace_projects SET status='archived' WHERE id=?1",[&p])?;
            Ok(())
        }).unwrap();
        let history=material_review_history_impl(&db,&p,&c,None).unwrap();
        assert_eq!(history.reviews.len(),2);
        assert_eq!(history.reviews[0].id,discarded.id);
        assert_eq!(history.reviews[1].quote,"杜衡");
        let mut archived=input.clone();archived.operation_id=uuid::Uuid::new_v4().to_string();
        assert!(material_review_record_impl(&db,archived).is_err());
    }

    #[test]
    fn target_change_and_paged_history_never_mix_scope() {
        let db=Db::open_in_memory().unwrap();
        let (p,c)=fixture(&db,"甲");
        let input=input_for(&db,&p,&c);
        for _ in 0..51 {
            let mut fresh=input.clone();fresh.operation_id=uuid::Uuid::new_v4().to_string();
            material_review_record_impl(&db,fresh).unwrap();
        }
        let page=material_review_history_impl(&db,&p,&c,None).unwrap();
        assert_eq!(page.reviews.len(),50);
        let last=material_review_history_impl(&db,&p,&c,page.next_cursor).unwrap();
        assert_eq!(last.reviews.len(),1);
        assert!(last.next_cursor.is_none());
        assert!(page.reviews.last().unwrap().seq>last.reviews[0].seq);
        // Even if an unversioned fixture row's timestamp alone changed,
        // the candidate ID includes that target timestamp and cannot be reused.
        db.with_transaction(|conn|{
            conn.execute("UPDATE novel_characters SET updated_at='2026-12-29' WHERE id='review-char'",[])?;
            Ok(())
        }).unwrap();
        let mut changed=input.clone();changed.operation_id=uuid::Uuid::new_v4().to_string();
        assert!(material_review_record_impl(&db,changed).is_err());
    }
}

