//! 可视化资产服务（v85）：图片导入、SHA-256 去重、受控读取、归档。
//!
//! 与 `collab_evidence` 分开：证据是「验收/复现材料」，资产是「可视化内容引用的图片」。
//! 只存元数据与受控路径，原图永不改写；标注层保存在文档 JSON 中。

use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use image::{metadata::Orientation, ImageDecoder};
use rusqlite::{Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};

use super::actor::{
    assert_project_scope, assert_workspace_scope, conceal_object_existence, resolve_planning_scope,
    resolve_workspace_scope, write_audit, Actor, ActorKind, Capability,
};
use super::model::{
    AnnotationReplacement, AssetContent, VisualAsset, VisualAssetInput, VisualDocument,
    VisualInput, VisualPatch, MAX_VISUAL_ASSET_BYTES, MAX_VISUAL_ASSET_READ_BYTES,
    MAX_VISUAL_DOCUMENT_ASSET_BYTES, VISUAL_ASSET_EXTS,
};
use super::util::{
    assert_file_in_root, collab_assets_root, new_id, now_iso, sanitize_filename, validate_text,
};

const COLS: &str = "id, project_id, workspace_project_id, document_id, title, path, sha256, \
size_bytes, mime, ext, status, meta_json, created_by, source, created_at";

fn mime_for(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    }
}

fn map_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<VisualAsset> {
    Ok(VisualAsset {
        id: r.get(0)?,
        project_id: r.get(1)?,
        workspace_project_id: r.get(2)?,
        document_id: r.get(3)?,
        title: r.get(4)?,
        path: r.get(5)?,
        sha256: r.get(6)?,
        size_bytes: r.get(7)?,
        mime: r.get(8)?,
        ext: r.get(9)?,
        status: r.get(10)?,
        meta_json: r.get(11)?,
        created_by: r.get(12)?,
        source: r.get(13)?,
        created_at: r.get(14)?,
    })
}

fn load_asset(conn: &Connection, id: &str) -> AppResult<VisualAsset> {
    conn.query_row(
        &format!("SELECT {COLS} FROM collab_visual_assets WHERE id=?1"),
        rusqlite::params![id],
        map_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("可视化资产不存在".to_string()))
}

/// Both the storage plan and its mapped root must agree. An old blank root
/// is derived from the plan; a mismatched explicit root grants no access.
fn assert_asset_access(
    conn: &Connection,
    actor: &Actor,
    asset: &VisualAsset,
    write: bool,
) -> AppResult<()> {
    assert_project_scope(conn, actor, &asset.project_id)?;
    let root: String = conn.query_row(
        "SELECT workspace_project_id FROM planning_projects WHERE id=?1",
        [&asset.project_id],
        |row| row.get(0),
    )?;
    if !asset.workspace_project_id.is_empty() && asset.workspace_project_id != root {
        return Err(AppError::Forbidden("图片资产的项目归属不一致".into()));
    }
    if !root.is_empty() {
        assert_workspace_scope(conn, actor, &root)?;
    }
    if write {
        resolve_planning_scope(conn, &asset.project_id)?.ensure_writable()?;
    }
    Ok(())
}

fn accessible_asset(
    conn: &Connection,
    actor: &Actor,
    id: &str,
    project_id: Option<&str>,
    write: bool,
) -> AppResult<VisualAsset> {
    conceal_object_existence(
        actor,
        (|| {
            let asset = load_asset(conn, id)?;
            if project_id.is_some_and(|project| project != asset.project_id) {
                return Err(AppError::Forbidden("图片资产不属于该项目".into()));
            }
            assert_asset_access(conn, actor, &asset, write)?;
            Ok(asset)
        })(),
    )
}

