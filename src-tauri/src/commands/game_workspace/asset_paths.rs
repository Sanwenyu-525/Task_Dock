//! 桌面资源路径诊断与保留登记身份的重新定位；不对 Agent 入口暴露文件探测。

use super::*;
use std::io::ErrorKind;

fn path_state(mut asset: GameAsset, status: GameAssetPathStatus, message: &str) -> GameAsset {
    asset.path_exists = status == GameAssetPathStatus::Available;
    asset.path_status = Some(status);
    asset.path_status_message = (!message.is_empty()).then(|| message.to_string());
    asset
}

fn path_error(asset: GameAsset, error: std::io::Error) -> GameAsset {
    match error.kind() {
        ErrorKind::NotFound => path_state(asset, GameAssetPathStatus::Missing, "登记文件不存在"),
        ErrorKind::PermissionDenied => path_state(
            asset,
            GameAssetPathStatus::Inaccessible,
            "没有权限访问登记路径",
        ),
        _ => path_state(
            asset,
            GameAssetPathStatus::Inaccessible,
            "登记路径暂时无法访问，请检查磁盘或网络连接后刷新",
        ),
    }
}

pub(crate) fn canonical_project_root(root: Option<&Path>) -> Option<PathBuf> {
    root.filter(|path| path.is_absolute())?
        .canonicalize()
        .ok()
        .filter(|path| path.is_dir())
}

pub(crate) fn resolve_asset_path(
    mut asset: GameAsset,
    root: Option<&Path>,
    canonical_root: Option<&Path>,
) -> GameAsset {
    let relative = !Path::new(&asset.path).is_absolute();
    let guard_root = if relative {
        // 相对登记不能借用应用工作目录，也不能跟随链接离开项目。
        let reference = match validate_game_asset_relative_path(&asset.path) {
            Ok(reference) => reference,
            Err(_) => {
                return path_state(asset, GameAssetPathStatus::Unresolved, "资源相对引用无效")
            }
        };
        let Some(root) = root.filter(|root| root.is_absolute()) else {
            return path_state(
                asset,
                GameAssetPathStatus::Unresolved,
                "项目未设置有效根目录",
            );
        };
        asset.path = root.join(&reference).to_string_lossy().into_owned();
        asset.relative_path = reference;
        asset.location = "inside".into();
        match canonical_root {
            Some(root) => Some(root),
            None => {
                return path_state(
                    asset,
                    GameAssetPathStatus::Unresolved,
                    "项目根目录不可用，无法解析相对引用",
                )
            }
        }
    } else {
        None
    };
    let resolved = match Path::new(&asset.path).canonicalize() {
        Ok(path) => path,
        Err(error) => {
            if !relative {
                (asset.relative_path, asset.location) =
                    rel_and_location(root, Path::new(&asset.path));
            }
            return path_error(asset, error);
        }
    };
    if let Some(root) = guard_root {
        if !resolved
            .strip_prefix(root)
            .is_ok_and(|path| !path.as_os_str().is_empty())
        {
            asset.location = "outside".into();
            return path_state(
                asset,
                GameAssetPathStatus::OutsideProject,
                "相对引用通过链接指向项目外，已禁止打开",
            );
        }
    } else {
        let (relative_path, location) = rel_and_location(canonical_root, &resolved);
        asset.relative_path = relative_path;
        asset.location = location;
    }
    match std::fs::metadata(resolved) {
        Ok(metadata) if metadata.is_file() => path_state(asset, GameAssetPathStatus::Available, ""),
        Ok(_) => path_state(
            asset,
            GameAssetPathStatus::Inaccessible,
            "登记路径是目录或其他非普通文件，请重新选择文件",
        ),
        Err(error) => path_error(asset, error),
    }
}

