use super::*;
use serde_json::json;
use task_dock_lib::collab::util::sha256_bytes;
use task_dock_lib::development_lifecycle::evidence_detail::{
    self, EvidenceDetail, EvidenceRequest,
};

fn read(db: &Db, root: &str, kind: &str, id: &str) -> EvidenceDetail {
    evidence_detail::read(
        db,
        &EvidenceRequest {
            workspace_project_id: root.into(),
            kind: kind.into(),
            id: id.into(),
        },
    )
    .unwrap()
}

#[test]
fn read_contract_rejects_paths_and_empty_ids() {
    assert!(serde_json::from_value::<EvidenceRequest>(json!({
        "workspaceProjectId":"a", "kind":"collab", "id":"e", "path":"private.txt"
    }))
    .is_err());
    assert!(evidence_detail::read(
        &setup(),
        &EvidenceRequest {
            workspace_project_id: "a".into(),
            kind: "collab".into(),
            id: " ".into(),
        }
    )
    .is_err());
}

#[test]
fn original_acceptance_handoff_and_review_are_read_by_exact_scoped_id() {
    let db = setup();
    delivery::seed(&db);
    db.with_transaction(|c| {
        c.execute_batch(
            "INSERT INTO dev_handoff_packs(id,task_id,title,version,content_md,created_at)
            VALUES('h-old','t1','同名交接',1,'旧版本原文','2026-12-04'),
                  ('h-new','t1','同名交接',2,'新版本原文','2026-12-05');",
        )?;
        Ok(())
    })
    .unwrap();
    assert_eq!(
        read(&db, "a", "handoff", "h-old").text.as_deref(),
        Some("旧版本原文")
    );
    assert_eq!(
        read(&db, "a", "handoff", "h-new").text.as_deref(),
        Some("新版本原文")
    );
    let acceptance = read(&db, "a", "acceptance", "manual-record");
    assert_eq!(acceptance.record.unwrap()["verdict"], "pass");
    assert_eq!(acceptance.text.as_deref(), Some("人工核对两条预览标准"));
    let review = delivery::accept(&db, delivery::review(&db)).unwrap();
    let original = read(&db, "a", "review", &review);
    assert!(original.available && original.text.unwrap().contains("打开预览"));
    for (kind, id) in [
        ("handoff", "h-old"),
        ("acceptance", "manual-record"),
        ("review", &review),
    ] {
        let foreign = read(&db, "b", kind, id);
        assert!(!foreign.available && foreign.record.is_none());
        assert!(foreign.unavailable_reason.is_some());
    }
    assert!(!read(&db, "a", "unsupported", "old-id").available);
    assert!(!read(&db, "a", "handoff", "deleted-id").available);
}