pub(crate) fn validate_references(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    references: impl IntoIterator<Item = (String, bool)>,
) -> AppResult<()> {
    let mut references = references.into_iter().peekable();
    if references.peek().is_none() {
        return Ok(());
    }
    actor.require(Capability::VisualRead)?;
    conceal_object_existence(
        actor,
        (|| {
            let mut remaining = MAX_VISUAL_DOCUMENT_ASSET_BYTES;
            let mut planned = Vec::new();
            for (id, allow_archived) in references {
                let asset = accessible_asset(conn, actor, &id, Some(project_id), false)?;
                if asset.status == "archived" && !allow_archived {
                    return Err(AppError::Forbidden("不能新增对已归档图片的引用".into()));
                }
                let image = ImageReadPlan::open(&asset)?;
                remaining = remaining.checked_sub(image.len).ok_or_else(|| {
                    let mib = MAX_VISUAL_DOCUMENT_ASSET_BYTES / (1024 * 1024);
                    AppError::Validation(format!("图片资产完整性校验总预算超过 {mib} MiB"))
                })?;
                planned.push((asset, image));
            }
            // No file data is read until every permitted reference fits the total budget.
            for (asset, image) in planned {
                image.verify(&asset)?;
            }
            Ok(())
        })(),
    )
}

fn find_by_hash(conn: &Connection, project_id: &str, sha: &str) -> AppResult<Option<VisualAsset>> {
    let asset = conn
        .query_row(
            &format!(
                "SELECT {COLS} FROM collab_visual_assets WHERE project_id=?1 AND sha256=?2 LIMIT 1"
            ),
            rusqlite::params![project_id, sha],
            map_row,
        )
        .optional()?;
    Ok(asset)
}

fn dest_dir(project_id: &str) -> PathBuf {
    collab_assets_root().join(sanitize_filename(project_id))
}

fn document_in_plan(
    conn: &Connection,
    actor: &Actor,
    document_id: &str,
    project_id: &str,
    write: bool,
) -> AppResult<VisualDocument> {
    conceal_object_existence(
        actor,
        (|| {
            let doc = super::visual::load_accessible_document(conn, actor, document_id, write)?;
            if doc.project_id != project_id {
                return Err(AppError::Forbidden("可视化文档不属于该项目".into()));
            }
            if write {
                super::visual::ensure_document_writable(&doc)?;
            }
            Ok(doc)
        })(),
    )
}

fn validate_source_file(path: &Path) -> AppResult<(u64, String)> {
    let meta = std::fs::metadata(path)
        .map_err(|_| AppError::Validation("图片文件不存在或不可访问".to_string()))?;
    if !meta.is_file() {
        return Err(AppError::Validation("图片必须是普通文件".to_string()));
    }
    if meta.len() == 0 {
        return Err(AppError::Validation("图片文件为空".to_string()));
    }
    if meta.len() > MAX_VISUAL_ASSET_BYTES {
        return Err(AppError::Validation(
            "图片超过 8 MiB 上限；请压缩后再导入（与在线预览上限一致）".to_string(),
        ));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !VISUAL_ASSET_EXTS.contains(&ext.as_str()) {
        return Err(AppError::Validation(format!(
            "不支持的图片类型：{ext}（允许 {}）",
            VISUAL_ASSET_EXTS.join("/")
        )));
    }
    Ok((meta.len(), ext))
}

/// Tracks only exclusively-created files. The transaction *owner* must commit this
/// guard after the outer SQLite COMMIT (not after a nested savepoint). Dropping
/// it on a database/audit/commit error removes new files, never reused assets.
#[derive(Default)]
pub struct PendingVisualFiles {
    paths: Vec<PathBuf>,
}

impl PendingVisualFiles {
    pub(crate) fn track_created(&mut self, path: PathBuf) { self.paths.push(path); }

    pub fn commit(mut self) {
        self.paths.clear();
    }
}

impl Drop for PendingVisualFiles {
    fn drop(&mut self) {
        for path in self.paths.drain(..) {
            if let Err(err) = std::fs::remove_file(&path) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(error = %err.kind(), "Could not roll back new visual asset file");
                }
            }
        }
    }
}

