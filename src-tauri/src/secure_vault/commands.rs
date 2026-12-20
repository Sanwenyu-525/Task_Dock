//! 保险箱 IPC 命令。只做参数校验、会话门禁、调用 crypto/store、组装 DTO。
//!
//! **禁止**在此模块记录任何秘密、主密码、恢复密钥、字段值或搜索词到日志。

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use zeroize::{Zeroize, Zeroizing};

use crate::clipboard::platform::{self, ClipboardPayload};
use crate::clipboard::ClipboardRuntime;
use crate::secure_vault::crypto::aead;
use crate::secure_vault::crypto::envelope::{self, Envelope, KdfInfo};
use crate::secure_vault::crypto::kdf::{self, Argon2Params};
use crate::secure_vault::crypto::password_gen;
use crate::secure_vault::crypto::secret_bytes;
use crate::secure_vault::crypto::{random_array, record_aad, sha256};
use crate::secure_vault::error::VaultError;
use crate::secure_vault::session::{
    LockReason, LockSettings, PendingCopy, RecordMeta, RecordSecret, RuntimeState, SecretField,
    VaultIndex,
};
use crate::secure_vault::store::{
    decode_salt, Bootstrap, StoredName, StoredRecord, StoredUsage, VaultStore,
};
use crate::secure_vault::VaultState;

const DATA_VERSION: u32 = 1;
const ALG_VERSION: u32 = 1;
const DELETE_CONFIRM: &str = "DELETE VAULT";


mod dto;
mod helpers;
mod lifecycle;
mod lifecycle_security;
mod records;
mod categories;
mod settings_audit;
mod internal;

pub use dto::{VaultStatusDto, CreateVaultDto, UnlockDto, UnlockCredential, RecordListItem, RecordFieldView, RecordDetailDto, RecordDraft, RecordPatch, IdRevDto, CategoryDto, DeleteCategoryDto, CopyReceiptDto, ClearResultDto, AuditEventDto, BackupSummaryDto, BackupInspectDto, ImportResultDto};
use dto::{UsageData};
use helpers::{now_iso, require_unlocked, require_writable, still_current, session_salt, validate_master_password, validate_draft, validate_fields, decrypt_meta, decrypt_secret, make_stored, build_item};
pub use lifecycle::{vault_status, __cmd__vault_status, __tauri_command_name_vault_status, vault_create, __cmd__vault_create, __tauri_command_name_vault_create, vault_create_confirm_recovery, __cmd__vault_create_confirm_recovery, __tauri_command_name_vault_create_confirm_recovery, vault_unlock, __cmd__vault_unlock, __tauri_command_name_vault_unlock};
pub use lifecycle_security::{vault_lock, __cmd__vault_lock, __tauri_command_name_vault_lock, vault_touch, __cmd__vault_touch, __tauri_command_name_vault_touch, vault_app_background, __cmd__vault_app_background, __tauri_command_name_vault_app_background, vault_change_master_password, __cmd__vault_change_master_password, __tauri_command_name_vault_change_master_password, vault_recover_set_password, __cmd__vault_recover_set_password, __tauri_command_name_vault_recover_set_password, vault_regenerate_recovery_key, __cmd__vault_regenerate_recovery_key, __tauri_command_name_vault_regenerate_recovery_key, vault_delete, __cmd__vault_delete, __tauri_command_name_vault_delete};
pub use records::{vault_record_list, __cmd__vault_record_list, __tauri_command_name_vault_record_list, vault_record_get, __cmd__vault_record_get, __tauri_command_name_vault_record_get, vault_record_create, __cmd__vault_record_create, __tauri_command_name_vault_record_create, vault_record_update, __cmd__vault_record_update, __tauri_command_name_vault_record_update, vault_record_delete, __cmd__vault_record_delete, __tauri_command_name_vault_record_delete, vault_record_restore, __cmd__vault_record_restore, __tauri_command_name_vault_record_restore, vault_record_toggle_favorite, __cmd__vault_record_toggle_favorite, __tauri_command_name_vault_record_toggle_favorite, vault_record_mark_used, __cmd__vault_record_mark_used, __tauri_command_name_vault_record_mark_used, vault_search_records, __cmd__vault_search_records, __tauri_command_name_vault_search_records};
pub use categories::{vault_category_list, __cmd__vault_category_list, __tauri_command_name_vault_category_list, vault_category_create, __cmd__vault_category_create, __tauri_command_name_vault_category_create, vault_category_rename, __cmd__vault_category_rename, __tauri_command_name_vault_category_rename, vault_category_delete, __cmd__vault_category_delete, __tauri_command_name_vault_category_delete, vault_tag_list, __cmd__vault_tag_list, __tauri_command_name_vault_tag_list, vault_tag_create, __cmd__vault_tag_create, __tauri_command_name_vault_tag_create, vault_tag_rename, __cmd__vault_tag_rename, __tauri_command_name_vault_tag_rename, vault_tag_delete, __cmd__vault_tag_delete, __tauri_command_name_vault_tag_delete};
pub use settings_audit::{vault_settings_get, __cmd__vault_settings_get, __tauri_command_name_vault_settings_get, vault_settings_set, __cmd__vault_settings_set, __tauri_command_name_vault_settings_set, vault_generate_password, __cmd__vault_generate_password, __tauri_command_name_vault_generate_password, vault_evaluate_password_strength, __cmd__vault_evaluate_password_strength, __tauri_command_name_vault_evaluate_password_strength, vault_copy_secret, __cmd__vault_copy_secret, __tauri_command_name_vault_copy_secret, vault_clipboard_clear_now, __cmd__vault_clipboard_clear_now, __tauri_command_name_vault_clipboard_clear_now, vault_audit_list, __cmd__vault_audit_list, __tauri_command_name_vault_audit_list, vault_export_backup, __cmd__vault_export_backup, __tauri_command_name_vault_export_backup, vault_backup_inspect, __cmd__vault_backup_inspect, __tauri_command_name_vault_backup_inspect, vault_backup_import, __cmd__vault_backup_import, __tauri_command_name_vault_backup_import};
pub(crate) use internal::{clipboard_runtime, save_settings_public};
use internal::{cooldown_remaining, record_failure, reset_failure, save_lock_settings, load_index, mark_used_inner, clear_clipboard_if_unchanged, write_crash_marker, remove_crash_marker};

#[cfg(test)]
use helpers::{encrypt_meta, encrypt_secret};

#[cfg(test)]
mod tests;
