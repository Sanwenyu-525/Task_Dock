//! Wiki 服务的行为、权限与并发回归。

use super::*;
use crate::capability::content_hash;
use crate::capability::knowledge::{create_base_impl, create_text_impl, KnowledgeBaseInput};
use crate::db::Db;
use crate::error::AppError;

fn base(db: &Db, kind: &str, owner: Option<&str>) -> String {
    create_base_impl(
        db,
        KnowledgeBaseInput {
            name: "Wiki 测试库".into(),
            description: String::new(),
            kind: kind.into(),
            project_id: if kind == "project" {
                owner.map(str::to_string)
            } else {
                None
            },
            workspace_id: if kind == "workspace" {
                owner.map(str::to_string)
            } else {
                None
            },
        },
    )
    .unwrap()
    .id
}

fn projects(db: &Db) {
    db.with_conn(|conn| {
        for id in ["p1", "p2"] {
            conn.execute(
                "INSERT INTO workspace_projects(id,name,kind,root_path,note,status,created_at,updated_at) \
                 VALUES(?1,?1,'general','','','active','1','1')", [id],
            )?;
        }
        Ok(())
    }).unwrap();
}

fn input(kb_id: &str, slug: &str) -> WikiPageInput {
    WikiPageInput {
        kb_id: kb_id.into(),
        page_type: "concept".into(),
        slug: slug.into(),
        title: "Wiki 标题".into(),
        summary: "摘要".into(),
        content: "# Wiki 正文\n正文内容".into(),
        status: "draft".into(),
    }
}

fn create(db: &Db, kb_id: &str, slug: &str) -> WikiPage {
    create_page_impl(db, input(kb_id, slug), "all", None).unwrap()
}

fn patch(revision: i64, content: &str) -> WikiPagePatch {
    WikiPagePatch {
        expected_revision: revision,
        content: Some(content.into()),
        ..Default::default()
    }
}

mod lifecycle;
mod validation;
mod visibility;
