//! 导入预览与应用：planId/planHash、章匹配、事务写入、来源溯源与冲突。
//!
//! 安全语义（Phase 0 冻结 D6/D7）：
//! - 预览只读源文件与数据库，不建章；
//! - 应用前重算每个源文件哈希，与计划不一致即 `import_plan_stale`；
//! - 更新前校验章节当前哈希仍等于预览时的本地哈希，避免覆盖预览后的编辑；
//! - 「源变本地未变」才自动更新；双方都变进入冲突，不覆盖；
//! - 建章/更新复用 `novel_chapter_save_in_conn` + `novel_chapter_save_content_in_conn`。

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{params, OptionalExtension};

use crate::agents::now_iso;
use crate::agent_access::{Principal, Source};
use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::chapter_files;
use super::files::{read_file_content, read_file_record};
use super::splitter::parse_source;
use super::types::{
    NovelImportPlan, NovelImportPlanFile, NovelImportPlanItem, NovelImportPreviewRequest,
    NovelImportResult, MAX_IMPORT_FILES, MAX_IMPORT_SECTIONS, MAX_IMPORT_TOTAL_BYTES,
};

const PLAN_TTL: Duration = Duration::from_secs(10 * 60);
const RECEIPT_TTL: Duration = Duration::from_secs(24 * 60 * 60);
const MAX_CACHED_PLANS: usize = 8;
const MAX_CACHED_RECEIPTS: usize = 8;

#[derive(Debug, Clone)]
struct CachedSection {
    key: String,
    title: String,
    ordinal: i64,
    start_scalar: usize,
    end_scalar: usize,
    content_hash: String,
    char_count: i64,
}

#[derive(Debug, Clone)]
struct CachedFile {
    file_id: String,
    relative_path: String,
    file_name: String,
    source_label: String,
    content_hash: String,
    encoding: String,
    sections: Vec<CachedSection>,
}

#[derive(Debug, Clone)]
struct CachedPlan {
    project_id: String,
    restore_epoch: Option<String>,
    expires_at: Instant,
    request: NovelImportPreviewRequest,
    plan: NovelImportPlan,
    files: HashMap<String, CachedFile>,
}

struct ImportReceipt {
    project_id: String,
    restore_epoch: Option<String>,
    result: NovelImportResult,
    expires_at: Instant,
}

#[derive(Default)]
struct ImportPlanCache {
    pending: HashMap<String, CachedPlan>,
    receipts: HashMap<String, ImportReceipt>,
}

impl ImportPlanCache {
    fn clear_expired(&mut self, now: Instant) {
        self.pending.retain(|_, cached| cached.expires_at > now);
        self.receipts.retain(|_, receipt| receipt.expires_at > now);
    }

    fn insert_pending(&mut self, cached: CachedPlan, now: Instant) {
        self.clear_expired(now);
        if self.pending.len() >= MAX_CACHED_PLANS {
            if let Some(oldest) = self
                .pending
                .iter()
                .min_by_key(|(_, cached)| cached.expires_at)
                .map(|(id, _)| id.clone())
            {
                self.pending.remove(&oldest);
            }
        }
        self.pending.insert(cached.plan.plan_id.clone(), cached);
    }

    fn insert_receipt(&mut self, project_id: &str, restore_epoch: Option<String>, result: NovelImportResult, now: Instant) {
        self.clear_expired(now);
        if self.receipts.len() >= MAX_CACHED_RECEIPTS {
            if let Some(oldest) = self
                .receipts
                .iter()
                .min_by_key(|(_, receipt)| receipt.expires_at)
                .map(|(id, _)| id.clone())
            {
                self.receipts.remove(&oldest);
            }
        }
        self.pending.remove(&result.plan_id);
        self.receipts.insert(
            result.plan_id.clone(),
            ImportReceipt {
                project_id: project_id.into(),
                restore_epoch,
                result,
                expires_at: now + RECEIPT_TTL,
            },
        );
    }

