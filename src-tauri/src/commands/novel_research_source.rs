//! 只校验本书原关联与当时笔记版本；作者说明独立于正文，不要求自动写入正文。
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

const MAX_SOURCE_EXCERPTS: usize = 30;
const MAX_SOURCE_CHARS: usize = 20_000;
const MAX_APPLIED_CHARS: usize = 4_000;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResearchSourceDraft {
    pub link_id: String,
    pub note_id: String,
    pub note_revision: i64,
    #[serde(default)]
    pub source_excerpts: Vec<String>,
    pub applied_text: String,
}

pub(crate) fn normalize_newlines(value: &str) -> String {
    value.replace("\r\n", "\n").replace('\r', "\n")
}

pub(crate) fn validate_id(value: &str) -> AppResult<()> {
    if value.trim().is_empty()
        || value.trim() != value
        || value.len() > 128
        || value.chars().any(char::is_control)
    {
        return Err(AppError::Validation("调研记录标识非法".into()));
    }
    Ok(())
}

pub(crate) fn normalize_source(mut source: ResearchSourceDraft) -> AppResult<ResearchSourceDraft> {
    validate_id(&source.link_id)?;
    validate_id(&source.note_id)?;
    if source.note_revision < 1 || source.source_excerpts.len() > MAX_SOURCE_EXCERPTS {
        return Err(AppError::Validation(
            "来源笔记版本非法或原文选区超过 30 段".into(),
        ));
    }
    source.applied_text = normalize_newlines(&source.applied_text);
    if source.applied_text.trim().is_empty()
        || source.applied_text.contains('\0')
        || source.applied_text.chars().count() > MAX_APPLIED_CHARS
    {
        return Err(AppError::Validation("作者说明为空或超过 4000 字符".into()));
    }
    let mut total = 0;
    for excerpt in &mut source.source_excerpts {
        *excerpt = normalize_newlines(excerpt);
        total += excerpt.chars().count();
        if excerpt.trim().is_empty() || excerpt.contains('\0') {
            return Err(AppError::Validation(
                "来源原文选区不能为空或含空字符".into(),
            ));
        }
    }
    if total > MAX_SOURCE_CHARS {
        return Err(AppError::Validation(
            "来源原文选区合计最多 20000 字符".into(),
        ));
    }
    Ok(source)
}

pub(crate) fn read_source_title(
    conn: &Connection,
    project_id: &str,
    source: &ResearchSourceDraft,
) -> AppResult<String> {
    let (title, content, revision): (String, String, i64) = conn
        .query_row(
            "SELECT n.title,n.content,n.revision FROM workspace_resource_links l
         JOIN notes n ON n.id=l.target
         WHERE l.id=?1 AND l.project_id=?2 AND l.kind='note' AND n.id=?3",
            params![source.link_id, project_id, source.note_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::Conflict("来源已解除本书关联或笔记已删除，请重新选择".into()))?;
    if revision != source.note_revision {
        return Err(AppError::Conflict(
            "来源笔记已更新，请重新读取并核对".into(),
        ));
    }
    let content = normalize_newlines(&content);
    if source
        .source_excerpts
        .iter()
        .any(|part| !content.contains(part))
    {
        return Err(AppError::Conflict(
            "原文选区与当前笔记不一致，请重新选择".into(),
        ));
    }
    Ok(title)
}


// One current-location proof for writes, paginated history and exact receipts.
// An unassigned chapter is valid; assigned volumes must still belong to this
// project. The historical raw chapter row is never rewritten or rebound.
pub(super) const CURRENT_RESEARCH_CHAPTERS: &str = "SELECT c.id,c.project_id,c.content
    FROM novel_active_chapters c WHERE c.volume_id IS NULL OR
      EXISTS(SELECT 1 FROM novel_volumes v WHERE v.id=c.volume_id AND v.project_id=c.project_id)";

pub(super) fn current_research_chapter_content(
    conn:&Connection, project:&str, chapter:&str,
) -> AppResult<Option<String>> {
    Ok(conn.query_row(
        &format!("SELECT content FROM ({CURRENT_RESEARCH_CHAPTERS}) WHERE project_id=?1 AND id=?2"),
        params![project,chapter], |r|r.get(0),
    ).optional()?)
}

pub(super) fn ensure_research_chapter_available(
    conn:&Connection, project:&str, chapter:&str,
) -> AppResult<()> {
    let available:bool=conn.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM ({CURRENT_RESEARCH_CHAPTERS}) WHERE project_id=?1 AND id=?2)"),
        params![project,chapter], |r|r.get(0),
    )?;
    if !available {
        return Err(AppError::Conflict("原章节已非现行目录或所属卷无效，不能登记或重新定位调研".into()));
    }
    Ok(())
}

