//! `window.open` 新窗口请求分流（纯函数，可单测）。
//!
//! WebView2 对每个 `window.open` 都会触发 `NewWindowRequested`，宿主必须二选一：
//! - 在应用内新建标签（普通「在新标签页打开」意图，与地址栏新标签一致）；
//! - 交回 WebView2 开真实弹窗（`Handled=false`，WebView2 自己开窗并把 `WindowProxy`
//!   还给 opener 脚本）。
//!
//! OAuth/SSO 登录弹窗必须走第二种：Google Identity Services 收尾页
//! `accounts.google.com/gsi/transform` 只有作为弹窗、`window.opener` 可用时才渲染
//! 并把凭据 `postMessage` 回页面；单独成一个标签只会是一张白页。
//!
//! 判定只按 URL（Tauri 未公开 `NewWindowFeatures` 的尺寸字段）：`about:blank`（脚本要往里
//! 写内容）与登录域名/登录路径 → 真实弹窗；其余 http(s) → 应用内新标签。

use tauri::Url;

/// 专用登录/授权域名：这些域名上的新窗口请求一律保留真实弹窗（不转应用内标签）。
const AUTH_POPUP_HOSTS: &[&str] = &[
    "accounts.google.com",
    "accounts.youtube.com",
    "appleid.apple.com",
    "login.microsoftonline.com",
    "login.microsoft.com",
    "login.live.com",
    "open.weixin.qq.com",
    "api.twitter.com",
];

/// 通用站点上的 OAuth 授权路径：域名日常也会开普通页面，只在授权路径上保留弹窗。
const AUTH_POPUP_PATHS: &[(&str, &[&str])] = &[
    ("github.com", &["/login/oauth", "/login/device"]),
    ("x.com", &["/i/oauth2", "/oauth"]),
    ("twitter.com", &["/i/oauth2", "/oauth"]),
    ("discord.com", &["/oauth2"]),
    ("slack.com", &["/oauth", "/openid"]),
];

/// 新窗口请求的落点。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NewWindowTarget {
    /// 交回 WebView2 开真实弹窗（保留 `window.opener`，可 `postMessage` 回传）。
    Popup,
    /// 在应用内新建标签页。
    Tab,
}

/// Google 账号登录/授权的路径前缀（`accounts.google.com` 主域）。
///
/// Google 不允许在嵌入式 WebView 里完成账号登录：密码提交后会被导向「此浏览器或应用可能不安全」
/// （disallowed_useragent / rejected），因此这些导航由宿主取消并交给系统默认浏览器打开。
/// `accounts.google.com/gsi/*`（Google Identity Services 弹窗）不在其列，仍保留在 WebView 内。
const GOOGLE_SIGNIN_PATH_PREFIXES: &[&str] = &[
    "/v3/signin",
    "/signin",
    "/servicelogin",
    "/accountchooser",
    "/addsession",
    "/speedbump",
    "/loginservice",
    "/o/oauth2",
];

/// 该 URL 是否是需要在系统浏览器打开的 Google 账号登录页（见 [`GOOGLE_SIGNIN_PATH_PREFIXES`]）。
pub fn is_google_account_signin(url: &Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    if host != "accounts.google.com" {
        return false;
    }
    let path = url.path().to_ascii_lowercase();
    if path == "/gsi" || path.starts_with("/gsi/") {
        return false;
    }
    GOOGLE_SIGNIN_PATH_PREFIXES
        .iter()
        .any(|prefix| path.starts_with(prefix))
}

/// 主机是否命中专用登录域名（含子域）。
pub fn is_auth_popup_host(host: &str) -> bool {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    AUTH_POPUP_HOSTS
        .iter()
        .any(|entry| host == *entry || host.ends_with(&format!(".{entry}")))
}

/// 该 URL 是否必须保留真实弹窗（登录域名或通用站点上的 OAuth 授权路径）。
pub fn wants_real_popup(url: &Url) -> bool {
    if url.scheme() == "about" {
        return true;
    }
    let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    if is_auth_popup_host(&host) {
        return true;
    }
    let path = url.path().to_ascii_lowercase();
    AUTH_POPUP_PATHS.iter().any(|(entry, prefixes)| {
        (host == *entry || host.ends_with(&format!(".{entry}")))
            && prefixes.iter().any(|prefix| path.starts_with(*prefix))
    })
}

/// 新窗口请求分流。
pub fn classify_new_window(url: &Url) -> NewWindowTarget {
    if wants_real_popup(url) {
        NewWindowTarget::Popup
    } else {
        NewWindowTarget::Tab
    }
}

