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

mod part_01;
mod part_02;
mod part_03;