    fn replay_receipt(
        &self,
        project_id: &str,
        plan_id: &str,
        restore_epoch: Option<&str>,
        now: Instant,
    ) -> AppResult<Option<NovelImportResult>> {
        let Some(receipt) = self
            .receipts
            .get(plan_id)
            .filter(|receipt| receipt.expires_at > now)
        else {
            return Ok(None);
        };
        if receipt.project_id != project_id {
            return Err(AppError::NotFound("导入计划不属于当前项目".into()));
        }
        if receipt.restore_epoch.as_deref() != restore_epoch {
            return Err(stale_restore_epoch());
        }
        Ok(Some(receipt.result.clone()))
    }
}

static PLAN_CACHE: LazyLock<Mutex<ImportPlanCache>> =
    LazyLock::new(|| Mutex::new(ImportPlanCache::default()));
static APPLY_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

pub(super) fn source_sync_allowed(
    conn: &rusqlite::Connection,
    project_id: &str,
    chapter_id: &str,
) -> AppResult<bool> {
    Ok(conn.query_row(
        "SELECT NOT EXISTS(
            SELECT 1 FROM novel_chapter_merges
            WHERE project_id=?1 AND (source_chapter_id=?2 OR target_chapter_id=?2)
        )",
        params![project_id, chapter_id],
        |row| row.get(0),
    )?)
}

#[derive(Debug, Clone)]
struct ChapterRow {
    id: String,
    volume_id: Option<String>,
    title: String,
    content_hash: String,
    updated_at: String,
}

#[derive(Debug, Clone)]
struct ProvenanceRow {
    id: String,
    chapter_id: String,
    base_source_hash: String,
    base_chapter_hash: String,
}

// 便携恢复会旋转现有 local-only epoch；已确认计划及进程内回执都不能跨恢复复用。
fn source_restore_epoch(conn: &rusqlite::Connection) -> AppResult<Option<String>> {
    let pending: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM application_settings WHERE key=?1)",
        [crate::commands::backup::RESTORE_COMMIT_KEY], |row| row.get(0),
    )?;
    if pending {
        return Err(AppError::Conflict("备份恢复尚未完成，请在恢复结束后重新预览来源导入".into()));
    }
    let raw: Option<String> = conn.query_row(
        "SELECT value FROM application_settings WHERE key=?1",
        [crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY], |row| row.get(0),
    ).optional()?;
    raw.map(|value| {
        let epoch: String = serde_json::from_str(&value).map_err(|_| stale_restore_epoch())?;
        if epoch.trim().is_empty() { return Err(stale_restore_epoch()); }
        Ok(epoch)
    }).transpose()
}

fn stale_restore_epoch() -> AppError {
    AppError::Conflict("import_plan_stale: 备份恢复代次已变化或无法核对，请重新预览".into())
}

pub fn preview_import_impl(
    db: &Db,
    project_id: &str,
    request: NovelImportPreviewRequest,
) -> AppResult<NovelImportPlan> {
    let cached = super::gate::read_source_snapshot(db, |conn| plan::build_import_plan_in_conn(conn, project_id, request))?;
    let plan = cached.plan.clone();
    let mut cache = PLAN_CACHE
        .lock()
        .map_err(|_| AppError::Validation("import_plan_cache: 计划缓存不可用".into()))?;
    cache.insert_pending(cached, Instant::now());
    Ok(plan)
}

/// 独立 CLI 只返回有期限的预览，无进程内缓存依赖。
pub(crate) fn preview_cli_import_impl(
    db: &Db,
    project_id: &str,
    request: NovelImportPreviewRequest,
) -> AppResult<NovelImportPlan> {
    let mut cached =
        super::gate::read_source_snapshot(db, |conn| plan::build_import_plan_in_conn(conn, project_id, request))?;
    cached.plan.plan_id = format!(
        "cli-{}-{}",
        chrono::Utc::now().timestamp_millis(),
        uuid::Uuid::new_v4()
    );
    Ok(cached.plan)
}

pub(crate) struct PreparedImport {
    cached: CachedPlan,
}

