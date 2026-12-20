use super::*;

impl BrowserState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(BrowserInner::default()),
        }
    }

    pub(super) fn lock(&self) -> MutexGuard<'_, BrowserInner> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 清理已经没有对应子 WebView 的残留标签（工作台窗口关闭重开后）。
    pub fn prune_stale(&self, app: &AppHandle) {
        let mut inner = self.lock();
        inner
            .tabs
            .retain(|tab_id, _| app.get_webview(&tab_label(tab_id)).is_some());
        let visible_missing = inner
            .visible_tab
            .as_ref()
            .is_some_and(|tab_id| !inner.tabs.contains_key(tab_id));
        if visible_missing {
            inner.visible_tab = None;
        }
    }

    pub fn has_tab(&self, tab_id: &str) -> bool {
        self.lock().tabs.contains_key(tab_id)
    }

    pub fn tab_count(&self) -> usize {
        self.lock().tabs.len()
    }

    pub(super) fn insert_tab(&self, tab_id: &str, url: &str) {
        self.lock().tabs.insert(
            tab_id.to_string(),
            TabMeta {
                url: url.to_string(),
                title: String::new(),
                loading: true,
                favicon: None,
                playing_audio: false,
                muted: false,
                suspend_token: 0,
            },
        );
    }

    pub(super) fn remove_tab(&self, tab_id: &str) {
        let mut inner = self.lock();
        inner.tabs.remove(tab_id);
        if inner.visible_tab.as_deref() == Some(tab_id) {
            inner.visible_tab = None;
        }
    }

    /// 标记标签重新可见：更新当前可见标签并取消它尚未到点的延迟挂起。
    pub(super) fn mark_visible(&self, tab_id: &str) {
        let mut inner = self.lock();
        if let Some(meta) = inner.tabs.get_mut(tab_id) {
            meta.suspend_token = 0;
        }
        inner.visible_tab = Some(tab_id.to_string());
    }

    /// 全部子 WebView 被隐藏（并允许挂起）后，清除当前可见标签。
    pub(super) fn clear_visible(&self) {
        self.lock().visible_tab = None;
    }

    /// 为隐藏标签登记一次新的延迟挂起代次并返回 token；标签不存在或正可见时返回 None。
    pub(super) fn begin_deferred_suspend(&self, tab_id: &str) -> Option<u64> {
        let mut inner = self.lock();
        if inner.visible_tab.as_deref() == Some(tab_id) {
            return None;
        }
        inner.next_suspend_token = inner.next_suspend_token.wrapping_add(1).max(1);
        let token = inner.next_suspend_token;
        let meta = inner.tabs.get_mut(tab_id)?;
        meta.suspend_token = token;
        Some(token)
    }

    /// 延迟挂起到点：token 未被刷新（未重新调度/未重新显示）且标签仍非当前可见时，消费 token 并放行挂起。
    pub(super) fn take_deferred_suspend(&self, tab_id: &str, token: u64) -> bool {
        let mut inner = self.lock();
        if inner.visible_tab.as_deref() == Some(tab_id) {
            return false;
        }
        let Some(meta) = inner.tabs.get_mut(tab_id) else {
            return false;
        };
        if meta.suspend_token != token {
            return false;
        }
        meta.suspend_token = 0;
        true
    }

    pub(super) fn tab_ids(&self) -> Vec<String> {
        self.lock().tabs.keys().cloned().collect()
    }

    pub(super) fn set_url(&self, tab_id: &str, url: &str) {
        if let Some(meta) = self.lock().tabs.get_mut(tab_id) {
            meta.url = url.to_string();
        }
    }

    pub(super) fn set_title(&self, tab_id: &str, title: &str) {
        if let Some(meta) = self.lock().tabs.get_mut(tab_id) {
            meta.title = title.chars().take(MAX_TITLE_CHARS).collect();
        }
    }

    pub(super) fn set_loading(&self, tab_id: &str, loading: bool) {
        if let Some(meta) = self.lock().tabs.get_mut(tab_id) {
            meta.loading = loading;
        }
    }

    pub(super) fn set_favicon(&self, tab_id: &str, favicon: Option<String>) {
        if let Some(meta) = self.lock().tabs.get_mut(tab_id) {
            meta.favicon = favicon;
        }
    }

    /// 更新标签音频状态并返回真正变化的字段（无变化或标签不存在返回 None）。
    pub(super) fn update_audio_state(
        &self,
        tab_id: &str,
        playing: Option<bool>,
        muted: Option<bool>,
    ) -> Option<AudioStatePatch> {
        let mut inner = self.lock();
        let meta = inner.tabs.get_mut(tab_id)?;
        let current = TabAudioState::new(meta.playing_audio, meta.muted);
        let (next, patch) = update_audio_state(current, playing, muted);
        meta.playing_audio = next.playing;
        meta.muted = next.muted;
        (!patch.is_empty()).then_some(patch)
    }

    pub(super) fn favicon_of(&self, tab_id: &str) -> Option<String> {
        self.lock()
            .tabs
            .get(tab_id)
            .and_then(|meta| meta.favicon.clone())
    }

    pub(super) fn url_of(&self, tab_id: &str) -> String {
        self.lock()
            .tabs
            .get(tab_id)
            .map(|meta| meta.url.clone())
            .unwrap_or_default()
    }

    pub(super) fn title_of(&self, tab_id: &str) -> String {
        self.lock()
            .tabs
            .get(tab_id)
            .map(|meta| meta.title.clone())
            .unwrap_or_default()
    }

    pub fn downloads(&self) -> Vec<DownloadRecord> {
        self.lock().downloads.clone()
    }

    /// 清除已结束的记录（保留仍在进行中的下载，保证完成事件能对上），并清理节流计时。
    pub fn clear_downloads(&self) -> Vec<DownloadRecord> {
        let mut inner = self.lock();
        let inner = &mut *inner;
        remove_terminal_records(&mut inner.downloads);
        let remaining: std::collections::HashSet<u64> =
            inner.downloads.iter().map(|record| record.id).collect();
        inner.last_download_emit.retain(|id, _| remaining.contains(id));
        #[cfg(windows)]
        inner.download_ops.retain(|id, _| remaining.contains(id));
        inner.downloads.clone()
    }

    pub fn find_download(&self, path: &str) -> Option<DownloadRecord> {
        self.lock()
            .downloads
            .iter()
            .rev()
            .find(|record| record.path == path)
            .cloned()
    }

    /// 首次需要下载记录时从 `Db` 懒加载 `browser_downloads`：把上次退出时仍未结束的记录
    /// 归一化为 failed + `appRestarted`，续上 `next_download_id`，必要时回写归一化结果。
    pub fn ensure_downloads_loaded(&self, db: &Db) {
        if self.lock().downloads_loaded {
            return;
        }
        let raw = db.get_setting(DOWNLOADS_SETTING_KEY).ok().flatten();
        let mut records = downloads_from_value(raw).records;
        let had_active = records
            .iter()
            .any(|record| record.state == DownloadState::Requested);
        let base = normalize_on_load(&mut records, now_millis());
        let normalized = if had_active { Some(records.clone()) } else { None };
        {
            let mut inner = self.lock();
            if inner.downloads_loaded {
                return;
            }
            inner.downloads = records;
            inner.next_download_id = inner.next_download_id.max(base);
            inner.downloads_loaded = true;
        }
        if let Some(records) = normalized {
            write_downloads_setting(db, &records);
        }
    }

    /// 持久化当前下载记录到 `Db`（失败静默，不阻断下载流程）。
    pub fn persist_downloads(&self, db: &Db) {
        write_downloads_setting(db, &self.downloads());
    }

    pub(super) fn begin_download(&self, url: &str, path: &Path, total_bytes: u64) -> (DownloadRecord, bool) {
        let mut inner = self.lock();
        let inner = &mut *inner;
        let path_str = path.to_string_lossy();
        if let Some(record) =
            reuse_requested_record(&mut inner.downloads, url, &path_str, total_bytes)
        {
            let id = record.id;
            inner.last_download_emit.remove(&id);
            return (record, true);
        }
        let record = begin_record(
            &mut inner.downloads,
            &mut inner.next_download_id,
            url,
            path,
            total_bytes,
            now_millis(),
        );
        (record, false)
    }

    pub(super) fn update_download_progress(&self, id: u64, received: u64, total: u64) {
        let mut inner = self.lock();
        let inner = &mut *inner;
        update_progress(&mut inner.downloads, id, received, total);
    }

    /// 进度事件节流：同一 id 两次推送至少间隔 `PROGRESS_EMIT_INTERVAL_MS`。
    pub(super) fn should_emit_progress(&self, id: u64, now_ms: u64) -> bool {
        let mut inner = self.lock();
        if let Some(last) = inner.last_download_emit.get(&id).copied() {
            if now_ms.saturating_sub(last) < PROGRESS_EMIT_INTERVAL_MS {
                return false;
            }
        }
        inner.last_download_emit.insert(id, now_ms);
        true
    }

    #[cfg(windows)]
    pub(super) fn register_download_op(
        &self,
        id: u64,
        tab_id: String,
        operation: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DownloadOperation,
    ) {
        self.lock()
            .download_ops
            .entry(id)
            .or_default()
            .push((tab_id, DownloadOperationHandle(operation)));
    }

    pub(super) fn finish_download_by_id(
        &self,
        id: u64,
        success: bool,
        interrupt_reason: Option<&str>,
        final_path: Option<&Path>,
    ) -> Option<DownloadRecord> {
        let mut inner = self.lock();
        let inner = &mut *inner;
        let record = finish_record_by_id(
            &mut inner.downloads,
            id,
            success,
            interrupt_reason,
            final_path,
            now_millis(),
        );
        inner.last_download_emit.remove(&id);
        #[cfg(windows)]
        inner.download_ops.remove(&id);
        record
    }

    /// 请求取消进行中的下载：仅对仍为 `requested` 且有操作句柄的记录，把句柄 move 进所属标签的
    /// WebView2 UI 线程闭包调用 `DownloadOperation::Cancel()`（WebView2 线程模型要求，不在命令
    /// 线程直接调用 COM）；已结束/不存在/标签已关闭/超时返回校验或未找到错误。终态由
    /// `StateChanged` 回调统一落定。
    pub fn cancel_download_op(&self, app: &AppHandle, id: u64) -> AppResult<()> {
        #[cfg(windows)]
        {
            let (tab_id, handle) = {
                let inner = self.lock();
                let Some(record) = inner.downloads.iter().rev().find(|r| r.id == id) else {
                    return Err(AppError::NotFound("下载记录不存在".into()));
                };
                if record.state != DownloadState::Requested {
                    return Err(AppError::Validation("下载已结束，无法取消".into()));
                }
                let Some(entry) = inner
                    .download_ops
                    .get(&id)
                    .and_then(|handles| handles.last())
                    .cloned()
                else {
                    return Err(AppError::Validation("下载操作已结束，无法取消".into()));
                };
                entry
            };
            let webview = require_webview(app, &tab_id)
                .map_err(|_| AppError::Validation("下载所在标签已关闭，无法取消".into()))?;
            let (tx, rx) = std::sync::mpsc::channel();
            webview
                .with_webview(move |_platform| {
                    // 通过包装类型的方法调用，确保闭包捕获整个 Send 包装而不是内部 COM 字段。
                    let result = handle.cancel();
                    let _ = tx.send(result);
                })
                .map_err(|_| AppError::Validation("无法调度到界面线程取消下载".into()))?;
            match rx.recv_timeout(std::time::Duration::from_millis(1500)) {
                Ok(Ok(())) => Ok(()),
                Ok(Err(e)) => Err(AppError::Validation(format!("取消下载失败: {e}"))),
                Err(_) => Err(AppError::Validation("取消下载超时".into())),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = (app, id);
            Err(AppError::Validation("当前平台不支持取消下载".into()))
        }
    }
}
