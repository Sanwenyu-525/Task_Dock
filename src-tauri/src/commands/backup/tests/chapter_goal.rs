//! 章级目标随章节进行 Full/Quick 备份；旧包缺列恢复为未设置。

use super::*;
use crate::commands::project_workspace::{self as workspace, novel_chapter_goal};

fn seed_goals(db: &Db) -> (String, Vec<String>) {
    let project = workspace::workspace_project_save_impl(
        db,
        None,
        "章节目标备份".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let mut chapters = Vec::new();
    for title in ["已有目标", "已清除目标", "从未设置目标"] {
        let chapter =
            workspace::novel_chapter_save_impl(db, None, project.clone(), None, title.into(), None)
                .unwrap();
        workspace::novel_chapter_save_content_impl(db, &chapter.id, format!("  {title}🌊\n"))
            .unwrap();
        chapters.push(chapter.id);
    }
    novel_chapter_goal::novel_chapter_goal_save_impl(db, &project, &chapters[0], 3000, 0).unwrap();
    novel_chapter_goal::novel_chapter_goal_save_impl(db, &project, &chapters[1], 2000, 0).unwrap();
    novel_chapter_goal::novel_chapter_goal_save_impl(db, &project, &chapters[1], 0, 1).unwrap();
    (project, chapters)
}

fn assert_goals(db: &Db, chapters: &[String], legacy: bool) {
    for (index, id) in chapters.iter().enumerate() {
        let row = workspace::novel_chapter_get_impl(db, id).unwrap();
        let expected = if legacy {
            (None, 0)
        } else {
            [(Some(3000), 1), (None, 2), (None, 0)][index]
        };
        assert_eq!(
            (row.summary.target_words, row.summary.goal_revision),
            expected
        );
        assert!(row.content.starts_with("  ") && row.content.ends_with("🌊\n"));
    }
    db.with_conn(|conn| {
        let violations: i64 =
            conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })?;
        assert_eq!(violations, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn chapter_goals_roundtrip_full_and_quick_file_restore_and_reopen() {
    let source = memdb();
    let (project, chapters) = seed_goals(&source);
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, read, root) = write_then_read(&source, kind);
        let exported = spilled_rows(&read, "novel_chapters");
        let first = exported
            .iter()
            .find(|row| row["id"].as_str() == Some(chapters[0].as_str()))
            .unwrap();
        assert_eq!(first["target_words"], 3000);
        assert_eq!(first["goal_revision"], 1);
        let target_root = root.join("target");
        std::fs::create_dir(&target_root).unwrap();
        let target_path = target_root.join("target.db");
        let target = Db::open(&target_path).unwrap();
        let outcome = restore_bundle(
            &target_root,
            &target,
            &path,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert_goals(&target, &chapters, false);
        assert!(matches!(
            novel_chapter_goal::novel_chapter_goal_save_impl(
                &target,
                &project,
                &chapters[1],
                1000,
                0
            ),
            Err(AppError::Conflict(_))
        ));
        drop(target);
        let reopened = Db::open(&target_path).unwrap();
        assert_goals(&reopened, &chapters, false);
        drop(reopened);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[test]
fn chapter_goals_missing_in_old_full_and_quick_restore_with_defaults() {
    let source = memdb();
    let (_, chapters) = seed_goals(&source);
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let (path, _, root) = write_then_read(&source, kind);
        let legacy = root.join("pre-chapter-goal.jsonl");
        rewrite_lines(&path, &legacy, |lines| {
            for line in lines
                .iter_mut()
                .filter(|line| line["table"] == "novel_chapters")
            {
                for row in line["rows"].as_array_mut().unwrap() {
                    let row = row.as_object_mut().unwrap();
                    assert!(row.remove("target_words").is_some());
                    assert!(row.remove("goal_revision").is_some());
                }
            }
        });
        let target_root = root.join("target");
        std::fs::create_dir(&target_root).unwrap();
        let target = Db::open(&target_root.join("target.db")).unwrap();
        seed_goals(&target);
        let outcome = restore_bundle(
            &target_root,
            &target,
            &legacy,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert_goals(&target, &chapters, true);
        assert_eq!(
            workspace::novel_chapter_list_impl(
                &target,
                &workspace::novel_chapter_get_impl(&target, &chapters[0])
                    .unwrap()
                    .summary
                    .project_id
            )
            .unwrap()
            .len(),
            3
        );
        drop(target);
        std::fs::remove_dir_all(root).unwrap();
    }
}
