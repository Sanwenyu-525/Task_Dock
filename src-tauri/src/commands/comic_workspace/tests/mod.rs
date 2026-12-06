//! 漫剧工作空间测试：共享夹具见 `common`，用例按分片组织。

use super::*;
use crate::commands::backup::{read_bundle, write_bundle, BackupKind, BackupSources};
use crate::commands::data::{self, ImportOptions};
use crate::commands::project_workspace::{
    workspace_project_save_impl, workspace_project_set_status_impl, WorkspaceProject,
};

mod common;
pub(crate) use common::*;

mod part_01;
mod part_02;
mod part_03;
mod part_04;
mod production;