const MAX_IMAGE_AXIS: u32 = 16_384;
const MAX_IMAGE_PIXELS: u64 = 40_000_000;

pub(crate) fn image_dimensions(bytes: &[u8]) -> AppResult<(image::ImageFormat, u32, u32)> {
    let err = || AppError::Validation("图片编码无效或不受支持".to_string());
    let reader = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| err())?;
    let format = reader.format().ok_or_else(err)?;
    if !matches!(
        format,
        image::ImageFormat::Png
            | image::ImageFormat::Jpeg
            | image::ImageFormat::WebP
            | image::ImageFormat::Gif
    ) {
        return Err(err());
    }
    let mut decoder = reader.into_decoder().map_err(|_| err())?;
    let (mut w, mut h) = decoder.dimensions();
    if matches!(
        decoder.orientation().unwrap_or(Orientation::NoTransforms),
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    ) {
        // WebView displays EXIF-oriented images; annotations use those axes.
        std::mem::swap(&mut w, &mut h);
    }
    if w == 0
        || h == 0
        || w > MAX_IMAGE_AXIS
        || h > MAX_IMAGE_AXIS
        || u64::from(w) * u64::from(h) > MAX_IMAGE_PIXELS
    {
        return Err(AppError::Validation("图片像素尺寸超过导入上限".to_string()));
    }
    Ok((format, w, h))
}

fn format_matches_extension(format: image::ImageFormat, ext: &str) -> bool {
    matches!(
        (ext, format),
        ("png", image::ImageFormat::Png)
            | ("jpg" | "jpeg", image::ImageFormat::Jpeg)
            | ("webp", image::ImageFormat::WebP)
            | ("gif", image::ImageFormat::Gif)
    )
}

pub(crate) struct PreparedVisualImage {
    filename: String,
    bytes: Vec<u8>,
    ext: String,
    width: u32,
    height: u32,
    sha: String,
}

impl PreparedVisualImage {
    /// Validate and hash the same bounded bytes later written to disk. Desktop
    /// callers can prepare the image before opening the single-writer transaction.
    pub(crate) fn from_bytes(filename: &str, bytes: Vec<u8>) -> AppResult<Self> {
        if filename.is_empty()
            || filename.contains(['/', '\\', ':'])
            || filename.contains(char::is_control)
        {
            return Err(AppError::Validation("图片文件名无效".to_string()));
        }
        if bytes.is_empty() || bytes.len() as u64 > MAX_VISUAL_ASSET_BYTES {
            return Err(AppError::Validation(
                "图片为空或超过 8 MiB 上限".to_string(),
            ));
        }
        let (format, width, height) = image_dimensions(&bytes)?;
        let ext = Path::new(filename)
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !format_matches_extension(format, &ext) {
            return Err(AppError::Validation(
                "图片扩展名与真实编码不一致".to_string(),
            ));
        }
        let mut reader = image::ImageReader::with_format(Cursor::new(&bytes), format);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(MAX_IMAGE_AXIS);
        limits.max_image_height = Some(MAX_IMAGE_AXIS);
        limits.max_alloc = Some(160 * 1024 * 1024);
        reader.limits(limits);
        reader
            .decode()
            .map_err(|_| AppError::Validation("图片内容不完整或超过解码上限".to_string()))?;
        let sha = format!("{:x}", Sha256::digest(&bytes));
        Ok(Self {
            filename: filename.to_string(),
            bytes,
            ext,
            width,
            height,
            sha,
        })
    }

    pub(crate) fn evidence_parts(&self) -> (&str, &[u8], &str, &str, &str) {
        (&self.filename, &self.bytes, &self.ext, mime_for(&self.ext), &self.sha)
    }

    pub(crate) fn preview(&self) -> AssetContent {
        AssetContent {
            id: self.sha.clone(),
            sha256: self.sha.clone(),
            mime: mime_for(&self.ext).to_string(),
            size_bytes: self.bytes.len() as i64,
            width: Some(self.width),
            height: Some(self.height),
            base64: base64::engine::general_purpose::STANDARD.encode(&self.bytes),
        }
    }

