//! 内部恢复点只容忍源文件确实缺失；对外完整备份和已交付资产校验仍严格。

use super::*;

fn local_plan(fixture: &Fixture) -> AppResult<CapabilityAssetPlan> {
    prepare_capability_assets_for_snapshot(
        &fixture.conn,
        Some(&fixture.root),
        BackupKind::Full,
        true,
    )
}

fn validate_local(
    fixture: &Fixture,
    manifest: &CapabilityAssetManifest,
    assets: &[StagedAsset],
) -> AppResult<Vec<String>> {
    validate_capability_assets_for_snapshot(
        &fixture.spill(),
        BackupKind::Full,
        Some(1),
        Some(&serde_json::to_value(manifest).unwrap()),
        assets,
        true,
        true,
    )
}

#[test]
fn local_snapshot_skips_missing_knowledge_without_changing_registration() {
    let fixture = Fixture::new();
    fixture.seed();
    std::fs::remove_file(fixture.root.join("knowledge/kb/document.txt")).unwrap();
    assert!(
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).is_err()
    );

    let plan = local_plan(&fixture).unwrap();
    assert!(plan.incomplete_snapshot);
    assert_eq!(plan.manifest.files.len(), 3);
    assert!(plan
        .warnings
        .iter()
        .any(|warning| warning.contains("本机恢复点")));
    assert_eq!(
        fixture
            .conn
            .query_row(
                "SELECT managed_rel_path FROM knowledge_documents",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
        "kb/document.txt"
    );
    assert_eq!(
        fixture
            .conn
            .query_row("SELECT missing FROM capability_skills", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let assets = staged(&plan.manifest);
    assert!(validate(&fixture, &plan.manifest, &assets).is_err());
    assert!(validate_local(&fixture, &plan.manifest, &assets).is_ok());
}

#[test]
fn local_snapshot_skips_absent_installation_and_preserves_present_originals() {
    let fixture = Fixture::new();
    fixture.seed();
    std::fs::remove_dir_all(fixture.root.join("skills/demo")).unwrap();
    let plan = local_plan(&fixture).unwrap();
    assert!(plan.incomplete_snapshot);
    assert_eq!(plan.manifest.files.len(), 1);
    let root = plan.snapshot_root.as_ref().unwrap();
    assert_eq!(
        std::fs::read(root.join("knowledge/kb/document.txt")).unwrap(),
        b"knowledge original"
    );
    assert!(validate_local(&fixture, &plan.manifest, &staged(&plan.manifest)).is_ok());
    assert!(
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).is_err()
    );
}

#[test]
fn local_snapshot_without_manifest_keeps_every_existing_skill_attachment() {
    let fixture = Fixture::new();
    fixture.seed();
    std::fs::remove_file(fixture.root.join("skills/demo/SKILL.md")).unwrap();
    let plan = local_plan(&fixture).unwrap();
    assert!(plan.incomplete_snapshot);
    assert_eq!(plan.manifest.files.len(), 3);
    let root = plan.snapshot_root.as_ref().unwrap();
    assert_eq!(
        std::fs::read(root.join("skills/demo/assets/unindexed.bin")).unwrap(),
        [0, 1, 2, 255]
    );
    assert_eq!(
        std::fs::read(root.join("skills/demo/.hidden")).unwrap(),
        b"hidden attachment"
    );
    assert!(validate_local(&fixture, &plan.manifest, &staged(&plan.manifest)).is_ok());
    assert!(validate(&fixture, &plan.manifest, &staged(&plan.manifest)).is_err());
    assert!(
        prepare_capability_assets(&fixture.conn, Some(&fixture.root), BackupKind::Full).is_err()
    );
}

#[test]
fn complete_local_snapshot_does_not_claim_missing_originals() {
    let fixture = Fixture::new();
    fixture.seed();
    assert!(!local_plan(&fixture).unwrap().incomplete_snapshot);
    assert!(local_plan(&fixture).unwrap().warnings.is_empty());
}

#[test]
fn local_snapshot_keeps_bad_source_and_non_missing_errors_fatal() {
    let fixture = Fixture::new();
    fixture.seed();
    let path = fixture.root.join("knowledge/kb/document.txt");
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert!(
        local_plan(&fixture).is_err(),
        "existing directory cannot replace a missing file"
    );
    for kind in [
        std::io::ErrorKind::PermissionDenied,
        std::io::ErrorKind::InvalidData,
    ] {
        let error: AppResult<()> = Err(std::io::Error::new(kind, "fixture error").into());
        assert!(snapshot::available_source(error, &fixture.root.join("absent"), true).is_err());
    }
    let error: AppResult<()> =
        Err(std::io::Error::new(std::io::ErrorKind::NotFound, "fixture error").into());
    assert!(
        snapshot::available_source(error, &path, true).is_err(),
        "NotFound must be confirmed against the source"
    );
}

#[test]
fn local_read_still_requires_valid_ownership_digest_and_every_declared_asset() {
    let fixture = Fixture::new();
    fixture.seed();
    std::fs::remove_file(fixture.root.join("knowledge/kb/document.txt")).unwrap();
    let plan = local_plan(&fixture).unwrap();
    let mut assets = staged(&plan.manifest);
    assets[0].sha256 = "0".repeat(64);
    assert!(validate_local(&fixture, &plan.manifest, &assets).is_err());
    assert!(validate_local(&fixture, &plan.manifest, &[]).is_err());

    let mut orphan = CapabilityAssetManifest {
        files: plan.manifest.files.clone(),
    };
    orphan.files[0].path = "skills/unregistered/attachment.bin".into();
    assert!(validate_local(&fixture, &orphan, &staged(&orphan)).is_err());
}