/// 桌面编辑、Agent 更新与路径重新定位共用单调版本令牌。
pub(super) fn next_asset_update_token(previous: &str) -> AppResult<String> {
    let now = chrono::Utc::now();
    if let Ok(previous) = chrono::DateTime::parse_from_rfc3339(previous) {
        if previous >= now {
            return previous
                .with_timezone(&chrono::Utc)
                .checked_add_signed(chrono::Duration::nanoseconds(1))
                .map(|value| value.to_rfc3339())
                .ok_or_else(|| AppError::Conflict("资源版本时间超出范围".into()));
        }
    }
    Ok(now.to_rfc3339())
}

/// 只更新路径及文件元数据，保留资源身份、名称、类型、备注和已失效的事项弱引用。
pub fn game_asset_relocate_impl(
    db: &Db,
    project_id: String,
    asset_id: String,
    path: String,
    expected_updated_at: String,
) -> AppResult<GameAsset> {
    let project_id = validate_text(&project_id, "项目 ID", 64, false)?;
    let asset_id = validate_text(&asset_id, "资源 ID", 64, false)?;
    let expected_updated_at = validate_text(&expected_updated_at, "资源版本", 80, false)?;
    // 先校验项目与资源权限，再在数据库锁外访问用户选择的文件。
    let root = db.with_read(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let asset = game_asset_get_in_conn(conn, &project_id, &asset_id)?
            .ok_or_else(|| AppError::NotFound("当前项目中不存在该资源".into()))?;
        if asset.updated_at != expected_updated_at {
            return Err(AppError::Conflict("资源已被修改，请刷新后重新定位".into()));
        }
        project_root(conn, &project_id)
    })?;
    let path = validate_optional_path(Some(path), "资源路径")?;
    if path.is_empty() {
        return Err(AppError::Validation("资源路径不能为空".into()));
    }
    let resolved = Path::new(&path).canonicalize()?;
    let metadata = std::fs::metadata(&resolved)?;
    if !metadata.is_file() {
        return Err(AppError::Validation(
            "资源路径必须指向普通文件，不能选择目录".into(),
        ));
    }
    let canonical_root = canonical_project_root(root.as_deref());
    let (relative_path, location) = rel_and_location(canonical_root.as_deref(), &resolved);
    let modified_at = metadata
        .modified()
        .ok()
        .map(|time| chrono::DateTime::<chrono::Utc>::from(time).to_rfc3339())
        .unwrap_or_default();
    let saved = db.with_transaction(|conn| {
        ensure_game_project(conn, &project_id, true)?;
        let before = game_asset_get_in_conn(conn, &project_id, &asset_id)?
            .ok_or_else(|| AppError::NotFound("当前项目中不存在该资源".into()))?;
        if before.updated_at != expected_updated_at || project_root(conn, &project_id)? != root {
            return Err(AppError::Conflict(
                "资源或项目根目录已被修改，请刷新后重新定位".into(),
            ));
        }
        let updated_at = next_asset_update_token(&before.updated_at)?;
        let stored_path = if validate_game_asset_relative_path(&before.path).is_ok()
            && location == "inside"
            && !relative_path.is_empty()
        {
            relative_path.clone()
        } else {
            path.clone()
        };
        conn.execute(
            "UPDATE game_assets SET path=?1, relative_path=?2, location=?3, size_bytes=?4,
                modified_at=?5, updated_at=?6 WHERE id=?7 AND project_id=?8",
            params![
                stored_path,
                relative_path,
                location,
                metadata.len() as i64,
                modified_at,
                updated_at,
                asset_id,
                project_id
            ],
        )?;
        crate::agent_access::domains::revision::note_ui_write(
            conn,
            "game.asset",
            &asset_id,
            &before.updated_at,
            &updated_at,
        )?;
        game_asset_get_in_conn(conn, &project_id, &asset_id)?
            .ok_or_else(|| AppError::NotFound("资源不存在".into()))
    })?;
    Ok(resolve_asset_path(
        saved,
        root.as_deref(),
        canonical_root.as_deref(),
    ))
}
