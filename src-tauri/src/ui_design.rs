//! Local, managed storage for manually imported design reference images.
//!
//! The caller must supply the trusted app-data root and authorize any project
//! scope before using this store. Only the local workbench has IPC access.
use std::{
    fs::{self, File, OpenOptions},
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime},
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{metadata::Orientation, ImageDecoder, ImageFormat, ImageReader};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    db::Db,
    error::{AppError, AppResult},
};

pub(crate) mod commands;
mod index_recovery;
pub(crate) mod preview_lifecycle;
mod proposal;

const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_ENCODED: usize = MAX_BYTES.div_ceil(3) * 4;
const MAX_AXIS: u32 = 4096;
const MAX_PIXELS: u64 = 8 * 1024 * 1024;
const MAX_STORE_BYTES: i64 = 256 * 1024 * 1024;
const MAX_ENTRIES: i64 = 1000;
const RECONCILE_SCAN_CAP: usize = 2048;
const ORPHAN_GRACE: Duration = Duration::from_secs(24 * 60 * 60);
static IMPORT: Mutex<()> = Mutex::new(());
const SCHEMA_VERSION: i64 = 3;
const META: &str = "id,title,requirement,file_name,mime,width,height,created_at";
const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS specimens (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        title TEXT NOT NULL,
        requirement TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        byte_count INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS specimens_scope_order
        ON specimens(scope, created_at DESC, id DESC);";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ImportInput {
    pub title: String,
    pub requirement: String,
    pub file_name: String,
    pub base64: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesignMetadata {
    pub id: String,
    pub title: String,
    pub requirement: String,
    pub file_name: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub created_at: String,
}

#[derive(Serialize)]
pub(crate) struct DesignPreview {
    pub mime: String,
    pub base64: String,
}

pub(crate) struct DesignStore {
    directory: PathBuf,
    cleanup_clock: preview_lifecycle::CleanupClock,
}

impl DesignStore {
    pub(crate) fn new(trusted_app_data: &Path) -> Self {
        Self {
            directory: trusted_app_data.join("ui-design-v1"),
            cleanup_clock: Mutex::default(),
        }
    }

    fn open(&self, create: bool) -> AppResult<Option<Connection>> {
        if create {
            fs::create_dir_all(self.directory.parent().ok_or_else(unavailable)?)?;
            match fs::create_dir(&self.directory) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(err) => return Err(err.into()),
            }
        }
        let Some(root) = metadata(&self.directory)? else {
            return Ok(None);
        };
        if !root.is_dir() || is_redirected(&root) {
            return Err(unavailable());
        }

        let index = self.directory.join("index.sqlite3");
        match metadata(&index)? {
            Some(index_meta) if !index_meta.is_file() || is_redirected(&index_meta) => {
                return Err(unavailable());
            }
            None if !create => return Ok(None),
            _ => {}
        }
        let flags = if create {
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
        } else {
            OpenFlags::SQLITE_OPEN_READ_ONLY
        };
        let (mut conn, version) = index_recovery::open(&index, flags)?;
        match version {
            SCHEMA_VERSION => {}
            0..=2 if create => migrate(&mut conn)?,
            1 | 2 => {} // Keep legacy reads available without upgrading on read.
            0 => return Ok(None),
            _ => return Err(unavailable()),
        }
        Ok(Some(conn))
    }

    // Test fixtures exercise legacy library assets without exposing a write IPC.
    #[cfg(test)]
    pub(crate) fn import(
        &self,
        db: &Db,
        project_id: Option<&str>,
        input: ImportInput,
    ) -> AppResult<DesignMetadata> {
        self.import_inner(db, project_id, input, None)
    }

    pub(super) fn stage_preview(
        &self,
        db: &Db,
        project_id: Option<&str>,
        session_id: &str,
        upload_id: &str,
        input: ImportInput,
    ) -> AppResult<DesignMetadata> {
        if !is_managed_id(upload_id) || !is_managed_id(session_id) {
            return Err(validation("暂存会话或上传标识无效"));
        }
        self.import_inner(
            db,
            project_id,
            input,
            Some(preview_lifecycle::Stage {
                session_id,
                upload_id,
            }),
        )
    }

    fn import_inner(
        &self,
        db: &Db,
        project_id: Option<&str>,
        input: ImportInput,
        stage: Option<preview_lifecycle::Stage<'_>>,
    ) -> AppResult<DesignMetadata> {
        let scope = scope_key(project_id)?;
        let title = bounded_text(&input.title, "设计标题", 120, true)?;
        let requirement = bounded_text(&input.requirement, "需求说明", 4000, false)?;
        let file_name = bounded_text(&input.file_name, "文件名", 180, true)?;
        if file_name.contains(['/', '\\', ':']) || file_name.contains(char::is_control) {
            return Err(validation("文件名不能是路径或包含控制字符"));
        }
        if input.base64.is_empty() || input.base64.len() > MAX_ENCODED {
            return Err(validation("请选择不超过 4 MiB 的图片"));
        }
        let _single_import = IMPORT
            .try_lock()
            .map_err(|_| AppError::Overloaded("正在导入另一张设计图片，请稍后重试".into()))?;
        let bytes = STANDARD
            .decode(input.base64)
            .map_err(|_| validation("图片数据不是有效 Base64"))?;
        if bytes.is_empty() || bytes.len() > MAX_BYTES {
            return Err(validation("请选择不超过 4 MiB 的图片"));
        }
        let (mime, ext, width, height) = validate_image(&file_name, &bytes)?;
        let design = DesignMetadata {
            id: Uuid::new_v4().to_string(),
            title,
            requirement,
            file_name,
            mime: mime.into(),
            width,
            height,
            created_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        };

        // Decode before acquiring the main writer. Then serialize authorization and the
        // sidecar commit with project archive/delete operations, including other processes.
        let persist = || self.persist(scope, design, ext, &bytes, stage);
        match project_id {
            Some(id) => db.with_transaction(|conn| {
                authorize_project(conn, id, true)?;
                persist()
            }),
            None => persist(),
        }
    }

    fn persist(
        &self,
        scope: &str,
        design: DesignMetadata,
        ext: &str,
        bytes: &[u8],
        stage: Option<preview_lifecycle::Stage<'_>>,
    ) -> AppResult<DesignMetadata> {
        if stage.is_some() && self.open(false)?.is_none() {
            return Err(AppError::NotFound("请先创建设计会话".into()));
        }
        let hash = stage.map(|_| {
            preview_lifecycle::digest(&[
                design.title.as_bytes(),
                design.requirement.as_bytes(),
                design.file_name.as_bytes(),
                bytes,
            ])
        });
        let mut conn = self.open(true)?.ok_or_else(unavailable)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = chrono::Utc::now().timestamp();
        if let Some((stage, hash)) = stage.zip(hash.as_deref()) {
            if let Some(design) =
                preview_lifecycle::replay_stage(self, &tx, scope, stage, hash, now)?
            {
                tx.commit()?;
                return Ok(design);
            }
        }
        if let Err(err) = self.reconcile(&tx) {
            tracing::warn!(error = %err.category().as_str(), "Could not reconcile design image orphans");
        }
        let (count, total): (i64, i64) = tx.query_row(
            "SELECT COUNT(*), COALESCE(SUM(byte_count), 0) FROM specimens",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if count >= MAX_ENTRIES || total.saturating_add(bytes.len() as i64) > MAX_STORE_BYTES {
            return Err(validation("本机设计方案存储空间已满"));
        }

        let path = self.directory.join(format!("{}.{ext}", design.id));
        let staging = self.directory.join(format!("{}.part", design.id));
        // Never overwrite an existing managed file (including a broken symlink).
        if metadata(&path)?.is_some() {
            return Err(AppError::Conflict("设计方案标识已存在，请重试".into()));
        }
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&staging)?;
        let mut pending = PendingFile(Some(staging));
        let result = file.write_all(bytes).and_then(|()| file.sync_all());
        drop(file); // Windows cannot rename or remove an open file reliably.
        result?;
        fs::rename(pending.0.as_ref().ok_or_else(unavailable)?, &path)?;
        pending.0 = Some(path);
        tx.execute(
            "INSERT INTO specimens
             (id, scope, title, requirement, file_name, mime, width, height, created_at, byte_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                design.id,
                scope,
                design.title,
                design.requirement,
                design.file_name,
                design.mime,
                design.width,
                design.height,
                design.created_at,
                bytes.len() as i64,
            ],
        )?;
        if let Some((stage, hash)) = stage.zip(hash.as_deref()) {
            preview_lifecycle::record_stage(&tx, stage, &design.id, hash, now)?;
        }
        if let Err(err) = tx.commit() {
            // Preserve the image on an ambiguous commit until reconciliation can prove
            // it has no metadata owner. Never turn an uncertain success into image loss.
            match conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM specimens WHERE id = ?1)",
                params![design.id],
                |row| row.get::<_, bool>(0),
            ) {
                Ok(false) => {}
                _ => pending.0 = None,
            }
            return Err(err.into());
        }
        pending.0 = None;
        Ok(design)
    }

    // Called under an immediate SQLite transaction, before staging a new upload.
    // Age and strict UUID filenames prevent this from becoming a general cleanup.
    fn reconcile(&self, conn: &Connection) -> AppResult<()> {
        let now = SystemTime::now();
        let mut has_owner =
            conn.prepare_cached("SELECT EXISTS(SELECT 1 FROM specimens WHERE id = ?1)")?;
        for entry in fs::read_dir(&self.directory)?.take(RECONCILE_SCAN_CAP) {
            let entry = entry?;
            let name = entry.file_name();
            let Some((id, ext)) = name.to_str().and_then(|name| name.split_once('.')) else {
                continue;
            };
            if !matches!(ext, "part" | "png" | "jpg" | "webp") || !is_managed_id(id) {
                continue;
            }
            let Some(info) = metadata(&entry.path())? else {
                continue;
            };
            if !info.is_file() || is_redirected(&info) {
                continue;
            }
            let expired = info
                .modified()
                .ok()
                .and_then(|mtime| now.duration_since(mtime).ok())
                .is_some_and(|age| age >= ORPHAN_GRACE);
            if !expired || has_owner.query_row(params![id], |row| row.get::<_, bool>(0))? {
                continue;
            }
            if let Err(err) = fs::remove_file(entry.path()) {
                tracing::warn!(kind = ?err.kind(), "Could not remove an orphaned design image");
            }
        }
        Ok(())
    }

    pub(crate) fn list(
        &self,
        project_id: Option<&str>,
        limit: Option<u32>,
        offset: Option<u32>,
    ) -> AppResult<Vec<DesignMetadata>> {
        let scope = scope_key(project_id)?;
        let Some(mut conn) = self.open(false)? else {
            return Ok(Vec::new());
        };
        // Pin schema/version and rows to one snapshot across concurrent V2 upgrades.
        let tx = conn.transaction()?;
        let visible = if preview_lifecycle::version(&tx)? == SCHEMA_VERSION {
            "AND NOT EXISTS (SELECT 1 FROM design_preview_staging u WHERE u.specimen_id=specimens.id)"
        } else {
            ""
        };
        let sql = format!(
            "SELECT {META} FROM specimens WHERE scope = ?1 {visible}
             ORDER BY created_at DESC, id DESC LIMIT ?2 OFFSET ?3"
        );
        let mut stmt = tx.prepare(&sql)?;
        let rows = stmt.query_map(
            params![
                scope,
                limit.unwrap_or(50).clamp(1, 100),
                offset.unwrap_or(0)
            ],
            row_metadata,
        )?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(Into::into)
    }

    pub(crate) fn read_preview(
        &self,
        project_id: Option<&str>,
        id: &str,
    ) -> AppResult<DesignPreview> {
        let scope = scope_key(project_id)?;
        let missing = || AppError::NotFound("未找到该设计方案".into());
        if !is_managed_id(id) {
            return Err(missing());
        }
        let mut conn = self.open(false)?.ok_or_else(missing)?;
        let tx = conn.transaction()?;
        let visible = visible_specimen_clause(&tx)?;
        let (mime, byte_count): (String, i64) = tx
            .query_row(
                &format!(
                    "SELECT mime, byte_count FROM specimens WHERE scope = ?1 AND id = ?2 {visible}"
                ),
                params![scope, id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or_else(missing)?;
        tx.commit()?;
        let bytes = self.read_managed_bytes(id, &mime, byte_count)?;
        Ok(DesignPreview {
            mime,
            base64: STANDARD.encode(bytes),
        })
    }

    fn read_managed_bytes(&self, id: &str, mime: &str, byte_count: i64) -> AppResult<Vec<u8>> {
        let root = metadata(&self.directory)?.ok_or_else(unavailable)?;
        if !is_managed_id(id) || !root.is_dir() || is_redirected(&root) {
            return Err(unavailable());
        }
        let ext = mime_extension(mime)?;
        let path = self.directory.join(format!("{id}.{ext}"));
        let meta =
            metadata(&path)?.ok_or_else(|| AppError::NotFound("设计方案图片已丢失".into()))?;
        if !meta.is_file()
            || is_redirected(&meta)
            || !(1..=MAX_BYTES as i64).contains(&byte_count)
            || meta.len() != byte_count as u64
        {
            return Err(unavailable());
        }
        let mut bytes = Vec::with_capacity(byte_count as usize);
        File::open(path)?
            .take(byte_count as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() != byte_count as usize {
            return Err(unavailable());
        }
        Ok(bytes)
    }
}

fn visible_specimen_clause(conn: &Connection) -> AppResult<&'static str> {
    Ok(if preview_lifecycle::version(conn)? == SCHEMA_VERSION {
        "AND NOT EXISTS (SELECT 1 FROM design_preview_staging u WHERE u.specimen_id=specimens.id AND u.state<>'live')"
    } else {
        ""
    })
}

fn mime_extension(mime: &str) -> AppResult<&'static str> {
    match mime {
        "image/png" => Ok("png"),
        "image/jpeg" => Ok("jpg"),
        "image/webp" => Ok("webp"),
        _ => Err(unavailable()),
    }
}

