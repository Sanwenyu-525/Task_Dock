//! 全书或选章 UTF-8 TXT 交付：正文版本复用既有不可变快照，批次清单固定当时标题与顺序。
//! 文件先排他创建并落盘，再与清单/外部响应同事务提交；失败只清理本次文件对象。

mod create;
mod files;
mod scope;
mod store;
mod types;

pub use create::{
    create_export_impl, create_export_in_conn, create_export_scoped_impl,
    create_export_scoped_in_conn,
};
pub use files::ExportFileGuard;
pub use files::{export_file_path_impl, read_export_file};
pub use scope::normalize_chapter_ids;
pub use store::{get_export_impl, get_export_in_conn, list_exports_impl, list_exports_in_conn};
pub use types::{NovelExportChapter, NovelExportDetail, NovelExportList, NovelExportRecord};

#[cfg(test)]
mod tests;
