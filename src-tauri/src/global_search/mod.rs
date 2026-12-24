//! 全局搜索（v0.9）：统一本地只读检索层。
//!
//! 设计要点（详见 docs/global-search/README.md）：
//! - 单一命令 `global_search`：一次请求在**同一个只读连接**（`Db::with_read`，PRAGMA
//!   query_only）内顺序查询各分类，不跨分类持有读事务。
//! - 只读：不写任何业务表；命中只返回元数据与短摘要，不读图片/HTML/大正文二进制。
//! - SQL 全部参数绑定，LIKE 模式由 `db::like_pattern` 统一转义。
//!   剪贴板字段已静态加密，改为只读连接内
//!   取最近 5000 条页字段、按 AAD 解密后过滤，不再对密文做 LIKE。
//! - Agent 隔离：只搜 `agent_*.origin = 'real'` 且来源 `hidden = 0` 的会话/轮次
//!   （对齐 `agents::snapshot_query` 的可见性规则），不返回对话内容/payload/meta。
//! - 排序确定性：匹配等级（精确 > 标题前缀 > 标题包含 > 正文/元数据命中）稳定排序，
//!   同级保持 SQL 内业务次序（未完成优先 / 置顶收藏优先 / 时间新优先）。
//! - 分页：每类 `LIMIT limit+1` 判断 `has_more`，不一次加载全部历史。

use rusqlite::{params, Connection};

use serde::Serialize;

use crate::db::Db;

use crate::error::{AppError, AppResult};

/// 支持的搜索分类（前端分类筛选与后端一一对应）。
pub const CATEGORIES: [&str; 13] = [
    "tasks",
    "clipboard",
    "capture",
    "shelf",
    "apps",
    // 网址与应用分开检索：`navigation_targets` 里 target_type='url' 的目标归这里。
    "websites",
    // 组件库：外部已发布组件索引（内置目录由前端静态索引合并）。
    "components",
    "agents",
    "workspace",
    "planning",
    "notes",
    // 生活效率系统 v1：商品购买历史、生活事件、票据。
    "life",
    // 知识与 AI 能力中心：已索引的知识文档。
    "knowledge",
];

/// 每类默认返回条数（任务书性能要求）。
pub const DEFAULT_LIMIT_PER_CATEGORY: u32 = 6;

/// 每类返回上限（防止 limit_per_category 传大值拖垮响应）。
pub const MAX_LIMIT_PER_CATEGORY: u32 = 20;

/// 搜索词最大长度（超出截断，防超长输入）。
pub const MAX_QUERY_CHARS: usize = 100;

/// 摘要字段截断长度（字符）。
const SNIPPET_MAX_CHARS: usize = 160;

/// 标题/副标题截断长度（字符）。
const TITLE_MAX_CHARS: usize = 80;

// ── 结果模型 ────────────────────────────────────────────────

// ── 工具函数 ────────────────────────────────────────────────

// ── 各分类查询（同一 &Connection 内执行）─────────────────────

// ── 入口 ────────────────────────────────────────────────────

/// 执行统一搜索。`categories` 为空/None 表示全部分类；非法分类名返回 Validation 错误。
/// 全程单只读连接（`with_read`），不写任何表。
/// 项目作用域下仍有意义的分类：只有与 `workspace_projects` 存在显式关联的
/// 任务 / 暂存 / 工作现场，以及可回指项目根的规划数据。
pub const SCOPE_CATEGORIES: [&str; 4] = ["tasks", "shelf", "workspace", "planning"];

// ── 测试 ────────────────────────────────────────────────────

#[cfg(test)]
mod component_tests;
#[cfg(test)]
mod tests;

mod part_01;
mod part_02;
mod part_03;

pub use part_01::*;
pub use part_02::*;
pub use part_03::*;
