//! In-memory permit for authenticated TLS sync endpoints only. No token or
//! hash is serialized, logged, or persisted by this type.
use rusqlite::{params, Connection};
use crate::{commands::backup::{NOVEL_PREVIEW_EPOCH_KEY, RESTORE_COMMIT_KEY}, error::{AppError, AppResult}};

const TOKEN_INVALID: &str = "设备令牌无效或已被撤销";
const DATA_CHANGED: &str = "同步数据正在恢复或版本已变化，请重试";
const SYNC_DISABLED: &str = "手机同步已关闭";

pub(crate) struct RemoteSyncPermit {
    device_id: String,
    token_hash: String,
    restore_epoch: Option<String>,
}
impl RemoteSyncPermit {
    /// The caller captures epoch with its verified token lookup in one SQL statement.
    pub(crate) fn new(device_id: String, token_hash: String, restore_epoch: Option<String>) -> Self {
        Self {device_id,token_hash,restore_epoch}
    }
    pub(crate) fn device_id(&self) -> &str { &self.device_id }
    pub(crate) fn token_hash(&self) -> &str { &self.token_hash }

    pub(crate) fn require(&self,conn:&Connection) -> AppResult<()> {
        let (authorized,epoch,pending,enabled):(bool,Option<String>,bool,Option<String>)=conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM mobile_devices WHERE id=?1 AND token_hash=?2 AND revoked_at IS NULL),
              (SELECT value FROM application_settings WHERE key=?3),
              EXISTS(SELECT 1 FROM application_settings WHERE key=?4),
              (SELECT value FROM application_settings WHERE key='mobile_sync_enabled')",
            params![self.device_id,self.token_hash,NOVEL_PREVIEW_EPOCH_KEY,RESTORE_COMMIT_KEY],
            |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
        if !authorized { return Err(AppError::Forbidden(TOKEN_INVALID.into())); }
        // Marker presence fails closed (including malformed marker), and the
        // old epoch is invalid even after rollback restores the same token.
        if pending || epoch!=self.restore_epoch { return Err(AppError::Unavailable(DATA_CHANGED.into())); }
        if enabled.as_deref()!=Some("true") { return Err(AppError::Forbidden(SYNC_DISABLED.into())); }
        Ok(())
    }
}

/// Distinguish guard failures from unrelated errors in the existing sync service.
pub(crate) enum PermitRejection { Unauthorized, Disabled, Retry }
pub(crate) fn permit_rejection(error:&AppError)->Option<PermitRejection> {
    match error {
        AppError::Forbidden(s) if s==TOKEN_INVALID=>Some(PermitRejection::Unauthorized),
        AppError::Forbidden(s) if s==SYNC_DISABLED=>Some(PermitRejection::Disabled),
        AppError::Unavailable(s) if s==DATA_CHANGED=>Some(PermitRejection::Retry),
        _=>None,
    }
}
