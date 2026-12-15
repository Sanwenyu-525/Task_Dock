//! 小说工作空间测试：共享夹具见 `common`，用例按分片组织。

use super::*;
use crate::commands::novel_arcs_threads::{
    story_thread_links_set_impl, story_thread_save_impl, story_thread_snapshot_impl,
    NovelStoryThreadDraft, NovelStoryThreadLinkDraft,
};
use crate::commands::project_workspace::{
    novel_chapter_save_impl, novel_volume_save_impl, workspace_project_list_impl,
    workspace_project_save_impl, workspace_project_set_status_impl, WorkspaceProject,
};

mod common;
pub(crate) use common::*;

mod part_01;
mod part_02;
mod part_03;
mod part_04;
mod part_05;
mod part_06;
mod faction_membership;
mod faction_matching;