/// 重建原请求并检查已确认指纹；实际写入由调用方的统一幂等事务完成。
#[cfg(test)]
pub(crate) fn prepare_checked_cli_import(
    db: &Db,
    project_id: &str,
    request: NovelImportPreviewRequest,
    plan_id: &str,
    expected_hash: &str,
) -> AppResult<PreparedImport> {
    db.with_read(|conn| {
        prepare_checked_cli_import_in_conn(conn, project_id, request, plan_id, expected_hash)
    })
}

pub(crate) fn prepare_checked_cli_import_in_conn(
    conn: &rusqlite::Connection,
    project_id: &str,
    request: NovelImportPreviewRequest,
    plan_id: &str,
    expected_hash: &str,
) -> AppResult<PreparedImport> {
    let token = plan_id
        .strip_prefix("cli-")
        .and_then(|value| value.split_once('-'));
    let issued_at = token
        .and_then(|(timestamp, suffix)| uuid::Uuid::parse_str(suffix).ok().map(|_| timestamp))
        .and_then(|timestamp| timestamp.parse::<i64>().ok())
        .ok_or_else(|| {
            AppError::Validation("import_plan_invalid: 请先通过 CLI 预览导入计划".into())
        })?;
    let remaining = chrono::Utc::now()
        .timestamp_millis()
        .checked_sub(issued_at)
        .filter(|age| *age >= 0 && *age < PLAN_TTL.as_millis() as i64)
        .map(|age| PLAN_TTL - Duration::from_millis(age as u64));
    let Some(remaining) = remaining else {
        return Err(AppError::Conflict(
            "import_plan_expired: 导入计划已过期，请重新预览".into(),
        ));
    };
    let deadline = Instant::now() + remaining;
    let mut cached = plan::build_import_plan_in_conn(conn, project_id, request)?;
    if cached.plan.plan_hash != expected_hash {
        return Err(AppError::Conflict(
            "import_plan_stale: 预览内容或章节已变化，请重新预览".into(),
        ));
    }
    cached.plan.plan_id = plan_id.to_string();
    cached.expires_at = deadline;
    Ok(PreparedImport { cached })
}

impl PreparedImport {
    #[cfg(test)]
    pub(crate) fn apply_in_conn(
        &self,
        conn: &rusqlite::Connection,
        project_id: &str,
    ) -> AppResult<NovelImportResult> {
        self.apply_authorized_in_conn(conn, project_id, &Principal::local(Source::Cli))
    }

    pub(crate) fn apply_authorized_in_conn(
        &self,
        conn: &rusqlite::Connection,
        project_id: &str,
        actor: &Principal,
    ) -> AppResult<NovelImportResult> {
        apply::apply_prepared_as_in_conn(conn, project_id, &self.cached, actor)
    }
}

/// The caller already owns the write transaction and scope/authorization checks.
/// A source overwrite must not destroy the only old body, even when the source
/// file changed legitimately or the author explicitly chose the incoming source.
pub(super) fn protect_chapter_before_source_overwrite(
    conn: &rusqlite::Connection,
    project_id: &str,
    chapter_id: &str,
    replacement: &str,
    actor: &Principal,
) -> AppResult<String> {
    let (_, _, current, _, previous_at) =
        crate::commands::novel_revisions::read_chapter_state(conn, project_id, chapter_id)?;
    if current != replacement {
        crate::commands::novel_revisions::insert_revision_record(
            conn, project_id, chapter_id, &current, "milestone",
            "外部来源覆盖前原稿（自动保护）", true, actor,
        )?;
    }
    Ok(previous_at)
}

mod apply;
mod matching;
mod plan;
mod store;
#[cfg(test)]
mod tests;

use self::matching::{created_at_add, match_section, normalize_title, plan_hash, summarize};
use self::store::{ensure_root_exists_for_file, file_root_label, load_chapters, load_provenance};

/// 应用已预览的导入计划；具体事务在 `apply` 子模块。
pub fn apply_import_impl(db: &Db, project_id: &str, plan_id: &str) -> AppResult<NovelImportResult> {
    self::apply::apply_import_impl(db, project_id, plan_id)
}
mod project_workspace {
    pub use crate::commands::project_workspace::{
        novel_chapter_save_content_in_conn, novel_chapter_save_in_conn,
    };
}
