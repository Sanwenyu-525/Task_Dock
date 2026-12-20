use super::*;

/// 响应 `FaviconChanged`：读当前图标 URI；页面没有图标则清空标签图标，否则异步取 PNG
/// （WebView2 `ICoreWebView2_15::GetFavicon`）。
#[cfg(windows)]
pub(super) fn capture_favicon(
    sender: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: &AppHandle,
    state: &Arc<BrowserState>,
    tab_id: &str,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_15, COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
    };
    use webview2_com::{take_pwstr, GetFaviconCompletedHandler};
    use windows_core::{Interface, PWSTR};

    let Ok(webview) = sender.cast::<ICoreWebView2_15>() else {
        return;
    };
    let mut uri_ptr = PWSTR::null();
    let has_icon =
        unsafe { webview.FaviconUri(&mut uri_ptr) }.is_ok() && !take_pwstr(uri_ptr).trim().is_empty();
    if !has_icon {
        publish_favicon(app, state, tab_id, None);
        return;
    }
    let app_done = app.clone();
    let state_done = state.clone();
    let tab_done = tab_id.to_string();
    let handler = GetFaviconCompletedHandler::create(Box::new(move |result, stream| {
        let data_url = match (result, stream) {
            (Ok(()), Some(stream)) => favicon_png_data_url(&stream),
            _ => None,
        };
        publish_favicon(&app_done, &state_done, &tab_done, data_url);
        Ok(())
    }));
    let _ = unsafe { webview.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &handler) };
}

/// 从 `GetFavicon` 返回的图标流生成 PNG data URL；空流或超过上限返回 None。
#[cfg(windows)]
pub(super) fn favicon_png_data_url(stream: &windows::Win32::System::Com::IStream) -> Option<String> {
    use base64::Engine as _;

    let mut data: Vec<u8> = Vec::new();
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        let mut read: u32 = 0;
        let hr = unsafe {
            stream.Read(
                buf.as_mut_ptr() as *mut core::ffi::c_void,
                buf.len() as u32,
                Some(&mut read),
            )
        };
        if hr.is_err() || read == 0 {
            break;
        }
        data.extend_from_slice(&buf[..read as usize]);
        if data.len() > MAX_FAVICON_BYTES {
            return None;
        }
    }
    if data.is_empty() {
        return None;
    }
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&data)
    ))
}

/// 更新标签音频状态并推送真正变化的字段；与上次相同则不重复推送。
pub(super) fn publish_audio_state(
    app: &AppHandle,
    state: &BrowserState,
    tab_id: &str,
    playing: Option<bool>,
    muted: Option<bool>,
) {
    let Some(patch) = state.update_audio_state(tab_id, playing, muted) else {
        return;
    };
    emit_payload(
        app,
        TabUpdatedPayload {
            tab_id: tab_id.to_string(),
            url: None,
            title: None,
            loading: None,
            can_go_back: None,
            can_go_forward: None,
            favicon: None,
            playing_audio: patch.playing,
            muted: patch.muted,
        },
    );
}

/// 读取 WebView2 当前音频属性并交给 [`publish_audio_state`] 去重推送。
#[cfg(windows)]
pub(super) fn publish_audio_state_from_core(
    sender: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: &AppHandle,
    state: &Arc<BrowserState>,
    tab_id: &str,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
    use windows_core::{Interface, BOOL};

    let Ok(webview8) = sender.cast::<ICoreWebView2_8>() else {
        return;
    };
    let mut playing = BOOL(0);
    let mut muted = BOOL(0);
    let playing = unsafe { webview8.IsDocumentPlayingAudio(&mut playing) }
        .ok()
        .map(|_| playing.as_bool());
    let muted = unsafe { webview8.IsMuted(&mut muted) }
        .ok()
        .map(|_| muted.as_bool());
    publish_audio_state(app, state, tab_id, playing, muted);
}

/// 图标变化时更新内存状态并推送前端；与上次相同则不重复推送。
#[cfg(windows)]
pub(super) fn publish_favicon(app: &AppHandle, state: &BrowserState, tab_id: &str, data_url: Option<String>) {
    if state.favicon_of(tab_id) == data_url {
        return;
    }
    state.set_favicon(tab_id, data_url.clone());
    emit_payload(
        app,
        TabUpdatedPayload {
            tab_id: tab_id.to_string(),
            url: None,
            title: None,
            loading: None,
            can_go_back: None,
            can_go_forward: None,
            favicon: Some(data_url),
            playing_audio: None,
            muted: None,
        },
    );
}
