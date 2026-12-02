//! 可视化资产服务（v85）：图片导入、SHA-256 去重、受控读取、归档。
//!
//! 与 `collab_evidence` 分开：证据是「验收/复现材料」，资产是「可视化内容引用的图片」。
//! 只存元数据与受控路径，原图永不改写；标注层保存在文档 JSON 中。

use std::path::{Path, PathBuf};

use base64::Engine as _;
use rusqlite::{Connection, OptionalExtension};

use crate::error::{AppError, AppResult};

use super::actor::{
    assert_project_scope, assert_workspace_scope, resolve_planning_scope, resolve_workspace_scope,
    write_audit, Actor, Capability,
};
use super::model::{
    AssetContent, VisualAsset, VisualAssetInput, MAX_VISUAL_ASSET_BYTES,
    MAX_VISUAL_ASSET_READ_BYTES, VISUAL_ASSET_EXTS,
};
use super::util::{
    assert_file_in_root, collab_assets_root, new_id, now_iso, sanitize_filename, sha256_file,
    validate_text,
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

/// 资产归属：优先项目根；旧行的根为空时退回计划容器校验。
fn assert_asset_access(
    conn: &Connection,
    actor: &Actor,
    asset: &VisualAsset,
    write: bool,
) -> AppResult<()> {
    if !asset.workspace_project_id.trim().is_empty() {
        let scope = resolve_workspace_scope(conn, &asset.workspace_project_id)?;
        assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
        if write {
            scope.ensure_writable()?;
        }
        Ok(())
    } else {
        assert_project_scope(conn, actor, &asset.project_id)
    }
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

fn assert_document_scope(
    conn: &Connection,
    document_id: Option<&str>,
    project_id: &str,
    workspace_id: &str,
) -> AppResult<()> {
    let Some(document_id) = document_id else {
        return Ok(());
    };
    let owner: Option<(String, String)> = conn
        .query_row(
            "SELECT project_id, COALESCE(workspace_project_id,'') \
             FROM collab_visual_docs WHERE id=?1",
            rusqlite::params![document_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let (owner_plan, owner_workspace) =
        owner.ok_or_else(|| AppError::NotFound("可视化文档不存在".to_string()))?;
    if owner_plan == project_id {
        return Ok(());
    }
    if !workspace_id.is_empty() {
        if owner_workspace == workspace_id {
            return Ok(());
        }
        if owner_workspace.is_empty() {
            if let Ok(scope) = resolve_planning_scope(conn, &owner_plan) {
                if scope.workspace_project_id == workspace_id {
                    return Ok(());
                }
            }
        }
    }
    Err(AppError::Forbidden("可视化文档不属于该项目".to_string()))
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

/// 把源图复制到受控资产目录（`<root>/<project>/<sha12>-<name>`），返回目标路径与原始文件名。
fn copy_into_assets(src: &Path, project_id: &str, sha: &str) -> AppResult<(PathBuf, String)> {
    let dir = dest_dir(project_id);
    std::fs::create_dir_all(&dir)?;
    let base = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("asset")
        .to_string();
    let dest = dir.join(format!("{}-{}", &sha[..12], sanitize_filename(&base)));
    if !dest.exists() {
        std::fs::copy(src, &dest)?;
    }
    // 复制后再校验一次路径，防止符号链接/竞态把文件写到资产根之外。
    assert_file_in_root(&dest, &collab_assets_root(), "可视化资产")?;
    Ok((dest, base))
}

pub fn import_asset(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    input: &VisualAssetInput,
) -> AppResult<VisualAsset> {
    actor.require(Capability::VisualWrite)?;
    let scope = resolve_planning_scope(conn, project_id)?;
    scope.ensure_writable()?;
    assert_project_scope(conn, actor, project_id)?;
    assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
    assert_document_scope(
        conn,
        input.document_id.as_deref(),
        project_id,
        &scope.workspace_project_id,
    )?;

    let source = input.path.trim();
    if source.is_empty() {
        return Err(AppError::Validation("图片路径不能为空".to_string()));
    }
    if source.contains("://") {
        return Err(AppError::Validation("只允许导入本机文件".to_string()));
    }
    let src = Path::new(source);
    let (size, ext) = validate_source_file(src)?;
    let sha = sha256_file(src)?;

    if let Some(existing) = find_by_hash(conn, project_id, &sha)? {
        // 去重：同一项目同一内容只保留一份；归档资产再次导入时恢复为 active。
        if existing.status == "missing" {
            // 文件已随备份丢失/损坏：重新复制一份并把同一行恢复为 active，
            // 不新增重复行（sha 唯一），也不会留下指向空路径的记录。
            let (dest, _) = copy_into_assets(src, project_id, &sha)?;
            conn.execute(
                "UPDATE collab_visual_assets
                 SET path=?2, size_bytes=?3, status='active',
                     document_id=COALESCE(document_id, ?4)
                 WHERE id=?1",
                rusqlite::params![
                    existing.id,
                    dest.to_string_lossy().to_string(),
                    size as i64,
                    input.document_id
                ],
            )?;
            return load_asset(conn, &existing.id);
        }
        if existing.status == "archived"
            || (existing.document_id.is_none() && input.document_id.is_some())
        {
            conn.execute(
                "UPDATE collab_visual_assets SET status='active', document_id=COALESCE(document_id, ?2)
                 WHERE id=?1",
                rusqlite::params![existing.id, input.document_id],
            )?;
            return load_asset(conn, &existing.id);
        }
        return Ok(existing);
    }

    let (dest, base) = copy_into_assets(src, project_id, &sha)?;

    let title = validate_text(
        if input.title.trim().is_empty() {
            base.as_str()
        } else {
            input.title.as_str()
        },
        "资产标题",
        200,
        false,
    )?;
    let row = VisualAsset {
        id: new_id("va"),
        project_id: project_id.to_string(),
        workspace_project_id: scope.workspace_project_id.clone(),
        document_id: input.document_id.clone(),
        title,
        path: dest.to_string_lossy().to_string(),
        sha256: sha,
        size_bytes: size as i64,
        mime: mime_for(&ext).to_string(),
        ext,
        status: "active".to_string(),
        meta_json: "{}".to_string(),
        created_by: actor.id.clone(),
        source: actor.source.clone(),
        created_at: now_iso(),
    };
    conn.execute(
        &format!("INSERT INTO collab_visual_assets ({COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)"),
        rusqlite::params![
            row.id, row.project_id, row.workspace_project_id, row.document_id, row.title,
            row.path, row.sha256, row.size_bytes, row.mime, row.ext, row.status,
            row.meta_json, row.created_by, row.source, row.created_at
        ],
    )?;
    write_audit(
        conn,
        project_id,
        "visual_asset",
        &row.id,
        "import",
        actor,
        None,
        None,
        serde_json::json!({"sha256": row.sha256, "sizeBytes": row.size_bytes, "ext": row.ext}),
    )?;
    Ok(row)
}

pub fn list_assets(
    conn: &Connection,
    actor: &Actor,
    project_id: &str,
    document_id: Option<&str>,
) -> AppResult<Vec<VisualAsset>> {
    actor.require(Capability::VisualRead)?;
    assert_project_scope(conn, actor, project_id)?;
    let scope = resolve_planning_scope(conn, project_id)?;
    assert_workspace_scope(conn, actor, &scope.workspace_project_id)?;
    assert_document_scope(conn, document_id, project_id, &scope.workspace_project_id)?;
    let mut out = Vec::new();
    if let Some(document_id) = document_id {
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLS} FROM collab_visual_assets WHERE project_id=?1 AND document_id=?2 \
             AND status='active' ORDER BY created_at DESC LIMIT 200"
        ))?;
        let rows = stmt.query_map(rusqlite::params![project_id, document_id], map_row)?;
        for row in rows {
            out.push(row?);
        }
    } else {
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLS} FROM collab_visual_assets WHERE project_id=?1 AND status='active' \
             ORDER BY created_at DESC LIMIT 200"
        ))?;
        let rows = stmt.query_map(rusqlite::params![project_id], map_row)?;
        for row in rows {
            out.push(row?);
        }
    }
    Ok(out)
}

