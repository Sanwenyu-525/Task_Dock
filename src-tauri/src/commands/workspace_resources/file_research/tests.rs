use super::*;
use crate::commands::{project_workspace, workspace_resources};
use crate::notes::store::{self as notes, CreateNoteInput};
use std::{fs, path::Path};

const ORIGINAL: &str = "  港口的钟慢一刻。\r\n守夜人按潮水换班。\r第三行有符号 🌊。\n";

struct Fixture {
    db: Db,
    project: String,
    source_id: String,
    file: PathBuf,
    root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let installed: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='novel_file_research_notes')",
                [],
                |row| row.get(0),
            )?;
            if !installed {
                conn.execute_batch(SCHEMA)?;
            }
            Ok(())
        })
        .unwrap();
        let project = project(&db, "novel");
        let root =
            std::env::temp_dir().join(format!("taskdock-file-research-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let file = root.join("港口原件.txt");
        fs::write(&file, ORIGINAL).unwrap();
        let source = workspace_resources::save_impl(
            &db,
            &project,
            "artifact",
            &file.to_string_lossy(),
            "港口考据",
            "",
        )
        .unwrap();
        Self {
            db,
            project,
            source_id: source.id,
            file,
            root,
        }
    }

    fn preview(&self) -> FileResearchPreview {
        preview_impl(&self.db, &self.project, &self.source_id, &[]).unwrap()
    }

    fn input(&self) -> FileResearchNoteInput {
        FileResearchNoteInput {
            request_id: uuid::Uuid::new_v4().to_string(),
            title: "港口调研".into(),
            excerpt: "港口的钟慢一刻。\n守夜人按潮水换班。".into(),
            observation: "作者判断：用钟声解释换班。\n  保留判断的缩进。".into(),
            expected_sha256: self.preview().sha256,
        }
    }

    fn create(&self, input: FileResearchNoteInput) -> AppResult<FileResearchNoteCreated> {
        create_impl(&self.db, &self.project, &self.source_id, input, &[])
    }

    fn count(&self, table: &str) -> i64 {
        assert!(matches!(
            table,
            "notes" | "workspace_resource_links" | "novel_file_research_notes"
        ));
        self.db
            .with_read(|conn| {
                Ok(
                    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                        row.get(0)
                    })?,
                )
            })
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.file);
        let _ = fs::remove_dir(&self.root);
    }
}

fn project(db: &Db, kind: &str) -> String {
    project_workspace::workspace_project_save_impl(
        db,
        None,
        "本地资料测试".into(),
        kind.into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id
}

#[test]
fn preview_normalizes_visible_text_and_saved_note_retains_exact_excerpt_and_author_conclusion() {
    let fixture = Fixture::new();
    let preview = fixture.preview();
    assert_eq!(preview.title, "港口原件.txt");
    assert_eq!(
        preview.text,
        ORIGINAL.replace("\r\n", "\n").replace('\r', "\n")
    );
    assert!(!preview.truncated);
    assert_eq!(preview.sha256, content_sha256(&preview.text));
    let input = fixture.input();
    let result = fixture.create(input.clone()).unwrap();
    let note = notes::get(&fixture.db, &result.note_id).unwrap();
    assert_eq!(
        note.content,
        format!(
            "## 原文摘录\n\n{}\n\n## 调研结论\n\n{}",
            input.excerpt, input.observation
        )
    );
    assert!(!note
        .content
        .contains(&fixture.file.to_string_lossy().to_string()));
    assert_eq!(fs::read_to_string(&fixture.file).unwrap(), ORIGINAL);
    let source = note_source_impl(&fixture.db, &fixture.project, &note.id)
        .unwrap()
        .unwrap();
    assert_eq!(source.source_label, "港口原件.txt");
    let link = source.source_link.unwrap();
    assert_eq!(link.id, fixture.source_id);
    assert!(link.target_exists);
    assert_eq!(fixture.count("notes"), 1);
    assert_eq!(fixture.count("workspace_resource_links"), 2);
}

#[test]
fn identical_request_replays_once_changed_payload_conflicts_and_deleted_note_never_recreates() {
    let fixture = Fixture::new();
    let input = fixture.input();
    let first = fixture.create(input.clone()).unwrap();
    assert_eq!(fixture.create(input.clone()).unwrap(), first);
    let mut changed = input.clone();
    changed.observation.push_str("不同判断");
    assert!(matches!(
        fixture.create(changed),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(fixture.count("notes"), 1);
    assert!(notes::delete(&fixture.db, &first.note_id).unwrap());
    assert!(matches!(fixture.create(input), Err(AppError::Conflict(_))));
    assert_eq!(fixture.count("notes"), 0);
    assert_eq!(fixture.count("novel_file_research_notes"), 1);
}

#[test]
fn file_changes_or_false_excerpts_reject_without_partial_note_or_association() {
    let fixture = Fixture::new();
    let input = fixture.input();
    fs::write(&fixture.file, "不同原件").unwrap();
    assert!(matches!(fixture.create(input), Err(AppError::Conflict(_))));
    let mut new_input = fixture.input();
    new_input.excerpt = "原件没有出现的文字".into();
    assert!(fixture.create(new_input).is_err());
    assert_eq!(fixture.count("notes"), 0);
    assert_eq!(fixture.count("workspace_resource_links"), 1);
    assert_eq!(fixture.count("novel_file_research_notes"), 0);
}

#[test]
fn project_kind_cross_project_source_missing_source_and_archived_writes_are_rejected() {
    let fixture = Fixture::new();
    let other = project(&fixture.db, "novel");
    let game = project(&fixture.db, "game");
    assert!(preview_impl(&fixture.db, &other, &fixture.source_id, &[]).is_err());
    assert!(preview_impl(&fixture.db, &game, &fixture.source_id, &[]).is_err());
    let input = fixture.input();
    assert!(create_impl(&fixture.db, &other, &fixture.source_id, input.clone(), &[]).is_err());
    fixture
        .db
        .with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_projects SET status='archived' WHERE id=?1",
                [&fixture.project],
            )?;
            Ok(())
        })
        .unwrap();
    assert!(fixture.create(input).is_err());
    assert_eq!(
        fixture.preview().text,
        ORIGINAL.replace("\r\n", "\n").replace('\r', "\n")
    );
    assert_eq!(fixture.count("notes"), 0);
}