fn migrate(conn: &mut Connection) -> AppResult<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    match version {
        0..=2 => {
            if version == 0 {
                tx.execute_batch(SCHEMA)?;
            }
            if version <= 1 {
                tx.execute_batch(proposal::SCHEMA_V2)?;
            }
            tx.execute_batch(preview_lifecycle::SCHEMA_V3)?;
            tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        }
        SCHEMA_VERSION => {}
        _ => return Err(unavailable()),
    }
    tx.commit()?;
    Ok(())
}

fn authorize_project(conn: &Connection, id: &str, write: bool) -> AppResult<bool> {
    scope_key(Some(id))?;
    let status = conn
        .query_row(
            "SELECT status FROM workspace_projects WHERE id = ?1",
            [id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    match status.as_deref() {
        Some("active") => Ok(false),
        Some("archived") if !write => Ok(true),
        Some("archived") => Err(AppError::Forbidden("归档项目的设计方案只读".into())),
        Some(_) => Err(unavailable()),
        None => Err(AppError::NotFound("未找到所属工作空间项目".into())),
    }
}

fn is_managed_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id)
}

fn metadata(path: &Path) -> AppResult<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(value) => Ok(Some(value)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

fn is_redirected(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return meta.file_attributes() & 0x400 != 0; // FILE_ATTRIBUTE_REPARSE_POINT
    }
    #[cfg(not(windows))]
    meta.file_type().is_symlink()
}

