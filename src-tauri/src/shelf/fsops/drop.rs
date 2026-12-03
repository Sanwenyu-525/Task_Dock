//! 暂存架落架：复制、移动、落架条目与诊断。

pub(crate) use super::*;

mod batch;
mod copy_move;
mod entry;
mod support;

pub(crate) use batch::*;
pub(crate) use copy_move::*;
pub(crate) use entry::*;
pub(crate) use support::*;