#[test]
fn association_failure_rolls_back_created_note_and_source_record() {
    let fixture = Fixture::new();
    fixture.db.with_conn(|conn| {
        conn.execute_batch("CREATE TEMP TRIGGER fail_research_note_link BEFORE INSERT ON workspace_resource_links
            WHEN NEW.kind='note' BEGIN SELECT RAISE(ABORT,'injected link failure'); END;")?;
        Ok(())
    }).unwrap();
    assert!(fixture.create(fixture.input()).is_err());
    assert_eq!(fixture.count("notes"), 0);
    assert_eq!(fixture.count("workspace_resource_links"), 1);
    assert_eq!(fixture.count("novel_file_research_notes"), 0);
}

#[test]
fn removed_source_or_note_association_retains_history_and_blocks_replay() {
    let fixture = Fixture::new();
    let input = fixture.input();
    let saved = fixture.create(input.clone()).unwrap();
    workspace_resources::remove_impl(&fixture.db, &fixture.project, &saved.note_link_id).unwrap();
    assert!(fixture.create(input.clone()).is_err());
    workspace_resources::remove_impl(&fixture.db, &fixture.project, &fixture.source_id).unwrap();
    let source = note_source_impl(&fixture.db, &fixture.project, &saved.note_id)
        .unwrap()
        .unwrap();
    assert_eq!(source.source_label, "港口原件.txt");
    assert!(source.source_link.is_none());
    assert!(fixture.create(input).is_err());
    assert_eq!(fixture.count("notes"), 1);
    assert_eq!(fixture.count("novel_file_research_notes"), 1);
}

#[test]
fn replaced_original_link_and_unavailable_file_do_not_misidentify_history() {
    let fixture = Fixture::new();
    let saved = fixture.create(fixture.input()).unwrap();
    fs::remove_file(&fixture.file).unwrap();
    assert!(
        !note_source_impl(&fixture.db, &fixture.project, &saved.note_id)
            .unwrap()
            .unwrap()
            .source_link
            .unwrap()
            .target_exists
    );
    fixture
        .db
        .with_conn(|conn| {
            conn.execute(
                "UPDATE workspace_resource_links SET target=?2 WHERE id=?1",
                params![fixture.source_id, fixture.root.to_string_lossy()],
            )?;
            Ok(())
        })
        .unwrap();
    assert!(
        note_source_impl(&fixture.db, &fixture.project, &saved.note_id)
            .unwrap()
            .unwrap()
            .source_link
            .is_none()
    );
    assert!(
        note_source_impl(&fixture.db, &fixture.project, "ordinary-note")
            .unwrap()
            .is_none()
    );
}

#[test]
fn encoding_is_strict_and_preview_is_bounded_at_valid_character_boundaries() {
    let fixture = Fixture::new();
    for bytes in [
        vec![0xef, 0xbb, 0xbf, 0xff],
        vec![0xff, 0xfe, 0x00, 0xd8],
        vec![0xfe, 0xff, 0x00],
        vec![b'a', 0, b'b'],
    ] {
        fs::write(&fixture.file, bytes).unwrap();
        assert!(preview_impl(&fixture.db, &fixture.project, &fixture.source_id, &[]).is_err());
    }
    for little_endian in [true, false] {
        let mut bytes = if little_endian {
            vec![0xff, 0xfe]
        } else {
            vec![0xfe, 0xff]
        };
        for unit in "钟声 🌊\r\n".encode_utf16() {
            bytes.extend_from_slice(&if little_endian {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            });
        }
        fs::write(&fixture.file, bytes).unwrap();
        assert_eq!(fixture.preview().text, "钟声 🌊\n");
    }
    let long = "港".repeat(PREVIEW_BYTES / 3 + 2);
    fs::write(&fixture.file, long).unwrap();
    let preview = fixture.preview();
    assert!(preview.truncated);
    assert!(preview.text.len() <= PREVIEW_BYTES);
    assert!(!preview.text.contains('\u{fffd}'));
}

#[test]
fn protected_directories_non_text_files_and_non_note_links_are_rejected() {
    let fixture = Fixture::new();
    assert!(preview_impl(
        &fixture.db,
        &fixture.project,
        &fixture.source_id,
        &[fixture.root.clone()]
    )
    .is_err());
    assert!(create_impl(
        &fixture.db,
        &fixture.project,
        &fixture.source_id,
        fixture.input(),
        &[fixture.root.clone()]
    )
    .is_err());
    let non_text = workspace_resources::save_impl(
        &fixture.db,
        &fixture.project,
        "artifact",
        &fixture.root.join("data.pdf").to_string_lossy(),
        "",
        "",
    )
    .unwrap();
    assert!(preview_impl(&fixture.db, &fixture.project, &non_text.id, &[]).is_err());
    let note = notes::create(&fixture.db, CreateNoteInput::default()).unwrap();
    let link =
        workspace_resources::save_impl(&fixture.db, &fixture.project, "note", &note.id, "", "")
            .unwrap();
    assert!(preview_impl(&fixture.db, &fixture.project, &link.id, &[]).is_err());
}

#[test]
fn oversized_unknown_or_empty_payloads_fail_and_history_only_has_project_foreign_key() {
    let fixture = Fixture::new();
    let input = fixture.input();
    let mut blank_title = input.clone();
    blank_title.title = " ".into();
    let mut control_request = input.clone();
    control_request.request_id = "request\0".into();
    let mut malformed_hash = input.clone();
    malformed_hash.expected_sha256 = "x".repeat(64);
    for invalid in [blank_title, control_request, malformed_hash] {
        assert!(fixture.create(invalid).is_err());
    }
    let mut oversized = input.clone();
    oversized.observation = "字".repeat(20_001);
    assert!(fixture.create(oversized).is_err());
    let mut empty = input.clone();
    empty.excerpt.clear();
    empty.observation.clear();
    assert!(fixture.create(empty).is_err());
    let mut value = serde_json::to_value(input.clone()).unwrap();
    value["unexpected"] = serde_json::json!(true);
    assert!(serde_json::from_value::<FileResearchNoteInput>(value).is_err());
    let saved = fixture.create(input).unwrap();
    fixture
        .db
        .with_conn(|conn| {
            assert!(conn
                .execute(
                    "UPDATE novel_file_research_notes SET source_label='changed' WHERE note_id=?1",
                    [&saved.note_id]
                )
                .is_err());
            let parent_tables = conn
                .prepare("PRAGMA foreign_key_list(novel_file_research_notes)")?
                .query_map([], |row| row.get::<_, String>(2))?
                .collect::<Result<Vec<_>, _>>()?;
            assert_eq!(parent_tables, ["workspace_projects"]);
            Ok(())
        })
        .unwrap();
    assert!(!SCHEMA.contains("target TEXT"));
    assert!(Path::new(&fixture.file).is_absolute());
}