    pub(crate) fn from_path(raw: &str) -> AppResult<Self> {
        let path = Path::new(raw.trim());
        if !path.is_absolute() || raw.contains("://") {
            return Err(AppError::Validation("请选择本机图片文件".to_string()));
        }
        validate_source_file(path)?;
        let filename = path
            .file_name()
            .and_then(|v| v.to_str())
            .ok_or_else(|| AppError::Validation("图片文件名无效".to_string()))?;
        let mut bytes = Vec::new();
        std::fs::File::open(path)?
            .take(MAX_VISUAL_ASSET_BYTES + 1)
            .read_to_end(&mut bytes)?;
        Self::from_bytes(filename, bytes)
    }
}

fn write_pending_image(
    project_id: &str,
    image: &PreparedVisualImage,
    files: &mut PendingVisualFiles,
) -> AppResult<String> {
    let root = collab_assets_root();
    let dir = dest_dir(project_id);
    std::fs::create_dir_all(&dir)?;
    let root = root.canonicalize()?;
    let dir = dir.canonicalize()?;
    if !dir.starts_with(&root) || dir == root {
        return Err(AppError::Validation("图片资产超出允许目录".to_string()));
    }
    // A new content file has an exclusive, unguessable name. We never overwrite
    // a pre-existing path, including when another transaction imported this SHA.
    let path = dir.join(format!("{}.{}", new_id("image"), image.ext));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    files.paths.push(path.clone());
    file.write_all(&image.bytes)?;
    file.sync_all()?;
    Ok(path.to_string_lossy().into_owned())
}

fn require_write_transaction(conn: &Connection) -> AppResult<()> {
    if conn.is_autocommit() {
        return Err(AppError::Validation("图片导入必须在事务中执行".into()));
    }
    Ok(())
}

fn writable_plan(
    conn: &Connection,
    actor: &Actor,
    plan: &str,
) -> AppResult<super::model::VisualScope> {
    actor.require(Capability::VisualWrite)?;
    conceal_object_existence(actor, assert_project_scope(conn, actor, plan))?;
    let scope = resolve_planning_scope(conn, plan)?;
    conceal_object_existence(
        actor,
        assert_workspace_scope(conn, actor, &scope.workspace_project_id),
    )?;
    scope.ensure_writable()?;
    Ok(scope)
}

#[allow(clippy::too_many_arguments)]
fn store_prepared(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    workspace_project_id: &str,
    document_id: Option<&str>,
    title: &str,
    image: &PreparedVisualImage,
    files: &mut PendingVisualFiles,
) -> AppResult<VisualAsset> {
    require_write_transaction(conn)?;
    let name: String = image.filename.chars().take(200).collect();
    let title = validate_text(
        if title.trim().is_empty() {
            &name
        } else {
            title
        },
        "资产标题",
        200,
        false,
    )?;
    let meta = serde_json::json!({"width": image.width, "height": image.height}).to_string();
    let size = image.bytes.len() as i64;
    let id;
    if let Some(asset) = find_by_hash(conn, project_id, &image.sha)? {
        assert_asset_access(conn, actor, &asset, true)?;
        // Only reuse bytes proven identical, not stale rows or modified disk files.
        let existing_file = read_verified_image(&asset).ok().map(|image| image.bytes);
        let path = if existing_file.as_deref() == Some(image.bytes.as_slice()) {
            asset.path
        } else {
            write_pending_image(project_id, image, files)?
        };
        id = asset.id;
        conn.execute(
            "UPDATE collab_visual_assets SET document_id=COALESCE(document_id,?2),
             status=CASE WHEN status='archived' THEN status ELSE 'active' END,
             path=?3,size_bytes=?4,meta_json=?5,mime=?6,ext=?7 WHERE id=?1",
            rusqlite::params![
                id,
                document_id,
                path,
                size,
                meta,
                mime_for(&image.ext),
                image.ext
            ],
        )?;
    } else {
        id = new_id("va");
        let path = write_pending_image(project_id, image, files)?;
        conn.execute(
            &format!("INSERT INTO collab_visual_assets ({COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'active',?11,?12,?13,?14)"),
            rusqlite::params![id, project_id, workspace_project_id, document_id, title,
                path, image.sha, size, mime_for(&image.ext), image.ext, meta,
                actor.id, actor.source, now_iso()],
        )?;
    }
    write_audit(
        conn,
        project_id,
        "visual_asset",
        &id,
        "import",
        actor,
        None,
        None,
        serde_json::json!({"documentId":document_id,"sha256":image.sha,"sizeBytes":size,"ext":image.ext}),
    )?;
    load_asset(conn, &id)
}

