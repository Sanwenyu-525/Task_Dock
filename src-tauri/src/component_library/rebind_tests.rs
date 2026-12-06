use super::*;

struct Fixture {
    db: Db,
    root: PathBuf,
}

impl Fixture {
    fn new(scope: &str, project_id: Option<&str>) -> Self {
        let root = std::env::temp_dir().join(format!(
            "taskdock-component-rebind-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir(&root).unwrap();
        fs::write(
            root.join("package.json"),
            r#"{"dependencies":{"react":"19"}}"#,
        )
        .unwrap();
        fs::write(root.join("tsconfig.json"), "{}").unwrap();
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO component_sources
                 (id,name,source_kind,scope,project_id,root_path,framework,scan_status,created_at,updated_at)
                 VALUES ('saved','同名来源','local_project',?1,?2,NULL,'react','idle','before','before')",
                rusqlite::params![scope, project_id],
            )?;
            conn.execute(
                "INSERT INTO component_entries
                 (id,source_id,stable_key,name,export_name,relative_file_path,updated_at)
                 VALUES ('entry','saved','src/Button.tsx#Button','Button','Button','src/Button.tsx','before')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        Self { db, root }
    }

    fn bind(&self, scope: &str, project_id: Option<&str>) -> AppResult<ComponentSource> {
        rebind_source_impl(
            &self.db,
            "saved",
            self.root.to_str().unwrap(),
            scope,
            project_id,
        )
    }

    fn assert_unchanged(&self) {
        let saved = load_source(&self.db, "saved").unwrap();
        assert!(saved.root_path.is_none());
        assert_eq!(saved.name, "同名来源");
        assert_eq!(saved.component_count, 1);
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn rebind_preserves_source_id_ownership_name_and_index() {
    let fixture = Fixture::new("project", Some("p-a"));
    let saved = fixture.bind("project", Some("p-a")).unwrap();
    assert_eq!(saved.id, "saved");
    assert_eq!(saved.name, "同名来源");
    assert_eq!(saved.scope, "project");
    assert_eq!(saved.project_id.as_deref(), Some("p-a"));
    assert_eq!(
        saved.root_path.as_deref(),
        fixture.root.canonicalize().unwrap().to_str()
    );
    assert_eq!(saved.component_count, 1);
}

#[test]
fn rebind_rejects_wrong_project_missing_project_and_changed_scope() {
    let fixture = Fixture::new("project", Some("p-a"));
    for (scope, project) in [
        ("project", Some("p-b")),
        ("project", None),
        ("global", Some("p-a")),
    ] {
        assert!(fixture.bind(scope, project).is_err());
        fixture.assert_unchanged();
    }
}

#[test]
fn rebind_does_not_retarget_an_already_bound_source() {
    let fixture = Fixture::new("global", None);
    fixture.bind("global", None).unwrap();
    assert!(fixture.bind("global", None).is_err());
    assert_eq!(
        load_source(&fixture.db, "saved").unwrap().component_count,
        1
    );
}

#[test]
fn rebind_global_source_from_project_context_does_not_claim_project_ownership() {
    let fixture = Fixture::new("global", None);
    let saved = fixture.bind("global", Some("p-a")).unwrap();
    assert_eq!(saved.id, "saved");
    assert_eq!(saved.scope, "global");
    assert!(saved.project_id.is_none());
    assert_eq!(saved.component_count, 1);
}

#[test]
fn rebind_directory_errors_preserve_detached_record_and_index() {
    let fixture = Fixture::new("global", None);
    for path in [
        fixture.root.join("absent"),
        fixture.root.join("package.json"),
    ] {
        assert!(
            rebind_source_impl(&fixture.db, "saved", path.to_str().unwrap(), "global", None)
                .is_err()
        );
        fixture.assert_unchanged();
    }
    fs::write(
        fixture.root.join("package.json"),
        r#"{"dependencies":{"vue":"3"}}"#,
    )
    .unwrap();
    assert!(fixture.bind("global", None).is_err());
    fixture.assert_unchanged();
}

#[test]
fn rebind_rejects_occupied_directory_instead_of_selecting_another_source() {
    let fixture = Fixture::new("global", None);
    add_source_impl(
        &fixture.db,
        fixture.root.to_str().unwrap(),
        "global",
        None,
        Some("同名来源"),
    )
    .unwrap();
    assert!(fixture.bind("global", None).is_err());
    fixture.assert_unchanged();
}

#[test]
fn rebind_explicit_id_does_not_guess_between_detached_sources_with_same_name() {
    let fixture = Fixture::new("global", None);
    fixture.db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO component_sources (id,name,source_kind,scope,framework,scan_status,created_at,updated_at)
             VALUES ('other','同名来源','local_project','global','react','idle','before','before')",
            [],
        )?;
        Ok(())
    }).unwrap();
    assert_eq!(fixture.bind("global", None).unwrap().id, "saved");
    assert!(load_source(&fixture.db, "other")
        .unwrap()
        .root_path
        .is_none());
}

#[test]
fn rebind_then_real_scan_preserves_user_category_and_refreshes_scanned_description() {
    let fixture = Fixture::new("project", Some("p-a"));
    fs::create_dir(fixture.root.join("src")).unwrap();
    fs::write(
        fixture.root.join("src/Button.tsx"),
        "export const Button = () => null;",
    )
    .unwrap();
    fixture.db.with_conn(|conn| {
        conn.execute("UPDATE component_entries SET category='business',category_origin='user',description='old scanned docs' WHERE id='entry'", [])?;
        Ok(())
    }).unwrap();
    fixture.bind("project", Some("p-a")).unwrap();
    let prepared = prepare_scan_impl(&fixture.db, "saved", Some("p-a")).unwrap();
    assert_eq!(prepared.source_id, "saved");
    assert!(prepared
        .files
        .iter()
        .any(|file| file.relative_path == "src/Button.tsx"));
    assert!(prepare_scan_impl(&fixture.db, "saved", Some("p-b")).is_err());
    let payload: ScanCommitPayload = serde_json::from_value(serde_json::json!({
        "sourceId":"saved", "projectId":"p-a", "scanId":"rebound-scan", "status":"succeeded",
        "filesSeen":1, "filesParsed":1, "truncated":false, "errors":[], "tokens":[],
        "report":{"filesSeen":1}, "components":[{
            "id":"src/Button.tsx#Button", "name":"Button", "exportName":"Button", "exportKind":"named",
            "relativeFilePath":"src/Button.tsx", "lineStart":1, "category":"basic", "categoryOrigin":"detected",
            "description":"fresh scanned docs", "propsTypeName":null, "props":[],
            "parseStatus":"complete", "contentHash":"new-hash", "previewMode":"metadata_only"
        }]
    })).unwrap();
    register_scan_task("rebound-scan", "saved").unwrap();
    let result = commit_scan_impl(&fixture.db, payload);
    finish_scan_task("rebound-scan");
    result.unwrap();
    let entries = list_components_impl(&fixture.db, "saved", Some("p-a")).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].category, "business");
    assert_eq!(entries[0].category_origin, "user");
    assert_eq!(entries[0].description, "fresh scanned docs");
}
