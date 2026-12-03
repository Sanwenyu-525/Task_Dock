//! 文件工作空间测试共享夹具。

use super::*;

pub(crate) fn memdb() -> Db {
    Db::open_in_memory().unwrap()
}

pub(crate) fn proj_input(name: &str) -> ProjectInput {
    ProjectInput {
        name: name.into(),
        description: String::new(),
        status: None,
        target_date: None,
    }
}

pub(crate) fn feat_input(title: &str) -> FeatureInput {
    FeatureInput {
        title: title.into(),
        description: String::new(),
        acceptance_criteria: String::new(),
        status: None,
        priority: None,
        milestone_id: None,
        target_date: None,
    }
}

pub(crate) fn count(db: &Db, sql: &str) -> i64 {
    db.with_conn(|c| c.query_row(sql, [], |r| r.get(0)).map_err(AppError::from))
        .unwrap()
}