fn scope_key(project_id: Option<&str>) -> AppResult<&str> {
    match project_id {
        None => Ok(""),
        Some(id)
            if !id.is_empty()
                && id.len() <= 200
                && id.trim() == id
                && !id.contains(char::is_control) =>
        {
            Ok(id)
        }
        Some(_) => Err(validation("项目标识无效")),
    }
}

fn bounded_text(value: &str, label: &str, max: usize, required: bool) -> AppResult<String> {
    let value = value.trim();
    if (required && value.is_empty()) || value.chars().take(max + 1).count() > max {
        return Err(validation(&format!("{label}长度无效（上限 {max} 字）")));
    }
    Ok(value.into())
}

fn validate_image(
    file_name: &str,
    bytes: &[u8],
) -> AppResult<(&'static str, &'static str, u32, u32)> {
    let invalid = || validation("图片须为扩展名匹配的 PNG、JPEG 或 WebP");
    let format = image::guess_format(bytes).map_err(|_| invalid())?;
    let extension = Path::new(file_name)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let (mime, ext) = match (format, extension.as_str()) {
        (ImageFormat::Png, "png") => ("image/png", "png"),
        (ImageFormat::Jpeg, "jpg" | "jpeg") => ("image/jpeg", "jpg"),
        (ImageFormat::WebP, "webp") => ("image/webp", "webp"),
        _ => return Err(invalid()),
    };
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_AXIS);
    limits.max_image_height = Some(MAX_AXIS);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| invalid())?;
    let (mut width, mut height) = decoder.dimensions();
    if width == 0
        || height == 0
        || width > MAX_AXIS
        || height > MAX_AXIS
        || u64::from(width) * u64::from(height) > MAX_PIXELS
        || decoder.total_bytes() > 64 * 1024 * 1024
    {
        return Err(validation("图片像素尺寸超过导入上限"));
    }
    if matches!(
        decoder.orientation().unwrap_or(Orientation::NoTransforms),
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    ) {
        std::mem::swap(&mut width, &mut height);
    }
    let mut decoded = vec![0; decoder.total_bytes() as usize];
    decoder
        .read_image(&mut decoded)
        .map_err(|_| validation("图片内容不完整或超过解码上限"))?;
    Ok((mime, ext, width, height))
}