#[test]
fn collab_lookup_requires_both_plan_and_subject_scope_before_opening_files() {
    let db = setup();
    db.with_transaction(|c| {
        c.execute_batch("INSERT INTO collab_evidence(id,project_id,workspace_project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,mime,created_at)
            VALUES('foreign','foreign','b','issue','iforeign','log','私有证据','never-read','sha',1,'text/plain','now'),
                  ('inconsistent','old','b','bug','b1','log','根归属不一致','never-read','sha',1,'text/plain','now'),
                  ('wrong-subject','old','a','bug','iforeign','log','主体归属不一致','never-read','sha',1,'text/plain','now');")?;
        Ok(())
    }).unwrap();
    for id in ["foreign", "inconsistent", "wrong-subject"] {
        let detail = read(&db, "a", "collab", id);
        assert!(!detail.available && detail.record.is_none());
        assert!(detail.text.is_none() && detail.preview_data_url.is_none());
    }
}

struct TempRoot(std::path::PathBuf);
impl TempRoot {
    fn new() -> Self {
        Self::in_dir(&std::env::temp_dir())
    }
    fn in_dir(parent: &std::path::Path) -> Self {
        let path = parent.join(format!("taskdock-evidence-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}
impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn collab_body_is_bounded_root_checked_integrity_checked_and_path_free() {
    // Only a UUID-named fixture directory is created; no process-wide environment override.
    let root = TempRoot::in_dir(&task_dock_lib::collab::util::collab_evidence_root());
    let managed = root.0.join("current");
    std::fs::create_dir_all(&managed).unwrap();
    let file = managed.join("result.md");
    let body = "实际操作：打开预览\n结果：第二页可见\n";
    std::fs::write(&file, body).unwrap();
    let db = setup();
    db.with_transaction(|c| {
        c.execute("INSERT INTO collab_evidence(id,project_id,subject_kind,subject_id,kind,title,path,sha256,size_bytes,mime,created_at)
            VALUES('body','old','bug','b1','log','回归记录',?1,?2,?3,'text/markdown','now')",
            rusqlite::params![file.to_str().unwrap(), sha256_bytes(body.as_bytes()), body.len()])?;
        Ok(())
    }).unwrap();
    let detail = read(&db, "a", "collab", "body");
    assert!(detail.available);
    assert_eq!(detail.text.as_deref(), Some(body));
    let record = detail.record.unwrap();
    assert!(record.get("path").is_none());
    assert_eq!(record["filename"], "result.md");
    std::fs::write(&file, "被外部替换的正文").unwrap();
    let changed = read(&db, "a", "evidence", "body");
    assert!(!changed.available && changed.text.is_none());
    assert!(changed.unavailable_reason.unwrap().contains("SHA-256"));
    std::fs::remove_file(&file).unwrap();
    assert!(!read(&db, "a", "collab", "body").available);
    let outside_root = TempRoot::new();
    let outside = outside_root.0.join("private.md");
    std::fs::write(&outside, body).unwrap();
    db.with_transaction(|c| {
        c.execute(
            "UPDATE collab_evidence SET path=?1 WHERE id='body'",
            [outside.to_str().unwrap()],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(!read(&db, "a", "collab", "body").available);
    let image = b"\x89PNG\r\n\x1a\n";
    std::fs::write(&file, image).unwrap();
    db.with_transaction(|c| {
        c.execute(
            "UPDATE collab_evidence SET path=?1,mime='image/png',sha256=?2 WHERE id='body'",
            rusqlite::params![file.to_str().unwrap(), sha256_bytes(image)],
        )?;
        Ok(())
    })
    .unwrap();
    let preview = read(&db, "a", "collab", "body");
    assert!(preview.available && preview.text.is_none());
    assert!(preview
        .preview_data_url
        .unwrap()
        .starts_with("data:image/png;base64,"));
    db.with_transaction(|c| {
        c.execute(
            "UPDATE collab_evidence SET mime='application/zip' WHERE id='body'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let binary = read(&db, "a", "collab", "body");
    assert!(!binary.available && binary.record.is_some());
    assert!(binary.unavailable_reason.unwrap().contains("格式"));
    let large = vec![b'x'; task_dock_lib::collab::model::MAX_TEXT_EVIDENCE_BYTES + 1];
    std::fs::write(&file, &large).unwrap();
    db.with_transaction(|c| {
        c.execute(
            "UPDATE collab_evidence SET mime='text/plain',sha256=?1 WHERE id='body'",
            [sha256_bytes(&large)],
        )?;
        Ok(())
    })
    .unwrap();
    let too_large = read(&db, "a", "collab", "body");
    assert!(!too_large.available && too_large.text.is_none());
    assert!(too_large.unavailable_reason.unwrap().contains("上限"));
}

#[test]
fn identical_build_names_use_exact_link_and_its_repository() {
    let root = TempRoot::new();
    let db = setup();
    for (repo, status) in [("one", "failed"), ("two", "succeeded")] {
        let repo_root = root.0.join(repo);
        let dir = repo_root.join("tmp/integration/builds/shared-build");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("build.json"), serde_json::to_vec(&json!({"id":"shared-build", "status":status, "exitCode": if status == "failed" {1} else {0}})).unwrap()).unwrap();
        db.with_transaction(|c| {
            c.execute("INSERT INTO dev_projects(id,name,root_path,created_at,updated_at) VALUES(?1,?1,?2,'now','now')",
                rusqlite::params![repo,repo_root.to_str().unwrap()])?;
            c.execute("INSERT INTO dws_task_links(id,project_id,dev_project_id,task_id,build_id,created_at,updated_at)
                VALUES(?1,'a',?1,'t1','shared-build','now','now')", [repo])?;
            Ok(())
        }).unwrap();
    }
    assert_eq!(
        read(&db, "a", "build", "one").record.unwrap()["build"]["status"],
        "failed"
    );
    let detail = read(&db, "a", "build", "two");
    assert!(detail.available);
    assert_eq!(
        detail.record.as_ref().unwrap()["build"]["status"],
        "succeeded"
    );
    assert!(detail.record.unwrap().get("_repo_root").is_none());
    assert!(!read(&db, "b", "build", "one").available);
    assert!(!read(&db, "a", "build", "shared-build").available);
    std::fs::write(
        root.0
            .join("one/tmp/integration/builds/shared-build/build.json"),
        "{broken",
    )
    .unwrap();
    let damaged = read(&db, "a", "build", "one");
    assert!(!damaged.available && damaged.record.is_some());
}