/// 把同一份规则渲染成初始化脚本用的 JS 字面量 `(AUTH_HOSTS, AUTH_PATHS)`。
///
/// 页面里的 `window.open` 必须先自己判断，否则普通「在新标签打开」也会走
/// `NewWindowRequested`，被拒绝后拿到的占位窗口无法可靠识别；规则只在这里维护一份，
/// Rust 判定与页面脚本不会漂移。
pub fn js_rules() -> (String, String) {
    let hosts = AUTH_POPUP_HOSTS
        .iter()
        .map(|host| format!("\"{host}\""))
        .collect::<Vec<_>>()
        .join(",");
    let paths = AUTH_POPUP_PATHS
        .iter()
        .map(|(host, prefixes)| {
            let list = prefixes
                .iter()
                .map(|prefix| format!("\"{prefix}\""))
                .collect::<Vec<_>>()
                .join(",");
            format!("\"{host}\":[{list}]")
        })
        .collect::<Vec<_>>()
        .join(",");
    (format!("[{hosts}]"), format!("{{{paths}}}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(raw: &str) -> Url {
        Url::parse(raw).expect("测试 URL 必须可解析")
    }

    #[test]
    fn google_gsi_transform_keeps_real_popup() {
        // 复现：Sign in with Google 收尾页单独成标签时白屏。
        assert_eq!(
            classify_new_window(&parse("https://accounts.google.com/gsi/transform")),
            NewWindowTarget::Popup
        );
    }

    #[test]
    fn oauth_authorize_paths_on_common_hosts_keep_popup() {
        for raw in [
            "https://github.com/login/oauth/authorize?client_id=x",
            "https://x.com/i/oauth2/authorize?client_id=x",
            "https://discord.com/oauth2/authorize?client_id=x",
            "https://slack.com/openid/connect/authorize",
        ] {
            assert_eq!(classify_new_window(&parse(raw)), NewWindowTarget::Popup, "{raw}");
        }
    }

    #[test]
    fn ordinary_pages_become_app_tabs() {
        for raw in [
            "https://example.com/article",
            "https://github.com/task-dock/task_dock",
            "https://x.com/home",
            "https://mail.google.com/mail/u/0/",
        ] {
            assert_eq!(classify_new_window(&parse(raw)), NewWindowTarget::Tab, "{raw}");
        }
    }

    #[test]
    fn about_blank_stays_popup() {
        // window.open() 后脚本要直接写内容，必须保留可写的窗口对象。
        assert_eq!(classify_new_window(&parse("about:blank")), NewWindowTarget::Popup);
    }

    #[test]
    fn auth_hosts_match_exact_and_subdomain_only() {
        assert!(is_auth_popup_host("accounts.google.com"));
        assert!(is_auth_popup_host("ACCOUNTS.Google.COM."));
        assert!(is_auth_popup_host("sub.login.microsoftonline.com"));
        assert!(!is_auth_popup_host("google.com"));
        assert!(!is_auth_popup_host("notaccounts.google.com"));
        assert!(!is_auth_popup_host(""));
    }

    #[test]
    fn google_account_signin_paths_are_detected() {
        for raw in [
            "https://accounts.google.com/ServiceLogin?continue=https://www.google.com/",
            "https://accounts.google.com/v3/signin/identifier?continue=https://mail.google.com/",
            "https://accounts.google.com/v3/signin/challenge/pwd?flowName=GlifWebSignIn",
            "https://accounts.google.com/v3/signin/rejected",
            "https://accounts.google.com/signin/v2/identifier?hl=zh-CN",
            "https://accounts.google.com/AccountChooser?Email=x",
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=x",
            "https://accounts.google.com/AddSession",
        ] {
            assert!(is_google_account_signin(&parse(raw)), "{raw}");
        }
    }

    #[test]
    fn google_non_signin_pages_stay_in_webview() {
        for raw in [
            // GSI 弹窗继续由 WebView2 真实弹窗承载（v8）。
            "https://accounts.google.com/gsi/transform",
            "https://accounts.google.com/gsi/select",
            "https://accounts.google.com/gsi/client",
            "https://accounts.google.com/favicon.ico",
            "https://mail.google.com/mail/u/0/",
            "https://www.google.com/",
            "http://accounts.google.com/v3/signin/identifier",
            "https://accounts.google.com.evil.example/v3/signin/identifier",
        ] {
            assert!(!is_google_account_signin(&parse(raw)), "{raw}");
        }
    }

    #[test]
    fn js_rules_render_hosts_and_paths() {
        let (hosts, paths) = js_rules();
        assert!(hosts.starts_with('[') && hosts.ends_with(']'));
        assert!(hosts.contains("\"accounts.google.com\""));
        assert!(paths.starts_with('{') && paths.ends_with('}'));
        assert!(paths.contains("\"github.com\":[\"/login/oauth\",\"/login/device\"]"));
    }
}