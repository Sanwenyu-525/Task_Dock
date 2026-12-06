//! 按集制作检查的范围、截断、只读和事实语义。

use super::*;

fn create_episode(db: &Db, project_id: &str, script: &str) -> ComicEpisode {
    comic_episode_save_impl(
        db,
        None,
        project_id.into(),
        None,
        "制作检查剧集".into(),
        "".into(),
        script.into(),
        "draft".into(),
        0,
        None,
        None,
    )
    .unwrap()
}

fn shot(
    db: &Db,
    episode: &ComicEpisode,
    description: &str,
    duration: f64,
    status: &str,
) -> ComicShot {
    comic_shot_save_impl(
        db,
        None,
        episode.project_id.clone(),
        episode.id.clone(),
        None,
        description.into(),
        None,
        None,
        "".into(),
        "".into(),
        "".into(),
        Some(duration),
        status.into(),
        None,
        "".into(),
        None,
    )
    .unwrap()
}

#[test]
fn comic_production_check_empty_script_and_no_shots_are_episode_issues() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "空制作检查");
    let episode = create_episode(&db, &project.id, " \n\t\u{3000}");
    let report = comic_episode_production_check_impl(&db, &project.id, &episode.id).unwrap();

    assert_eq!(report.shot_count, 0);
    assert_eq!(report.total_duration_sec, 0.0);
    assert_eq!(report.issue_count, 2);
    assert_eq!(report.issues[0].code, "script_empty");
    assert_eq!(report.issues[1].code, "shots_empty");
    assert!(report
        .issues
        .iter()
        .all(|i| i.shot_id.is_none() && i.shot_no.is_none()));
    let json = serde_json::to_value(report).unwrap();
    assert_eq!(json["projectId"], project.id);
    assert_eq!(json["episodeId"], episode.id);
    assert_eq!(json["issueCount"], 2);
    assert!(json["issues"][0]["shotId"].is_null());
}

#[test]
fn comic_production_check_counts_each_problem_and_uses_adoption_not_completion() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "制作事实");
    let episode = create_episode(&db, &project.id, "剧本内容");
    let bad = shot(&db, &episode, " \n\u{3000}", 0.0, "blocked");
    let ready = shot(&db, &episode, "完整画面描述", 2.5, "todo");
    let done = shot(&db, &episode, "已完成但未采用素材", 1.5, "done");
    let media = comic_media_import_impl(
        &db,
        None,
        project.id.clone(),
        Some(ready.id.clone()),
        None,
        None,
        "C:/missing-production-check/reference.png".into(),
        "image".into(),
        None,
        None,
    )
    .unwrap();
    comic_media_adopt_impl(&db, &media.id).unwrap();

    let report = comic_episode_production_check_impl(&db, &project.id, &episode.id).unwrap();
    assert_eq!(report.shot_count, 3);
    assert_eq!(report.total_duration_sec, 4.0);
    assert_eq!(report.issue_count, 5);
    let codes: Vec<_> = report.issues.iter().map(|issue| issue.code).collect();
    assert_eq!(
        codes,
        [
            "shot_description_missing",
            "shot_duration_missing",
            "shot_blocked",
            "shot_media_not_adopted",
            "shot_media_not_adopted"
        ]
    );
    assert!(report.issues[..4]
        .iter()
        .all(|i| i.shot_id.as_deref() == Some(bad.id.as_str())));
    assert_eq!(report.issues[0].shot_no, Some(bad.shot_no.to_string()));
    assert_eq!(report.issues[4].shot_id.as_deref(), Some(done.id.as_str()));
    // 已采用素材即满足本项；本轮不探测外部文件，也不强制景别、运镜或完成状态。
    assert!(report
        .issues
        .iter()
        .all(|issue| issue.shot_id.as_deref() != Some(ready.id.as_str())));

    db.with_conn(|conn| {
        conn.execute("DELETE FROM comic_shots WHERE id != ?1", params![ready.id])?;
        Ok(())
    })
    .unwrap();
    let clean = comic_episode_production_check_impl(&db, &project.id, &episode.id).unwrap();
    assert_eq!(clean.shot_count, 1);
    assert_eq!(clean.issue_count, 0);
    assert!(clean.issues.is_empty());
    assert_eq!(clean.total_duration_sec, 2.5);
}

#[test]
fn comic_production_check_hides_foreign_episode_and_allows_archived_reads() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "检查作用域");
    let other = create_comic_project(&db, "其他项目");
    let episode = create_episode(&db, &project.id, "剧本");
    let foreign = comic_episode_production_check_impl(&db, &other.id, &episode.id).unwrap_err();
    let missing = comic_episode_production_check_impl(&db, &other.id, "missing").unwrap_err();
    assert!(matches!(foreign, AppError::NotFound(_)));
    assert_eq!(foreign.to_string(), missing.to_string());
    for (project_id, episode_id) in [(" ", episode.id.as_str()), (project.id.as_str(), " ")] {
        assert!(matches!(
            comic_episode_production_check_impl(&db, project_id, episode_id),
            Err(AppError::Validation(_))
        ));
    }
    let before = serde_json::to_value(comic_episode_get_impl(&db, &episode.id).unwrap()).unwrap();
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    let report = comic_episode_production_check_impl(&db, &project.id, &episode.id).unwrap();
    assert_eq!(report.issue_count, 1);
    assert_eq!(report.issues[0].code, "shots_empty");
    let after = serde_json::to_value(comic_episode_get_impl(&db, &episode.id).unwrap()).unwrap();
    assert_eq!(before, after);
}

#[test]
fn comic_production_check_limits_details_but_counts_all_scoped_issues() {
    let db = Db::open_in_memory().unwrap();
    let project = create_comic_project(&db, "有界检查");
    let episode = create_episode(&db, &project.id, "剧本");
    let other_episode = create_episode(&db, &project.id, "另一个剧本");
    shot(&db, &other_episode, "", 0.0, "blocked");
    db.with_conn(|conn| {
        for index in 0..35 {
            conn.execute(
                "INSERT INTO comic_shots
                 (id, project_id, episode_id, shot_no, description, duration_sec, status,
                  sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, '', 0, 'blocked', ?4, '2026-12-06', '2026-12-06')",
                params![
                    format!("production-{index:03}"),
                    project.id,
                    episode.id,
                    index
                ],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let report = comic_episode_production_check_impl(&db, &project.id, &episode.id).unwrap();
    assert_eq!(report.shot_count, 35);
    assert_eq!(report.issue_count, 140);
    assert_eq!(report.issues.len(), 100);
    assert_eq!(report.issues[0].shot_no.as_deref(), Some("0"));
    assert_eq!(report.issues[99].shot_no.as_deref(), Some("24"));
    let repeated = comic_episode_production_check_impl(&db, &project.id, &episode.id).unwrap();
    assert_eq!(
        serde_json::to_value(report).unwrap(),
        serde_json::to_value(repeated).unwrap()
    );
}