/// The canonical asset row is staged before validating the initial document,
/// then its optional first-document anchor is filled before outer COMMIT.
#[allow(clippy::too_many_arguments)]
pub(crate) fn create_image_document(
    conn: &Connection,
    actor: &Actor,
    workspace_project_id: &str,
    planning_project_id: Option<&str>,
    title: &str,
    description: &str,
    kind: &str,
    plan_id: Option<&str>,
    image: PreparedVisualImage,
    files: &mut PendingVisualFiles,
) -> AppResult<VisualDocument> {
    require_write_transaction(conn)?;
    actor.require(Capability::VisualWrite)?;
    conceal_object_existence(
        actor,
        assert_workspace_scope(conn, actor, workspace_project_id),
    )?;
    let scope = resolve_workspace_scope(conn, workspace_project_id)?;
    scope.ensure_writable()?;
    if !matches!(kind, "static_image" | "bug_annotation") {
        return Err(AppError::Validation("图片文档类型无效".into()));
    }
    let planning_id = planning_project_id.unwrap_or(&scope.planning_project_id);
    let storage = writable_plan(conn, actor, planning_id)?;
    if storage.workspace_project_id != workspace_project_id {
        return conceal_object_existence(
            actor,
            Err(AppError::Forbidden("图片文档与计划不属于同一项目".into())),
        );
    }
    let asset = store_prepared(
        conn,
        actor,
        planning_id,
        workspace_project_id,
        None,
        "",
        &image,
        files,
    )?;
    let content = serde_json::json!({
        "assetId": asset.id, "width": image.width, "height": image.height, "annotations": [],
    });
    let doc = super::visual::create_document_in_workspace(
        conn,
        actor,
        workspace_project_id,
        planning_project_id,
        &VisualInput {
            title: title.into(),
            description: description.into(),
            kind: kind.into(),
            source_format: "json".into(),
            source_content: content.to_string(),
            plan_id: plan_id.map(str::to_string),
            preview_asset: None,
            authoring_mode: (actor.kind == ActorKind::Ui).then(|| "imported".into()),
        },
    )?;
    conn.execute(
        "UPDATE collab_visual_assets SET document_id=COALESCE(document_id,?2) WHERE id=?1",
        rusqlite::params![asset.id, doc.id],
    )?;
    Ok(doc)
}