fn row_metadata(row: &Row<'_>) -> rusqlite::Result<DesignMetadata> {
    Ok(DesignMetadata {
        id: row.get(0)?,
        title: row.get(1)?,
        requirement: row.get(2)?,
        file_name: row.get(3)?,
        mime: row.get(4)?,
        width: row.get(5)?,
        height: row.get(6)?,
        created_at: row.get(7)?,
    })
}

struct PendingFile(Option<PathBuf>);

impl Drop for PendingFile {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            if let Err(err) = fs::remove_file(path) {
                tracing::warn!(kind = ?err.kind(), "Could not clean up uncommitted design image");
            }
        }
    }
}

fn validation(message: &str) -> AppError {
    AppError::Validation(message.into())
}

fn unavailable() -> AppError {
    AppError::Unavailable("本机设计方案存储暂不可用".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) static TEST_SERIAL: Mutex<()> = Mutex::new(());

    pub(super) struct Fixture(PathBuf);

    impl Fixture {
        pub(super) fn new() -> Self {
            Self(std::env::temp_dir().join(format!("taskdock-ui-design-{}", Uuid::new_v4())))
        }

        pub(super) fn store(&self) -> DesignStore {
            DesignStore::new(&self.0)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sample() -> ImportInput {
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 3)
            .write_to(&mut png, ImageFormat::Png)
            .unwrap();
        ImportInput {
            title: "设计 1".into(),
            requirement: String::new(),
            file_name: "参考.png".into(),
            base64: STANDARD.encode(png.into_inner()),
        }
    }

    #[test]
    fn persists_original_file_and_metadata_but_never_falls_back_to_another_scope() {
        let _serial = TEST_SERIAL.lock().unwrap();
        let fixture = Fixture::new();
        let store = fixture.store();
        assert!(store.list(None, None, None).unwrap().is_empty());
        assert!(!store.directory.exists());
        let input = sample();
        let original = input.base64.clone();
        let db = Db::open_in_memory().unwrap();
        let project = crate::commands::project_workspace::workspace_project_save_checked_impl(
            &db,
            None,
            "设计测试".into(),
            "development".into(),
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let id = &project.id;
        let design = store.import(&db, Some(id), input).unwrap();
        assert!(matches!(
            store.import(&db, Some("project-one"), sample()),
            Err(AppError::NotFound(_))
        ));
        db.with_transaction(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET status = 'archived' WHERE id = ?1",
                [id],
            )?;
            Ok(())
        })
        .unwrap();
        db.with_conn(|conn| authorize_project(conn, id, false))
            .unwrap();
        assert!(matches!(
            store.import(&db, Some(id), sample()),
            Err(AppError::Forbidden(_))
        ));
        assert_eq!((design.width, design.height), (2, 3));
        assert!(store.directory.join(format!("{}.png", design.id)).is_file());
        let reopened = fixture.store();
        let rows = reopened.list(Some(id), None, None).unwrap();
        assert_eq!(rows[0].id, design.id);
        assert!(reopened.list(None, None, None).unwrap().is_empty());
        assert!(reopened
            .list(Some("project-two"), None, None)
            .unwrap()
            .is_empty());
        assert!(matches!(
            reopened.read_preview(None, &design.id),
            Err(AppError::NotFound(_))
        ));
        let preview = reopened.read_preview(Some(id), &design.id).unwrap();
        assert_eq!(preview.mime, "image/png");
        assert_eq!(preview.base64, original);
    }

    #[test]
    fn sidecar_schema_is_versioned_and_rejects_unknown_newer_data() {
        let _serial = TEST_SERIAL.lock().unwrap();
        let fixture = Fixture::new();
        let store = fixture.store();
        let db = Db::open_in_memory().unwrap();
        assert!(matches!(
            store.import(&db, Some("missing-project"), sample()),
            Err(AppError::NotFound(_))
        ));
        assert!(!store.directory.exists());
        store.import(&db, None, sample()).unwrap();

        let conn = Connection::open(store.directory.join("index.sqlite3")).unwrap();
        let version: i64 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);
        conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1)
            .unwrap();
        assert!(matches!(
            store.list(None, None, None),
            Err(AppError::Unavailable(_))
        ));
        assert!(matches!(
            store.import(&db, None, sample()),
            Err(AppError::Unavailable(_))
        ));
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM specimens", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn refuses_traversal_and_mislabeled_images_without_creating_store() {
        let _serial = TEST_SERIAL.lock().unwrap();
        let fixture = Fixture::new();
        let store = fixture.store();
        let db = Db::open_in_memory().unwrap();
        for file_name in ["../image.png", "not-a-jpeg.jpg", "external.svg"] {
            let mut input = sample();
            input.file_name = file_name.into();
            assert!(matches!(
                store.import(&db, None, input),
                Err(AppError::Validation(_))
            ));
        }
        assert!(matches!(
            store.read_preview(None, "../index.sqlite3"),
            Err(AppError::NotFound(_))
        ));
        assert!(!store.directory.exists());
    }
}
