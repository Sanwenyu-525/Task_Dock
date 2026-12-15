//! 图标发现：解析 HTML `<link>` 声明、`<base>` 与 Web App Manifest，生成尝试顺序。
//!
//! 只做声明解析与 URL 归一化，不发起网络请求；候选顺序由 `fetch` 统一编排，
//! `/favicon.ico` 的独立回退名额也在这里保留。
/// 从 HTML 中提取候选图标地址：栅格 icon 优先，其次 apple-touch-icon，
/// 最后才是静态白名单校验的 SVG（只在站点只提供 SVG 时兜底）。
///
/// - 支持属性顺序、单/双引号与无引号写法；
/// - 相对路径以文档 `<base href>`（若有）或重定向后的最终 URL 为基准；
/// - 不在这里截断：截断策略由 `fetch` 统一执行，保证 `/favicon.ico` 有独立名额；
/// - 只解析 `<head>` 前缀（调用方用 `get_prefix` 限量读取）。
pub(super) fn extract_icon_candidates(html: &str, base: &reqwest::Url) -> Vec<reqwest::Url> {
    let effective = document_base(html, base);
    let lower = html.to_ascii_lowercase();
    let mut primary: Vec<reqwest::Url> = Vec::new();
    let mut apple: Vec<reqwest::Url> = Vec::new();
    let mut svg: Vec<reqwest::Url> = Vec::new();
    let mut pos = 0usize;
    while let Some(found) = lower[pos..].find("<link") {
        let start = pos + found;
        let end = match lower[start..].find('>') {
            Some(offset) => start + offset + 1,
            None => break,
        };
        let tag = &html[start..end];
        let rel = attr_value(tag, "rel")
            .unwrap_or_default()
            .to_ascii_lowercase();
        let href = attr_value(tag, "href").unwrap_or_default();
        let is_icon = rel.split_whitespace().any(|token| token == "icon");
        let is_apple = rel.contains("apple-touch-icon");
        let is_mask = rel.contains("mask-icon");
        let declared_svg = attr_value(tag, "type")
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("image/svg+xml"));
        if !href.trim().is_empty() && !is_mask && (is_icon || is_apple) {
            if let Some(url) = resolve_icon_url(&effective, &href) {
                // 站点常见「PNG 与 SVG 同时声明」：栅格图标优先，SVG 只作最后兜底。
                let is_svg = declared_svg || url.path().to_ascii_lowercase().ends_with(".svg");
                if is_svg {
                    svg.push(url);
                } else if is_icon {
                    primary.push(url);
                } else {
                    apple.push(url);
                }
            }
        }
        pos = end;
    }
    primary.extend(apple);
    primary.extend(svg);
    primary
}

/// 文档声明的 `<base href>`：解析失败时回退到响应最终地址。
fn document_base(html: &str, base: &reqwest::Url) -> reqwest::Url {
    let lower = html.to_ascii_lowercase();
    let Some(start) = lower.find("<base") else {
        return base.clone();
    };
    let Some(offset) = lower[start..].find('>') else {
        return base.clone();
    };
    let tag = &html[start..start + offset + 1];
    let Some(href) = attr_value(tag, "href") else {
        return base.clone();
    };
    base.join(href.trim()).unwrap_or_else(|_| base.clone())
}

/// Web App Manifest 地址（`rel="manifest"`）；没有声明返回 None。
pub(super) fn extract_manifest_url(html: &str, base: &reqwest::Url) -> Option<reqwest::Url> {
    let effective = document_base(html, base);
    let lower = html.to_ascii_lowercase();
    let mut pos = 0usize;
    while let Some(found) = lower[pos..].find("<link") {
        let start = pos + found;
        let end = start + lower[start..].find('>')?;
        let tag = &html[start..end + 1];
        let rel = attr_value(tag, "rel")
            .unwrap_or_default()
            .to_ascii_lowercase();
        if rel.split_whitespace().any(|token| token == "manifest") {
            if let Some(href) = attr_value(tag, "href") {
                if let Some(url) = resolve_icon_url(&effective, &href) {
                    return Some(url);
                }
            }
        }
        pos = end + 1;
    }
    None
}

