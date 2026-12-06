//! 开发项目的跨域查询、显式关系、逐项人工验收与版本交付。原业务对象仍由所属领域服务写入。

mod detail;
mod evidence;
pub mod evidence_detail;
pub mod feature_task;
pub mod graph;
pub mod import;
pub mod links;
mod projection;
pub mod quality;
pub mod quality_queue;
mod query;
mod release_manifest;
pub mod release_candidates;
pub mod releases;
mod requirement_trace;
pub mod roadmap;
mod scope;
mod sql;
mod types;

pub use types::*;

use crate::db::Db;
use crate::error::AppResult;
use std::sync::Arc;
use tauri::State;

pub fn list_items(db: &Db, request: &LifecycleRequest) -> AppResult<LifecyclePage> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let page = query::list_items(&tx, request)?;
        tx.commit()?;
        Ok(page)
    })
}

pub fn get_object(db: &Db, request: &LifecycleObjectRequest) -> AppResult<LifecycleDetail> {
    db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        let detail = detail::get_object(&tx, request)?;
        tx.commit()?;
        Ok(detail)
    })
}

#[tauri::command]
pub fn development_lifecycle_items(
    db: State<'_, Arc<Db>>,
    request: LifecycleRequest,
) -> AppResult<LifecyclePage> {
    list_items(&db, &request)
}

#[tauri::command]
pub fn development_lifecycle_object(
    db: State<'_, Arc<Db>>,
    request: LifecycleObjectRequest,
) -> AppResult<LifecycleDetail> {
    get_object(&db, &request)
}
