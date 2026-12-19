//! 页面内查找（Ctrl+F，v17）：页面侧脚本常量/构建与结果解析。
//!
//! 页面内容在原生子 WebView2 内，WebView2 没有可编程的页内查找 API；因此由宿主向活动标签
//! 注入 `window.__taskDockFind` 单例脚本（`ExecuteScript`，见 [`super::manager::run_find_script`]）：
//! - 用 `TreeWalker` 扫主文档文本节点、大小写不敏感逐处匹配并建 `Range`，过滤不可见（无 client rect）匹配；
//! - 用 CSS Custom Highlight API（`CSS.highlights` + `adoptedStyleSheets`）做全部匹配（黄）与当前匹配（橙）高亮，
//!   不修改页面 DOM；不支持时降级为只计数 + 滚动；
//! - `next` / `prev` 复用缓存的 `Range`，不重复扫描；`href` / 查询变化或缓存缺失时自动重扫；
//! - 空查询清除高亮并清空缓存（`browser_find_clear` 复用同一路径）。
//!
//! 这里只放纯逻辑（脚本模板、参数转义、结果解析与单测），COM/线程调度在 `manager.rs`。

use serde::{Deserialize, Serialize};

/// 单次查找最多记录的匹配数：避免极长页面一次扫描卡住页面线程。
pub const MAX_MATCHES: u32 = 5000;

/// 页面内两个高亮条目的名字（CSS Custom Highlight API key）。
pub const HIGHLIGHT_ALL_KEY: &str = "taskdock-find";
pub const HIGHLIGHT_ACTIVE_KEY: &str = "taskdock-find-active";

/// 查找方向：`new` 重新扫描；`next` / `prev` 在当前缓存匹配上移动并循环回绕。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FindDirection {
    New,
    Next,
    Prev,
}

impl FindDirection {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Next => "next",
            Self::Prev => "prev",
        }
    }
}

/// 查找结果：`count` 为匹配总数（封顶 [`MAX_MATCHES`]）；`active` 为当前匹配 0 起始下标，
/// `-1` 表示没有当前匹配（无结果或空查询）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FindResult {
    pub count: u32,
    pub active: i32,
}

impl FindResult {
    pub const EMPTY: Self = Self { count: 0, active: -1 };
}

