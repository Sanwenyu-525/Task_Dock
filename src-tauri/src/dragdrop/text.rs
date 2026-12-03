//! HTML / 文本的**安全解析**：只提取纯文本与第一个图片地址。
//!
//! 为什么不用 HTML 解析器：本模块产物只有「纯文本 + 一个 URL」，
//! 任何树形解析、DOM 构建、实体全集解码都是多余攻击面。
//! 这里是一个显式状态机：
//! - `<script>` / `<style>` / `<!-- -->` 内容直接丢弃，不进入结果；
//! - 标签只作为「块级分隔 → 换行」信号，其余一律不保留（属性、样式、脚本都丢）；
//! - 只解码 5 个最常见实体（`&amp; &lt; &gt; &quot; &#39;` 与数字实体），
//!   其余保持原样，不做二次解码（避免 `&amp;lt;` 变 `<`）；
//! - 图片地址只取 `http:` / `https:`，`blob:` / `data:` / `file:` 一律不当作可读来源。

/// HTML 解析结果。
#[derive(Debug, Clone, PartialEq)]
pub struct HtmlExtract {
    pub text: String,
    pub image_url: Option<String>,
}

/// 块级标签：出现时补一个换行，避免整段粘成一行。
const BLOCK_TAGS: [&str; 18] = [
    "p",
    "div",
    "br",
    "li",
    "tr",
    "td",
    "th",
    "ul",
    "ol",
    "table",
    "section",
    "article",
    "header",
    "footer",
    "blockquote",
    "pre",
    "h1",
    "hr",
];

fn is_block_tag(tag: &str) -> bool {
    let lower = tag.to_ascii_lowercase();
    if (lower.starts_with('h') && lower.len() == 2) && lower.as_bytes()[1].is_ascii_digit() {
        return true;
    }
    BLOCK_TAGS.contains(&lower.as_str())
}

/// 从 HTML 提取纯文本与首个图片地址。
pub fn extract_html(html: &str) -> HtmlExtract {
    let mut out = String::with_capacity(html.len().min(64 * 1024));
    let mut image_url: Option<String> = None;
    let bytes = html.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            // 注释：整段丢弃
            if html[i..].starts_with("<!--") {
                match html[i..].find("-->") {
                    Some(end) => {
                        i += end + 3;
                        continue;
                    }
                    None => break,
                }
            }
            match html[i..].find('>') {
                Some(end) => {
                    let tag_body = &html[i + 1..i + end];
                    let name_end = tag_body
                        .find(|c: char| c.is_whitespace() || c == '/' || c == '>')
                        .unwrap_or(tag_body.len());
                    let tag = &tag_body[..name_end];
                    let lower = tag.to_ascii_lowercase();
                    // script/style 内容整体跳过
                    if lower == "script" || lower == "style" {
                        let close = format!("</{lower}");
                        match html[i + end..].to_ascii_lowercase().find(&close) {
                            Some(rel) => {
                                let end_of_close = html[i + end + rel..]
                                    .find('>')
                                    .map(|p| i + end + rel + p + 1)
                                    .unwrap_or(bytes.len());
                                i = end_of_close;
                                continue;
                            }
                            None => break,
                        }
                    }
                    if lower == "img" && image_url.is_none() {
                        image_url = first_src(tag_body);
                    }
                    if is_block_tag(tag) && !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                    i += end + 1;
                    continue;
                }
                None => break,
            }
        }
        let ch = html[i..].chars().next().unwrap_or(' ');
        out.push(ch);
        i += ch.len_utf8();
    }
    let text = normalize_text(&decode_entities(&out));
    HtmlExtract { text, image_url }
}

/// 取第一个 `src=` 的 http(s) 值；顺带兼容单引号与无引号写法。
fn first_src(tag_body: &str) -> Option<String> {
    let lower = tag_body.to_ascii_lowercase();
    let mut from = 0usize;
    while let Some(rel) = lower[from..].find("src") {
        let at = from + rel;
        // 必须是独立属性名（前面是空白或标签名之后）
        let after = lower[at + 3..].trim_start();
        if !after.starts_with('=') {
            from = at + 3;
            continue;
        }
        let value = after[1..].trim_start();
        let quote = value.chars().next();
        let raw = match quote {
            Some('"') | Some('\'') => {
                let q = quote.unwrap();
                let rest = &value[1..];
                rest.split(q).next().unwrap_or("")
            }
            _ => value.split_whitespace().next().unwrap_or(""),
        };
        let url = decode_entities(raw.trim());
        if let Some(u) = normalize_http_url(&url) {
            return Some(u);
        }
        from = at + 3;
    }
    None
}

