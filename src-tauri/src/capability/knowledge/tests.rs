//! 知识库测试

use super::*;

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("td-cap-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn kb(db: &Db, name: &str) -> String {
    create_base_impl(
        db,
        KnowledgeBaseInput {
            name: name.into(),
            description: String::new(),
            kind: "personal".into(),
            project_id: None,
            workspace_id: None,
        },
    )
    .unwrap()
    .id
}

#[test]
fn replay_uses_the_active_database_profile() {
    let first = temp_dir("first-profile");
    let second = temp_dir("second-profile");
    let db = Db::open(&second.join("task-dock.db")).unwrap();
    let kb_id = uuid::Uuid::new_v4().to_string();
    let rel = format!("{kb_id}/{}.txt", uuid::Uuid::new_v4());
    let first_copy = knowledge_root(&first).join(&rel);
    std::fs::create_dir_all(first_copy.parent().unwrap()).unwrap();
    std::fs::write(&first_copy, "第一份配置的副本").unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO knowledge_managed_delete_jobs(kb_id,doc_id,managed_rel_path) VALUES (?1,'doc',?2)",
            params![kb_id, rel],
        )?;
        Ok(())
    }).unwrap();
    let root = profile_data_dir(&db).unwrap();
    assert_eq!(root, second);
    retry_managed_deletes(&db, &root).unwrap();
    assert_eq!(
        std::fs::read_to_string(first_copy).unwrap(),
        "第一份配置的副本"
    );
    let state: String = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT status FROM knowledge_managed_delete_jobs",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(state, "done");
    drop(db);
    std::fs::remove_dir_all(first).unwrap();
    std::fs::remove_dir_all(second).unwrap();
}

mod managed_cleanup;
mod part_01;
mod part_02;
mod part_03;
mod text_limit;
mod source_freshness;
mod source_update;