/// 页面脚本主体（不含开头参数声明）；`q`（查询串字面量）与 `dir`（方向字符串）由 [`build_find_script`] 注入。
const FIND_SCRIPT_BODY: &str = r#"
try {
  var KEY = "taskdock-find";
  var ACTIVE_KEY = "taskdock-find-active";
  var MAX = 5000;
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, TEXTAREA: 1 };
  var st = window.__taskDockFind;
  if (!st) {
    st = window.__taskDockFind = { href: "", query: "", ranges: [], active: -1, styleInstalled: false };
  }
  function dropHighlights() {
    try {
      if (window.CSS && CSS.highlights) {
        CSS.highlights.delete(KEY);
        CSS.highlights.delete(ACTIVE_KEY);
      }
    } catch (e) {}
  }
  function clearAll() {
    dropHighlights();
    st.ranges = [];
    st.active = -1;
    st.query = "";
    st.href = "";
  }
  if (!q) {
    clearAll();
    return { count: 0, active: -1 };
  }
  function ensureStyle() {
    if (st.styleInstalled) return;
    var css = "::highlight(" + KEY + "){background-color: rgba(255, 213, 79, 0.55);}" +
      "::highlight(" + ACTIVE_KEY + "){background-color: #f59e0b; color: #111;}";
    try {
      if (typeof CSSStyleSheet === "function" && document.adoptedStyleSheets) {
        var sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
        st.styleInstalled = true;
        return;
      }
    } catch (e) {}
    try {
      var el = document.createElement("style");
      el.id = "taskdock-find-style";
      el.textContent = css;
      (document.head || document.documentElement).appendChild(el);
      st.styleInstalled = true;
    } catch (e) {}
  }
  function collect(query) {
    var needle = query.toLowerCase();
    var ranges = [];
    var root = document.body || document.documentElement;
    if (!root || !needle) return ranges;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
    var node;
    while (ranges.length < MAX && (node = walker.nextNode())) {
      var parent = node.parentNode;
      if (!parent || SKIP[parent.nodeName]) continue;
      var text = node.nodeValue || "";
      if (!text) continue;
      var lower = text.toLowerCase();
      var from = 0;
      while (ranges.length < MAX) {
        var idx = lower.indexOf(needle, from);
        if (idx < 0) break;
        try {
          var r = document.createRange();
          r.setStart(node, idx);
          r.setEnd(node, idx + needle.length);
          if (r.getClientRects().length > 0) ranges.push(r);
        } catch (e) {}
        from = idx + needle.length;
      }
    }
    return ranges;
  }
  function applyHighlights() {
    ensureStyle();
    if (!(window.CSS && CSS.highlights && typeof Highlight === "function")) return;
    try {
      CSS.highlights.set(KEY, new Highlight(...st.ranges));
      var activeRange = st.ranges[st.active];
      if (activeRange) CSS.highlights.set(ACTIVE_KEY, new Highlight(activeRange));
      else CSS.highlights.delete(ACTIVE_KEY);
    } catch (e) {}
  }
  function scrollToActive() {
    var r = st.ranges[st.active];
    if (!r) return;
    try {
      var rect = r.getBoundingClientRect();
      var docEl = document.documentElement;
      var vh = window.innerHeight || docEl.clientHeight || 0;
      var vw = window.innerWidth || docEl.clientWidth || 0;
      if (rect.height > 0 && rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw) return;
      var node = r.startContainer;
      var p = node && node.parentElement ? node.parentElement : (node ? node.parentNode : null);
      var el = p && p.nodeType === 1 ? p : null;
      while (el && el !== document.body && el !== docEl) {
        var cs = window.getComputedStyle(el);
        var oy = cs.overflowY;
        if ((oy === "auto" || oy === "scroll" || oy === "overlay") && el.scrollHeight > el.clientHeight + 1) {
          var er = el.getBoundingClientRect();
          el.scrollTop += (rect.top - er.top) - (el.clientHeight / 2) + (rect.height / 2);
          rect = r.getBoundingClientRect();
          break;
        }
        el = el.parentElement;
      }
      if (rect.top < 0 || rect.bottom > vh) {
        if (rect.height > 0) window.scrollBy(0, rect.top - (vh / 2) + (rect.height / 2));
        else if (el && el.scrollIntoView) el.scrollIntoView({ block: "center", inline: "nearest" });
      }
    } catch (e) {}
  }
  var href = String(location.href || "");
  var cacheValid = dir !== "new" && st.query === q && st.href === href && st.ranges && st.ranges.length > 0;
  var count = 0;
  if (!cacheValid) {
    dropHighlights();
    st.ranges = collect(q);
    st.query = q;
    st.href = href;
    count = st.ranges.length;
    if (count === 0) {
      st.active = -1;
      return { count: 0, active: -1 };
    }
    st.active = dir === "prev" ? count - 1 : 0;
  } else {
    count = st.ranges.length;
    if (st.active < 0 || st.active >= count) st.active = 0;
    if (dir === "next") st.active = (st.active + 1) % count;
    else if (dir === "prev") st.active = (st.active - 1 + count) % count;
  }
  applyHighlights();
  scrollToActive();
  return { count: count, active: st.active };
} catch (e) {
  return { count: 0, active: -1, error: String(e) };
}
"#;

/// 构建注入活动标签子 WebView 的查找脚本；查询串经 JSON 转义后作为字面量嵌入。
pub fn build_find_script(query: &str, direction: FindDirection) -> String {
    let query_literal = serde_json::to_string(query).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "(function(){{var q={query};var dir=\"{dir}\";{body}}})()",
        query = query_literal,
        dir = direction.as_str(),
        body = FIND_SCRIPT_BODY
    )
}

