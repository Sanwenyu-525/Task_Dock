//! 路径诊断、重新定位、相对登记兼容与写入冲突。

use super::*;

fn register(db: &Db, project_id: &str, path: &Path) -> GameAsset {
    game_asset_save_impl(
        db,
        None,
        project_id.into(),
        "model".into(),
        "角色".into(),
        path.to_string_lossy().into_owned(),
        None,
        Some("保留备注".into()),
    )
    .unwrap()
}

fn register_relative(db: &Db, project_id: &str, path: &str) -> GameAsset {
    db.with_transaction(|conn| {
        game_asset_save_in_conn(
            conn,
            None,
            project_id.into(),
            "model".into(),
            "相对角色".into(),
            path.into(),
            None,
            None,
            GameAssetPathPolicy::ProjectRelativeReference,
        )
    })
    .unwrap()
}

#[test]
fn asset_path_diagnostics_distinguish_files_missing_directories_and_external_files() {
    let db = memdb();
    let dir = temp_dir("path-status");
    let root = dir.join("project");
    std::fs::create_dir(&root).unwrap();
    let project = make_game_project(&db, "路径诊断", Some(&root));
    std::fs::write(root.join("hero.glb"), "hero").unwrap();
    std::fs::write(dir.join("external.glb"), "external").unwrap();
    let file = register(&db, &project.id, &root.join("hero.glb"));
    let missing = register(&db, &project.id, &root.join("missing.glb"));
    let directory = register(&db, &project.id, &root);
    let external = register(&db, &project.id, &dir.join("external.glb"));
    assert_eq!(file.path_status, Some(GameAssetPathStatus::Available));
    assert!(file.path_exists);
    assert_eq!(missing.path_status, Some(GameAssetPathStatus::Missing));
    assert!(!missing.path_exists);
    assert_eq!(
        directory.path_status,
        Some(GameAssetPathStatus::Inaccessible)
    );
    assert!(directory.path_status_message.unwrap().contains("目录"));
    assert!(!directory.path_exists);
    assert_eq!(external.path_status, Some(GameAssetPathStatus::Available));
    assert_eq!(external.location, "outside");
    assert!(external.path_exists);
    let before = file.updated_at.clone();
    std::fs::remove_file(root.join("hero.glb")).unwrap();
    let rows = game_asset_list_impl(&db, &project.id).unwrap();
    let row = rows.iter().find(|row| row.id == file.id).unwrap();
    assert_eq!(row.path_status, Some(GameAssetPathStatus::Missing));
    assert_eq!(row.updated_at, before, "诊断不写回登记");
    assert_eq!(rows.len(), 4, "缺失路径不丢失登记");
    db.with_read(|conn| {
        let row = game_asset_get_in_conn(conn, &project.id, &file.id)?.unwrap();
        let json = serde_json::to_value(row)?;
        assert!(
            json.get("pathStatus").is_none(),
            "Agent 元数据读取不附带路径探测"
        );
        Ok(())
    })
    .unwrap();
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn relative_asset_path_diagnostics_do_not_fall_back_to_working_directory() {
    let db = memdb();
    let project = make_game_project(&db, "未设置根目录", None);
    let asset = register_relative(&db, &project.id, "hero.glb");
    let row = game_asset_list_impl(&db, &project.id).unwrap().remove(0);
    assert_eq!(row.path_status, Some(GameAssetPathStatus::Unresolved));
    assert_eq!(row.path, asset.path);
    assert!(!row.path_exists);
    let dir = temp_dir("relative-root");
    let rooted = make_game_project(&db, "相对路径", Some(&dir));
    register_relative(&db, &rooted.id, "hero.glb");
    assert_eq!(
        game_asset_list_impl(&db, &rooted.id).unwrap()[0].path_status,
        Some(GameAssetPathStatus::Missing)
    );
    std::fs::remove_dir_all(dir).unwrap();
    assert_eq!(
        game_asset_list_impl(&db, &rooted.id).unwrap()[0].path_status,
        Some(GameAssetPathStatus::Unresolved)
    );
}

#[test]
fn relative_asset_path_diagnostics_block_links_leaving_the_project() {
    let db = memdb();
    let dir = temp_dir("path-status-link");
    let root = dir.join("project");
    let outside = dir.join("outside");
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("hero.glb"), "external").unwrap();
    let link = root.join("linked");
    #[cfg(windows)]
    {
        let result = std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&link)
            .arg(&outside)
            .output()
            .expect("创建目录联接夹具");
        assert!(result.status.success(), "目录联接失败: {result:?}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    let project = make_game_project(&db, "链接诊断", Some(&root));
    register_relative(&db, &project.id, "linked/hero.glb");
    let row = game_asset_list_impl(&db, &project.id).unwrap().remove(0);
    assert_eq!(row.path_status, Some(GameAssetPathStatus::OutsideProject));
    assert!(!row.path_exists);
    #[cfg(windows)]
    std::fs::remove_dir(link).unwrap();
    #[cfg(unix)]
    std::fs::remove_file(link).unwrap();
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn asset_relocation_preserves_identity_fields_and_missing_item_reference() {
    let db = memdb();
    let dir = temp_dir("relocate-fields");
    let project = make_game_project(&db, "重新定位", Some(&dir));
    let old = dir.join("old.glb");
    let new = dir.join("new.glb");
    std::fs::write(&old, "old").unwrap();
    std::fs::write(&new, "new-content").unwrap();
    let before = register(&db, &project.id, &old);
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE game_assets SET item_id='removed-item' WHERE id=?1",
            [&before.id],
        )?;
        Ok(())
    })
    .unwrap();
    let after = game_asset_relocate_impl(
        &db,
        project.id.clone(),
        before.id.clone(),
        new.to_string_lossy().into_owned(),
        before.updated_at.clone(),
    )
    .unwrap();
    assert_eq!(
        (
            &after.id,
            &after.name,
            &after.kind,
            &after.note,
            &after.created_at
        ),
        (
            &before.id,
            &before.name,
            &before.kind,
            &before.note,
            &before.created_at
        )
    );
    assert_eq!(after.item_id.as_deref(), Some("removed-item"));
    assert!(!after.item_exists);
    assert_eq!(after.size_bytes, 11);
    assert_eq!(after.path_status, Some(GameAssetPathStatus::Available));
    assert_ne!(after.updated_at, before.updated_at);
    assert_eq!(std::fs::read_to_string(&old).unwrap(), "old");
    assert_eq!(std::fs::read_to_string(&new).unwrap(), "new-content");
    db.with_read(|conn| {
        let revision = crate::agent_access::domains::revision::read_revision_snapshot(
            conn,
            "game.asset",
            &after.id,
            &after.updated_at,
        )?;
        assert_eq!(revision.revision, 2);
        Ok(())
    })
    .unwrap();
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn asset_relocation_preserves_relative_reference_when_project_moves() {
    let db = memdb();
    let dir = temp_dir("relocate-relative");
    let root = dir.join("project");
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("new.glb"), "new").unwrap();
    let project = make_game_project(&db, "相对定位", Some(&root));
    let before = register_relative(&db, &project.id, "missing.glb");
    let relocated = game_asset_relocate_impl(
        &db,
        project.id.clone(),
        before.id.clone(),
        root.join("new.glb").to_string_lossy().into_owned(),
        before.updated_at,
    )
    .unwrap();
    db.with_read(|conn| {
        assert_eq!(
            game_asset_get_in_conn(conn, &project.id, &before.id)?
                .unwrap()
                .path,
            "new.glb"
        );
        Ok(())
    })
    .unwrap();
    let moved = dir.join("moved");
    std::fs::rename(&root, &moved).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET root_path=?1 WHERE id=?2",
            params![moved.to_string_lossy(), project.id],
        )?;
        Ok(())
    })
    .unwrap();
    let row = game_asset_list_impl(&db, &project.id).unwrap().remove(0);
    assert!(row.path_exists);
    assert_eq!(row.path, moved.join("new.glb").to_string_lossy());
    std::fs::write(dir.join("external.glb"), "external").unwrap();
    let external = game_asset_relocate_impl(
        &db,
        project.id.clone(),
        before.id.clone(),
        dir.join("external.glb").to_string_lossy().into_owned(),
        relocated.updated_at,
    )
    .unwrap();
    assert_eq!(external.location, "outside");
    db.with_read(|conn| {
        let row = game_asset_get_in_conn(conn, &project.id, &before.id)?.unwrap();
        assert!(Path::new(&row.path).is_absolute());
        Ok(())
    })
    .unwrap();
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn asset_relocation_rejects_stale_tokens_and_advances_even_when_clock_lags() {
    let db = memdb();
    let dir = temp_dir("relocate-token");
    let project = make_game_project(&db, "并发定位", Some(&dir));
    let file = dir.join("hero.glb");
    std::fs::write(&file, "hero").unwrap();
    let asset = register(&db, &project.id, &file);
    let future = "2999-01-01T00:00:00+00:00";
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE game_assets SET updated_at=?1 WHERE id=?2",
            params![future, asset.id],
        )?;
        Ok(())
    })
    .unwrap();
    let after = game_asset_relocate_impl(
        &db,
        project.id.clone(),
        asset.id.clone(),
        file.to_string_lossy().into_owned(),
        future.into(),
    )
    .unwrap();
    assert!(
        chrono::DateTime::parse_from_rfc3339(&after.updated_at).unwrap()
            > chrono::DateTime::parse_from_rfc3339(future).unwrap()
    );
    let stale = game_asset_relocate_impl(
        &db,
        project.id.clone(),
        asset.id.clone(),
        file.to_string_lossy().into_owned(),
        future.into(),
    )
    .unwrap_err();
    assert!(matches!(stale, AppError::Conflict(_)));
    let next = game_asset_relocate_impl(
        &db,
        project.id,
        asset.id,
        file.to_string_lossy().into_owned(),
        after.updated_at.clone(),
    )
    .unwrap();
    assert_ne!(next.updated_at, after.updated_at);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn asset_relocation_rejects_wrong_project_archived_missing_and_directory_paths() {
    let db = memdb();
    let dir = temp_dir("relocate-guards");
    let project = make_game_project(&db, "定位门禁", Some(&dir));
    let other = make_game_project(&db, "其他项目", Some(&dir));
    let file = dir.join("hero.glb");
    std::fs::write(&file, "hero").unwrap();
    let asset = register(&db, &project.id, &file);
    for path in [&dir, &dir.join("missing.glb")] {
        assert!(game_asset_relocate_impl(
            &db,
            project.id.clone(),
            asset.id.clone(),
            path.to_string_lossy().into_owned(),
            asset.updated_at.clone()
        )
        .is_err());
    }
    assert!(matches!(
        game_asset_relocate_impl(
            &db,
            other.id,
            asset.id.clone(),
            file.to_string_lossy().into_owned(),
            asset.updated_at.clone()
        ),
        Err(AppError::NotFound(_))
    ));
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    assert!(game_asset_relocate_impl(
        &db,
        project.id.clone(),
        asset.id.clone(),
        file.to_string_lossy().into_owned(),
        asset.updated_at.clone()
    )
    .is_err());
    let row = game_asset_list_impl(&db, &project.id).unwrap().remove(0);
    assert_eq!(row.path_status, Some(GameAssetPathStatus::Available));
    assert_eq!(row.updated_at, asset.updated_at);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn asset_relocation_rolls_back_path_when_revision_update_fails() {
    let db = memdb();
    let dir = temp_dir("relocate-rollback");
    let project = make_game_project(&db, "定位回滚", Some(&dir));
    let asset = register(&db, &project.id, &dir.join("missing.glb"));
    let replacement = dir.join("new.glb");
    std::fs::write(&replacement, "new").unwrap();
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_game_relocate_revision
            BEFORE UPDATE ON agent_resource_revisions BEGIN SELECT RAISE(ABORT, 'fixture'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(game_asset_relocate_impl(
        &db,
        project.id.clone(),
        asset.id.clone(),
        replacement.to_string_lossy().into_owned(),
        asset.updated_at.clone()
    )
    .is_err());
    let row = game_asset_list_impl(&db, &project.id).unwrap().remove(0);
    assert_eq!(row.path, asset.path);
    assert_eq!(row.updated_at, asset.updated_at);
    assert_eq!(row.path_status, Some(GameAssetPathStatus::Missing));
    assert_eq!(std::fs::read_to_string(replacement).unwrap(), "new");
    std::fs::remove_dir_all(dir).unwrap();
}