pub(crate) fn import_asset(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    input: &VisualAssetInput,
    image: &PreparedVisualImage,
    files: &mut PendingVisualFiles,
) -> AppResult<VisualAsset> {
    if actor.kind == ActorKind::Agent {
        return Err(AppError::Forbidden("外部 Agent 不允许导入本机路径".into()));
    }
    let scope = writable_plan(conn, actor, project_id)?;
    if let Some(id) = input.document_id.as_deref() {
        document_in_plan(conn, actor, id, project_id, true)?;
    }
    store_prepared(
        conn,
        actor,
        project_id,
        &scope.workspace_project_id,
        input.document_id.as_deref(),
        &input.title,
        image,
        files,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn replace_image(
    conn: &Connection,
    id: &str,
    expected_revision: i64,
    patch: &VisualPatch,
    expected_sha: &str,
    change_summary: Option<&str>,
    annotation_policy: Option<AnnotationReplacement>,
    image: &PreparedVisualImage,
    files: &mut PendingVisualFiles,
) -> AppResult<VisualDocument> {
    require_write_transaction(conn)?;
    let actor = Actor::ui();
    let current = super::visual::load_accessible_document(conn, &actor, id, true)?;
    super::visual::ensure_document_writable(&current)?;
    if !matches!(current.kind.as_str(), "static_image" | "bug_annotation") {
        return Err(AppError::Validation(
            "只有图片或标注文档可以替换原图".into(),
        ));
    }
    if current.revision != expected_revision {
        return Err(AppError::Conflict("文档已变更，请刷新后重试".into()));
    }
    if image.sha != expected_sha {
        return Err(AppError::Conflict(
            "本机图片自预览后已经变化，请重新选择".into(),
        ));
    }
    let scope = writable_plan(conn, &actor, &current.project_id)?;
    let saved: serde_json::Value = serde_json::from_str(&current.source_content)?;
    let old_id = ["assetId", "asset", "image"]
        .iter()
        .find_map(|key| saved.get(key).and_then(serde_json::Value::as_str))
        .filter(|value| value.starts_with("va_"))
        .or_else(|| {
            current
                .preview_asset
                .as_deref()
                .filter(|value| value.starts_with("va_"))
        });
    let same = old_id
        .map(|asset_id| accessible_asset(conn, &actor, asset_id, Some(&current.project_id), false))
        .and_then(Result::ok)
        .is_some_and(|asset| asset.sha256 == image.sha);
    let mut content: serde_json::Value = if let Some(raw) = patch.source_content.as_deref() {
        serde_json::from_str(raw)?
    } else {
        saved.clone()
    };
    let has_annotations = |dsl: &serde_json::Value| -> bool {
        dsl.get("annotations")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|items| !items.is_empty())
    };
    if current.kind == "bug_annotation"
        && !same
        && annotation_policy.is_none()
        && (has_annotations(&saved) || has_annotations(&content))
    {
        return Err(AppError::Validation(
            "替换不同的图片时，请选择清空或保留标注".into(),
        ));
    }
    let object = content
        .as_object_mut()
        .ok_or_else(|| AppError::Validation("图片文档内容必须为 JSON 对象".into()))?;
    if !same
        && patch.source_content.is_none()
        && annotation_policy == Some(AnnotationReplacement::Clear)
    {
        object.insert("annotations".into(), serde_json::json!([]));
    }
    let asset = store_prepared(
        conn,
        &actor,
        &current.project_id,
        &scope.workspace_project_id,
        Some(id),
        "",
        image,
        files,
    )?;
    object.remove("asset");
    object.remove("image");
    object.insert("assetId".into(), serde_json::json!(asset.id));
    object.insert("width".into(), serde_json::json!(image.width));
    object.insert("height".into(), serde_json::json!(image.height));
    let mut patch = patch.clone();
    patch.source_content = Some(content.to_string());
    patch.source_format = Some("json".into());
    patch.preview_asset = Some(String::new());
    super::visual::update_document(
        conn,
        &actor,
        id,
        expected_revision,
        &patch,
        change_summary.unwrap_or("替换原图"),
    )
}

pub fn list_assets(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    document_id: Option<&str>,
) -> AppResult<Vec<VisualAsset>> {
    actor.require(Capability::VisualRead)?;
    conceal_object_existence(actor, assert_project_scope(conn, actor, project_id))?;
    let workspace_id: String = conn.query_row(
        "SELECT workspace_project_id FROM planning_projects WHERE id=?1",
        [project_id],
        |row| row.get(0),
    )?;
    if !workspace_id.is_empty() {
        conceal_object_existence(actor, assert_workspace_scope(conn, actor, &workspace_id))?;
    }
    let mut out = Vec::new();
    if let Some(document_id) = document_id {
        let doc = document_in_plan(conn, actor, document_id, project_id, false)?;
        let canonical = if matches!(doc.kind.as_str(), "static_image" | "bug_annotation") {
            serde_json::from_str::<serde_json::Value>(&doc.source_content)
                .ok()
                .and_then(|v| {
                    ["assetId", "asset", "image"].iter().find_map(|key| {
                        v.get(key)
                            .and_then(|v| v.as_str())
                            .filter(|value| value.starts_with("va_"))
                            .map(str::to_owned)
                    })
                })
                .or_else(|| {
                    doc.preview_asset
                        .clone()
                        .filter(|value| value.starts_with("va_"))
                })
        } else {
            None
        };
        // Current image reference wins, including SHA-shared and legacy rows.
        // The sheet/project boundary still applies even to an arbitrary DSL ID.
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLS} FROM collab_visual_assets WHERE project_id=?1
             AND ((id=?3 AND status IN ('active','archived')) OR (document_id=?2 AND status='active'))
             ORDER BY (id IS ?3) DESC, created_at DESC LIMIT 200"
        ))?;
        let rows = stmt.query_map(
            rusqlite::params![doc.project_id, document_id, canonical],
            map_row,
        )?;
        for row in rows {
            let row = row?;
            if row.workspace_project_id.is_empty() || row.workspace_project_id == workspace_id {
                out.push(row);
            }
        }
    } else {
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLS} FROM collab_visual_assets WHERE project_id=?1 AND status='active' \
             ORDER BY created_at DESC LIMIT 200"
        ))?;
        let rows = stmt.query_map(rusqlite::params![project_id], map_row)?;
        for row in rows {
            let row = row?;
            if row.workspace_project_id.is_empty() || row.workspace_project_id == workspace_id {
                out.push(row);
            }
        }
    }
    Ok(out)
}

