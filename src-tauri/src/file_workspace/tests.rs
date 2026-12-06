//! 文件工作空间测试：路径校验、目录分页、传输预览、删除与批处理。

pub(crate) use super::*;
pub(crate) use std::collections::HashMap;
pub(crate) use std::sync::Mutex;
pub(crate) use std::sync::OnceLock;

/// 旧用例不关心操作 ID：本地薄包装固定传 `None`（后端自行生成）。
/// 局部定义优先于 `use super::*` 的全局导入，避免改动 15 处调用点。
fn copy_paths(
    paths: &[String],
    dir: &Path,
    conflict: Conflict,
    protected: &[PathBuf],
) -> AppResult<FsOpReport> {
    super::copy_paths(paths, dir, conflict, None, protected)
}

fn move_paths(
    paths: &[String],
    dir: &Path,
    conflict: Conflict,
    protected: &[PathBuf],
) -> AppResult<FsOpReport> {
    super::move_paths(paths, dir, conflict, None, protected)
}

fn delete_paths(paths: &[String], permanent: bool, protected: &[PathBuf]) -> AppResult<FsOpReport> {
    super::delete_paths(paths, permanent, None, protected)
}

mod common;
pub(crate) use common::*;

mod listing_categories;
mod part_01;
mod part_02;
mod part_03;
mod part_04;
