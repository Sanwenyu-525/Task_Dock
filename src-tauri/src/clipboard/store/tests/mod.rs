//! 剪贴板持久化测试：按域拆分为多个测试模块。

use super::*;
use crate::clipboard::CapturedImage;

mod common;
pub(crate) use common::*;

mod part_01;
mod part_02;
mod part_03;
mod part_04;
mod part_05;
mod part_06;
mod part_07;
mod part_08;
