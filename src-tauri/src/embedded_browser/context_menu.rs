//! 页面内右键菜单（v23）：WebView2 原生菜单定制纯逻辑与 Windows 钩子。
//!
//! 设计取舍：原生子 WebView2 位于宿主 WebView 之上，宿主 DOM 弹层无法在不隐藏页面的
//! 前提下覆盖页面；因此通过 `ICoreWebView2_11::add_ContextMenuRequested` 修改 WebView2
//! 默认菜单：保留原生编辑/图片另存/打印/检查等项，移除与浏览器动作重复的导航/链接/图片
//! 打开项，并在顶部插入 TaskDock 动作（选中后经 `browser://context-menu-action` 交给前端
//! store 复用现有命令与受控剪贴板）。
//!
//! 本文件前半部分是平台无关的纯逻辑（可单测），Windows COM 挂载放在 `#[cfg(windows)]`
//! 分段中；旧版 WebView2 Runtime 缺少所需接口时静默保留默认菜单。

use serde::Serialize;

/// 页面内右键菜单动作事件（Rust → 宿主工作台主 WebView）。
pub const EVENT_CONTEXT_MENU_ACTION: &str = "browser://context-menu-action";

/// 自定义菜单动作；`as_str()` 与前端 `BrowserContextMenuAction` 契约一致（kebab-case）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContextMenuAction {
    Back,
    Forward,
    Reload,
    Find,
    CopyPageUrl,
    OpenLinkInNewTab,
    CopyLink,
    OpenImageInNewTab,
    CopyImageUrl,
}

impl ContextMenuAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Back => "back",
            Self::Forward => "forward",
            Self::Reload => "reload",
            Self::Find => "find",
            Self::CopyPageUrl => "copy-page-url",
            Self::OpenLinkInNewTab => "open-link-new-tab",
            Self::CopyLink => "copy-link",
            Self::OpenImageInNewTab => "open-image-new-tab",
            Self::CopyImageUrl => "copy-image-url",
        }
    }
}

/// 右键上下文快照：所有 URL 均已通过 [`http_url`] 过滤（仅 http/https）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ContextMenuTargetInfo {
    pub is_image: bool,
    pub page_url: Option<String>,
    pub link_url: Option<String>,
    pub image_url: Option<String>,
}

