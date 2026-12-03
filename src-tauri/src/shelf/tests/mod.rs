//! 暂存架单元测试：路径安全、生命周期、引用/托管、配额、清理、分组与备份。

//! 文件暂存架单元测试：路径安全、添加/删除生命周期、引用/托管语义、
//! 配额与磁盘安全、过期清理、孤儿兜底、分组、任务关联、备份读写。
//!
//! 数据隔离：全部使用 `Db::open_in_memory` + 独立临时目录，不触碰用户数据。

pub(crate) use super::*;

pub(crate) use serde_json::json;

mod common;
pub(crate) use common::*;

mod part_01;
mod part_02;
mod part_03;
mod part_04;
mod part_05;
mod part_06;
