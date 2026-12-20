use super::*;

/// 把一组下载记录写成设置键 `browser_downloads`（失败静默）。
pub(super) fn write_downloads_setting(db: &Db, records: &[DownloadRecord]) {
    let payload = BrowserDownloads {
        version: DOWNLOADS_VERSION,
        records: records.to_vec(),
    };
    let _ = db.set_setting(DOWNLOADS_SETTING_KEY, downloads_to_value(&payload));
}

pub(super) fn app_db(app: &AppHandle) -> Option<Arc<Db>> {
    app.try_state::<Arc<Db>>().map(|state| state.inner().clone())
}

/// 命令入口：首次访问下载记录时懒加载持久化数据（无 `Db` 时保持内存态）。
pub fn ensure_downloads_loaded_for_app(app: &AppHandle, state: &BrowserState) {
    if let Some(db) = app_db(app) {
        state.ensure_downloads_loaded(&db);
    }
}

/// 命令入口：把当前下载记录落盘（无 `Db` 时忽略）。
pub fn persist_downloads_for_app(app: &AppHandle, state: &BrowserState) {
    if let Some(db) = app_db(app) {
        state.persist_downloads(&db);
    }
}

/// 校验前端分配的 tab_id：仅 ASCII 字母数字、`-`、`_`，长度 1..=40。
pub fn validate_tab_id(tab_id: &str) -> AppResult<()> {
    if tab_id.is_empty()
        || tab_id.len() > TAB_ID_MAX_CHARS
        || !tab_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(AppError::Validation("标签页 ID 不合法".into()));
    }
    Ok(())
}

pub fn tab_label(tab_id: &str) -> String {
    format!("{TAB_LABEL_PREFIX}{tab_id}")
}

pub(super) fn emit_payload(app: &AppHandle, payload: TabUpdatedPayload) {
    let _ = app.emit_to(WORKBENCH_WINDOW_LABEL, EVENT_TAB_UPDATED, payload);
}

pub(super) fn emit_downloads(app: &AppHandle, state: &BrowserState) {
    let _ = app.emit_to(WORKBENCH_WINDOW_LABEL, EVENT_DOWNLOADS_CHANGED, state.downloads());
}

/// 页面加载成功后，按 URL 匹配已登记网址目标并记录一次使用（复用现有 bump_use）。
pub(super) fn bump_use_for_url(app: &AppHandle, url: &str) {
    let Some(db_state) = app.try_state::<Arc<Db>>() else {
        return;
    };
    let db = db_state.inner().clone();
    let Ok(targets) = crate::navigation::target_resolver::list_targets(&db, false) else {
        return;
    };
    if let Some(target) = targets
        .into_iter()
        .find(|t| t.target_type == "url" && urls_match(&t.url, url))
    {
        let _ = crate::navigation::target_resolver::bump_use(&db, &target.id);
    }
}

/// 记录一次页面访问到持久化浏览历史（仅 http/https，同 URL 去重并移到最前），
/// 写入成功后推送 `browser://history-changed` 让前端更新菜单与地址栏建议。
pub(super) fn record_history_for_url(app: &AppHandle, url: &str, title: &str) {
    if !is_allowed_navigation(url) {
        return;
    }
    let Some(db_state) = app.try_state::<Arc<Db>>() else {
        return;
    };
    let db = db_state.inner().clone();
    let raw = db
        .get_setting(super::super::history::HISTORY_SETTING_KEY)
        .ok()
        .flatten();
    let current = super::super::history::history_from_value(raw);
    let updated = super::super::history::add_entry(
        current,
        url,
        title,
        chrono::Utc::now().to_rfc3339(),
    );
    let Ok(value) = serde_json::to_value(&updated) else {
        return;
    };
    if db
        .set_setting(super::super::history::HISTORY_SETTING_KEY, value)
        .is_ok()
    {
        let _ = app.emit_to(
            WORKBENCH_WINDOW_LABEL,
            EVENT_HISTORY_CHANGED,
            updated.entries,
        );
    }
}
