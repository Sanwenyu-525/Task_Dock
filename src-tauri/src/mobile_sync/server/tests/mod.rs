//! 手机接入服务测试入口。

use super::*;

mod common;
pub(crate) use common::*;

mod catalog;
mod device_files;
mod novel_receipts;
mod annotation_wire;
mod remote_sync_permit;
mod shelf;
mod sync;
mod tls;