pub(super) fn ensure_research_scene_available(
    conn:&Connection,project:&str,scene:&str,
)->AppResult<()>{
    let available:bool=conn.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM novel_scene_plans s
            JOIN ({CURRENT_RESEARCH_CHAPTERS}) c ON c.project_id=s.project_id AND c.id=s.chapter_id
            WHERE s.project_id=?1 AND s.id=?2)"),
        params![project,scene],|r|r.get(0),
    )?;
    if !available {
        return Err(AppError::Conflict("场景所属章节已非现行目录或所属卷无效，不能登记调研".into()));
    }
    Ok(())
}

// Local UI receipts deliberately live with the append-only records, not in
// agent_request_cache (whose identity is an installed Agent).
#[derive(Clone, Copy)]
pub(super) enum ResearchKind {
    Chapter,
    Object,
}

impl ResearchKind {
    fn table_and_index(self) -> (&'static str, &'static str) {
        match self {
            Self::Chapter => ("novel_chapter_research", "idx_novel_chapter_research_ui_request"),
            Self::Object => ("novel_object_research", "idx_novel_object_research_ui_request"),
        }
    }

    fn operation(self) -> &'static str {
        match self {
            Self::Chapter => "novel.chapter_research.ui_save.v1",
            Self::Object => "novel.object_research.ui_save.v1",
        }
    }
}

pub(super) struct UiResearchRequest {
    pub id: String,
    pub fingerprint: String,
}

pub(super) fn supports_ui_request(conn: &Connection, kind: ResearchKind) -> AppResult<bool> {
    let (table, index) = kind.table_and_index();
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 184 {
        return Ok(false);
    }
    let columns: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name IN ('request_id','request_fingerprint')",
        [table], |r| r.get(0),
    )?;
    let unique_index: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_index_list(?1)
            WHERE name=?2 AND \"unique\"=1 AND partial=1)",
        params![table,index], |r| r.get(0),
    )?;
    if columns != 2 || !unique_index {
        return Ok(false);
    }
    let matching_keys: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_index_info(?1) WHERE
            (seqno=0 AND name='project_id') OR (seqno=1 AND name='request_id')",
        [index], |r| r.get(0),
    )?;
    let total_keys: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_index_info(?1)", [index], |r| r.get(0),
    )?;
    Ok(matching_keys == 2 && total_keys == 2)
}

pub(super) fn ui_request(
    conn: &Connection,
    kind: ResearchKind,
    request_id: &str,
    payload: serde_json::Value,
) -> AppResult<UiResearchRequest> {
    validate_id(request_id)?;
    if !supports_ui_request(conn,kind)? {
        return Err(AppError::Unavailable("当前后端不支持调研保存的精确请求回执".into()));
    }
    super::novel_annotation_revision::current_annotation_revision_restore_epoch(conn)?;
    Ok(UiResearchRequest {
        id: request_id.into(),
        fingerprint: crate::agent_access::domains::idempotency::fingerprint(kind.operation(), &payload),
    })
}

pub(super) fn previous_ui_record_id(
    conn: &Connection,
    kind: ResearchKind,
    project_id: &str,
    request: &UiResearchRequest,
) -> AppResult<Option<String>> {
    let (table, _) = kind.table_and_index();
    let previous: Option<(String,Option<String>)> = conn.query_row(
        &format!("SELECT id,request_fingerprint FROM {table} WHERE project_id=?1 AND request_id=?2"),
        params![project_id,request.id], |r| Ok((r.get(0)?,r.get(1)?)),
    ).optional()?;
    match previous {
        Some((id,fingerprint)) if fingerprint.as_deref()==Some(request.fingerprint.as_str()) => Ok(Some(id)),
        Some(_) => Err(AppError::Conflict("IDEMPOTENCY_KEY_REUSED: 相同 requestId 不能登记不同调研内容".into())),
        None => Ok(None),
    }
}

#[cfg(test)]
mod request_migration_tests {
    use super::*;

    const MIGRATION: (i64,&str)=(184,include_str!("../db/migrations/novel_research_ui_requests.sql"));

