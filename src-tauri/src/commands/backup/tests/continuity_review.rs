//! v152 不可变连续性审校来源的真实分块备份和文件数据库恢复。
use super::*;
use crate::agent_access::{Principal, Source};
use crate::commands::{
    novel_continuity as continuity, novel_revisions as review, project_workspace,
};

const TABLE: &str = "novel_continuity_review_links";
const BODY: &str = "备份前的正式正文\n第二段。";
const EXCERPT: &str = "原始发现证据：铜钥匙仍在北门。\n  保留原缩进 🌊";

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Fixture {
    db: Db,
    project: String,
    chapter: String,
    finding: String,
    round: String,
    issue: String,
    input: continuity::ContinuityReviewConvertInput,
}

fn converted_fixture() -> Fixture {
    let db = memdb();
    let project = project_workspace::workspace_project_save_impl(
        &db,
        None,
        "连续性来源备份".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let chapter = uuid::Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO novel_chapters(id,project_id,title,content,word_count,sort_order,created_at,updated_at)
            VALUES (?1,?2,'原始章名',?3,?4,0,?5,?5)",
            params![chapter,project,BODY,BODY.chars().filter(|c| !c.is_whitespace()).count() as i64,now_iso()])?;
        Ok(())
    }).unwrap();
    continuity::ai_import_impl(
        &db,
        &project,
        vec![continuity::NovelContinuityAiCandidate {
            title: "钥匙位置需要复核".into(),
            explanation: "AI 建议需作者确认，不能替代正式结论。".into(),
            severity: "high".into(),
            confidence: 0.7,
            target_type: "chapter".into(),
            target_id: chapter.clone(),
            scope_chapter_id: Some(chapter.clone()),
            scope_scene_id: None,
            evidence: vec![continuity::NovelContinuityEvidenceDraft {
                ref_type: "chapter".into(),
                ref_id: chapter.clone(),
                role: "context".into(),
                label: "原始章名".into(),
                excerpt: EXCERPT.into(),
            }],
        }],
    )
    .unwrap();
    let finding = continuity::continuity_snapshot_impl(&db, &project)
        .unwrap()
        .findings[0]
        .id
        .clone();
    continuity::finding_update_impl(&db, &project, &finding, "accepted", "作者确认并交给审校")
        .unwrap();
    let round = review::review_round_save_impl(
        &db,
        &project,
        None,
        review::NovelReviewRoundDraft {
            name: "第一轮连续性审校".into(),
            goal: "核实钥匙位置".into(),
            scope_kind: "book".into(),
            scope_volume_id: None,
            scope_chapter_id: None,
            scope_scene_id: None,
            dimensions: vec!["连续性".into()],
            status: "active".into(),
        },
    )
    .unwrap()
    .id;
    let preview = continuity::review_bridge_preview_impl(&db, &project, &finding, &round).unwrap();
    assert!(preview.can_convert);
    assert!(
        preview
            .chapter_baseline
            .as_ref()
            .unwrap()
            .will_create_snapshot
    );
    let input = continuity::ContinuityReviewConvertInput {
        finding_id: finding.clone(),
        review_round_id: round.clone(),
        expected_finding_revision: preview.finding.revision,
        expected_round_revision: preview.review_round.revision,
        preview_hash: preview.preview_hash,
        confirm: true,
    };
    let saved = continuity::review_bridge_convert_impl(
        &db,
        &project,
        input.clone(),
        &Principal::local(Source::Ui),
    )
    .unwrap();
    assert!(saved.created);
    Fixture {
        db,
        project,
        chapter,
        finding,
        round,
        issue: saved.issue_id,
        input,
    }
}

fn source(f: &Fixture, db: &Db) -> continuity::ContinuityReviewSource {
    continuity::review_bridge_source_impl(db, &f.project, &f.issue)
        .unwrap()
        .unwrap()
}

fn snapshot_json(db: &Db, project: &str) -> String {
    db.with_read(|conn| {
        Ok(conn.query_row(
            "SELECT snapshot_json FROM novel_continuity_review_links WHERE project_id=?1",
            [project],
            |r| r.get(0),
        )?)
    })
    .unwrap()
}

fn observations(f: &Fixture, db: &Db) -> serde_json::Value {
    db.with_read(|conn| {
        let page =
            continuity::list_continuity_observations_in_conn(conn, &f.project, &f.finding, 20, 0)?;
        Ok(serde_json::to_value(page)?)
    })
    .unwrap()
}

fn assert_original_evidence(f: &Fixture, evidence: &serde_json::Value) {
    let rows = evidence.as_array().unwrap();
    assert_eq!(rows.len(), 2, "原摘录和自动目标证据都必须完整保留");
    // 证据按时间和 UUID 读取，没有“第一条必为用户摘录”的顺序契约。
    let by_role = |role: &str| {
        rows.iter()
            .filter(|row| {
                row["refType"] == "chapter" && row["refId"] == f.chapter && row["role"] == role
            })
            .collect::<Vec<_>>()
    };
    let context = by_role("context");
    assert_eq!(context.len(), 1, "必须能按原引用身份找回唯一摘录");
    assert_eq!(context[0]["excerpt"], EXCERPT, "缩进与 emoji 必须逐字保持");
    let target = by_role("target");
    assert_eq!(target.len(), 1);
    assert_eq!(target[0]["excerpt"], "");
}