struct VerifiedImage {
    bytes: Vec<u8>,
    width: u32,
    height: u32,
}

/// Hold the opened regular-file handle from metadata preflight to the actual read.
/// Replacing the path cannot swap in a different file between these phases.
struct ImageReadPlan {
    file: File,
    len: u64,
}

fn integrity_diagnostic(asset: &VisualAsset, reason: &'static str) {
    tracing::warn!(
        code = "VISUAL_ASSET_INTEGRITY",
        asset_id = %asset.id,
        project_id = %asset.project_id,
        reason,
        "Visual asset failed integrity verification"
    );
}

fn missing_image() -> AppError {
    AppError::NotFound("图片文件未随备份恢复或已丢失，请重新导入该图片".into())
}

fn invalid_image() -> AppError {
    AppError::Validation("图片完整性校验失败，请重新导入原图".into())
}

impl ImageReadPlan {
    /// Call only after verifying asset scope and permissions. No content is read here.
    fn open(asset: &VisualAsset) -> AppResult<Self> {
        if !matches!(asset.status.as_str(), "active" | "archived") {
            return Err(missing_image());
        }
        let inaccessible = |_| {
            integrity_diagnostic(asset, "invalid_or_missing_path");
            missing_image()
        };
        let path = assert_file_in_root(Path::new(&asset.path), &collab_assets_root(), "可视化资产")
            .map_err(inaccessible)?;
        let file = File::open(path).map_err(|_| {
            integrity_diagnostic(asset, "open_failed");
            missing_image()
        })?;
        let meta = file.metadata().map_err(|_| {
            integrity_diagnostic(asset, "metadata_failed");
            missing_image()
        })?;
        if !meta.is_file() {
            integrity_diagnostic(asset, "not_a_regular_file");
            return Err(missing_image());
        }
        let len = meta.len();
        if len > MAX_VISUAL_ASSET_READ_BYTES {
            integrity_diagnostic(asset, "file_too_large");
            return Err(invalid_image());
        }
        Ok(Self { file, len })
    }

