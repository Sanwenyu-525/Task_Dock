//! Fixed local artifact integrity executor. Requests never execute caller-supplied commands.
mod evidence;
mod evidence_cache;
mod evidence_history;
mod evidence_refresh;
mod file_identity;
mod files;
mod requests;
mod runner;
mod types;

pub use evidence::GameArtifactCheck;
pub(crate) use evidence::{
    artifact_evidence_check_in_conn, artifact_evidence_reason_in_conn, run_evidence_status_in_conn,
};
pub(crate) use evidence_refresh::{
    prepare_artifact_evidence, recheck_artifact_evidence, require_fresh_artifact_evidence_in_conn,
    ArtifactCheckScope,
};
pub(crate) use requests::load_execution as game_test_execution_get_by_request_in_conn;
pub(crate) use requests::{
    game_test_execution_get_in_conn, game_test_execution_list_in_conn,
    game_test_execution_request_in_conn,
};
pub use runner::game_test_execution_run_impl;
pub use types::{GameTestExecution, GameTestExecutionInput, GameTestExecutionReceipt};

use requests::{build_fingerprint, load_execution, validate_request_context};
pub(super) const EXECUTOR_ID: &str = "taskdock.artifact_sha256.v1";

#[cfg(test)]
#[path = "tests/test_execution.rs"]
mod tests;

#[cfg(test)]
mod provenance_tests;
