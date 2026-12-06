//! 文件工作空间测试：路径校验、目录分页、传输预览、删除与批处理。

pub(crate) use super::*;
pub(crate) use crate::db::Db;

mod common;
pub(crate) use common::*;

mod completion;
mod part_01;
mod part_02;
mod part_03;