    fn verify(mut self, asset: &VisualAsset) -> AppResult<VerifiedImage> {
        let len = self.len;
        let validate_length = |file: &File| {
            if file.metadata().is_ok_and(|meta| meta.len() == len) {
                Ok(())
            } else {
                integrity_diagnostic(asset, "length_changed");
                Err(invalid_image())
            }
        };
        validate_length(&self.file)?;
        let mut bytes = vec![0; self.len as usize];
        // Read no more than the preflight allocation, not even an overflow probe byte.
        tracing::trace!(target: "task_dock_lib::visual_asset_io", planned_bytes = len, "reading managed image bytes");
        self.file.read_exact(&mut bytes).map_err(|error| {
            integrity_diagnostic(asset, "bounded_read_failed");
            if error.kind() == std::io::ErrorKind::UnexpectedEof {
                invalid_image()
            } else {
                missing_image()
            }
        })?;
        validate_length(&self.file)?;
        let actual_sha = format!("{:x}", Sha256::digest(&bytes));
        if !actual_sha.eq_ignore_ascii_case(&asset.sha256) {
            integrity_diagnostic(asset, "sha256_mismatch");
            return Err(invalid_image());
        }
        let (format, width, height) = image_dimensions(&bytes).map_err(|_| {
            integrity_diagnostic(asset, "invalid_encoding");
            invalid_image()
        })?;
        if !format_matches_extension(format, &asset.ext) || asset.mime != mime_for(&asset.ext) {
            integrity_diagnostic(asset, "encoding_mismatch");
            return Err(invalid_image());
        }
        Ok(VerifiedImage { bytes, width, height })
    }
}

/// Verify and return the same exact bytes for standalone asset reads/deduplication.
fn read_verified_image(asset: &VisualAsset) -> AppResult<VerifiedImage> {
    ImageReadPlan::open(asset)?.verify(asset)
}

/// Legacy archived images remain readable by ID. An optional document
/// context verifies storage scope as well as the caller's permission.
pub fn read_asset(
    conn: &Connection,
    actor: &Actor,
    asset_id: &str,
    document_id: Option<&str>,
) -> AppResult<AssetContent> {
    actor.require(Capability::VisualRead)?;
    conceal_object_existence(
        actor,
        (|| {
            let doc = document_id
                .map(|id| super::visual::load_accessible_document(conn, actor, id, false))
                .transpose()?;
            let asset = accessible_asset(
                conn,
                actor,
                asset_id,
                doc.as_ref().map(|d| d.project_id.as_str()),
                false,
            )?;
            let image = read_verified_image(&asset)?;
            Ok(AssetContent {
                id: asset.id,
                sha256: asset.sha256,
                mime: asset.mime,
                size_bytes: image.bytes.len() as i64,
                width: Some(image.width),
                height: Some(image.height),
                base64: base64::engine::general_purpose::STANDARD.encode(image.bytes),
            })
        })(),
    )
}

pub fn archive_asset(conn: &Connection, actor: &Actor, asset_id: &str) -> AppResult<VisualAsset> {
    actor.require(Capability::VisualWrite)?;
    let asset = accessible_asset(conn, actor, asset_id, None, true)?;
    if asset.status == "archived" {
        return Ok(asset);
    }
    conn.execute(
        "UPDATE collab_visual_assets SET status='archived' WHERE id=?1",
        rusqlite::params![asset_id],
    )?;
    write_audit(
        conn,
        &asset.project_id,
        "visual_asset",
        asset_id,
        "archive",
        actor,
        None,
        None,
        serde_json::json!({}),
    )?;
    load_asset(conn, asset_id)
}

/// 资产路径解析（内部使用）：只允许资产根目录内的普通文件。
pub fn resolve_asset_path(conn: &Connection, asset_id: &str) -> AppResult<PathBuf> {
    let asset = load_asset(conn, asset_id)?;
    if asset.status == "missing" || asset.path.trim().is_empty() {
        return Err(AppError::NotFound(
            "图片文件未随备份恢复或已丢失，请重新导入该图片".to_string(),
        ));
    }
    assert_file_in_root(Path::new(&asset.path), &collab_assets_root(), "可视化资产")
}