fn assert_restored(f: &Fixture, db: &Db, expected: &serde_json::Value, raw_snapshot: &str) {
    let restored = source(f, db);
    assert_eq!(serde_json::to_value(&restored).unwrap(), *expected);
    assert_eq!(restored.finding_id, f.finding);
    assert_eq!(restored.issue_id, f.issue);
    assert_eq!(restored.review_round_id, f.round);
    assert!(!restored.finding_available);
    assert!(!restored.issue_available);
    assert!(!restored.review_round_available);
    assert_eq!(
        snapshot_json(db, &f.project),
        raw_snapshot,
        "冻结证据 JSON 必须逐字节保持"
    );
    let reverse = continuity::review_bridge_finding_source_impl(db, &f.project, &f.finding)
        .unwrap()
        .unwrap();
    assert_eq!(reverse.id, restored.id);
    let baseline = restored.snapshot.chapter_baseline.as_ref().unwrap();
    assert_eq!(baseline.chapter_id, f.chapter);
    let revision =
        review::revision_get_impl(db, &f.project, baseline.revision_id.as_deref().unwrap())
            .unwrap();
    assert_eq!(revision.content, BODY);
    assert_eq!(revision.revision.content_sha256, baseline.content_sha256);
    let frozen = &restored.snapshot.finding;
    assert_eq!(frozen["status"], "accepted");
    assert_original_evidence(f, &frozen["evidence"]);
    assert!(frozen["history"]
        .as_array()
        .unwrap()
        .iter()
        .any(|h| h["reason"] == "作者确认并交给审校"));
    assert!(
        continuity::review_bridge_convert_impl(
            db,
            &f.project,
            f.input.clone(),
            &Principal::local(Source::Ui)
        )
        .unwrap_err()
        .to_string()
        .contains("已删除"),
        "恢复不能让同一发现再次生成审校问题"
    );
    db.with_read(|conn| {
        for table in [
            "novel_continuity_findings",
            "novel_continuity_finding_evidence",
            "novel_continuity_finding_history",
            "novel_review_issues",
            "novel_review_issue_history",
            "novel_review_rounds",
        ] {
            let count: i64 = conn.query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE project_id=?1"),
                [&f.project],
                |r| r.get(0),
            )?;
            assert_eq!(count, 0, "已删除的 {table} 不得被历史快照复活");
        }
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM novel_continuity_review_links WHERE project_id=?1",
            [&f.project],
            |r| r.get(0),
        )?;
        assert_eq!(count, 1);
        let content: String = conn.query_row(
            "SELECT content FROM novel_chapters WHERE project_id=?1 AND id=?2",
            params![f.project, f.chapter],
            |r| r.get(0),
        )?;
        assert_eq!(content, BODY);
        assert!(conn
            .prepare("PRAGMA foreign_key_check")?
            .query([])?
            .next()?
            .is_none());
        Ok(())
    })
    .unwrap();
}

#[test]
fn continuity_review_source_roundtrips_full_and_quick_after_origin_deletion() {
    let f = converted_fixture();
    let raw_snapshot = snapshot_json(&f.db, &f.project);
    continuity::finding_update_impl(
        &f.db,
        &f.project,
        &f.finding,
        "fixed",
        "作者处理后清理原发现",
    )
    .unwrap();
    continuity::finding_delete_impl(&f.db, &f.project, &f.finding).unwrap();
    review::review_issue_delete_impl(&f.db, &f.project, &f.issue).unwrap();
    review::review_round_delete_impl(&f.db, &f.project, &f.round).unwrap();
    let expected = serde_json::to_value(source(&f, &f.db)).unwrap();
    let expected_observations = observations(&f, &f.db);
    assert_eq!(expected_observations["total"], 1);
    assert_eq!(expected_observations["items"][0]["findingAvailable"], false);
    assert_original_evidence(
        &f,
        &expected_observations["items"][0]["snapshot"]["evidence"],
    );
    assert_restored(&f, &f.db, &expected, &raw_snapshot);
    let root = Scratch(temp_dir("v152-continuity-review"));
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let bundle = root.0.join(format!("{}.jsonl", kind.as_str()));
        let written = write_bundle(&f.db, BackupSources::default(), &bundle, kind).unwrap();
        assert_eq!(
            written.counts[TABLE].as_u64(),
            Some(1),
            "{kind:?} 必须导出历史来源"
        );
        let read = read_bundle(&bundle, &root.0.join(format!("read-{}", kind.as_str()))).unwrap();
        let rows = spilled_rows(&read, TABLE);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["finding_id"], f.finding);
        assert_eq!(rows[0]["issue_id"], f.issue);
        assert_eq!(rows[0]["review_round_id"], f.round);
        assert_eq!(
            rows[0]["snapshot_json"].as_str(),
            Some(raw_snapshot.as_str())
        );
        let target_root = root.0.join(kind.as_str());
        std::fs::create_dir(&target_root).unwrap();
        let target_path = target_root.join("task-dock.db");
        let target = Db::open(&target_path).unwrap();
        let outcome = restore_bundle(
            &target_root,
            &target,
            &bundle,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert_eq!(outcome.backup_kind, kind.as_str());
        assert_restored(&f, &target, &expected, &raw_snapshot);
        drop(target);
        let reopened = Db::open(&target_path).unwrap();
        assert_restored(&f, &reopened, &expected, &raw_snapshot);
        assert_eq!(observations(&f, &reopened), expected_observations);
    }
}

mod rule_workflow;
mod workflow;
