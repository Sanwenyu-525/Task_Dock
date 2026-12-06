use super::*;

#[test]
fn write_failure_preserves_foreign_file_and_rolls_back_records_and_snapshots() {
    let (dir, db, project) = fixture();
    chapter(&db, &project, None, "首章", 0, "正文");
    let foreign = dir.0.join("novel-exports");
    fs::write(&foreign, b"someone else's data").unwrap();
    assert!(create_export_impl(&db, &project, &actor()).is_err());
    assert_eq!(fs::read(&foreign).unwrap(), b"someone else's data");
    assert_eq!(count(&db, "novel_exports"), 0);
    assert_eq!(count(&db, "novel_export_chapters"), 0);
    assert_eq!(count(&db, "novel_manuscript_revisions"), 0);
}

#[test]
fn outer_response_failure_and_commit_failure_remove_only_owned_file() {
    let (_dir, db, project) = fixture();
    chapter(&db, &project, None, "首章", 0, "正文");
    db.with_transaction(|conn| {
        conn.execute_batch("CREATE TABLE export_commit_failure (project_id TEXT REFERENCES workspace_projects(id) DEFERRABLE INITIALLY DEFERRED)")?;
        Ok(())
    }).unwrap();
    for commit_failure in [false, true] {
        let mut files = ExportFileGuard::default();
        let mut created = String::new();
        let result: AppResult<()> = db.with_transaction(|conn| {
            let value = create_export_in_conn(
                conn,
                db.path().unwrap(),
                &project,
                &actor(),
                None,
                &mut files,
            )?;
            created = value.record.file_path;
            assert!(Path::new(&created).is_file());
            if commit_failure {
                conn.execute("INSERT INTO export_commit_failure VALUES ('missing')", [])?;
                Ok(())
            } else {
                Err(AppError::Validation("模拟响应保存失败".into()))
            }
        });
        assert!(result.is_err());
        drop(files);
        assert!(!Path::new(&created).exists());
        assert_eq!(count(&db, "novel_exports"), 0);
        assert_eq!(count(&db, "novel_manuscript_revisions"), 0);
    }
}

#[test]
fn empty_archived_readonly_and_non_novel_projects_cannot_create_success() {
    let (_dir, db, project) = fixture();
    assert!(create_export_impl(&db, &project, &actor()).is_err());
    chapter(&db, &project, None, "首章", 0, "正文");
    let mut readonly = actor();
    readonly.read_only = true;
    assert!(create_export_impl(&db, &project, &readonly).is_err());
    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    assert!(create_export_impl(&db, &project, &actor()).is_err());
    let other = workspace_project_save_impl(
        &db,
        None,
        "普通项目".into(),
        "general".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    assert!(create_export_impl(&db, &other, &actor()).is_err());
    assert_eq!(count(&db, "novel_exports"), 0);
}

#[test]
fn safe_filename_and_changed_file_hash_are_checked_before_open() {
    let (_dir, db, project) = fixture();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE workspace_projects SET name=?1 WHERE id=?2",
            params!["CON:/\\*?\"<>|\n", project],
        )?;
        Ok(())
    })
    .unwrap();
    chapter(&db, &project, None, "首章", 0, "正文");
    let export = create_export_impl(&db, &project, &actor()).unwrap();
    assert!(!export
        .record
        .file_name
        .chars()
        .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c)));
    let mut bytes = fs::read(&export.record.file_path).unwrap();
    bytes[0] = b'x';
    fs::write(&export.record.file_path, &bytes).unwrap();
    assert!(export_file_path_impl(&db, &project, &export.record.id).is_err());
    assert_eq!(
        get_export_impl(&db, &project, &export.record.id)
            .unwrap()
            .chapters,
        export.chapters
    );
}

#[test]
fn generated_output_never_overwrites_a_preexisting_uuid_directory() {
    let (dir, _db, _project) = fixture();
    let id = uuid::Uuid::new_v4().to_string();
    let relative = format!("novel-exports/project/{id}/book.txt");
    let target = dir.0.join(&relative);
    fs::create_dir_all(target.parent().unwrap()).unwrap();
    fs::write(&target, b"foreign").unwrap();
    let mut guard = ExportFileGuard::default();
    assert!(guard
        .write(&dir.0.join("isolated.db"), &relative, b"new")
        .is_err());
    drop(guard);
    assert_eq!(fs::read(target).unwrap(), b"foreign");
}

#[test]
fn invalid_managed_relative_paths_do_not_create_or_delete_files() {
    let (dir, _db, _project) = fixture();
    let outside = dir.0.join("foreign.txt");
    fs::write(&outside, b"foreign").unwrap();
    for relative in [
        "../foreign.txt",
        "novel-exports/project/not-uuid/book.txt",
        "novel-exports/project/../../../foreign.txt",
    ] {
        let mut files = ExportFileGuard::default();
        assert!(files
            .write(&dir.0.join("isolated.db"), relative, b"new")
            .is_err());
    }
    assert_eq!(fs::read(outside).unwrap(), b"foreign");
    assert!(!dir.0.join("novel-exports").exists());
}

#[cfg(unix)]
#[test]
fn managed_directory_symlink_cannot_redirect_export() {
    use std::os::unix::fs::symlink;
    let (dir, db, project) = fixture();
    let outside = Scratch::new();
    symlink(&outside.0, dir.0.join("novel-exports")).unwrap();
    chapter(&db, &project, None, "首章", 0, "正文");
    assert!(create_export_impl(&db, &project, &actor()).is_err());
    assert_eq!(fs::read_dir(&outside.0).unwrap().count(), 0);
    assert_eq!(count(&db, "novel_exports"), 0);
}

#[cfg(windows)]
#[test]
fn managed_directory_junction_cannot_redirect_export() {
    let (dir, db, project) = fixture();
    let outside = Scratch::new();
    let output = std::process::Command::new("cmd.exe")
        .args(["/C", "mklink", "/J"])
        .arg(dir.0.join("novel-exports"))
        .arg(&outside.0)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "无法创建隔离测试junction：{}",
        String::from_utf8_lossy(&output.stderr)
    );
    chapter(&db, &project, None, "首章", 0, "正文");
    assert!(create_export_impl(&db, &project, &actor()).is_err());
    assert_eq!(fs::read_dir(&outside.0).unwrap().count(), 0);
    assert_eq!(count(&db, "novel_exports"), 0);
}
