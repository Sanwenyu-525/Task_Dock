//! 漫画 Agent 域单元测试

use super::*;
use crate::agent_access::store::NoGuard;
use crate::agent_access::Source;
use std::sync::atomic::{AtomicUsize, Ordering};

static NEXT: AtomicUsize = AtomicUsize::new(0);

fn local() -> Principal {
    Principal::local(Source::Cli)
}

fn seed_project(db: &Db, kind: &str, status: &str, root: &str) -> String {
    let id = format!("c-{}-{}", kind, NEXT.fetch_add(1, Ordering::Relaxed));
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects
               (id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
             VALUES (?1,'漫剧项目',?2,?3,?4,NULL,'','2026-01-01','2026-01-01')",
            rusqlite::params![id, kind, status, root],
        )?;
        Ok(())
    })
    .unwrap();
    id
}

fn seed_episode(db: &Db, project: &str, id: &str, script: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_episodes
               (id, project_id, episode_no, title, synopsis, script, status, progress,
                character_ids_json, sort_order, created_at, updated_at)
             VALUES (?1, ?2, 1, '第1集', '梗概', ?3, 'draft', 0, '[]', 0,
                '2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, script],
        )?;
        Ok(())
    })
    .unwrap();
}

fn set_episode_roster(db: &Db, episode: &str, roster: &[&str]) {
    let json = serde_json::to_string(roster).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE comic_episodes SET character_ids_json = ?2 WHERE id = ?1",
            rusqlite::params![episode, json],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_shot(db: &Db, project: &str, episode: &str, id: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_shots
               (id, project_id, episode_id, shot_no, description, character_ids_json,
                scene_id, dialogue, shot_size, camera_move, duration_sec, status,
                asset_refs_json, note, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, 1, '镜头', '[]', NULL, '', '', '', 0, 'todo',
                '[]', '', 0, '2026-01-01', '2026-01-01')",
            rusqlite::params![id, project, episode],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_media(db: &Db, project: &str, shot: &str, id: &str, path: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_media_versions
               (id, project_id, shot_id, character_id, scene_id, file_path, media_kind,
                version_label, status, review_note, source, generation_run_id,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, NULL, NULL, ?4, 'image', 'v1', 'candidate', '',
                'imported', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, shot, path],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_character(db: &Db, project: &str, id: &str, path: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_characters
               (id, project_id, name, role, description, ref_image_path, sort_order,
                created_at, updated_at)
             VALUES (?1, ?2, '林远', '主角', '角色设定', ?3, 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, path],
        )?;
        Ok(())
    })
    .unwrap();
}

fn seed_scene(db: &Db, project: &str, id: &str, path: &str) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO comic_scenes
               (id, project_id, name, description, ref_image_path, sort_order,
                created_at, updated_at)
             VALUES (?1, ?2, '篮球场', '场景设定', ?3, 0,
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            rusqlite::params![id, project, path],
        )?;
        Ok(())
    })
    .unwrap();
}

fn update(
    db: &Db,
    p: &Principal,
    project: &str,
    id: &str,
    label: &str,
    status: Option<&str>,
    note: &str,
    expected: i64,
) -> AppResult<(AgentMediaVersion, i64)> {
    update_media_with_guard(
        db,
        p,
        project,
        id,
        label.into(),
        status.map(|s| s.to_string()),
        note.into(),
        expected,
        &NoGuard,
    )
}

mod part_01;
mod part_02;
