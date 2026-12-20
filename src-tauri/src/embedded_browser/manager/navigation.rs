use super::*;

pub fn go_back(webview: &Webview<Wry>) {
    #[cfg(windows)]
    core_webview_do(webview, |core| {
        let _ = unsafe { core.GoBack() };
    });
    #[cfg(not(windows))]
    let _ = webview;
}

pub fn go_forward(webview: &Webview<Wry>) {
    #[cfg(windows)]
    core_webview_do(webview, |core| {
        let _ = unsafe { core.GoForward() };
    });
    #[cfg(not(windows))]
    let _ = webview;
}

pub fn stop_loading(webview: &Webview<Wry>) {
    #[cfg(windows)]
    core_webview_do(webview, |core| {
        let _ = unsafe { core.Stop() };
    });
    #[cfg(not(windows))]
    let _ = webview;
}

/// 设置标签静音（WebView2 `ICoreWebView2_8::SetIsMuted`），返回实际生效的静音状态。
pub fn set_muted(
    app: &AppHandle,
    state: &BrowserState,
    tab_id: &str,
    muted: bool,
) -> AppResult<bool> {
    let webview = require_webview(app, tab_id)?;
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
        use windows_core::{Interface, BOOL};

        let (tx, rx) = std::sync::mpsc::channel();
        let scheduled = webview
            .with_webview(move |platform| {
                let controller = platform.controller();
                let result = match unsafe { controller.CoreWebView2() } {
                    Ok(core) => match core.cast::<ICoreWebView2_8>() {
                        Ok(webview8) => match unsafe { webview8.SetIsMuted(muted) } {
                            Ok(()) => {
                                let mut actual = BOOL(0);
                                let actual = unsafe { webview8.IsMuted(&mut actual) }
                                    .ok()
                                    .map(|_| actual.as_bool())
                                    .unwrap_or(muted);
                                Ok(actual)
                            }
                            Err(_) => Err(()),
                        },
                        Err(_) => Err(()),
                    },
                    Err(_) => Err(()),
                };
                let _ = tx.send(result);
            })
            .is_ok();
        let received = if scheduled {
            rx.recv_timeout(Duration::from_millis(800)).ok()
        } else {
            None
        };
        match received {
            Some(Ok(actual)) => {
                publish_audio_state(app, state, tab_id, None, Some(actual));
                Ok(actual)
            }
            _ => Err(AppError::Validation("设置标签静音失败".into())),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = webview;
        publish_audio_state(app, state, tab_id, None, Some(muted));
        Ok(muted)
    }
}

/// 设置页面缩放因子（WebView2 `ICoreWebView2Controller::SetZoomFactor`），返回限幅后的值。
pub fn set_zoom(app: &AppHandle, tab_id: &str, factor: f64) -> AppResult<f64> {
    let webview = require_webview(app, tab_id)?;
    let clamped = if factor.is_finite() {
        factor.clamp(0.5, 2.0)
    } else {
        1.0
    };
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        let scheduled = webview
            .with_webview(move |platform| {
                let controller = platform.controller();
                let ok = unsafe { controller.SetZoomFactor(clamped) }.is_ok();
                let _ = tx.send(ok);
            })
            .is_ok();
        if scheduled && rx.recv_timeout(Duration::from_millis(800)).unwrap_or(false) {
            Ok(clamped)
        } else {
            Err(AppError::Validation("设置页面缩放失败".into()))
        }
    }
    #[cfg(not(windows))]
    {
        let _ = webview;
        Ok(clamped)
    }
}

/// 隐藏后的标签尝试挂起（WebView2 `ICoreWebView2_3::TrySuspend`）：暂停页面脚本定时器与动画，
/// 让系统可以回收渲染进程内存（类似 Edge 的标签休眠）。
///
/// 前置条件：子 WebView 已隐藏（`IsVisible == false`）；WebView2 判定当前不适合休眠时
/// （页面正在播放音频、有活动下载、被 DevTools 检查等）会以 `isSuccessful = false` 结束，
/// 保持原样即可，不影响浏览。调用方保证先 `hide()` 再调用本函数。
#[cfg(windows)]
pub(super) fn suspend_webview(webview: &Webview<Wry>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use webview2_com::TrySuspendCompletedHandler;
    use windows_core::Interface;

    let _ = webview.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        let Ok(webview3) = core.cast::<ICoreWebView2_3>() else {
            return;
        };
        let handler =
            TrySuspendCompletedHandler::create(Box::new(move |_result, _suspended| Ok(())));
        let _ = unsafe { webview3.TrySuspend(&handler) };
    });
}

#[cfg(not(windows))]
pub(super) fn suspend_webview(_webview: &Webview<Wry>) {}

/// 在重新显示被挂起的标签前恢复运行（WebView2 `ICoreWebView2_3::Resume`）。
/// WebView2 在 WebView 重新可见时也会自动恢复，这里显式调用让恢复先于显示发生。
#[cfg(windows)]
pub(super) fn resume_webview(webview: &Webview<Wry>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows_core::{Interface, BOOL};

    let _ = webview.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        let Ok(webview3) = core.cast::<ICoreWebView2_3>() else {
            return;
        };
        let mut suspended = BOOL(0);
        if unsafe { webview3.IsSuspended(&mut suspended) }.is_ok() && suspended.as_bool() {
            let _ = unsafe { webview3.Resume() };
        }
    });
}

#[cfg(not(windows))]
pub(super) fn resume_webview(_webview: &Webview<Wry>) {}

/// 隐藏标签挂起前的去抖窗口：窗口期内切回/重新显示则放弃挂起，避免快速切换标签时反复冻结、裁剪与换页。
pub(super) const SUSPEND_DEBOUNCE: Duration = Duration::from_millis(1200);

/// 延迟挂起隐藏标签：登记新代次后等 `SUSPEND_DEBOUNCE`，到点仍未被重新显示/重新调度才调用 `TrySuspend`。
pub(super) fn schedule_suspend(app: &AppHandle, state: &Arc<BrowserState>, tab_id: &str) {
    let Some(token) = state.begin_deferred_suspend(tab_id) else {
        return;
    };
    let app = app.clone();
    let state = state.clone();
    let tab_id = tab_id.to_string();
    let label = tab_label(&tab_id);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SUSPEND_DEBOUNCE).await;
        if !state.take_deferred_suspend(&tab_id, token) {
            return;
        }
        if let Some(webview) = app.get_webview(&label) {
            suspend_webview(&webview);
        }
    });
}
