use super::*;

#[cfg(windows)]
pub(super) fn core_webview_do(
    webview: &Webview<Wry>,
    f: impl FnOnce(&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) + Send + 'static,
) {
    let _ = webview.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        f(&core);
    });
}

#[cfg(windows)]
pub fn query_history_state(webview: &Webview<Wry>) -> (bool, bool) {
    let (tx, rx) = std::sync::mpsc::channel();
    let scheduled = webview
        .with_webview(move |platform| {
            let controller = platform.controller();
            // windows_core::BOOL 为 newtype(i32)，与 WebView2 COM 签名一致
            let mut can_back = windows_core::BOOL(0);
            let mut can_forward = windows_core::BOOL(0);
            if let Ok(core) = unsafe { controller.CoreWebView2() } {
                unsafe {
                    // webview2-com 的 getter 以属性名直接暴露：CanGoBack / CanGoForward
                    let _ = core.CanGoBack(&mut can_back);
                    let _ = core.CanGoForward(&mut can_forward);
                }
            }
            let _ = tx.send((can_back.as_bool(), can_forward.as_bool()));
        })
        .is_ok();
    if !scheduled {
        return (false, false);
    }
    rx.recv_timeout(Duration::from_millis(800)).unwrap_or((false, false))
}

#[cfg(not(windows))]
pub fn query_history_state(_webview: &Webview<Wry>) -> (bool, bool) {
    (false, false)
}

/// 执行空白探测脚本，返回文档是否无可见内容与当前文档 URL。
#[cfg(windows)]
pub(super) fn inspect_page_blank(webview: &Webview<Wry>) -> Option<super::super::blank::BlankResult> {
    use webview2_com::ExecuteScriptCompletedHandler;
    use windows_core::{HSTRING, PCWSTR};

    let (tx, rx) = std::sync::mpsc::channel();
    let scheduled = webview
        .with_webview(move |platform| {
            let controller = platform.controller();
            let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
                return;
            };
            let script = HSTRING::from(super::super::blank::BLANK_PROBE_SCRIPT);
            let script_ptr = PCWSTR::from_raw(script.as_ptr());
            let handler = ExecuteScriptCompletedHandler::create(Box::new(move |result, json| {
                let _ = tx.send(match result {
                    Ok(()) => Some(json),
                    Err(_) => None,
                });
                Ok(())
            }));
            let _ = unsafe { core.ExecuteScript(script_ptr, &handler) };
        })
        .is_ok();
    if !scheduled {
        return None;
    }
    let raw = rx.recv_timeout(Duration::from_millis(1200)).ok()??;
    super::super::blank::parse_blank_result(&raw)
}

#[cfg(not(windows))]
pub(super) fn inspect_page_blank(_webview: &Webview<Wry>) -> Option<super::super::blank::BlankResult> {
    None
}

/// 在子 WebView 执行查找脚本并等待 `ExecuteScript` 回调（会阻塞当前线程，调用方须在阻塞线程里调用）。
#[cfg(windows)]
pub(super) fn run_find_script_blocking(
    webview: &Webview<Wry>,
    script: String,
) -> Option<super::super::find::FindResult> {
    use webview2_com::ExecuteScriptCompletedHandler;
    use windows_core::{HSTRING, PCWSTR};

    let (tx, rx) = std::sync::mpsc::channel();
    let scheduled = webview
        .with_webview(move |platform| {
            let controller = platform.controller();
            let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
                return;
            };
            let script = HSTRING::from(script);
            let script_ptr = PCWSTR::from_raw(script.as_ptr());
            let handler = ExecuteScriptCompletedHandler::create(Box::new(move |result, json| {
                let _ = tx.send(match result {
                    Ok(()) => Some(json),
                    Err(_) => None,
                });
                Ok(())
            }));
            let _ = unsafe { core.ExecuteScript(script_ptr, &handler) };
        })
        .is_ok();
    if !scheduled {
        return None;
    }
    let raw = rx.recv_timeout(Duration::from_millis(1200)).ok()??;
    super::super::find::parse_find_result(&raw)
}

