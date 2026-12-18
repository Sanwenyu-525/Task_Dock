//! 回归：窗口里存在子 webview（内置浏览器标签）时，命令参数仍能被提取。
//!
//! Tauri 的 `WebviewWindow` 参数只在「窗口内唯一的 webview 与窗口同名」时成立
//! （`tauri-2.12.5/src/webview/webview_window.rs` 的 `CommandArg` 实现），否则返回
//! `current webview is not a WebviewWindow`。内置浏览器用 `window.add_child` 给工作台
//! 窗口（label = "workspace"）挂子 webview，所以只读取 `label()` / `app_handle()` 的命令
//! 必须声明 `tauri::Window`。本测试用 `MockRuntime` 复现命令派发，不代表原生 WebView 验收。

use serde_json::json;
use tauri::test::{
    get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY,
};
use tauri::{LogicalPosition, LogicalSize, WebviewUrl};

// 与生产命令同构：泛型 `R: Runtime` 让 MockRuntime 也能派发（生产命令在 Tauri 里是 `R = Wry`）。
#[tauri::command]
fn probe_window<R: tauri::Runtime>(window: tauri::Window<R>) -> String {
    window.label().to_string()
}

#[tauri::command]
fn probe_webview_window<R: tauri::Runtime>(window: tauri::WebviewWindow<R>) -> String {
    window.label().to_string()
}

fn invoke<W: AsRef<tauri::Webview<MockRuntime>>>(
    webview: &W,
    command: &str,
) -> Result<serde_json::Value, serde_json::Value> {
    get_ipc_response(
        webview,
        tauri::webview::InvokeRequest {
            cmd: command.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: if cfg!(any(windows, target_os = "android")) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .unwrap(),
            body: tauri::ipc::InvokeBody::Json(json!({})),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        },
    )
    .map(|body| body.deserialize().unwrap())
}

/// `get_ipc_response` 接受 `AsRef<Webview<MockRuntime>>`；子 webview 句柄本身没有该实现
/// （只有 `WebviewWindow` 实现了），包一层以便从子 webview 发起命令调用。
struct ChildView(tauri::Webview<MockRuntime>);

impl AsRef<tauri::Webview<MockRuntime>> for ChildView {
    fn as_ref(&self) -> &tauri::Webview<MockRuntime> {
        &self.0
    }
}

#[test]
fn child_webview_breaks_webview_window_arg_but_not_window_arg() {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![
            probe_window,
            probe_webview_window
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "workspace", Default::default())
        .build()
        .unwrap();

    // 没有子 webview 时：两种参数都能正常取到。
    assert_eq!(invoke(&window, "probe_window").unwrap(), json!("workspace"));
    assert_eq!(
        invoke(&window, "probe_webview_window").unwrap(),
        json!("workspace")
    );

    // 模拟内置浏览器给工作台窗口挂子 webview（同 embedded_browser::manager::create_tab 的 window.add_child）。
    let child = window
        .as_ref()
        .window()
        .add_child(
            tauri::WebviewBuilder::new("browser-tab-1", WebviewUrl::App("index.html".into())),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(100.0, 100.0),
        )
        .unwrap();

    // 子 webview 存在后：`Window` 参数仍然可用，`WebviewWindow` 参数复现原报错。
    let child_view = ChildView(child);
    assert_eq!(
        invoke(&child_view, "probe_window").unwrap(),
        json!("workspace")
    );
    let err = invoke(&child_view, "probe_webview_window").unwrap_err();
    let message = err.as_str().unwrap_or_default();
    assert!(
        message.contains("current webview is not a WebviewWindow"),
        "预期复现 WebviewWindow 参数提取失败，实际：{err}"
    );
}