/// 归一化 `http/https` 网址：trim、拒绝空串/控制字符/非 http(s)/无主机；失败返回 `None`。
pub fn http_url(raw: &str) -> Option<String> {
    if raw.chars().any(|c| c.is_control()) {
        return None;
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = tauri::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    if parsed.host_str().map(|host| host.is_empty()).unwrap_or(true) {
        return None;
    }
    Some(parsed.to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContextMenuEntryKind {
    Command(ContextMenuAction),
    Separator,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextMenuEntry {
    pub kind: ContextMenuEntryKind,
    pub enabled: bool,
}

fn command(action: ContextMenuAction, enabled: bool) -> ContextMenuEntry {
    ContextMenuEntry {
        kind: ContextMenuEntryKind::Command(action),
        enabled,
    }
}

fn separator() -> ContextMenuEntry {
    ContextMenuEntry {
        kind: ContextMenuEntryKind::Separator,
        enabled: false,
    }
}

/// 生成插入原生菜单顶部的自定义项（含分隔线）：
/// 链接组（可选）→ 图片组（可选）→ 组分隔线 → 页面组（后退/前进/重新加载/页内查找/
/// 复制页面网址）→ 末尾分隔线（原生项为空时由调用方移除）。
pub fn build_entries(
    target: &ContextMenuTargetInfo,
    can_go_back: bool,
    can_go_forward: bool,
) -> Vec<ContextMenuEntry> {
    let mut entries = Vec::new();
    if target.link_url.is_some() {
        entries.push(command(ContextMenuAction::OpenLinkInNewTab, true));
        entries.push(command(ContextMenuAction::CopyLink, true));
    }
    if target.is_image && target.image_url.is_some() {
        entries.push(command(ContextMenuAction::OpenImageInNewTab, true));
        entries.push(command(ContextMenuAction::CopyImageUrl, true));
    }
    if !entries.is_empty() {
        entries.push(separator());
    }
    entries.push(command(ContextMenuAction::Back, can_go_back));
    entries.push(command(ContextMenuAction::Forward, can_go_forward));
    entries.push(command(ContextMenuAction::Reload, true));
    entries.push(command(ContextMenuAction::Find, true));
    if target.page_url.is_some() {
        entries.push(command(ContextMenuAction::CopyPageUrl, true));
    }
    entries.push(separator());
    entries
}

/// 自定义菜单项文案（中文简体 / English）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContextMenuLabels {
    pub back: &'static str,
    pub forward: &'static str,
    pub reload: &'static str,
    pub find: &'static str,
    pub copy_page_url: &'static str,
    pub open_link_new_tab: &'static str,
    pub copy_link: &'static str,
    pub open_image_new_tab: &'static str,
    pub copy_image_url: &'static str,
}

const ZH_LABELS: ContextMenuLabels = ContextMenuLabels {
    back: "后退",
    forward: "前进",
    reload: "重新加载",
    find: "页内查找",
    copy_page_url: "复制页面网址",
    open_link_new_tab: "在新标签页中打开链接",
    copy_link: "复制链接地址",
    open_image_new_tab: "在新标签页中打开图片",
    copy_image_url: "复制图片地址",
};

const EN_LABELS: ContextMenuLabels = ContextMenuLabels {
    back: "Back",
    forward: "Forward",
    reload: "Reload",
    find: "Find in page",
    copy_page_url: "Copy page URL",
    open_link_new_tab: "Open link in new tab",
    copy_link: "Copy link address",
    open_image_new_tab: "Open image in new tab",
    copy_image_url: "Copy image address",
};

/// 应用语言为 `en*` 时用英文，其余（zh-CN / system / 缺失 / 未知）回退中文。
pub fn labels_for_locale(locale: Option<&str>) -> ContextMenuLabels {
    let english = locale
        .map(|value| value.trim().to_ascii_lowercase().starts_with("en"))
        .unwrap_or(false);
    if english {
        EN_LABELS
    } else {
        ZH_LABELS
    }
}

pub fn action_label(action: ContextMenuAction, labels: &ContextMenuLabels) -> &'static str {
    match action {
        ContextMenuAction::Back => labels.back,
        ContextMenuAction::Forward => labels.forward,
        ContextMenuAction::Reload => labels.reload,
        ContextMenuAction::Find => labels.find,
        ContextMenuAction::CopyPageUrl => labels.copy_page_url,
        ContextMenuAction::OpenLinkInNewTab => labels.open_link_new_tab,
        ContextMenuAction::CopyLink => labels.copy_link,
        ContextMenuAction::OpenImageInNewTab => labels.open_image_new_tab,
        ContextMenuAction::CopyImageUrl => labels.copy_image_url,
    }
}

/// WebView2 默认菜单内部名去重：移除与自定义项重复的导航/查找/链接/图片打开项；
/// 保留文本编辑（cut/copy/paste/selectAll）、图片复制/另存、打印/另存/查看源/检查等原生项。
pub fn should_drop_default_item(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "back"
            | "forward"
            | "reload"
            | "find"
            | "findinpage"
            | "copypageurl"
            | "openlinkinnewwindow"
            | "openlinkinnewtab"
            | "copylink"
            | "copylinkaddress"
            | "openimageinnewwindow"
            | "openimageinnewtab"
            | "copyimagelink"
            | "copyimageurl"
            | "copyimageaddress"
    )
}

/// 页面右键菜单选中项发往前端的载荷；`url` 仅打开/复制动作携带。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuActionPayload {
    pub tab_id: String,
    pub action: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

impl ContextMenuActionPayload {
    pub fn new(
        tab_id: impl Into<String>,
        action: ContextMenuAction,
        url: Option<String>,
    ) -> Self {
        Self {
            tab_id: tab_id.into(),
            action: action.as_str(),
            url,
        }
    }
}

#[cfg(windows)]
pub use windows_hook::attach_context_menu_hook;

#[cfg(windows)]
mod windows_hook {
    use super::*;
    use tauri::{AppHandle, Emitter};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2ContextMenuItem, ICoreWebView2ContextMenuItemCollection,
        ICoreWebView2ContextMenuTarget, ICoreWebView2Environment9, ICoreWebView2_11, ICoreWebView2_2,
        COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR,
        COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_IMAGE, COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_PAGE,
    };
    use webview2_com::{
        take_pwstr, ContextMenuRequestedEventHandler, CustomItemSelectedEventHandler,
    };
    use windows::Win32::System::Com::IStream;
    use windows_core::{Interface, BOOL, HSTRING, PCWSTR, PWSTR};

    use crate::embedded_browser::manager::WORKBENCH_WINDOW_LABEL;

    fn read_bool(get: impl FnOnce(*mut BOOL) -> windows_core::Result<()>) -> bool {
        let mut value = BOOL(0);
        get(&mut value).map(|_| value.as_bool()).unwrap_or(false)
    }

    fn read_pwstr(
        get: impl FnOnce(*mut PWSTR) -> windows_core::Result<()>,
    ) -> Option<String> {
        let mut ptr = PWSTR::null();
        if get(&mut ptr).is_ok() && !ptr.is_null() {
            let value = take_pwstr(ptr);
            let trimmed = value.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        } else {
            None
        }
    }

    fn read_target(target: Option<&ICoreWebView2ContextMenuTarget>) -> ContextMenuTargetInfo {
        let Some(target) = target else {
            return ContextMenuTargetInfo::default();
        };
        let mut kind = COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_PAGE;
        let is_image = unsafe { target.Kind(&mut kind) }.is_ok()
            && kind == COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_IMAGE;
        let page_url = read_pwstr(|ptr| unsafe { target.PageUri(ptr) }).and_then(|raw| http_url(&raw));
        let has_link = read_bool(|value| unsafe { target.HasLinkUri(value) });
        let link_url = if has_link {
            read_pwstr(|ptr| unsafe { target.LinkUri(ptr) }).and_then(|raw| http_url(&raw))
        } else {
            None
        };
        let has_source = read_bool(|value| unsafe { target.HasSourceUri(value) });
        let image_url = if is_image && has_source {
            read_pwstr(|ptr| unsafe { target.SourceUri(ptr) }).and_then(|raw| http_url(&raw))
        } else {
            None
        };
        ContextMenuTargetInfo {
            is_image,
            page_url,
            link_url,
            image_url,
        }
    }

    fn item_name(item: &ICoreWebView2ContextMenuItem) -> Option<String> {
        read_pwstr(|ptr| unsafe { item.Name(ptr) })
    }

    fn item_is_separator(item: &ICoreWebView2ContextMenuItem) -> bool {
        let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND;
        unsafe { item.Kind(&mut kind) }.is_ok()
            && kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR
    }

    fn collection_count(items: &ICoreWebView2ContextMenuItemCollection) -> u32 {
        let mut count = 0u32;
        unsafe { items.Count(&mut count) }.map(|_| count).unwrap_or(0)
    }

    /// 从默认项尾部向前移除与自定义项重复的内部项，再清掉开头残留的孤立分隔线。
    fn strip_duplicate_defaults(items: &ICoreWebView2ContextMenuItemCollection) {
        let mut index = collection_count(items);
        while index > 0 {
            index -= 1;
            let Ok(item) = (unsafe { items.GetValueAtIndex(index) }) else {
                continue;
            };
            if item_name(&item)
                .as_deref()
                .map(should_drop_default_item)
                .unwrap_or(false)
            {
                let _ = unsafe { items.RemoveValueAtIndex(index) };
            }
        }
        while let Ok(first) = unsafe { items.GetValueAtIndex(0) } {
            if !item_is_separator(&first) {
                break;
            }
            if unsafe { items.RemoveValueAtIndex(0) }.is_err() {
                break;
            }
        }
    }

    fn action_url(action: ContextMenuAction, target: &ContextMenuTargetInfo) -> Option<String> {
        match action {
            ContextMenuAction::CopyPageUrl => target.page_url.clone(),
            ContextMenuAction::OpenLinkInNewTab | ContextMenuAction::CopyLink => {
                target.link_url.clone()
            }
            ContextMenuAction::OpenImageInNewTab | ContextMenuAction::CopyImageUrl => {
                target.image_url.clone()
            }
            ContextMenuAction::Back
            | ContextMenuAction::Forward
            | ContextMenuAction::Reload
            | ContextMenuAction::Find => None,
        }
    }

    /// 给子 WebView 挂载页面内右键菜单钩子。旧 Runtime 缺接口时静默返回，保留默认菜单。
    pub fn attach_context_menu_hook(core: &ICoreWebView2, app: AppHandle, tab_id: String) {
        let Ok(webview11) = core.cast::<ICoreWebView2_11>() else {
            return;
        };
        let Ok(webview2) = core.cast::<ICoreWebView2_2>() else {
            return;
        };
        let Ok(environment) = (unsafe { webview2.Environment() }) else {
            return;
        };
        let Ok(env9) = environment.cast::<ICoreWebView2Environment9>() else {
            return;
        };

        let handler = ContextMenuRequestedEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else {
                return Ok(());
            };
            let Ok(items) = (unsafe { args.MenuItems() }) else {
                return Ok(());
            };
            let target_handle = unsafe { args.ContextMenuTarget() }.ok();
            let target = read_target(target_handle.as_ref());
            let can_go_back = read_bool(|value| unsafe { sender.CanGoBack(value) });
            let can_go_forward = read_bool(|value| unsafe { sender.CanGoForward(value) });
            let locale = crate::user_preferences::load_preferences(&crate::app_data_dir(&app)).locale;
            let labels = labels_for_locale(locale.as_deref());

            strip_duplicate_defaults(&items);

            let native_count = collection_count(&items);
            let mut entries = build_entries(&target, can_go_back, can_go_forward);
            if native_count == 0
                && matches!(
                    entries.last().map(|entry| &entry.kind),
                    Some(ContextMenuEntryKind::Separator)
                )
            {
                entries.pop();
            }

            let mut insert_index = 0u32;
            for entry in &entries {
                let (kind, label) = match &entry.kind {
                    ContextMenuEntryKind::Separator => {
                        (COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR, "")
                    }
                    ContextMenuEntryKind::Command(action) => {
                        (COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND, action_label(*action, &labels))
                    }
                };
                let label_hstring = HSTRING::from(label);
                let Ok(item) = (unsafe {
                    env9.CreateContextMenuItem(
                        PCWSTR::from_raw(label_hstring.as_ptr()),
                        None::<&IStream>,
                        kind,
                    )
                }) else {
                    continue;
                };
                if let ContextMenuEntryKind::Command(action) = entry.kind {
                    let _ = unsafe { item.SetIsEnabled(entry.enabled) };
                    let action_url = action_url(action, &target);
                    let app_selected = app.clone();
                    let tab_selected = tab_id.clone();
                    let selected_handler = CustomItemSelectedEventHandler::create(Box::new(
                        move |_sender, _args| {
                            let payload = ContextMenuActionPayload::new(
                                tab_selected.clone(),
                                action,
                                action_url.clone(),
                            );
                            let _ = app_selected.emit_to(
                                WORKBENCH_WINDOW_LABEL,
                                EVENT_CONTEXT_MENU_ACTION,
                                payload,
                            );
                            Ok(())
                        },
                    ));
                    let mut token = 0i64;
                    let _ = unsafe { item.add_CustomItemSelected(&selected_handler, &mut token) };
                }
                if unsafe { items.InsertValueAtIndex(insert_index, &item) }.is_ok() {
                    insert_index += 1;
                }
            }

            // 保持系统菜单（默认 false）；显式写出以免后续误改为接管菜单。
            let _ = unsafe { args.SetHandled(false) };
            Ok(())
        }));
        let mut token = 0i64;
        let _ = unsafe { webview11.add_ContextMenuRequested(&handler, &mut token) };
        // COM 事件源会在注册时持有回调接口的引用，局部变量离开作用域不影响回调。
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels_entry(action: ContextMenuAction, enabled: bool) -> ContextMenuEntry {
        command(action, enabled)
    }

    fn page_target() -> ContextMenuTargetInfo {
        ContextMenuTargetInfo {
            page_url: Some("https://example.com/page".into()),
            ..Default::default()
        }
    }

    #[test]
    fn page_target_builds_nav_find_copy_entries_and_trailing_separator() {
        let entries = build_entries(&page_target(), false, false);
        assert_eq!(
            entries,
            vec![
                labels_entry(ContextMenuAction::Back, false),
                labels_entry(ContextMenuAction::Forward, false),
                labels_entry(ContextMenuAction::Reload, true),
                labels_entry(ContextMenuAction::Find, true),
                labels_entry(ContextMenuAction::CopyPageUrl, true),
                separator(),
            ]
        );
    }

    #[test]
    fn back_forward_enabled_flags_follow_history_state() {
        let entries = build_entries(&page_target(), true, true);
        assert_eq!(entries[0], labels_entry(ContextMenuAction::Back, true));
        assert_eq!(entries[1], labels_entry(ContextMenuAction::Forward, true));
    }

    #[test]
    fn copy_page_url_omitted_without_valid_page_url() {
        let entries = build_entries(&ContextMenuTargetInfo::default(), false, false);
        assert_eq!(
            entries,
            vec![
                labels_entry(ContextMenuAction::Back, false),
                labels_entry(ContextMenuAction::Forward, false),
                labels_entry(ContextMenuAction::Reload, true),
                labels_entry(ContextMenuAction::Find, true),
                separator(),
            ]
        );
    }

    #[test]
    fn link_actions_appear_before_page_group_only_with_http_link() {
        let mut target = page_target();
        target.link_url = Some("http://127.0.0.1:8080/page-b".into());
        let entries = build_entries(&target, false, false);
        assert_eq!(
            &entries[..3],
            &[
                labels_entry(ContextMenuAction::OpenLinkInNewTab, true),
                labels_entry(ContextMenuAction::CopyLink, true),
                separator(),
            ]
        );
        assert_eq!(entries[3], labels_entry(ContextMenuAction::Back, false));

        // 非 http 链接在构造 ContextMenuTargetInfo 前已被 http_url 过滤，builder 不生成链接组。
        assert_eq!(http_url("javascript:alert(1)"), None);
        let filtered = build_entries(&page_target(), false, false);
        assert!(!filtered
            .iter()
            .any(|entry| matches!(
                entry.kind,
                ContextMenuEntryKind::Command(ContextMenuAction::OpenLinkInNewTab)
            )));
    }

    #[test]
    fn image_actions_require_image_kind_and_valid_source() {
        let mut image_target = page_target();
        image_target.is_image = true;
        image_target.image_url = Some("https://example.com/pixel.png".into());
        let entries = build_entries(&image_target, false, false);
        assert_eq!(entries[0], labels_entry(ContextMenuAction::OpenImageInNewTab, true));
        assert_eq!(entries[1], labels_entry(ContextMenuAction::CopyImageUrl, true));
        assert_eq!(entries[2], separator());

        // page kind 即使带 image_url 也不生成图片项（防止误判选中文本/页面）
        let mut page_with_source = page_target();
        page_with_source.image_url = Some("https://example.com/pixel.png".into());
        let entries = build_entries(&page_with_source, false, false);
        assert!(!entries.iter().any(|entry| matches!(
            entry.kind,
            ContextMenuEntryKind::Command(
                ContextMenuAction::OpenImageInNewTab | ContextMenuAction::CopyImageUrl
            )
        )));
    }

    #[test]
    fn link_and_image_entries_combine_with_single_section_separator() {
        let mut target = page_target();
        target.link_url = Some("https://example.com/link".into());
        target.is_image = true;
        target.image_url = Some("https://example.com/pic.png".into());
        let entries = build_entries(&target, true, false);
        assert_eq!(entries[0], labels_entry(ContextMenuAction::OpenLinkInNewTab, true));
        assert_eq!(entries[1], labels_entry(ContextMenuAction::CopyLink, true));
        assert_eq!(entries[2], labels_entry(ContextMenuAction::OpenImageInNewTab, true));
        assert_eq!(entries[3], labels_entry(ContextMenuAction::CopyImageUrl, true));
        assert_eq!(entries[4], separator());
        assert_eq!(entries[5], labels_entry(ContextMenuAction::Back, true));
        assert_eq!(
            entries
                .iter()
                .filter(|entry| entry.kind == ContextMenuEntryKind::Separator)
                .count(),
            2
        );
    }

    #[test]
    fn http_url_normalizes_and_rejects_unsafe_schemes() {
        assert_eq!(
            http_url("  https://example.com/a?b=1#c  "),
            Some("https://example.com/a?b=1#c".into())
        );
        assert_eq!(
            http_url("http://127.0.0.1:8080/page"),
            Some("http://127.0.0.1:8080/page".into())
        );
        for raw in [
            "",
            "   ",
            "javascript:alert(1)",
            "data:text/html,<h1>x</h1>",
            "file:///C:/secret.txt",
            "mailto:user@example.com",
            "https://",
            "https://example.com/\n",
            "about:blank",
        ] {
            assert_eq!(http_url(raw), None, "raw={raw:?}");
        }
    }

    #[test]
    fn labels_follow_english_locale_with_chinese_fallback() {
        let en = labels_for_locale(Some("en-US"));
        assert_eq!(en.back, "Back");
        assert_eq!(en.open_link_new_tab, "Open link in new tab");
        assert_eq!(en.copy_image_url, "Copy image address");
        assert_eq!(labels_for_locale(Some("en-us")).back, "Back");

        for locale in [None, Some("zh-CN"), Some("system"), Some("fr-FR"), Some("")] {
            let zh = labels_for_locale(locale);
            assert_eq!(zh.back, "后退", "locale={locale:?}");
            assert_eq!(zh.find, "页内查找");
            assert_eq!(zh.copy_page_url, "复制页面网址");
        }
    }

    #[test]
    fn action_labels_cover_all_actions_in_both_locales() {
        let actions = [
            ContextMenuAction::Back,
            ContextMenuAction::Forward,
            ContextMenuAction::Reload,
            ContextMenuAction::Find,
            ContextMenuAction::CopyPageUrl,
            ContextMenuAction::OpenLinkInNewTab,
            ContextMenuAction::CopyLink,
            ContextMenuAction::OpenImageInNewTab,
            ContextMenuAction::CopyImageUrl,
        ];
        let zh = labels_for_locale(None);
        let en = labels_for_locale(Some("en-US"));
        assert_eq!(action_label(ContextMenuAction::Back, &zh), "后退");
        assert_eq!(action_label(ContextMenuAction::Back, &en), "Back");
        assert_eq!(action_label(ContextMenuAction::OpenImageInNewTab, &zh), "在新标签页中打开图片");
        assert_eq!(action_label(ContextMenuAction::CopyLink, &en), "Copy link address");
        assert!(actions.iter().all(|action| !action_label(*action, &zh).is_empty()));
        assert!(actions.iter().all(|action| !action_label(*action, &en).is_empty()));
    }

    #[test]
    fn default_item_filter_drops_duplicate_native_actions_and_keeps_editing_items() {
        for name in [
            "Back",
            " forward ",
            "reload",
            "find",
            "findInPage",
            "copyPageUrl",
            "openLinkInNewWindow",
            "openLinkInNewTab",
            "copyLink",
            "copyLinkAddress",
            "openImageInNewWindow",
            "openImageInNewTab",
            "copyImageLink",
            "copyImageUrl",
            "copyImageAddress",
        ] {
            assert!(should_drop_default_item(name), "should drop {name}");
        }
        for name in [
            "copy",
            "cut",
            "paste",
            "selectAll",
            "copyImage",
            "saveImageAs",
            "print",
            "saveAs",
            "viewSource",
            "inspect",
            "spellCheck",
        ] {
            assert!(!should_drop_default_item(name), "should keep {name}");
        }
    }

    #[test]
    fn action_strings_match_frontend_contract() {
        let pairs = [
            (ContextMenuAction::Back, "back"),
            (ContextMenuAction::Forward, "forward"),
            (ContextMenuAction::Reload, "reload"),
            (ContextMenuAction::Find, "find"),
            (ContextMenuAction::CopyPageUrl, "copy-page-url"),
            (ContextMenuAction::OpenLinkInNewTab, "open-link-new-tab"),
            (ContextMenuAction::CopyLink, "copy-link"),
            (ContextMenuAction::OpenImageInNewTab, "open-image-new-tab"),
            (ContextMenuAction::CopyImageUrl, "copy-image-url"),
        ];
        for (action, expected) in pairs {
            assert_eq!(action.as_str(), expected);
        }
    }

    #[test]
    fn payload_serializes_camel_case_and_omits_missing_url() {
        let without_url =
            ContextMenuActionPayload::new("tab-1", ContextMenuAction::Reload, None);
        let value = serde_json::to_value(&without_url).unwrap();
        assert_eq!(value["tabId"], "tab-1");
        assert_eq!(value["action"], "reload");
        assert!(value.get("url").is_none());

        let with_url = ContextMenuActionPayload::new(
            "tab-2",
            ContextMenuAction::CopyLink,
            Some("https://example.com/x".into()),
        );
        let value = serde_json::to_value(&with_url).unwrap();
        assert_eq!(value["tabId"], "tab-2");
        assert_eq!(value["action"], "copy-link");
        assert_eq!(value["url"], "https://example.com/x");
    }
}