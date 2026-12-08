//! 已完成的连续性检查证据按条读取，复用外部入口的项目权限和只读快照。
use std::sync::Arc;

use tauri::State;

use crate::agent_access::{domains::novel, Principal, Source};
use crate::db::Db;
use crate::error::AppResult;

use super::{NovelContinuityObservation, NovelContinuityObservationPage};

#[tauri::command]
pub fn novel_continuity_observations_list(
    db: State<'_, Arc<Db>>,
    project_id: String,
    finding_id: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> AppResult<NovelContinuityObservationPage> {
    novel::list_continuity_observations(
        &db,
        &Principal::local(Source::Ui),
        &project_id,
        &finding_id,
        limit,
        offset,
    )
}

#[tauri::command]
pub fn novel_continuity_observation_get(
    db: State<'_, Arc<Db>>,
    project_id: String,
    observation_id: String,
) -> AppResult<NovelContinuityObservation> {
    novel::get_continuity_observation(
        &db,
        &Principal::local(Source::Ui),
        &project_id,
        &observation_id,
    )
}
