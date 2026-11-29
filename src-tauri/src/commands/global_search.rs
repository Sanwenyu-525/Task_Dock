//! 全局搜索命令：薄壳。实际查询与排序在 `crate::global_search`。
//!
//! async + spawn_blocking：搜索走 SQLite 读连接池，绝不阻塞 Tauri 主线程；
//! 持有的只是 `Arc<Db>` 克隆，不长期占用连接。

use std::sync::Arc;

use tauri::State;

use crate::db::Db;
use crate::error::AppResult;
use crate::global_search::{run_search_scoped, GlobalSearchResponse};

/// 统一只读搜索。
/// - `query`：关键词（后端 trim/截断，空串返回空结果）；
/// - `categories`：可选分类过滤（`tasks|clipboard|capture|shelf|apps|agents|workspace|planning|notes|life|knowledge`），
///   缺省/空数组 = 全部分类；非法值返回 Validation 错误；
/// - `limit_per_category`：每类返回上限，缺省 6、上限 20；
/// - `workspace_project_id`：可选项目作用域（沉浸工作空间 P1）。提供时只搜与该
///   项目存在显式关联的分类（任务 / 暂存 / 工作现场 / 规划），其余分类不返回。
#[tauri::command]
pub async fn global_search(
    db: State<'_, Arc<Db>>,
    query: String,
    categories: Option<Vec<String>>,
    limit_per_category: Option<u32>,
    workspace_project_id: Option<String>,
) -> AppResult<GlobalSearchResponse> {
    let db = db.inner().clone();
    let cats = categories.unwrap_or_default();
    let started = std::time::Instant::now();
    let result = tauri::async_runtime::spawn_blocking(move || {
        run_search_scoped(
            &db,
            &query,
            &cats,
            limit_per_category.unwrap_or(0),
            workspace_project_id.as_deref(),
        )
    })
    .await
    .map_err(|e| crate::error::AppError::Agent(format!("搜索任务失败: {}", e)));
    match result {
        Ok(Ok(response)) => {
            crate::diagnostics::metrics::record_duration_async("search", "query", started);
            Ok(response)
        }
        Ok(Err(e)) | Err(e) => {
            // 一次调用无论成败记一次耗时；失败额外记一次失败（docs/DIAGNOSTICS.md §26.3）。
            crate::diagnostics::metrics::record_duration_async("search", "query", started);
            crate::diagnostics::metrics::record_failure("search", "query", &e);
            Err(e)
        }
    }
}
