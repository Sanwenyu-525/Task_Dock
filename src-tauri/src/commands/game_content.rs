//! 游戏内容对象（G1-M0，2026-11-26）：对象注册表 / 语义关系 / 三类扩展表。
//!
//! ## 边界（与 docs/game-workspace/13、17、19 对齐）
//! - 内容对象不是制作事项：`workspace_items` 仍是事项唯一事实来源，本模块**不回填**
//!   任何事项为对象，也不复制事项数据；两者通过稳定 ID 关联（M1 再做对象↔事项显式关联）。
//! - 首批类型只有 `system` / `mechanic` / `level`；扩展字段结构化落列，不做万能 JSON。
//! - 关系只开放 `uses_mechanic` / `depends_on`；`uses_scene` / `appears_in` 已在
//!   CHECK 白名单中预留，但 service 层尚未开放（scene 对象类型未落地，开放会产生无效关系）。
//! - 写入一律校验 `kind = game` 且项目为进行中；归档项目只读。归档对象不可再编辑。
//! - 乐观并发使用表内 `revision`：更新必须携带 `expected_revision`，冲突返回 `Conflict`。
//! - 本阶段不注册 Agent 领域 operation（ADR-0014 §12 未决问题 4 默认只读先行）。

mod acceptance_decisions;
mod acceptance_gate;
mod acceptance_queries;
mod acceptance_types;
mod acceptance_updates;
mod acceptance_validation;
mod design_restore;
mod design_types;
mod design_versions;
mod hierarchy;
mod impact;
mod implementation;
mod ipc;
mod link_types;
mod links;
mod object_fields;
mod object_queries;
mod object_save;
mod object_types;
mod parameter_storage;
mod parameter_validation;
mod playtest_observations;
mod playtest_queries;
mod playtest_sessions;
mod playtest_types;
mod policy;
mod relations;
mod schema_design;
mod schema_objects;
mod schema_testing;
mod test_cases;
mod test_execution;
mod test_facts;
mod test_runs;
mod test_types;
mod validation;

