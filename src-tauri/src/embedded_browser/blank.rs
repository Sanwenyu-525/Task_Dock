//! 页面空白探测：加载完成后检测文档是否没有任何可见内容（脚本未加载/未执行导致的白屏）。
//!
//! 仅在页面加载完成（`PageLoadEvent::Finished`）后延迟执行探测脚本；探测结果回传给宿主
//! 前端，由前端决定是否显示「重新加载」提示条。这里只放纯逻辑（脚本常量与结果解析），
//! WebView2 的 `ExecuteScript` 调度放在 [`super::manager`]。

use serde::Deserialize;

/// 两轮探测的延迟（毫秒，累计等待从页面加载完成起算）：
/// 第一轮尽早发现白屏，第二轮用于清掉「脚本较慢、随后又渲染出来」的误报。
pub const BLANK_CHECK_DELAYS_MS: [u64; 2] = [2500, 5000];

/// 探测页面是否有可见内容：可见文本，或具备实际尺寸的媒体/表单控件。
///
/// 返回对象由 WebView2 `ExecuteScript` 序列化为 JSON。隐藏节点（`display:none` /
/// `visibility:hidden` / 透明）不计入；异常时返回 `blank:false`，避免误报提示条。
pub const BLANK_PROBE_SCRIPT: &str = r#"
(function () {
  try {
    var body = document.body;
    var href = String(location.href || "");
    if (!body) return { href: href, blank: true, textLen: 0, visible: 0 };
    var text = String(body.innerText || "").replace(/\s+/g, "");
    if (text.length > 0) return { href: href, blank: false, textLen: text.length, visible: 0 };
    var nodes = body.querySelectorAll(
      "img,video,canvas,svg,iframe,object,embed,input,textarea,select,button"
    );
    var visible = 0;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      var style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (Number(style.opacity || "1") < 0.05) continue;
      visible += 1;
      break;
    }
    return { href: href, blank: visible === 0, textLen: 0, visible: visible };
  } catch (e) {
    return { href: "", blank: false, error: String(e) };
  }
})()
"#;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct BlankResult {
    pub href: String,
    pub blank: bool,
}

/// 解析探测脚本经 `ExecuteScript` 返回的 JSON；字段缺失/非法返回 None（忽略本次探测）。
pub fn parse_blank_result(raw: &str) -> Option<BlankResult> {
    let value: serde_json::Value = serde_json::from_str(raw).ok()?;
    let href = value.get("href")?.as_str()?.to_string();
    let blank = value.get("blank")?.as_bool()?;
    // 探测脚本自身异常时会带 error 字段；这种结果不可信，忽略
    if value.get("error").is_some() {
        return None;
    }
    Some(BlankResult { href, blank })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_blank_and_non_blank_results() {
        let blank = parse_blank_result(r#"{"href":"https://payments.google.com/payments/home","blank":true,"textLen":0,"visible":0}"#).expect("blank result");
        assert!(blank.blank);
        assert_eq!(blank.href, "https://payments.google.com/payments/home");

        let filled = parse_blank_result(r#"{"href":"https://example.com/","blank":false,"textLen":12}"#).expect("non-blank result");
        assert!(!filled.blank);
        assert_eq!(filled.href, "https://example.com/");
    }

    #[test]
    fn rejects_malformed_or_error_results() {
        assert!(parse_blank_result("").is_none());
        assert!(parse_blank_result("not json").is_none());
        assert!(parse_blank_result(r#"{"href":"https://example.com/"}"#).is_none());
        assert!(parse_blank_result(r#"{"href":"","blank":false,"error":"boom"}"#).is_none());
    }

    #[test]
    fn probe_script_checks_visible_text_and_media() {
        assert!(BLANK_PROBE_SCRIPT.contains("innerText"));
        assert!(BLANK_PROBE_SCRIPT.contains("getBoundingClientRect"));
        assert_eq!(BLANK_CHECK_DELAYS_MS.len(), 2);
        assert!(BLANK_CHECK_DELAYS_MS[0] > 0);
        assert!(BLANK_CHECK_DELAYS_MS[1] > BLANK_CHECK_DELAYS_MS[0]);
    }
}