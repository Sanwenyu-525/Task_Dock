//! 发行范围的不可变版本、对象验收追溯与项目审批绑定。

mod check;
mod save;
mod store;
mod types;

pub(crate) use check::game_release_scope_check_in_conn;
pub(crate) use save::game_release_scope_save_in_conn;
pub(super) use store::{bind_plan_in_conn, scope_for_build_in_conn, scope_for_plan_in_conn};
pub(crate) use store::{game_release_scope_get_in_conn, game_release_scope_list_in_conn};
pub(crate) use types::GameReleaseScopeGateSnapshot;
pub use types::{
    GameReleaseScope, GameReleaseScopeItem, GameReleaseScopeItemInput, GameReleaseScopeSaveInput,
};

#[cfg(test)]
pub(super) mod tests;
