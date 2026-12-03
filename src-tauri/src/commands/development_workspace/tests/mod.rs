//! 开发工作空间测试：共享夹具见 `common`，用例按分片组织。

use super::*;
use crate::error::AppError;
use std::process::Command;

mod common;
pub(crate) use common::*;

mod part_01;
mod part_02;
mod part_03;
mod part_04;
