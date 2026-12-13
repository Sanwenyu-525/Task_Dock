use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use super::preview_lifecycle;
use super::{
    authorize_project, bounded_text, is_managed_id, scope_key, unavailable, validation, DesignStore,
};
use crate::{
    db::Db,
    error::{AppError, AppResult},
};

const PAGE: u32 = 50;
const MAX_SESSIONS: i64 = 1000;
const MAX_VERSIONS: usize = 128;
const MAX_SCHEMES: usize = 32;
const MAX_PREVIEWS: usize = 8;
const DELETE_CONFIRM_SECONDS: i64 = 120;

pub(super) const SCHEMA_V2: &str = "
CREATE TABLE design_sessions (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    title TEXT NOT NULL,
    requirement TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    selected_version_id TEXT,
    delete_token TEXT,
    delete_expires INTEGER,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX design_session_history ON design_sessions(scope, updated_at DESC, id DESC);
CREATE TABLE design_schemes (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES design_sessions(id),
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(session_id, id)
);
CREATE TABLE design_scheme_versions (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    scheme_id TEXT NOT NULL,
    parent_version_id TEXT,
    version INTEGER NOT NULL CHECK(version >= 1),
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    requirement TEXT NOT NULL,
    visual_features TEXT NOT NULL,
    layout_description TEXT NOT NULL,
    interaction_description TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK(source_type IN ('manual_import','built_in_example','ai_generated')),
    created_at TEXT NOT NULL,
    UNIQUE(session_id, id),
    UNIQUE(scheme_id, version),
    UNIQUE(scheme_id, id),
    FOREIGN KEY (session_id, scheme_id) REFERENCES design_schemes(session_id, id),
    FOREIGN KEY (scheme_id, parent_version_id) REFERENCES design_scheme_versions(scheme_id, id)
);
CREATE INDEX design_version_history ON design_scheme_versions(session_id, created_at, id);
CREATE TABLE design_previews (
    version_id TEXT NOT NULL REFERENCES design_scheme_versions(id),
    specimen_id TEXT NOT NULL REFERENCES specimens(id),
    ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
    PRIMARY KEY(version_id, ordinal),
    UNIQUE(version_id, specimen_id)
);";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Session {
    id: String,
    title: String,
    requirement: String,
    revision: i64,
    archived: bool,
    selected_version_id: Option<String>,
    created_at: String,
    updated_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Scheme {
    id: String,
    title: String,
    created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Version {
    id: String,
    scheme_id: String,
    parent_version_id: Option<String>,
    version: i64,
    name: String,
    description: String,
    requirement: String,
    visual_features: Vec<String>,
    layout_description: String,
    interaction_description: String,
    source_type: String,
    created_at: String,
    preview_ids: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Detail {
    session: Session,
    schemes: Vec<Scheme>,
    versions: Vec<Version>,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Query {
    List {
        offset: Option<u32>,
    },
    Detail {
        session_id: String,
    },
    Compare {
        session_id: String,
        version_ids: Vec<String>,
    },
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Response {
    List {
        sessions: Vec<Session>,
        has_more: bool,
        read_only: bool,
    },
    Detail {
        detail: Detail,
        read_only: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        committed_version_id: Option<String>,
        #[serde(skip_serializing_if = "is_false")]
        replayed: bool,
    },
    Compare {
        session_id: String,
        versions: Vec<Version>,
    },
    DeleteConfirmation {
        token: String,
        expires_at: String,
    },
    Deleted {
        session_id: String,
    },
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VersionInput {
    name: String,
    description: String,
    requirement: String,
    visual_features: Vec<String>,
    layout_description: String,
    interaction_description: String,
    source_type: SourceType,
    preview_ids: Vec<String>,
}

// The schema reserves ai_generated for a future provider. A manual IPC action
// never accepts it as a source claim.
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum SourceType {
    ManualImport,
    BuiltInExample,
}

impl SourceType {
    fn as_str(self) -> &'static str {
        match self {
            Self::ManualImport => "manual_import",
            Self::BuiltInExample => "built_in_example",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Action {
    CreateSession {
        title: String,
        requirement: String,
    },
    CreateScheme {
        session_id: String,
        expected_revision: i64,
        #[serde(flatten)]
        input: VersionInput,
    },
    AppendVersion {
        session_id: String,
        expected_revision: i64,
        scheme_id: String,
        parent_version_id: String,
        #[serde(flatten)]
        input: VersionInput,
    },
    SelectVersion {
        session_id: String,
        expected_revision: i64,
        version_id: String,
    },
    ArchiveSession {
        session_id: String,
        expected_revision: i64,
        archived: bool,
    },
    PrepareDelete {
        session_id: String,
        expected_revision: i64,
    },
    DeleteSession {
        session_id: String,
        expected_revision: i64,
        token: String,
    },
}

pub(super) struct DesignProposalService<'a> {
    db: &'a Db,
    store: &'a DesignStore,
}

impl<'a> DesignProposalService<'a> {
    pub(super) fn new(db: &'a Db, store: &'a DesignStore) -> Self {
        Self { db, store }
    }

    pub(super) fn read(&self, project_id: Option<&str>, query: Query) -> AppResult<Response> {
        let scope = scope_key(project_id)?;
        let read_only = match project_id {
            Some(id) => self
                .db
                .with_conn(|conn| authorize_project(conn, id, false))?,
            None => false,
        };
        let conn = self.store.open(false)?;
        let mut conn = match conn {
            Some(conn)
                if conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? >= 2 =>
            {
                conn
            }
            _ => {
                return match query {
                    Query::List { .. } => Ok(Response::List {
                        sessions: Vec::new(),
                        has_more: false,
                        read_only,
                    }),
                    _ => Err(not_found()),
                }
            }
        };
        let tx = conn.transaction()?;
        let result = match query {
            Query::List { offset } => {
                let mut stmt = tx.prepare(&format!("SELECT {SESSION_COLUMNS} FROM design_sessions \
                    WHERE scope = ?1 AND deleted_at IS NULL ORDER BY updated_at DESC, id DESC LIMIT ?2 OFFSET ?3"))?;
                let mut sessions = stmt
                    .query_map(
                        params![
                            scope,
                            PAGE + 1,
                            offset.unwrap_or(0).min(MAX_SESSIONS as u32)
                        ],
                        session_row,
                    )?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                let has_more = sessions.len() > PAGE as usize;
                sessions.truncate(PAGE as usize);
                Response::List {
                    sessions,
                    has_more,
                    read_only,
                }
            }
            Query::Detail { session_id } => Response::Detail {
                detail: detail(&tx, scope, &session_id)?,
                read_only,
                committed_version_id: None,
                replayed: false,
            },
            Query::Compare {
                session_id,
                version_ids,
            } => {
                if !(2..=4).contains(&version_ids.len())
                    || version_ids.iter().collect::<HashSet<_>>().len() != version_ids.len()
                {
                    return Err(validation("请选择 2–4 个不同的方案版本"));
                }
                session(&tx, scope, &session_id)?;
                let mut versions = Vec::with_capacity(version_ids.len());
                for id in version_ids {
                    let mut version = tx.query_row(
                        &format!("SELECT {VERSION_COLUMNS} FROM design_scheme_versions WHERE session_id = ?1 AND id = ?2"),
                        params![session_id, id], version_row,
                    ).optional()?.ok_or_else(not_found)?;
                    version.preview_ids = previews(&tx, &version.id)?;
                    versions.push(version);
                }
                Response::Compare {
                    session_id,
                    versions,
                }
            }
        };
        tx.commit()?;
        Ok(result)
    }

    #[cfg(test)]
    pub(super) fn write(&self, project_id: Option<&str>, action: Action) -> AppResult<Response> {
        self.write_with_receipt(project_id, None, action)
    }

    pub(super) fn write_with_receipt(
        &self,
        project_id: Option<&str>,
        request_id: Option<&str>,
        action: Action,
    ) -> AppResult<Response> {
        let scope = scope_key(project_id)?;
        let receipt = match request_id {
            Some(id) if is_managed_id(id) => match &action {
                Action::CreateScheme { session_id, .. }
                | Action::AppendVersion { session_id, .. } => {
                    let bytes = serde_json::to_vec(&action).map_err(|_| unavailable())?;
                    Some((session_id.clone(), id, preview_lifecycle::digest(&[&bytes])))
                }
                _ => return Err(validation("操作不支持版本提交标识")),
            },
            Some(_) => return Err(validation("版本提交标识无效")),
            None => None,
        };
        let write = || {
            // Only a valid creation can initialize/upgrade storage; other operations
            // never create a new index when there is no proposal to modify.
            let create = matches!(&action, Action::CreateSession { .. });
            if let Action::CreateSession { title, requirement } = &action {
                bounded_text(title, "设计会话标题", 120, true)?;
                bounded_text(requirement, "需求说明", 4000, false)?;
            }
            if !create {
                let conn = self.store.open(false)?.ok_or_else(not_found)?;
                if conn.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))? < 2 {
                    return Err(not_found());
                }
            }
            let mut conn = self.store.open(true)?.ok_or_else(unavailable)?;
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if let Some((session_id, id, digest)) = receipt.as_ref() {
                session(&tx, scope, session_id)?;
                if let Some((prior,version_id)) = tx.query_row(
                    "SELECT digest,version_id FROM design_version_receipts WHERE session_id=?1 AND request_id=?2",
                    params![session_id,id], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)),
                ).optional()? {
                    if prior != *digest { return Err(AppError::Conflict("重复提交标识对应不同的方案内容".into())); }
                    let response = committed_detail(&tx,scope,session_id,version_id,true)?;
                    tx.commit()?;
                    return Ok(response);
                }
            }
            let response = apply(self.store, &tx, scope, action, receipt.is_some())?;
            if let Some((session_id, id, digest)) = receipt {
                let Response::Detail {
                    committed_version_id: Some(version_id),
                    ..
                } = &response
                else {
                    return Err(unavailable());
                };
                tx.execute("INSERT INTO design_version_receipts(session_id,request_id,digest,version_id) VALUES (?1,?2,?3,?4)",
                    params![session_id,id,digest,version_id])?;
            }
            tx.commit()?;
            Ok(response)
        };
        match project_id {
            Some(id) => self.db.with_transaction(|conn| {
                authorize_project(conn, id, true)?;
                write()
            }),
            None => write(),
        }
    }
}

const SESSION_COLUMNS: &str =
    "id,title,requirement,revision,archived,selected_version_id,created_at,updated_at";
const VERSION_COLUMNS: &str = "id,scheme_id,parent_version_id,version,name,description,requirement,visual_features,layout_description,interaction_description,source_type,created_at";

fn not_found() -> AppError {
    AppError::NotFound("未找到该设计会话或版本".into())
}
fn conflict() -> AppError {
    AppError::Conflict("设计会话已改变，请刷新后重试".into())
}

fn session_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Session> {
    Ok(Session {
        id: row.get(0)?,
        title: row.get(1)?,
        requirement: row.get(2)?,
        revision: row.get(3)?,
        archived: row.get(4)?,
        selected_version_id: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn version_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Version> {
    let visual_features: String = row.get(7)?;
    let visual_features = serde_json::from_str(&visual_features).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(Version {
        id: row.get(0)?,
        scheme_id: row.get(1)?,
        parent_version_id: row.get(2)?,
        version: row.get(3)?,
        name: row.get(4)?,
        description: row.get(5)?,
        requirement: row.get(6)?,
        visual_features,
        layout_description: row.get(8)?,
        interaction_description: row.get(9)?,
        source_type: row.get(10)?,
        created_at: row.get(11)?,
        preview_ids: Vec::new(),
    })
}

fn session(conn: &Connection, scope: &str, id: &str) -> AppResult<Session> {
    if !is_managed_id(id) {
        return Err(not_found());
    }
    conn.query_row(&format!("SELECT {SESSION_COLUMNS} FROM design_sessions WHERE scope = ?1 AND id = ?2 AND deleted_at IS NULL"),
        params![scope, id], session_row).optional()?.ok_or_else(not_found)
}

fn previews(conn: &Connection, id: &str) -> AppResult<Vec<String>> {
    let mut query = conn.prepare(
        "SELECT specimen_id FROM design_previews WHERE version_id = ?1 ORDER BY ordinal",
    )?;
    let rows = query
        .query_map([id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn detail(conn: &Connection, scope: &str, id: &str) -> AppResult<Detail> {
    let session = session(conn, scope, id)?;
    let mut query = conn.prepare("SELECT id,title,created_at FROM design_schemes WHERE session_id = ?1 ORDER BY created_at,id")?;
    let schemes = query
        .query_map([id], |r| {
            Ok(Scheme {
                id: r.get(0)?,
                title: r.get(1)?,
                created_at: r.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut query = conn.prepare(&format!("SELECT {VERSION_COLUMNS} FROM design_scheme_versions WHERE session_id = ?1 ORDER BY created_at DESC,scheme_id,version DESC"))?;
    let mut versions = query
        .query_map([id], version_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut query = conn.prepare("SELECT p.version_id,p.specimen_id FROM design_previews p \
        JOIN design_scheme_versions v ON p.version_id=v.id WHERE v.session_id = ?1 ORDER BY p.version_id,p.ordinal")?;
    let mut images: HashMap<String, Vec<String>> = HashMap::new();
    let rows = query.query_map([id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (version, preview) = row?;
        images.entry(version).or_default().push(preview);
    }
    for version in &mut versions {
        version.preview_ids = images.remove(&version.id).unwrap_or_default();
    }
    Ok(Detail {
        session,
        schemes,
        versions,
    })
}

fn detail_response(conn: &Connection, scope: &str, id: &str) -> AppResult<Response> {
    Ok(Response::Detail {
        detail: detail(conn, scope, id)?,
        read_only: false,
        committed_version_id: None,
        replayed: false,
    })
}

fn committed_detail(
    conn: &Connection,
    scope: &str,
    id: &str,
    version_id: String,
    replayed: bool,
) -> AppResult<Response> {
    Ok(Response::Detail {
        detail: detail(conn, scope, id)?,
        read_only: false,
        committed_version_id: Some(version_id),
        replayed,
    })
}

pub(super) fn require_upload_session(conn: &Connection, scope: &str, id: &str) -> AppResult<()> {
    if session(conn, scope, id)?.archived {
        return Err(AppError::Forbidden("已归档的设计会话只读".into()));
    }
    Ok(())
}

fn snapshot(
    conn: &Connection,
    scope: &str,
    id: &str,
    revision: i64,
    edit: bool,
) -> AppResult<Session> {
    let current = session(conn, scope, id)?;
    if current.revision != revision {
        return Err(conflict());
    }
    if edit && current.archived {
        return Err(AppError::Forbidden("已归档的设计会话只读".into()));
    }
    Ok(current)
}

fn bump(conn: &Connection, session: &Session, updated: &str) -> AppResult<()> {
    let changed = conn.execute("UPDATE design_sessions SET revision=revision+1,updated_at=?1,delete_token=NULL,delete_expires=NULL WHERE id=?2 AND revision=?3 AND deleted_at IS NULL",
        params![updated, session.id, session.revision])?;
    if changed != 1 {
        return Err(conflict());
    }
    Ok(())
}

fn apply(
    store: &DesignStore,
    conn: &Connection,
    scope: &str,
    action: Action,
    has_receipt: bool,
) -> AppResult<Response> {
    let now = chrono::Utc::now();
    let timestamp = now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    match action {
        Action::CreateSession { title, requirement } => {
            let title = bounded_text(&title, "设计会话标题", 120, true)?;
            let requirement = bounded_text(&requirement, "需求说明", 4000, false)?;
            let count = conn.query_row(
                "SELECT count(*) FROM design_sessions WHERE scope=?1",
                [scope],
                |r| r.get::<_, i64>(0),
            )?;
            if count >= MAX_SESSIONS {
                return Err(validation("设计会话存储已达上限"));
            }
            let id = Uuid::new_v4().to_string();
            conn.execute("INSERT INTO design_sessions(id,scope,title,requirement,revision,created_at,updated_at) VALUES (?1,?2,?3,?4,1,?5,?5)",
                params![id,scope,title,requirement,timestamp])?;
            detail_response(conn, scope, &id)
        }
        Action::CreateScheme {
            session_id,
            expected_revision,
            input,
        } => {
            let current = snapshot(conn, scope, &session_id, expected_revision, true)?;
            let title = bounded_text(&input.name, "方案名称", 120, true)?;
            check_count(
                conn,
                "SELECT count(*) FROM design_schemes WHERE session_id = ?1",
                &session_id,
                MAX_SCHEMES,
            )?;
            let scheme = Uuid::new_v4().to_string();
            conn.execute(
                "INSERT INTO design_schemes(id,session_id,title,created_at) VALUES (?1,?2,?3,?4)",
                params![scheme, session_id, title, timestamp],
            )?;
            let version = insert_version(
                store,
                conn,
                scope,
                &current,
                &scheme,
                None,
                &timestamp,
                input,
                has_receipt,
            )?;
            committed_detail(conn, scope, &session_id, version, false)
        }
        Action::AppendVersion {
            session_id,
            expected_revision,
            scheme_id,
            parent_version_id,
            input,
        } => {
            let current = snapshot(conn, scope, &session_id, expected_revision, true)?;
            let parent = conn.query_row("SELECT 1 FROM design_scheme_versions WHERE session_id=?1 AND scheme_id=?2 AND id=?3",
                params![session_id,scheme_id,parent_version_id], |_| Ok(())).optional()?;
            if parent.is_none() {
                return Err(not_found());
            }
            let version = insert_version(
                store,
                conn,
                scope,
                &current,
                &scheme_id,
                Some(&parent_version_id),
                &timestamp,
                input,
                has_receipt,
            )?;
            committed_detail(conn, scope, &session_id, version, false)
        }
        Action::SelectVersion {
            session_id,
            expected_revision,
            version_id,
        } => {
            let current = snapshot(conn, scope, &session_id, expected_revision, true)?;
            let found = conn
                .query_row(
                    "SELECT 1 FROM design_scheme_versions WHERE session_id=?1 AND id=?2",
                    params![session_id, version_id],
                    |_| Ok(()),
                )
                .optional()?;
            if found.is_none() {
                return Err(not_found());
            }
            if current.selected_version_id.as_deref() != Some(version_id.as_str()) {
                conn.execute(
                    "UPDATE design_sessions SET selected_version_id=?1 WHERE id=?2",
                    params![version_id, session_id],
                )?;
                bump(conn, &current, &timestamp)?;
            }
            detail_response(conn, scope, &session_id)
        }
        Action::ArchiveSession {
            session_id,
            expected_revision,
            archived,
        } => {
            let current = snapshot(conn, scope, &session_id, expected_revision, false)?;
            if current.archived != archived {
                conn.execute(
                    "UPDATE design_sessions SET archived=?1 WHERE id=?2",
                    params![archived, session_id],
                )?;
                bump(conn, &current, &timestamp)?;
            }
            detail_response(conn, scope, &session_id)
        }
        Action::PrepareDelete {
            session_id,
            expected_revision,
        } => {
            snapshot(conn, scope, &session_id, expected_revision, false)?;
            let token = Uuid::new_v4().to_string();
            let expires = now + chrono::Duration::seconds(DELETE_CONFIRM_SECONDS);
            conn.execute(
                "UPDATE design_sessions SET delete_token=?1,delete_expires=?2 WHERE id=?3",
                params![token, expires.timestamp(), session_id],
            )?;
            Ok(Response::DeleteConfirmation {
                token,
                expires_at: expires.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            })
        }
        Action::DeleteSession {
            session_id,
            expected_revision,
            token,
        } => {
            snapshot(conn, scope, &session_id, expected_revision, false)?;
            if !is_managed_id(&token) {
                return Err(validation("请先确认删除此设计会话"));
            }
            // Recoverable tombstone: the session graph and shared/original image
            // records are retained, without touching any filesystem path.
            let changed = conn.execute("UPDATE design_sessions SET deleted_at=?1,updated_at=?1,\
                revision=revision+1,delete_token=NULL,delete_expires=NULL WHERE id=?2 AND revision=?3 \
                AND delete_token=?4 AND delete_expires>?5 AND deleted_at IS NULL",
                params![timestamp,session_id,expected_revision,token,now.timestamp()])?;
            if changed != 1 {
                return Err(AppError::Conflict(
                    "删除确认已过期或发生变化，请重新确认".into(),
                ));
            }
            Ok(Response::Deleted { session_id })
        }
    }
}

fn check_count(conn: &Connection, sql: &str, id: &str, limit: usize) -> AppResult<()> {
    let count: i64 = conn.query_row(sql, [id], |r| r.get(0))?;
    if count >= limit as i64 {
        return Err(validation("会话内方案或版本数量已达上限"));
    }
    Ok(())
}

fn insert_version(
    store: &DesignStore,
    conn: &Connection,
    scope: &str,
    session: &Session,
    scheme: &str,
    parent: Option<&str>,
    timestamp: &str,
    input: VersionInput,
    has_receipt: bool,
) -> AppResult<String> {
    check_count(
        conn,
        "SELECT count(*) FROM design_scheme_versions WHERE session_id = ?1",
        &session.id,
        MAX_VERSIONS,
    )?;
    if input.visual_features.len() > 16 {
        return Err(validation("视觉特征最多填写 16 条"));
    }
    let features = input
        .visual_features
        .iter()
        .map(|value| bounded_text(value, "视觉特征", 240, true))
        .collect::<AppResult<Vec<_>>>()?;
    let visual_features = serde_json::to_string(&features).map_err(|_| unavailable())?;
    let name = bounded_text(&input.name, "方案名称", 120, true)?;
    let description = bounded_text(&input.description, "设计理念", 4000, false)?;
    let requirement = bounded_text(&input.requirement, "需求快照", 4000, false)?;
    let layout_description = bounded_text(&input.layout_description, "布局说明", 4000, false)?;
    let interaction_description =
        bounded_text(&input.interaction_description, "交互说明", 4000, false)?;
    if input.preview_ids.len() > MAX_PREVIEWS
        || input.preview_ids.iter().collect::<HashSet<_>>().len() != input.preview_ids.len()
    {
        return Err(validation("每个版本最多关联 8 张不同的预览图"));
    }
    for id in &input.preview_ids {
        if !is_managed_id(id) {
            return Err(AppError::NotFound("未找到此范围内的可用预览图".into()));
        }
        preview_lifecycle::claim_for_version(store, conn, scope, &session.id, id, has_receipt)?;
    }
    let number: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version),0)+1 FROM design_scheme_versions WHERE scheme_id=?1",
        [scheme],
        |r| r.get(0),
    )?;
    let id = Uuid::new_v4().to_string();
    conn.execute("INSERT INTO design_scheme_versions(id,session_id,scheme_id,parent_version_id,version,name,description,requirement,visual_features,layout_description,interaction_description,source_type,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
        params![id,session.id,scheme,parent,number,name,description,requirement,visual_features,layout_description,interaction_description,input.source_type.as_str(),timestamp])?;
    for (ordinal, preview) in input.preview_ids.into_iter().enumerate() {
        conn.execute(
            "INSERT INTO design_previews(version_id,specimen_id,ordinal) VALUES (?1,?2,?3)",
            params![id, preview, ordinal as i64],
        )?;
    }
    bump(conn, session, timestamp)?;
    Ok(id)
}

#[cfg(test)]
mod tests;