/// 解析 `ExecuteScript` 返回的 JSON；字段缺失/非法或脚本自报 `error` 时返回 `None`（按无结果处理）。
pub fn parse_find_result(raw: &str) -> Option<FindResult> {
    let value: serde_json::Value = serde_json::from_str(raw).ok()?;
    if value.get("error").is_some() {
        return None;
    }
    let count_u64 = value.get("count")?.as_u64()?;
    let active_i64 = value.get("active")?.as_i64()?;
    if count_u64 > MAX_MATCHES as u64 || active_i64 < -1 {
        return None;
    }
    let count = count_u64 as u32;
    if count == 0 {
        if active_i64 != -1 {
            return None;
        }
    } else if active_i64 < 0 || active_i64 as u64 >= count_u64 {
        return None;
    }
    Some(FindResult {
        count,
        active: active_i64 as i32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_embeds_escaped_query_literal_and_direction() {
        let query = "a\"b\\c\n中文😀</script>";
        let script = build_find_script(query, FindDirection::New);
        let literal = serde_json::to_string(query).expect("json literal");
        assert!(script.starts_with("(function(){var q="));
        assert!(script.contains(&format!("var q={literal};")));
        assert!(script.contains("var dir=\"new\";"));
        assert!(!script.contains("var q=a"), "查询必须作为 JSON 字面量整体嵌入");
        assert!(script.ends_with("})()"));
        // 原始换行不能漏进脚本源码（JSON 字符串里是 \n 转义）
        assert!(!script[..script.find("var dir=").unwrap()].contains('\n'));
    }

    #[test]
    fn script_directions_follow_wire_names() {
        assert_eq!(FindDirection::New.as_str(), "new");
        assert_eq!(FindDirection::Next.as_str(), "next");
        assert_eq!(FindDirection::Prev.as_str(), "prev");
        assert_eq!(serde_json::to_string(&FindDirection::Prev).unwrap(), "\"prev\"");
        assert_eq!(
            serde_json::from_str::<FindDirection>("\"next\"").unwrap(),
            FindDirection::Next
        );
        assert!(build_find_script("x", FindDirection::Next).contains("var dir=\"next\";"));
        assert!(build_find_script("x", FindDirection::Prev).contains("var dir=\"prev\";"));
    }

    #[test]
    fn script_contains_highlight_contract_constants() {
        let script = build_find_script("needle", FindDirection::New);
        assert!(script.contains("taskdock-find-active"));
        assert!(script.contains("taskdock-find"));
        assert!(script.contains("__taskDockFind"));
        assert!(script.contains("adoptedStyleSheets"));
        assert!(script.contains("createTreeWalker"));
        assert!(script.contains("MAX = 5000"));
        assert_eq!(MAX_MATCHES, 5000);
    }

    #[test]
    fn parses_valid_results() {
        let found = parse_find_result(r#"{"count":5,"active":0}"#).expect("valid");
        assert_eq!(found, FindResult { count: 5, active: 0 });
        let empty = parse_find_result(r#"{"count":0,"active":-1}"#).expect("empty");
        assert_eq!(empty, FindResult::EMPTY);
    }

    #[test]
    fn rejects_malformed_or_error_results() {
        assert!(parse_find_result("").is_none());
        assert!(parse_find_result("null").is_none());
        assert!(parse_find_result(r#"{"count":3}"#).is_none());
        assert!(parse_find_result(r#"{"count":"3","active":0}"#).is_none());
        assert!(parse_find_result(r#"{"count":0,"active":0}"#).is_none());
        assert!(parse_find_result(r#"{"count":3,"active":3}"#).is_none());
        assert!(parse_find_result(r#"{"count":3,"active":-2}"#).is_none());
        assert!(parse_find_result(r#"{"count":999999,"active":0}"#).is_none());
        assert!(parse_find_result(r#"{"count":0,"active":-1,"error":"boom"}"#).is_none());
    }
}