    fn prior_schema() -> Connection {
        let conn=Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE workspace_projects(id TEXT PRIMARY KEY);
            INSERT INTO workspace_projects VALUES('book'),('other-book'); PRAGMA user_version=183;").unwrap();
        conn.execute_batch(include_str!("novel_chapter_research/migration.sql")).unwrap();
        conn.execute_batch(include_str!("novel_object_research/migration.sql")).unwrap();
        for id in ["legacy-one","legacy-two"]{
            conn.execute("INSERT INTO novel_chapter_research
                (id,project_id,chapter_id,chapter_title,content_sha256,link_id,note_id,note_title,note_revision,applied_text,created_at)
                VALUES(?1,'book','chapter','Legacy chapter',?2,'link','note','Legacy note',1,'Legacy applied text','time')",
                params![id,"a".repeat(64)]).unwrap();
            conn.execute("INSERT INTO novel_object_research
                (id,project_id,target_kind,target_id,target_title,link_id,note_id,note_title,note_revision,applied_text,created_at)
                VALUES(?1,'book','worldview','target','Legacy target','link','note','Legacy note',1,'Legacy applied text','time')",[id]).unwrap();
        }
        conn
    }

    fn new_record(
        conn:&Connection,kind:ResearchKind,id:&str,project:&str,request:Option<&str>,fingerprint:Option<&str>,
    )->rusqlite::Result<usize>{
        let sql=match kind{
            ResearchKind::Chapter=>"INSERT INTO novel_chapter_research
                (id,project_id,chapter_id,chapter_title,content_sha256,link_id,note_id,note_title,note_revision,applied_text,created_at,request_id,request_fingerprint)
                SELECT ?1,?2,chapter_id,chapter_title,content_sha256,link_id,note_id,note_title,note_revision,applied_text,created_at,?3,?4
                FROM novel_chapter_research WHERE id='legacy-one'",
            ResearchKind::Object=>"INSERT INTO novel_object_research
                (id,project_id,target_kind,target_id,target_title,link_id,note_id,note_title,note_revision,applied_text,created_at,request_id,request_fingerprint)
                SELECT ?1,?2,target_kind,target_id,target_title,link_id,note_id,note_title,note_revision,applied_text,created_at,?3,?4
                FROM novel_object_research WHERE id='legacy-one'",
        };
        conn.execute(sql,params![id,project,request,fingerprint])
    }

    #[test]
    fn migration_184_preserves_legacy_duplicate_content_and_scopes_new_requests(){
        let conn=prior_schema();
        let kinds=[ResearchKind::Chapter,ResearchKind::Object];
        for kind in kinds{
            assert!(!supports_ui_request(&conn,kind).unwrap());
        }
        crate::db::apply_migrations(&conn,183,&[MIGRATION]).unwrap();
        crate::db::apply_migrations(&conn,184,&[MIGRATION]).unwrap();
        assert_eq!(conn.pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0)).unwrap(),184);
        let fp="b".repeat(64);
        for kind in kinds{
            let (table,index)=kind.table_and_index();
            assert!(supports_ui_request(&conn,kind).unwrap());
            let preserved:i64=conn.query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE applied_text='Legacy applied text' AND request_id IS NULL AND request_fingerprint IS NULL"),
                [],|r|r.get(0),
            ).unwrap();
            assert_eq!(preserved,2);
            new_record(&conn,kind,"legacy-three","book",None,None).unwrap();
            assert!(new_record(&conn,kind,"only-id","book",Some("partial"),None).is_err());
            assert!(new_record(&conn,kind,"only-fingerprint","book",None,Some(&fp)).is_err());
            assert!(new_record(&conn,kind,"bad-fingerprint","book",Some("partial"),Some("not-a-hash")).is_err());
            new_record(&conn,kind,"first","book",Some("same-action"),Some(&fp)).unwrap();
            assert!(new_record(&conn,kind,"duplicate","book",Some("same-action"),Some(&fp)).is_err());
            new_record(&conn,kind,"other-action","book",Some("new-action"),Some(&fp)).unwrap();
            new_record(&conn,kind,"other-project","other-book",Some("same-action"),Some(&fp)).unwrap();
            assert!(conn.execute(&format!("UPDATE {table} SET request_id=NULL,request_fingerprint=NULL WHERE id='first'"),[]).is_err(),"existing append-only trigger remains");
            conn.execute_batch(&format!("DROP INDEX {index};")).unwrap();
            assert!(!supports_ui_request(&conn,kind).unwrap(),"never advertise a missing unique index");
        }
    }

    #[test]
    fn failed_migration_184_rolls_back_both_tables_and_version(){
        let conn=prior_schema();
        conn.execute_batch("CREATE INDEX idx_novel_object_research_ui_request ON workspace_projects(id);").unwrap();
        assert!(crate::db::apply_migrations(&conn,183,&[MIGRATION]).is_err());
        assert_eq!(conn.pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0)).unwrap(),183);
        for kind in [ResearchKind::Chapter,ResearchKind::Object]{
            let (table,_)=kind.table_and_index();
            assert!(!supports_ui_request(&conn,kind).unwrap());
            let columns:i64=conn.query_row("SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name IN ('request_id','request_fingerprint')",[table],|r|r.get(0)).unwrap();
            assert_eq!(columns,0);
            assert_eq!(conn.query_row(&format!("SELECT COUNT(*) FROM {table}"),[],|r|r.get::<_,i64>(0)).unwrap(),2);
        }
        conn.execute_batch("DROP INDEX idx_novel_object_research_ui_request;").unwrap();
        crate::db::apply_migrations(&conn,183,&[MIGRATION]).unwrap();
        assert!(supports_ui_request(&conn,ResearchKind::Chapter).unwrap());
        assert!(supports_ui_request(&conn,ResearchKind::Object).unwrap());
    }
}