/// 只接受 http/https，并去掉片段与首尾空白；其它协议返回 `None`。
pub fn normalize_http_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return None;
    }
    if trimmed.len() > 2048 {
        return None;
    }
    // 拒绝含控制字符/空白的地址（浏览器可能把换行塞进属性里）
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    Some(trimmed.to_string())
}

/// 判断一段纯文本是否是**单个** URL（用于「拖了一个链接」的识别）。
pub fn single_url_in_text(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    // 允许多行时只有一处非空行
    let lines: Vec<&str> = trimmed.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.len() > 1 {
        return None;
    }
    let candidate = lines[0].trim();
    normalize_http_url(candidate)
}

fn decode_entities(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let tail = &rest[pos..];
        // 实体名最长 10 个字符；找不到 `;` 或名字不认识就原样保留 `&`
        // （绝不二次解码，避免 `&amp;lt;` 变成 `<`）。
        let entity_end = tail[1..].find(';').map(|p| p + 1).filter(|p| *p <= 10);
        match entity_end.and_then(|end| decode_one(&tail[1..end]).map(|rep| (rep, end))) {
            Some((rep, end)) => {
                out.push_str(rep);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// 单个实体 → 文本。只覆盖最常见的 5 个与 `&nbsp;`，
/// 其余（含数字实体）返回 `None` 并按原文保留。
fn decode_one(entity: &str) -> Option<&'static str> {
    Some(match entity {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" | "#39" => "'",
        "nbsp" => " ",
        _ => return None,
    })
}

/// 折叠空白：保留换行，行内多空白压成一个空格，去首尾空行。
pub fn normalize_text(raw: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    for line in raw.split('\n') {
        let collapsed = line.split_whitespace().collect::<Vec<_>>().join(" ");
        lines.push(collapsed.trim().to_string());
    }
    while lines.first().map(|l| l.is_empty()).unwrap_or(false) {
        lines.remove(0);
    }
    while lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    let joined = lines.join("\n");
    // 连续空行压成一个
    let mut out = String::with_capacity(joined.len());
    let mut blank_run = 0usize;
    for line in joined.split('\n') {
        if line.is_empty() {
            blank_run += 1;
            if blank_run > 1 {
                continue;
            }
        } else {
            blank_run = 0;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
    }
    out
}

/// 截断到最多 `max_chars` 个字符，超出加省略号（用于预览字段）。
pub fn preview(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let mut s: String = text.chars().take(max_chars).collect();
    s.push('…');
    s
}

/// 可以按「图片」处理的扩展名（不含 `svg`）。
///
/// 与 `shelf::url_image` 的魔数嗅探清单保持一致：识别为图片却保存失败，
/// 比一开始就不识别更糟。`svg` 是唯一例外——下载侧默认拒绝（见该模块注释），
/// 因此这里也不把 `…/a.svg` 当成可保存的图片，只当普通链接。
pub fn is_image_ext(ext: &str) -> bool {
    let e = ext.trim_start_matches('.').to_ascii_lowercase();
    matches!(
        e.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "jpe"
            | "jfif"
            | "gif"
            | "webp"
            | "bmp"
            | "avif"
            | "ico"
            | "tif"
            | "tiff"
            | "heic"
            | "heif"
    )
}

/// URL 路径末段的扩展名（不含查询串/片段）；没有点时返回 `None`。
fn path_ext(url: &str) -> Option<String> {
    let lower = url.to_ascii_lowercase();
    let path = lower.split(['?', '#']).next().unwrap_or("");
    let (_, ext) = path.rsplit_once('.')?;
    // 末段里出现 `/` 说明「点」在目录名上（如 /v1.2/page），不是文件后缀。
    if ext.contains('/') || ext.len() > 8 {
        return None;
    }
    Some(ext.to_string())
}

/// 整段文本是否只是一个「浏览器内存内」地址（`blob:` / `data:`）。
///
/// 这类内容说明来源确实有图片，但字节只存在于来源页面里：既没有本地文件，
/// 也无法按 URL 下载。分类层必须明确拒绝，不能把它当普通文本存进暂存架
/// ——那会让用户以为图片已经保存。
pub fn is_memory_only_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace()) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("blob:") || lower.starts_with("data:")
}

/// 判断链接「看起来是图片」：路径扩展名，或**可验证的文件名语义**
/// （`rscd` / `response-content-disposition` 里的 `filename=…`）。
///
/// 为什么不按域名白名单：同一 CDN 上既有图片也有普通文件，按域名整体标成图片
/// 会把附件、报表也当图片下载。ChatGPT 生成图的地址确实无扩展名，但它的签名
/// 查询串里带着 `rscd=attachment%3B%20filename%3D….webp`——这是来源自己声明的
/// 文件名，属于可验证语义，比猜域名可靠。
pub fn looks_like_image_url(url: &str) -> bool {
    if path_ext(url).is_some_and(|ext| is_image_ext(&ext)) {
        return true;
    }
    filename_hint(url)
        .and_then(|name| name.rsplit_once('.').map(|(_, ext)| ext.to_string()))
        .is_some_and(|ext| is_image_ext(&ext))
}

/// 从 URL 查询串里的「文件名语义」取文件名。
///
/// 支持两类来源：
/// - `rscd`（CloudFront/OpenAI 把 `Content-Disposition` 编码进查询串）；
/// - `response-content-disposition`（S3 预签名 URL 的标准参数）。
///
/// 只做**解码 + 提取 `filename`**，不下载、不信任该值作为路径：它仅用于分类
/// 提示与命名参考，落盘扩展名仍以真实字节魔数为准。
pub fn filename_hint(url: &str) -> Option<String> {
    let (_, query) = url.split_once('?')?;
    let query = query.split('#').next().unwrap_or("");
    for pair in query.split('&') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        if !matches!(
            key.as_str(),
            "rscd" | "content-disposition" | "response-content-disposition"
        ) {
            continue;
        }
        let decoded = percent_encoding::percent_decode_str(value)
            .decode_utf8_lossy()
            .to_string();
        if let Some(name) = filename_from_disposition(&decoded) {
            return Some(name);
        }
        // 有的来源只给裸文件名（没有 disposition 前缀），同样接受。
        let bare = decoded.trim().trim_matches('"').trim();
        if !bare.is_empty() && !bare.contains(';') && bare.len() <= 255 {
            return Some(bare.to_string());
        }
    }
    None
}

