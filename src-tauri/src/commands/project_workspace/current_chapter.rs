//! Desktop current-manuscript read. Historical/revision reads must remain available separately.
use super::*;

pub(super) fn get(
    db: &Db,
    chapter_id: &str,
    active_project_id: Option<&str>,
) -> AppResult<NovelChapterGot> {
    match active_project_id {
        Some(project_id) => read(db, project_id, chapter_id),
        None => Ok(NovelChapterGot {
            chapter: novel_chapter_get_impl(db, chapter_id)?,
            active_project_id: None,
        }),
    }
}

/// The membership proof and body share one SQLite read snapshot. A merge cannot
/// retire the chapter between that proof and the body read. Do not fall back to
/// the retained historical row, even when the requested ID still exists there.
fn read(db: &Db, project_id: &str, chapter_id: &str) -> AppResult<NovelChapterGot> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        ensure_novel_project(&tx, project_id, false)?;
        let visible: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM novel_active_chapters c
             WHERE c.project_id = ?1 AND c.id = ?2 AND (c.volume_id IS NULL OR EXISTS(
               SELECT 1 FROM novel_volumes v WHERE v.project_id = c.project_id AND v.id = c.volume_id
             )))",
            params![project_id, chapter_id],
            |r| r.get(0),
        )?;
        if !visible {
            return Err(AppError::NotFound("当前作品目录中没有该章节，请刷新目录。".into()));
        }
        let chapter = read_chapter_in_project(&tx, project_id, chapter_id)?;
        let got = NovelChapterGot {
            active_project_id: Some(chapter.summary.project_id.clone()),
            chapter,
        };
        tx.commit()?;
        Ok(got)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(db: &Db, name: &str) -> String {
        workspace_project_save_impl(db, None, name.into(), "novel".into(), None, None, None)
            .unwrap()
            .id
    }

    fn chapter(db: &Db, project: &str, name: &str, volume: Option<String>) -> String {
        novel_chapter_save_impl(db, None, project.into(), volume, name.into(), None)
            .unwrap()
            .id
    }

    #[test]
    fn old_directory_selection_cannot_open_retired_body_but_raw_history_survives() {
        use chapter_merge::*;
        let db = Db::open_in_memory().unwrap();
        let p = project(&db, "snapshot");
        let target = chapter(&db, &p, "keep", None);
        let source = chapter(&db, &p, "retire", None);
        novel_chapter_save_content_impl(&db, &target, "target".into()).unwrap();
        novel_chapter_save_content_impl(&db, &source, "source".into()).unwrap();
        let directory = novel_chapter_list_page_impl(&db, &p, None, None, true, None).unwrap();
        let selection = directory.chapters.iter().find(|c| c.id == source).unwrap();
        let before = serde_json::to_value(get(&db, &selection.id, Some(&p)).unwrap()).unwrap();
        assert_eq!(before["activeProjectId"], serde_json::json!(&p));
        assert_eq!(before["chapter"]["id"], serde_json::json!(&selection.id));
        assert_eq!(before["chapter"]["content"], "source");
        let input = NovelChapterMergeInput {
            target_chapter_id: target.clone(),
            source_chapter_id: source.clone(),
        };
        let preview = novel_chapter_merge_preview_impl(&db, &p, input.clone()).unwrap();
        novel_chapter_merge_apply_impl(&db, &p, input, &preview.preview_hash).unwrap();
        assert!(matches!(
            get(&db, &selection.id, Some(&p)),
            Err(AppError::NotFound(_))
        ));
        let history = serde_json::to_value(get(&db, &source, None).unwrap()).unwrap();
        assert_eq!(
            history,
            serde_json::json!({ "chapter": novel_chapter_get_impl(&db, &source).unwrap() })
        );
        assert_eq!(history["chapter"]["content"], "source");
        assert_eq!(
            read(&db, &p, &target).unwrap().chapter.content,
            "target\n\nsource"
        );
    }

    #[test]
    fn archived_project_still_reads_its_active_chapter_but_foreign_chapters_and_volumes_are_hidden()
    {
        let db = Db::open_in_memory().unwrap();
        let p = project(&db, "scope");
        let other = project(&db, "other");
        let volume = novel_volume_save_impl(&db, None, p.clone(), "volume".into(), None).unwrap();
        let id = chapter(&db, &p, "active", Some(volume.id));
        let foreign_volume =
            novel_volume_save_impl(&db, None, other.clone(), "other-volume".into(), None).unwrap();
        workspace_project_set_status_impl(&db, &p, "archived".into()).unwrap();
        assert_eq!(read(&db, &p, &id).unwrap().chapter.summary.id, id);
        assert!(matches!(read(&db, &other, &id), Err(AppError::NotFound(_))));
        assert!(matches!(
            read(&db, &p, "absent"),
            Err(AppError::NotFound(_))
        ));
        // Simulate a legacy import with a valid volume FK owned by another project.
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE novel_chapters SET volume_id=?2 WHERE id=?1",
                params![id, foreign_volume.id],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(matches!(read(&db, &p, &id), Err(AppError::NotFound(_))));
        assert_eq!(novel_chapter_get_impl(&db, &id).unwrap().summary.id, id);
    }
}