/// 受控读取：校验项目归属 + 路径必须位于资产根目录，单次上限 8 MiB。
pub fn read_asset(conn: &Connection, actor: &Actor, asset_id: &str) -> AppResult<AssetContent> {
    actor.require(Capability::VisualRead)?;
    let asset = load_asset(conn, asset_id)?;
    assert_asset_access(conn, actor, &asset, false)?;
    if asset.status == "missing" || asset.path.trim().is_empty() {
        return Err(AppError::NotFound(
            "图片文件未随备份恢复或已丢失，请重新导入该图片".to_string(),
        ));
    }
    let path = assert_file_in_root(Path::new(&asset.path), &collab_assets_root(), "可视化资产")?;
    let meta = std::fs::metadata(&path)?;
    if meta.len() > MAX_VISUAL_ASSET_READ_BYTES {
        return Err(AppError::Validation(
            "图片超过 8 MiB 在线预览上限；请先压缩后再导入".to_string(),
        ));
    }
    let bytes = std::fs::read(&path)?;
    Ok(AssetContent {
        id: asset.id,
        mime: asset.mime.clone(),
        size_bytes: asset.size_bytes,
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

pub fn archive_asset(conn: &Connection, actor: &Actor, asset_id: &str) -> AppResult<VisualAsset> {
    actor.require(Capability::VisualWrite)?;
    let asset = load_asset(conn, asset_id)?;
    assert_asset_access(conn, actor, &asset, true)?;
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