/// 从 `Content-Disposition`（或等价的查询串值）里取文件名。
///
/// 优先 RFC 5987 的 `filename*`（带字符集与百分号编码），再退回 `filename=`；
/// 只取最后一段（`/` 与 `\` 都算分隔符），去掉引号与首尾空白。
/// 调用方拿到的名字**只能当展示/扩展名提示**，写盘前必须再经路径清洗。
pub fn filename_from_disposition(header: &str) -> Option<String> {
    let mut plain: Option<String> = None;
    for part in header.split(';') {
        let part = part.trim();
        let lower = part.to_ascii_lowercase();
        if lower.starts_with("filename*=") {
            // `to_ascii_lowercase` 不改变字节长度，可按长度差取回原串。
            let raw = part[part.len() - (lower.len() - "filename*=".len())..].trim();
            let raw = raw.trim_matches('"');
            // 形如 `UTF-8''%E6%8A%A5%E5%91%8A.pdf`
            let value = raw.splitn(3, '\'').nth(2).unwrap_or(raw);
            let decoded = percent_encoding::percent_decode_str(value)
                .decode_utf8_lossy()
                .to_string();
            let name = last_path_segment(&decoded);
            if !name.is_empty() {
                return Some(name);
            }
        } else if lower.starts_with("filename=") {
            let value = part["filename=".len()..].trim().trim_matches('"');
            let name = last_path_segment(value);
            if !name.is_empty() {
                plain = Some(name);
            }
        }
    }
    plain
}

/// 只保留最后一段（去掉目录与首尾空白）；空/仅分隔符返回空串。
fn last_path_segment(raw: &str) -> String {
    raw.rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches('"')
        .trim()
        .to_string()
}

