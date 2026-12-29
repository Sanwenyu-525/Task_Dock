use super::RESTORE_COMMIT_KEY;

/// Local-only generation of the novel review/edit data snapshot; rotates with every successful import.
pub const NOVEL_PREVIEW_EPOCH_KEY: &str = "novel_preview_restore_epoch";

/// 本机安全项与恢复内部标记：绝不进入任何导出文件。
/// - `http_token`：本机服务凭据；
/// - `restore_commit_id`：恢复内部标记；
/// - `clipboard_crypto_envelope`：DPAPI 封装的剪贴板 CEK 只对当前 Windows 用户可用，
///   带进备份既不能跨机解密，还会在恢复时覆盖本机密钥。剪贴板数据已随备份解密/重加密，
///   恢复必须保留本机现有信封（没有则按开关新建）。
pub const EXCLUDED_SETTINGS: &[&str] = &[
    "http_token",
    RESTORE_COMMIT_KEY,
    NOVEL_PREVIEW_EPOCH_KEY,
    "clipboard_crypto_envelope",
    // Desktop layout assignments/order contain absolute paths for this Windows
    // profile. Never export them or allow portable restore to overwrite them.
    "desktop_layer_zone_overrides",
    "desktop_layer_item_order",
];

/// 本机隐私偏好：备份里可以带，但导入/恢复时一律不写回本机。
///
/// 剪贴板记录开关（是否记录、是否暂停）必须留在用户当前的选择上：
/// 备份里存的是「备份那一刻」的值，用户后来关闭或暂停了记录，
/// 恢复一份旧备份若把它写回去，就会在用户不知情时重新打开剪贴板采集。
/// 缺省即开启的语义在这里尤其危险。
pub const LOCAL_PRIVACY_SETTINGS: &[&str] = &[
    "clipboard_enabled",
    "clipboard_paused",
    // 授权记录是「本机当前用户被告知并同意」的证明，绝不能被另一台机器/另一个用户的
    // 备份静默带入；恢复后必须仍由本机用户自己确认。备份可以包含它，但不写回。
    "clipboard_consent",
    // 采集范围与授权记录绑定：恢复备份不得把图片/文件/HTML 范围打开到本机未授权的程度。
    "clipboard_capture_images",
    "clipboard_capture_files",
    "clipboard_capture_html",
    // 历史加密开关同样是本机隐私选择：恢复旧备份不能悄悄关掉（或打开）静态加密，
    // 否则新采集数据的落盘形态会与用户当前预期不符。
    "clipboard_encrypt_history",
    // 恢复材料标记只对生成它的本机/本用户有意义：别的机器的「已生成」不能替代本机确认。
    "clipboard_backup_recovery_issued_at",
    "clipboard_crypto_recovery_risk_ack_at",
    // 导出清理策略属于本机文件删除偏好：恢复旧备份不得开启自动清理，
    // 也不得把保留天数改短后在下一次启动删除本机仍需保留的导出包。
    "clipboard_export_retention_days",
    "clipboard_export_auto_purge",
];
/// 设备相关设置：允许导出，但恢复后仍需按本机窗口/自启动状态重新校验。
pub const DEVICE_SPECIFIC_SETTINGS: &[&str] = &[
    "window_rect",
    "snap_state",
    "nav_window_memory",
    "autostart",
];