pub(crate) use acceptance_decisions::game_content_acceptance_overview_in_conn;
pub use acceptance_decisions::{
    game_content_acceptance_decision_create_impl, game_content_acceptance_overview_impl,
    game_release_ref_create_impl,
};
pub(crate) use acceptance_gate::{
    acceptance_build_fingerprint_in_conn, acceptance_decision_check_in_conn,
    acceptance_gate_for_conn, acceptance_snapshot_fingerprint, current_design_binding_in_conn,
};
pub use acceptance_types::{
    GameAcceptanceBlocker, GameAcceptanceBlockerInput, GameAcceptanceDecision,
    GameAcceptanceDecisionInput, GameAcceptanceGateBlocker, GameAcceptanceGateCase,
    GameAcceptanceGateSnapshot, GameAcceptanceGateSummary, GameAcceptanceGateWaiver,
    GameAcceptanceOverview, GameAcceptanceWaiverInput, GameAcceptanceWaiverRecord, GameReleaseRef,
    GameReleaseRefInput,
};
pub use acceptance_updates::{
    game_content_acceptance_blocker_save_impl, game_content_acceptance_waiver_create_impl,
};
pub use design_restore::{
    game_content_design_version_compare_impl, game_content_design_version_restore_impl,
};
pub use design_types::{
    GameContentDesignCompare, GameContentDesignRestoreInput, GameContentDesignRestoreResult,
    GameContentDesignSnapshot, GameContentDesignSnapshotParameter, GameContentDesignVersion,
    GameContentDesignVersionInput, GameContentDesignVersionList, GameContentImpact,
    GameContentImpactBuild, GameContentImpactTest,
};
pub use design_versions::{
    game_content_design_version_approve_impl, game_content_design_version_create_impl,
    game_content_design_version_list_impl,
};
pub(crate) use design_versions::{
    game_content_design_version_approve_in_conn, game_content_design_version_create_in_conn,
    game_content_design_version_list_in_conn,
};
pub use impact::game_content_impact_analysis_impl;
pub use implementation::{
    game_content_implementation_create_impl, game_content_implementation_delete_impl,
    game_content_implementation_list_impl, game_content_implementation_resolve_impl,
};
// 同时保留 Tauri 生成的命令宏导出，lib.rs 的注册路径无需变化。
pub use ipc::*;
pub use link_types::{
    GameContentImplementationInput, GameContentImplementationList,
    GameContentImplementationOpenResult, GameContentImplementationRef, GameContentLink,
    GameContentLinkInput, GameContentLinkList,
};
pub use links::{
    game_content_link_create_impl, game_content_link_delete_impl, game_content_link_list_impl,
};
pub use object_queries::{game_content_get_impl, game_content_list_impl};
pub(crate) use object_queries::{
    game_content_list_in_conn, game_content_object_and_parameters, load_object,
};
pub(crate) use object_save::game_content_save_in_conn;
pub use object_save::{game_content_save_impl, game_content_set_lifecycle_impl};
pub use object_types::{
    GameContentDetail, GameContentEdge, GameContentFields, GameContentFieldsInput, GameContentList,
    GameContentObject, GameContentParameter, GameContentParameterInput, GameContentRelationInput,
    GameContentSaveInput,
};
pub use playtest_observations::{
    game_content_playtest_observation_create_impl, game_content_playtest_observation_status_impl,
};
pub use playtest_queries::game_content_playtest_session_list_impl;
pub use playtest_sessions::game_content_playtest_session_create_impl;
pub use playtest_types::{
    GamePlaytestObjectLinkInput, GamePlaytestObservation, GamePlaytestObservationCreateInput,
    GamePlaytestObservationStatusInput, GamePlaytestSession, GamePlaytestSessionCreateInput,
    GamePlaytestSessionList, GamePlaytestSessionObject,
};
pub use relations::{
    game_content_relation_create_impl, game_content_relation_delete_impl,
    game_content_relation_list_impl,
};
pub use schema_design::{MIGRATION_105, MIGRATION_108};
pub use schema_objects::{MIGRATION_101, MIGRATION_104};
pub use schema_testing::{MIGRATION_109, MIGRATION_113, MIGRATION_114};
pub use test_cases::{
    game_content_test_case_automation_set_impl, game_content_test_case_list_impl,
    game_content_test_case_save_impl,
};
pub(crate) use test_cases::{
    game_content_test_case_list_in_conn, game_content_test_case_save_in_conn,
    load_test_case as game_content_test_case_get_in_conn,
};
pub(crate) use test_execution::{
    artifact_evidence_reason_in_conn, game_test_execution_get_by_request_in_conn,
    game_test_execution_get_in_conn, game_test_execution_list_in_conn,
    game_test_execution_request_in_conn, prepare_artifact_evidence, recheck_artifact_evidence,
    require_fresh_artifact_evidence_in_conn, ArtifactCheckScope,
};
pub use test_execution::{
    game_test_execution_run_impl, GameArtifactCheck, GameTestExecution, GameTestExecutionInput,
};
pub(crate) use test_facts::game_test_fact_list_impl;
pub(crate) use test_facts::{
    game_test_fact_get_in_conn, game_test_fact_list_in_conn, passed_test_revision_in_conn,
    GameTestFactList,
};
pub use test_runs::{game_content_test_run_create_impl, game_content_test_run_list_impl};
pub(crate) use test_runs::{
    game_content_test_run_import_in_conn, game_content_test_run_list_in_conn,
};
pub use test_types::{
    GameContentTestCase, GameContentTestCaseInput, GameContentTestCaseList,
    GameContentTestCaseSnapshot, GameContentTestRun, GameContentTestRunInput,
    GameContentTestRunList,
};
pub(crate) use test_types::{GameTestCaseAutomationInput, GameTestRunImportInput};

#[cfg(test)]
mod tests;