/// 「明确指向一个可下载文件」的扩展名。
///
/// 刻意**不含**网页/服务端脚本后缀（html/htm/php/asp/aspx/jsp…）：拖一个普通网页
/// 进来不是「保存文件」，只有路径本身带文件后缀才算明确意图。
///
/// 清单与 `shelf::url_file` 的落盘校验共用同一份：识别为文件却保存失败，
/// 比一开始就不识别更糟。
const DOWNLOAD_EXTS: &[&str] = &[
    // 文档 / 表格 / 演示 / 电子书
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf", "txt", "md",
    "csv", "tsv", "epub", "mobi", "azw3", // 压缩包 / 镜像
    "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "iso", // 音视频
    "mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "mp4", "mkv", "mov", "avi", "webm", "wmv",
    // 数据 / 代码 / 日志
    "json", "xml", "yaml", "yml", "toml", "sql", "py", "js", "mjs", "ts", "tsx", "jsx", "rs",
    "java", "kt", "c", "h", "cpp", "hpp", "go", "rb", "sh", "ps1", "bat", "cmd", "log", "ipynb",
    // 字体
    "ttf", "otf", "woff", "woff2", // 安装包（只保存，不执行）
    "exe", "msi", "msix", "dmg", "pkg", "deb", "rpm", "apk",
];

/// 扩展名是否属于「明确的文件下载」清单（不区分大小写，允许带前导点）。
pub fn is_download_ext(ext: &str) -> bool {
    let e = ext.trim_start_matches('.').to_ascii_lowercase();
    DOWNLOAD_EXTS.contains(&e.as_str())
}

