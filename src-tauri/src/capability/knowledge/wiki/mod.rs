//! Wiki 页独立于原文档保存；所属知识库是本轮唯一的可见性边界。

mod repository;
mod service;
mod types;

pub use service::*;
pub use types::*;

#[cfg(test)]
mod tests;