/// 解析 Manifest 的 `icons[]`：栅格图标按声明尺寸从大到小返回候选，
/// SVG 图标追加在最后（只在栅格候选都不可用时兜底）。
///
/// 只接受 http/https；单个 manifest 最多取 4 个栅格候选 + 2 个 SVG 候选，
/// 避免把发现任务拖成全量下载。
pub(super) fn parse_manifest_icons(json: &str, manifest_url: &reqwest::Url) -> Vec<reqwest::Url> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(json) else {
        return Vec::new();
    };
    let Some(icons) = value.get("icons").and_then(|icons| icons.as_array()) else {
        return Vec::new();
    };
    let mut scored: Vec<(u32, reqwest::Url)> = Vec::new();
    let mut svg: Vec<reqwest::Url> = Vec::new();
    for icon in icons {
        let Some(src) = icon.get("src").and_then(|src| src.as_str()) else {
            continue;
        };
        let icon_type = icon
            .get("type")
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if icon_type.contains("svg") || src.to_ascii_lowercase().contains(".svg") {
            if let Some(url) = resolve_icon_url(manifest_url, src) {
                svg.push(url);
            }
            continue;
        }
        let size = icon
            .get("sizes")
            .and_then(|sizes| sizes.as_str())
            .unwrap_or("")
            .split_whitespace()
            .filter_map(|entry| entry.split('x').next())
            .filter_map(|width| width.parse::<u32>().ok())
            .max()
            .unwrap_or(0);
        if let Some(url) = resolve_icon_url(manifest_url, src) {
            scored.push((size, url));
        }
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    let mut out: Vec<reqwest::Url> = scored.into_iter().take(4).map(|(_, url)| url).collect();
    out.extend(svg.into_iter().take(2));
    out
}

/// 轻量属性解析：只处理 `name="v"` / `name='v'` / `name=v`，不做完整 HTML 解析。
/// 按字节扫描，避免非 ASCII 文本触发出界切片。
fn attr_value(tag: &str, name: &str) -> Option<String> {
    let bytes = tag.as_bytes();
    let needle = name.as_bytes();
    let n = needle.len();
    let mut i = 0usize;
    while i + n <= bytes.len() {
        if bytes[i..i + n].eq_ignore_ascii_case(needle) {
            let prev_ok = i == 0 || bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b'<';
            let mut j = i + n;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if prev_ok && j < bytes.len() && bytes[j] == b'=' {
                j += 1;
                while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j >= bytes.len() {
                    return None;
                }
                let quote = bytes[j];
                if quote == b'"' || quote == b'\'' {
                    let start = j + 1;
                    let remainder = &bytes[start..];
                    let offset = remainder.iter().position(|b| *b == quote)?;
                    return Some(
                        String::from_utf8_lossy(&remainder[..offset]).replace("&amp;", "&"),
                    );
                }
                let start = j;
                let mut end = j;
                while end < bytes.len() && !bytes[end].is_ascii_whitespace() && bytes[end] != b'>' {
                    end += 1;
                }
                return Some(String::from_utf8_lossy(&bytes[start..end]).replace("&amp;", "&"));
            }
        }
        i += 1;
    }
    None
}

fn resolve_icon_url(base: &reqwest::Url, raw: &str) -> Option<reqwest::Url> {
    let raw = raw.trim();
    if raw.is_empty() || raw.starts_with("data:") || raw.starts_with("javascript:") {
        return None;
    }
    let joined = base.join(raw).ok()?;
    if !matches!(joined.scheme(), "http" | "https") {
        return None;
    }
    if !joined.username().is_empty() || joined.password().is_some() {
        return None;
    }
    Some(joined)
}

/// 生成实际尝试列表：声明候选去重后占 `max_candidates - 1`，`/favicon.ico`
/// 始终占用最后一个独立名额。
///
/// 这是 7.1 的回归点：旧实现先截断声明候选、再追加根目录、最后又整体截断，
/// 6 个声明全部失败时根目录永远不会被请求。
pub(super) fn plan_icon_attempts(
    candidates: Vec<reqwest::Url>,
    base: &reqwest::Url,
    max_candidates: usize,
) -> Vec<reqwest::Url> {
    let root = base
        .join("/favicon.ico")
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"));
    let mut declared: Vec<reqwest::Url> = candidates;
    for candidate in &mut declared {
        candidate.set_fragment(None);
    }
    if let Some(root) = &root {
        declared.retain(|candidate| candidate.as_str() != root.as_str());
    }
    let mut seen = std::collections::HashSet::new();
    declared.retain(|candidate| seen.insert(candidate.as_str().to_string()));
    let quota = if root.is_some() {
        max_candidates.saturating_sub(1)
    } else {
        max_candidates
    };
    let mut attempts: Vec<reqwest::Url> = declared.into_iter().take(quota).collect();
    if let Some(root) = root {
        attempts.push(root);
    }
    attempts
}
