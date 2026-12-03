//! 自定义全局快捷键（P1 / `ux.custom-hotkeys`）。
//!
//! 设计要点：
//! - 动作以稳定 ID 管理（见 [`model::ACTIONS`]），配置不保存导航索引；
//! - 应用内（`app_local`）由前端 keydown 分发，系统级（`system_global`）经
//!   global-shortcut 插件常驻注册，两者在状态里明确区分，绝不把前者称作“系统全局”；
//! - 修改流程：校验组合 → 查内部冲突 → 尝试注册新组合 → 确认成功 → 原子持久化 →
//!   注销旧组合；任一步失败保留旧快捷键并回滚，失败原因原样返回；
//! - 启动时重新注册并按实际结果生成状态，避免“UI 显示正常但实际失效”。

pub mod model;

pub mod registry;

pub mod store;

use std::collections::HashMap;

use std::path::Path;

use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use serde::Serialize;

use tauri::{AppHandle, Emitter, Manager};

use crate::error::{AppError, AppResult};

pub use model::{
    find_def, ActionDef, HotkeyBinding, HotkeyConfigFile, HotkeyScope, ACTIONS, CONFIG_VERSION,
};

use registry::ShortcutRegistrar;

/// 配置变化后广播给设置页；payload 为空，前端收到后重新拉取快照。
pub const EVENT_CHANGED: &str = "hotkeys-changed";

static MANAGER: OnceLock<Arc<HotkeysManager>> = OnceLock::new();

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;
mod part_03;

pub use part_01::*;
pub use part_02::*;
pub use part_03::*;