#[cfg(not(windows))]
pub(super) fn run_find_script_blocking(
    _webview: &Webview<Wry>,
    _script: String,
) -> Option<super::super::find::FindResult> {
    None
}

/// 页面内查找（v17）：在指定标签的顶层主文档执行查找/移动当前匹配。
/// 找不到子 WebView、脚本执行失败或超时都折算为无结果（[`super::super::find::FindResult::EMPTY`]），不弹错误提示。
pub async fn find_in_page(
    app: &AppHandle,
    tab_id: &str,
    query: &str,
    direction: super::super::find::FindDirection,
) -> super::super::find::FindResult {
    let app = app.clone();
    let tab_id = tab_id.to_string();
    let script = super::super::find::build_find_script(query, direction);
    let result = tokio::task::spawn_blocking(move || {
        let webview = app.get_webview(&tab_label(&tab_id))?;
        run_find_script_blocking(&webview, script)
    })
    .await
    .unwrap_or(None);
    result.unwrap_or(super::super::find::FindResult::EMPTY)
}

/// 清除指定标签页面上的查找高亮（best-effort：无 WebView、执行失败或超时都静默忽略）。
pub async fn clear_find(app: &AppHandle, tab_id: &str) {
    let app = app.clone();
    let tab_id = tab_id.to_string();
    let script = super::super::find::build_find_script("", super::super::find::FindDirection::New);
    let _ = tokio::task::spawn_blocking(move || {
        let webview = app.get_webview(&tab_label(&tab_id))?;
        run_find_script_blocking(&webview, script)
    })
    .await;
}

/// 页面加载完成后延迟探测空白页：首次空白推送 `blank:true`，第二轮若页面已渲染出内容
/// 则推送 `blank:false` 清除提示。期间文档已跳转/重载（href 变化）或标签已关闭则放弃。
pub(super) fn schedule_blank_check(app: AppHandle, tab_id: String, url: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let mut last: Option<bool> = None;
        for delay_ms in super::super::blank::BLANK_CHECK_DELAYS_MS {
            std::thread::sleep(Duration::from_millis(delay_ms));
            let Some(webview) = app.get_webview(&tab_label(&tab_id)) else {
                return;
            };
            let Some(result) = inspect_page_blank(&webview) else {
                continue;
            };
            if result.href != url {
                return;
            }
            if last == Some(result.blank) {
                continue;
            }
            // 首轮非空白无需通知前端（前端默认就是非空白），直接结束
            if !result.blank && last.is_none() {
                return;
            }
            last = Some(result.blank);
            let _ = app.emit_to(
                WORKBENCH_WINDOW_LABEL,
                EVENT_PAGE_BLANK,
                PageBlankPayload {
                    tab_id: tab_id.clone(),
                    url: url.clone(),
                    blank: result.blank,
                },
            );
            if !result.blank {
                return;
            }
        }
    });
}

#[cfg(windows)]
pub(super) const VK_SHIFT: i32 = 0x10;
#[cfg(windows)]
pub(super) const VK_CONTROL: i32 = 0x11;
#[cfg(windows)]
pub(super) const VK_MENU: i32 = 0x12;

/// 读取当前线程键盘消息队列中的修饰键状态（WebView2 `AcceleratorKeyPressed` 在 UI 线程回调）。
/// 只声明 `GetKeyState` 这一个 user32 导入，不为此扩 `windows` crate feature。
#[cfg(windows)]
pub(super) fn key_is_down(virtual_key: i32) -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn GetKeyState(virtual_key: i32) -> i16;
    }
    // SAFETY: GetKeyState 无指针参数，可在任意线程查询当前线程的键状态。
    unsafe { GetKeyState(virtual_key) < 0 }
}

#[cfg(not(windows))]
pub(super) fn core_webview_do(
    _webview: &Webview<Wry>,
    _f: impl FnOnce(&()) + Send + 'static,
) {
}