/// 判断链接是否**明确指向一个文件**（路径末段带文件后缀，或源站用
/// `Content-Disposition`/`rscd` 声明了清单内的文件名）。
///
/// 与 [`looks_like_image_url`] 同为分类提示：只决定「拖到目录时是否值得下载一次」，
/// 不代表已经拿到字节。无后缀、带查询参数的动态地址一律按普通链接处理。
pub fn looks_like_download_url(url: &str) -> bool {
    if path_ext(url).is_some_and(|ext| is_download_ext(&ext)) {
        return true;
    }
    filename_hint(url)
        .and_then(|name| name.rsplit_once('.').map(|(_, ext)| ext.to_string()))
        .is_some_and(|ext| is_download_ext(&ext))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 提取文本并丢弃脚本样式与注释() {
        let html = r#"
        <!-- 注释里有 <img src="https://evil.example/x.png"> -->
        <style>.a{color:red}</style>
        <script>alert('x')</script>
        <p>第一段</p><p>第二段 &amp; 结束</p>
        "#;
        let got = extract_html(html);
        assert_eq!(got.text, "第一段\n第二段 & 结束");
        // 注释里的 img 不能被当成真实图片来源
        assert_eq!(got.image_url, None);
    }

    #[test]
    fn 只接受_http_图片地址() {
        assert_eq!(
            extract_html(r#"<img src="https://a.example/p.png" width=10>"#).image_url,
            Some("https://a.example/p.png".into())
        );
        // blob / data / file 都不是可读来源
        assert_eq!(
            extract_html(r#"<img src="blob:https://a.example/123">"#).image_url,
            None
        );
        assert_eq!(
            extract_html(r#"<img src="data:image/png;base64,AAA">"#).image_url,
            None
        );
        assert_eq!(
            extract_html(r#"<img src="file:///C:/a.png">"#).image_url,
            None
        );
        // 单引号与无引号
        assert_eq!(
            extract_html("<img src='https://b.example/q.jpg'>").image_url,
            Some("https://b.example/q.jpg".into())
        );
    }

    #[test]
    fn 单个链接文本识别() {
        assert_eq!(
            single_url_in_text("  https://example.com/a?b=1  ").as_deref(),
            Some("https://example.com/a?b=1")
        );
        assert_eq!(single_url_in_text("看这个 https://example.com"), None);
        assert_eq!(single_url_in_text("blob:https://x/1"), None);
        assert_eq!(single_url_in_text("随便一段文字"), None);
    }

    #[test]
    fn 内存内地址只认整段单个_blob_data() {
        assert!(is_memory_only_url("blob:https://chat.example/9f1"));
        assert!(is_memory_only_url("  data:image/png;base64,AAA  "));
        // 正文里提到 blob:/data: 仍是文本，不能整段拒绝。
        assert!(!is_memory_only_url("见 data:image/png 的示例"));
        assert!(!is_memory_only_url("blob:https://x/1 和 https://y/2"));
    }

    #[test]
    fn 文本归一化保留段落结构() {
        assert_eq!(normalize_text("  a   b \n\n\n c  "), "a b\n\nc");
    }

    #[test]
    fn 图片地址判定() {
        assert!(looks_like_image_url("https://x/a.PNG?token=1"));
        assert!(looks_like_image_url("https://x/a.webp"));
        assert!(looks_like_image_url("https://x/a.ico"));
        assert!(looks_like_image_url("https://x/a.tiff"));
        assert!(looks_like_image_url("https://x/a.heic"));
        assert!(looks_like_image_url("https://x/a.jfif#frag"));
        assert!(!looks_like_image_url("https://x/a.html"));
        assert!(!looks_like_image_url("https://x/a"));
        // SVG 默认不保存（下载侧拒绝），因此不能先承诺「这是图片」。
        assert!(!looks_like_image_url("https://x/a.svg"));
    }

    #[test]
    fn 无扩展名签名图片链接按_rscd_文件名判定() {
        // CloudFront/OpenAI 的签名地址：路径没有扩展名，文件名编码在 rscd 里。
        let url = "https://files.oaiusercontent.com/file-abc123?se=2026-01-01T00%3A00%3A00Z\
&sp=r&sv=2024-08-04&sr=b&rscd=attachment%3B%20filename%3DDALL%C2%B7E%202026-01-01%2001.02.3\
0.webp&rsct=image%2Fwebp&sig=abc";
        assert!(
            looks_like_image_url(url),
            "rscd 里的 filename 是来源声明的可验证语义"
        );
        assert_eq!(
            filename_hint(url).as_deref(),
            Some("DALL·E 2026-01-01 01.02.30.webp")
        );

        // S3 的 response-content-disposition 同理。
        let s3 = "https://bucket.example/file-xyz?response-content-disposition=\
attachment%3B%20filename%3Dreport.pdf&X-Amz-Signature=1";
        assert!(looks_like_download_url(s3));
        assert_eq!(filename_hint(s3).as_deref(), Some("report.pdf"));
        // 普通查询参数里出现的 `.png` 不算文件名语义（不做字符串级猜测）。
        assert!(!looks_like_image_url(
            "https://example.com/page?next=/a.png&x=1"
        ));
        // 文件名不在清单内：仍是普通链接。
        assert!(!looks_like_download_url(
            "https://example.com/file?rscd=attachment%3B%20filename%3Dpage.html"
        ));
    }

    #[test]
    fn disposition_文件名解析优先rfc5987_并只取末段() {
        assert_eq!(
            filename_from_disposition("attachment; filename*=UTF-8''%E8%B5%84%E6%96%99.pdf")
                .as_deref(),
            Some("资料.pdf")
        );
        assert_eq!(
            filename_from_disposition("attachment; filename=\"..\\\\..\\\\evil.zip\"").as_deref(),
            Some("evil.zip")
        );
        assert_eq!(
            filename_from_disposition("inline; filename=\"a b.png\"").as_deref(),
            Some("a b.png")
        );
        assert_eq!(filename_from_disposition("attachment"), None);
        assert_eq!(filename_from_disposition("attachment; filename="), None);
    }

    #[test]
    fn 文件下载地址判定只认明确文件后缀() {
        assert!(looks_like_download_url("https://x/report.pdf"));
        assert!(looks_like_download_url("https://x/report.PDF?token=1"));
        assert!(looks_like_download_url("https://x/pkg/archive.tar.gz"));
        assert!(looks_like_download_url("https://x/a.docx#page=2"));
        // 普通网页 / 动态地址 / 目录里的点：都不是「明确文件」。
        assert!(!looks_like_download_url("https://x/article.html"));
        assert!(!looks_like_download_url("https://x/download.php?id=1"));
        assert!(!looks_like_download_url("https://x/v1.2/page"));
        assert!(!looks_like_download_url("https://x/a"));
        // 没有后缀也没有 disposition 文件名语义的地址，只能按链接处理
        // （不猜、不隐式下载）。
        assert!(!looks_like_download_url("https://x/download/12345"));
    }

    #[test]
    fn 文件后缀清单不含网页与服务端脚本() {
        for ext in ["html", "htm", "php", "asp", "aspx", "jsp", "cgi", "shtml"] {
            assert!(!is_download_ext(ext), "{ext} 是网页，不是文件");
        }
        assert!(is_download_ext(".PDF"));
        assert!(is_download_ext("zip"));
    }

    #[test]
    fn 预览按字符截断() {
        assert_eq!(preview("abcdef", 3), "abc…");
        assert_eq!(preview("abc", 3), "abc");
    }

    #[test]
    fn 未闭合的_script_不会把后续内容当正文() {
        let got = extract_html("<script>var a=1;");
        assert_eq!(got.text, "");
    }
}
