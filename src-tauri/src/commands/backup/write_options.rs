//! 备份模式、剪贴板保护和恢复点的公开入口。

use super::*;
use super::write_bundle::write_bundle_snapshot;

/// 写备份（quick/full）。返回实际文件大小与 SHA-256。
pub fn write_bundle(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
) -> AppResult<BackupWriteResult> {
    let _gate = crate::audio::voice_packs::asset_gate_read();
    Ok(write_bundle_inner(db, sources, target, kind, None, false)?.0)
}

/// 写带口令加密剪贴板段的备份：剪贴板类表合并为单条 `clipboard_sealed` 记录，
/// 其余表仍按原有分块格式写入；恢复时必须提供同一口令。
pub fn write_bundle_sealed(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
    passphrase: &str,
) -> AppResult<BackupWriteResult> {
    let _gate = crate::audio::voice_packs::asset_gate_read();
    Ok(write_bundle_inner(db, sources, target, kind, Some(passphrase), false)?.0)
}

/// 同上，并额外生成一次性恢复密钥（返回文本仅此一次可见，用于口令丢失后的恢复）。
pub fn write_bundle_sealed_with_recovery(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
    passphrase: &str,
) -> AppResult<(BackupWriteResult, Option<String>)> {
    let _gate = crate::audio::voice_packs::asset_gate_read();
    write_bundle_inner(db, sources, target, kind, Some(passphrase), true)
}

/// 恢复流程已持有语音资产写门禁时使用，避免恢复点备份再次获取读锁而死锁。
pub(crate) fn write_bundle_without_voice_gate(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
    rollback_session: &Path,
) -> AppResult<BackupWriteResult> {
    Ok(write_bundle_snapshot(db, sources, target, kind, None, false, Some(rollback_session))?.0)
}

pub fn write_bundle_inner(
    db: &Db,
    sources: BackupSources<'_>,
    target: &Path,
    kind: BackupKind,
    clipboard_passphrase: Option<&str>,
    with_recovery: bool,
) -> AppResult<(BackupWriteResult, Option<String>)> {
    write_bundle_snapshot(db, sources, target, kind, clipboard_passphrase, with_recovery, None)
}
