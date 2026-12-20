use super::*;

/// 给子 WebView 挂载 WebView2 原生事件：
/// - `NavigationStarting`：拦截 `taskdock-newtab://open/?url=`（初始化脚本把 `target=_blank` /
///   `window.open` / Ctrl+点击转成该协议导航），改发 `browser://new-tab-requested` 在应用内新建标签；
/// - `AcceleratorKeyPressed`：子 WebView 持焦点时截获浏览器保留快捷键，转发 `browser://shortcut-requested`；
/// - `DownloadStarting` / `BytesReceivedChanged` / `StateChanged`：接管落盘路径、进度节流推送、
///   取消与终态落定、持久化下载记录并通知前端。
///
/// 说明：不依赖 wry 的 `on_download` 回调（子 WebView 上实测未触发）；新窗口请求走
/// [`WebviewBuilder::on_new_window`]（由分流规则决定应用内标签还是 WebView2 真实弹窗），
/// 下载直接用 `webview2-com` 注册到 ICoreWebView2_4。注意：Playwright CDP 连接会抑制宿主
/// `DownloadStarting` 事件，验收下载时需断开 CDP 后用真实输入触发。
#[cfg(windows)]
pub(super) fn attach_webview_hooks(
    webview: &Webview<Wry>,
    app: AppHandle,
    state: Arc<BrowserState>,
    tab_id: String,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_15, ICoreWebView2_4, ICoreWebView2_8, COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON,
        COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED, COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS,
        COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
        COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
    };
    use webview2_com::{
        take_pwstr, AcceleratorKeyPressedEventHandler, BytesReceivedChangedEventHandler,
        DownloadStartingEventHandler, FaviconChangedEventHandler,
        IsDocumentPlayingAudioChangedEventHandler, IsMutedChangedEventHandler,
        NavigationStartingEventHandler, StateChangedEventHandler,
    };
    use windows_core::{Interface, HSTRING, PWSTR};

    let result = webview.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };

        // 页面内右键菜单（v23）：修改 WebView2 原生菜单（不隐藏子 WebView），见 context_menu。
        super::super::context_menu::attach_context_menu_hook(&core, app.clone(), tab_id.clone());

        // 浏览器保留快捷键：子 WebView 持焦点时由宿主截获（映射见 shortcuts::map_shortcut），
        // 命中则 SetHandled(true) 屏蔽页面/WebView2 默认处理并转发给宿主页面；未命中不拦截。
        let app_shortcut = app.clone();
        let tab_shortcut = tab_id.clone();
        let accelerator_handler = AcceleratorKeyPressedEventHandler::create(Box::new(
            move |_sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                if unsafe { args.KeyEventKind(&mut kind) }.is_err() {
                    return Ok(());
                }
                // 只处理按下；Alt 组合可能以 SYSTEM_KEY_DOWN 投递。
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                {
                    return Ok(());
                }
                let mut virtual_key = 0u32;
                if unsafe { args.VirtualKey(&mut virtual_key) }.is_err() {
                    return Ok(());
                }
                let Some(action) = super::super::shortcuts::map_shortcut(
                    virtual_key,
                    key_is_down(VK_CONTROL),
                    key_is_down(VK_SHIFT),
                    key_is_down(VK_MENU),
                ) else {
                    return Ok(());
                };
                let _ = unsafe { args.SetHandled(true) };
                let payload = ShortcutRequestedPayload {
                    action: action.as_str(),
                    index: action.index(),
                    tab_id: tab_shortcut.clone(),
                };
                let _ = app_shortcut.emit_to(
                    WORKBENCH_WINDOW_LABEL,
                    EVENT_SHORTCUT_REQUESTED,
                    payload,
                );
                Ok(())
            },
        ));
        let mut accelerator_token = 0i64;
        let _ =
            unsafe { controller.add_AcceleratorKeyPressed(&accelerator_handler, &mut accelerator_token) };

        // 页面内新标签意图：拦截自定义协议导航并通知前端。
        let app_navigation = app.clone();
        let tab_navigation = tab_id.clone();
        let navigation_handler = NavigationStartingEventHandler::create(Box::new(
            move |_sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                let raw = unsafe {
                    if args.Uri(&mut uri).is_ok() {
                        take_pwstr(uri)
                    } else {
                        String::new()
                    }
                };
                let Ok(parsed) = Url::parse(&raw) else {
                    return Ok(());
                };
                if parsed.scheme() != NEW_TAB_SCHEME {
                    return Ok(());
                }
                let _ = unsafe { args.SetCancel(true) };
                if let Some((_, target)) = parsed.query_pairs().find(|(key, _)| key == "url") {
                    let target = target.to_string();
                    if is_allowed_navigation(&target) {
                        let _ = app_navigation.emit_to(
                            WORKBENCH_WINDOW_LABEL,
                            EVENT_NEW_TAB_REQUESTED,
                            NewTabRequestedPayload {
                                url: target,
                                source_tab_id: tab_navigation.clone(),
                            },
                        );
                    }
                }
                Ok(())
            },
        ));
        let mut nav_token = 0i64;
        let _ = unsafe { core.add_NavigationStarting(&navigation_handler, &mut nav_token) };

        // 标签图标：WebView2 自己解析页面 favicon（走子 WebView 的会话与代理，登录后的站点也能取到），
        // 图标 URL 变化（含新页面没有图标）时读取 PNG 交给标签栏。
        if let Ok(webview15) = core.cast::<ICoreWebView2_15>() {
            let app_favicon = app.clone();
            let state_favicon = state.clone();
            let tab_favicon = tab_id.clone();
            let favicon_handler = FaviconChangedEventHandler::create(Box::new(move |sender, _args| {
                if let Some(sender) = sender {
                    capture_favicon(&sender, &app_favicon, &state_favicon, &tab_favicon);
                }
                Ok(())
            }));
            let mut favicon_token = 0i64;
            let _ = unsafe { webview15.add_FaviconChanged(&favicon_handler, &mut favicon_token) };
        }

        // 音频状态与静音（v20）：文档播放音频/静音属性变化时读取当前值并推送给前端。
        if let Ok(webview8) = core.cast::<ICoreWebView2_8>() {
            let app_audio = app.clone();
            let state_audio = state.clone();
            let tab_audio = tab_id.clone();
            let audio_handler = IsDocumentPlayingAudioChangedEventHandler::create(Box::new(
                move |sender, _args| {
                    if let Some(sender) = sender {
                        publish_audio_state_from_core(
                            &sender,
                            &app_audio,
                            &state_audio,
                            &tab_audio,
                        );
                    }
                    Ok(())
                },
            ));
            let mut audio_token = 0i64;
            let _ = unsafe {
                webview8.add_IsDocumentPlayingAudioChanged(&audio_handler, &mut audio_token)
            };

            let app_muted = app.clone();
            let state_muted = state.clone();
            let tab_muted = tab_id.clone();
            let muted_handler =
                IsMutedChangedEventHandler::create(Box::new(move |sender, _args| {
                    if let Some(sender) = sender {
                        publish_audio_state_from_core(
                            &sender,
                            &app_muted,
                            &state_muted,
                            &tab_muted,
                        );
                    }
                    Ok(())
                }));
            let mut muted_token = 0i64;
            let _ = unsafe { webview8.add_IsMutedChanged(&muted_handler, &mut muted_token) };
        }

        let Ok(webview4) = core.cast::<ICoreWebView2_4>() else {
            return;
        };

        // 下载：改写到系统「下载」目录（重名去重），推送进度/终态/取消并持久化记录。
        let app_download = app.clone();
        let state_download = state.clone();
        let tab_download = tab_id.clone();
        let download_handler = DownloadStartingEventHandler::create(Box::new(
            move |_sender, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let Ok(operation) = (unsafe { args.DownloadOperation() }) else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                let url = unsafe {
                    if operation.Uri(&mut uri).is_ok() {
                        take_pwstr(uri)
                    } else {
                        String::new()
                    }
                };
                let mut suggested_ptr = PWSTR::null();
                let suggested = unsafe {
                    if args.ResultFilePath(&mut suggested_ptr).is_ok() {
                        take_pwstr(suggested_ptr)
                    } else {
                        String::new()
                    }
                };
                let suggested_path = Path::new(&suggested);
                let file_name = suggested_path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .map(|name| name.trim().to_string())
                    .filter(|name| !name.is_empty())
                    .unwrap_or_else(|| fallback_file_name_from_url(&url));
                let dir = app_download
                    .path()
                    .download_dir()
                    .ok()
                    .or_else(|| {
                        suggested_path
                            .parent()
                            .filter(|parent| !parent.as_os_str().is_empty())
                            .map(PathBuf::from)
                    })
                    .unwrap_or_else(std::env::temp_dir);
                let path = unique_download_path(&dir, &file_name);
                let path_hstring = HSTRING::from(path.to_string_lossy().as_ref());
                let _ = unsafe { args.SetResultFilePath(&path_hstring) };
                let _ = unsafe { args.SetHandled(true) };

                // 首次使用时懒加载持久化记录（重启后的旧记录与 id 续号），再登记本次下载。
                if let Some(db) = app_db(&app_download) {
                    state_download.ensure_downloads_loaded(&db);
                }
                let mut total_expected: i64 = 0;
                let _ = unsafe { operation.TotalBytesToReceive(&mut total_expected) };
                let (record, _reused) = state_download.begin_download(
                    &url,
                    &path,
                    total_expected.max(0) as u64,
                );
                let download_id = record.id;
                state_download.register_download_op(
                    download_id,
                    tab_download.clone(),
                    operation.clone(),
                );
                emit_downloads(&app_download, &state_download);
                persist_downloads_for_app(&app_download, &state_download);

                // 进度：按 id 更新内存记录；≥200ms 节流推送事件；不写盘。
                let app_progress = app_download.clone();
                let state_progress = state_download.clone();
                let mut bytes_token = 0i64;
                let _ = unsafe {
                    operation.add_BytesReceivedChanged(
                        &BytesReceivedChangedEventHandler::create(Box::new(move |operation, _| {
                            let Some(operation) = operation else {
                                return Ok(());
                            };
                            let mut received: i64 = 0;
                            if unsafe { operation.BytesReceived(&mut received) }.is_err() {
                                return Ok(());
                            }
                            let mut total: i64 = 0;
                            let _ = unsafe { operation.TotalBytesToReceive(&mut total) };
                            state_progress.update_download_progress(
                                download_id,
                                received.max(0) as u64,
                                total.max(0) as u64,
                            );
                            if state_progress.should_emit_progress(download_id, now_millis()) {
                                emit_downloads(&app_progress, &state_progress);
                            }
                            Ok(())
                        })),
                        &mut bytes_token,
                    )
                };

                // 完成/失败/取消：按 id 落终态、清操作句柄、取消时清理残留文件，通知并落盘。
                let app_finished = app_download.clone();
                let state_finished = state_download.clone();
                let mut state_token = 0i64;
                let _ = unsafe {
                    operation.add_StateChanged(
                        &StateChangedEventHandler::create(Box::new(move |operation, _| {
                            let Some(operation) = operation else {
                                return Ok(());
                            };
                            let mut raw_state = COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS;
                            if unsafe { operation.State(&mut raw_state) }.is_err() {
                                return Ok(());
                            }
                            if raw_state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                                return Ok(());
                            }
                            let success = raw_state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED;
                            let mut final_path: Option<PathBuf> = None;
                            let category = if success {
                                let mut path_ptr = PWSTR::null();
                                if unsafe { operation.ResultFilePath(&mut path_ptr) }.is_ok() {
                                    final_path = Some(PathBuf::from(take_pwstr(path_ptr)));
                                }
                                None
                            } else {
                                let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON(0);
                                let raw_reason = if unsafe { operation.InterruptReason(&mut reason) }
                                    .is_ok()
                                {
                                    reason.0
                                } else {
                                    0
                                };
                                Some(classify_interrupt_reason(raw_reason))
                            };
                            let finished = state_finished.finish_download_by_id(
                                download_id,
                                success,
                                category,
                                final_path.as_deref(),
                            );
                            // 用户取消：best-effort 清理本次分配目标路径的残留文件（只删该记录路径）。
                            if let Some(record) = finished.as_ref() {
                                if record.state == DownloadState::Canceled
                                    && !record.path.is_empty()
                                {
                                    let _ = std::fs::remove_file(&record.path);
                                }
                            }
                            emit_downloads(&app_finished, &state_finished);
                            persist_downloads_for_app(&app_finished, &state_finished);
                            Ok(())
                        })),
                        &mut state_token,
                    )
                };
                Ok(())
            },
        ));
        let mut token = 0i64;
        let _ = unsafe { webview4.add_DownloadStarting(&download_handler, &mut token) };
        // COM 事件源会在注册时持有回调接口的引用，局部变量离开作用域不影响回调。
    });
    let _ = result;
}

#[cfg(not(windows))]
pub(super) fn attach_webview_hooks(
    _webview: &Webview<Wry>,
    _app: AppHandle,
    _state: Arc<BrowserState>,
    _tab_id: String,
) {
}
