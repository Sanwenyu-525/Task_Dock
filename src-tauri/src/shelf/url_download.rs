//! 网页内容下载的公共底座：图片（`url_image`）与普通文件（`url_file`）共用。
//!
//! 这里只负责「安全地把一个 http/https 地址取回内存」与「把字节提交进目标目录」，
//! 具体格式判定（图片魔数 / 文件后缀）留给调用方——两者的失败语义不同，
//! 混在一起会让错误文案变成「不是图片也不是文件」这种无用信息。
//!
//! 边界（fail closed）：
//! - 只接受 http/https 绝对 URL，且不允许 URL 内嵌账号密码；
//! - **SSRF 防护**：请求前解析主机并校验所有地址，loopback / 私有 / link-local /
//!   CGNAT / 保留段一律拒绝；解析结果同时用于**地址钉扎**（`resolve_to_addrs`），
//!   避免「校验时是公网、连接时被 DNS rebinding 改成内网」；
//! - **逐跳重定向**：不交给 reqwest 自动跟随，每一跳都重新走 URL 校验 + 地址校验，
//!   并拒绝 https → http 明文降级；最多 5 跳；
//! - 20s 总超时（所有跳共享一个截止时间）/ 6s 连接超时，失败不写半截文件；
//! - 单次下载有字节上限（调用方给），超限直接失败；
//! - 字节先落系统临时目录，再复用 `fsops::drop_paths`（同名自动重命名、
//!   路径占用校验与投递日志都沿用既有实现），无论成败都删除临时目录；
//! - 错误文案不拼接 URL：CDN 的签名参数不能进 Toast 或日志。

use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::shelf::drop_targets;
use crate::shelf::fsops::{self, DropReport};

pub const TIMEOUT: Duration = Duration::from_secs(20);
/// 连接阶段单独限时：代理/网络不通时尽快失败，不让用户等满总超时。
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
pub const MAX_REDIRECTS: usize = 5;
/// 文件名主干长度上限（字符数），给「同名 (1)」和扩展名留出余量。
pub const NAME_MAX_CHARS: usize = 80;

const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
     (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";

/// 一次下载的结果：字节 + 决定文件名所需的响应头 + 重定向后的最终地址。
#[derive(Debug)]
pub struct Fetched {
    pub bytes: Vec<u8>,
    pub content_type: Option<String>,
    pub content_disposition: Option<String>,
    pub final_url: reqwest::Url,
}

/// 只允许 http/https 的绝对 URL；凭证不允许出现在 URL 里。
///
/// `what` 只用于错误文案（「图片」/「文件」），不参与校验。
pub fn validate_http_url(raw: &str, what: &str) -> AppResult<reqwest::Url> {
    let url = reqwest::Url::parse(raw.trim())
        .map_err(|_| AppError::Validation(format!("{what}地址不是合法的 URL")))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AppError::Validation(format!(
            "只能保存 http/https {what}地址"
        )));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::Validation(format!("{what}地址不能包含账号密码")));
    }
    if url.host_str().is_none() {
        return Err(AppError::Validation(format!("{what}地址缺少主机名")));
    }
    Ok(url)
}

/// IP 是否属于「公网可路由」。
///
/// 拒绝清单覆盖 SSRF 常用绕过面：本机、内网、链路本地、CGNAT、基准测试段、
/// 保留段、组播与未指定地址；IPv4-mapped IPv6 按内嵌 IPv4 再判一次。
pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => is_public_v6(v6),
    }
}

/// IPv6 里可能内嵌 IPv4 的转换地址：只要内嵌的 IPv4 是本机/内网/保留段，
/// 就必须拒绝，否则 `64:ff9b::7f00:1`、`2002:7f00:1::` 这类地址会绕过
/// 只检查 `Ipv6Addr` 文本的 SSRF 防护。
fn is_public_v6(v6: std::net::Ipv6Addr) -> bool {
    if v6.is_loopback()
        || v6.is_unspecified()
        || v6.is_multicast()
        || v6.is_unique_local()
        || v6.is_unicast_link_local()
    {
        return false;
    }
    let segs = v6.segments();
    // 2001:db8::/32 文档段；2001:2::/48 基准测试段；100::/64 丢弃前缀。
    if (segs[0] == 0x2001 && segs[1] == 0x0db8)
        || (segs[0] == 0x2001 && segs[1] == 0x0002)
        || (segs[0] == 0x0100 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0)
    {
        return false;
    }
    // IPv4-mapped（::ffff:a.b.c.d）与已废弃的 IPv4-compatible（::a.b.c.d）。
    if let Some(v4) = v6.to_ipv4_mapped() {
        return is_public_v4(v4);
    }
    let o = v6.octets();
    if o[..12].iter().all(|b| *b == 0) {
        // ::/96：最后 32 位就是 IPv4；只允许公网值，私网一律拒绝。
        let embedded = Ipv4Addr::new(o[12], o[13], o[14], o[15]);
        return is_public_v4(embedded);
    }
    // NAT64 64:ff9b::/96（最后 32 位是 IPv4）。
    if segs[0] == 0x0064
        && segs[1] == 0xff9b
        && segs[2..6].iter().all(|s| *s == 0)
    {
        let embedded = Ipv4Addr::new(o[12], o[13], o[14], o[15]);
        return is_public_v4(embedded);
    }
    // RFC 8215 本地 NAT64 64:ff9b:1::/48 不做公网判定。
    if segs[0] == 0x0064 && segs[1] == 0xff9b && segs[2] == 0x0001 {
        return false;
    }
    // 6to4 2002:V4ADDR::/16：第 3–6 字节是 IPv4。
    if segs[0] == 0x2002 {
        let embedded = Ipv4Addr::new(o[2], o[3], o[4], o[5]);
        return is_public_v4(embedded);
    }
    // Teredo 2001:0000::/32：服务器 IPv4 在 4..8，客户端 IPv4 在最后 4 字节
    // （规范里以按位取反形式编码，两种解释都检查，避免漏掉私网）。
    if segs[0] == 0x2001 && segs[1] == 0 {
        let server = Ipv4Addr::new(o[4], o[5], o[6], o[7]);
        let client = Ipv4Addr::new(o[12], o[13], o[14], o[15]);
        let client_inverted = Ipv4Addr::new(!o[12], !o[13], !o[14], !o[15]);
        return is_public_v4(server)
            && is_public_v4(client)
            && is_public_v4(client_inverted);
    }
    true
}

fn is_public_v4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    if v4.is_loopback()
        || v4.is_private()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_multicast()
        || v4.is_documentation()
        || v4.is_unspecified()
    {
        return false;
    }
    // 0.0.0.0/8、100.64.0.0/10（CGNAT）、192.0.0.0/24（IETF 保留）、
    // 198.18.0.0/15（基准测试）、240.0.0.0/4（保留）+ 255.255.255.255。
    if o[0] == 0 || (o[0] == 100 && (64..=127).contains(&o[1])) {
        return false;
    }
    if o[0] == 192 && o[1] == 0 && o[2] == 0 {
        return false;
    }
    if o[0] == 198 && (18..=19).contains(&o[1]) {
        return false;
    }
    !(o[0] >= 240)
}

/// 测试进程内允许回环地址：单元测试用本机 HTTP 服务验证真实请求链路，
/// 生产构建里回环同样被拒绝（SSRF 防护不受影响）。
fn allowed_ip(ip: IpAddr) -> bool {
    #[cfg(test)]
    if ip == IpAddr::V4(Ipv4Addr::LOCALHOST) {
        return true;
    }
    is_public_ip(ip)
}

/// 一次请求目标：主机名 + 已校验的地址列表（用于钉扎）。
struct Target {
    host: String,
    addrs: Vec<SocketAddr>,
}

/// 解析并校验目标地址；任何非公网地址都直接拒绝（不发请求）。
fn resolve_target(url: &reqwest::Url, what: &str) -> AppResult<Target> {
    let host = url
        .host_str()
        .ok_or_else(|| AppError::Validation(format!("{what}地址缺少主机名")))?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| AppError::Validation(format!("{what}地址缺少端口")))?;
    // IPv6 字面量在 `host_str()` 里带方括号。
    let literal = host.trim_matches(['[', ']']);
    if let Ok(ip) = literal.parse::<IpAddr>() {
        if !allowed_ip(ip) {
            return Err(blocked_target(what));
        }
        return Ok(Target {
            host: host.to_string(),
            addrs: vec![SocketAddr::new(ip, port)],
        });
    }
    let addrs: Vec<SocketAddr> = (literal, port)
        .to_socket_addrs()
        .map_err(|_| AppError::Unavailable(format!("{what}下载失败：无法解析主机名")))?
        .collect();
    if addrs.is_empty() {
        return Err(AppError::Unavailable(format!(
            "{what}下载失败：主机名没有可用地址"
        )));
    }
    if addrs.iter().any(|a| !allowed_ip(a.ip())) {
        return Err(blocked_target(what));
    }
    Ok(Target {
        host: literal.to_string(),
        addrs,
    })
}

fn blocked_target(what: &str) -> AppError {
    AppError::Validation(format!(
        "{what}地址指向本机或内网，出于安全考虑已拒绝下载"
    ))
}

/// 构造本次请求的客户端：禁用自动重定向（由调用方逐跳校验），
/// 并把 DNS 结果钉扎到已校验的地址上。
fn build_client(target: &Target, timeout: Duration, what: &str) -> AppResult<reqwest::blocking::Client> {
    let mut builder = reqwest::blocking::Client::builder()
        .timeout(timeout)
        .connect_timeout(CONNECT_TIMEOUT.min(timeout))
        .redirect(reqwest::redirect::Policy::none())
        // 显式禁用系统代理：reqwest 默认会读取 HTTP(S)_PROXY；一旦走代理，
        // `resolve_to_addrs` 的 DNS 钉扎只影响本机解析，真正连接目标由代理
        // 重新解析，SSRF 校验会被绕过。安全优先，代理环境也不放开直连钉扎。
        .no_proxy()
        .user_agent(USER_AGENT);
    // 域名才需要覆盖解析；IP 字面量本身已是钉扎目标。
    if target.host.trim_matches(['[', ']']).parse::<IpAddr>().is_err() {
        builder = builder.resolve_to_addrs(&target.host, &target.addrs);
    }
    builder
        .build()
        .map_err(|_| AppError::Unavailable(format!("无法初始化{what}下载客户端")))
}

fn next_redirect(
    current: &reqwest::Url,
    location: &str,
    redirects: usize,
    what: &str,
) -> AppResult<reqwest::Url> {
    if redirects >= MAX_REDIRECTS {
        return Err(AppError::Unavailable(format!(
            "{what}下载失败：重定向次数超过上限"
        )));
    }
    let next = current
        .join(location)
        .map_err(|_| AppError::Unavailable(format!("{what}下载失败：重定向目标不是合法地址")))?;
    let next_url = validate_http_url(next.as_str(), what)?;
    if current.scheme() == "https" && next_url.scheme() != "https" {
        return Err(AppError::Unavailable(format!(
            "{what}下载失败：不允许从 https 降级到明文连接"
        )));
    }
    Ok(next_url)
}

/// 下载字节（大小/时间/重定向上限）。错误文案不包含 URL。
///
/// 重定向由本函数逐跳处理：每一跳都重新校验 URL 与解析地址，
/// 因此「用一次 302 跳到 127.0.0.1」不会绕过初始校验。
pub fn get(url: &reqwest::Url, accept: &str, max_bytes: u64, what: &str) -> AppResult<Fetched> {
    let deadline = Instant::now() + TIMEOUT;
    let mut current = url.clone();
    let mut redirects = 0usize;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(AppError::Unavailable(format!("{what}下载超时，未保存")));
        }
        let target = resolve_target(&current, what)?;
        let client = build_client(&target, remaining, what)?;
        let mut response = client
            .get(current.clone())
            .header(reqwest::header::ACCEPT, accept)
            .header(reqwest::header::ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
            .send()
            .map_err(|_| AppError::Unavailable(format!("{what}下载失败：网络请求未完成")))?;

        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| {
                    AppError::Unavailable(format!("{what}下载失败：重定向缺少目标地址"))
                })?;
            current = next_redirect(&current, location, redirects, what)?;
            redirects += 1;
            continue;
        }

        if !response.status().is_success() {
            return Err(AppError::Unavailable(format!(
                "{what}下载失败：源站返回 HTTP {}",
                response.status().as_u16()
            )));
        }
        let limit_label = format!("{} MB", max_bytes / (1024 * 1024));
        if let Some(len) = response.content_length() {
            if len > max_bytes {
                return Err(AppError::Validation(format!(
                    "{what}超过 {limit_label} 上限，未保存"
                )));
            }
        }
        let content_type = header_string(&response, reqwest::header::CONTENT_TYPE);
        let content_disposition = header_string(&response, reqwest::header::CONTENT_DISPOSITION);
        let final_url = response.url().clone();
        let mut bytes = Vec::new();
        let read = response
            .by_ref()
            .take(max_bytes + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| AppError::Unavailable(format!("{what}下载中断，未保存")))?;
        if read as u64 > max_bytes {
            return Err(AppError::Validation(format!(
                "{what}超过 {limit_label} 上限，未保存"
            )));
        }
        if bytes.is_empty() {
            return Err(AppError::Validation(format!(
                "{what}下载失败：源站返回了空内容"
            )));
        }
        return Ok(Fetched {
            bytes,
            content_type,
            content_disposition,
            final_url,
        });
    }
}


fn header_string(response: &reqwest::blocking::Response, name: reqwest::header::HeaderName) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
}

/// 取文件名最后一段（`/` 与 `\` 都算分隔符），并去掉查询串/片段。
pub fn basename(raw: &str) -> &str {
    let cut = raw.split(['?', '#']).next().unwrap_or("");
    cut.rsplit(['/', '\\']).next().unwrap_or("").trim()
}

/// 把任意文本变成 Windows 合法文件名主干：非法字符替换为 `_`，超长截断，
/// 去掉首尾空白与结尾的点。
///
/// 只保留「主干」语义：调用方自行拼接扩展名，避免大小写/多点扩展名混淆。
pub fn sanitize_component(raw: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if out.chars().count() >= max_chars {
            break;
        }
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    out.trim().trim_end_matches(['.', ' ']).to_string()
}

/// 临时目录守卫：任何返回路径（含提前报错）都会清理下载的半成品。
struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// 把已下载的字节提交进 `dir`，返回投递报告（复制语义 + 同名自动重命名）。
///
/// `kind` 只用于临时目录前缀与投递日志的动作名，必须是短 ASCII。
pub fn commit_bytes(
    db: &Db,
    root: &Path,
    dir: &Path,
    name: &str,
    bytes: &[u8],
    kind: &str,
) -> AppResult<DropReport> {
    let temp = TempDir(std::env::temp_dir().join(format!(
        "taskdock-{kind}-{}",
        Uuid::new_v4()
    )));
    std::fs::create_dir_all(&temp.0)?;
    let file = temp.0.join(name);
    std::fs::write(&file, bytes)?;

    let target = drop_targets::adhoc_folder_target(&dir.to_string_lossy());
    fsops::drop_paths(
        db,
        root,
        &target,
        &[file.to_string_lossy().into_owned()],
        &format!("{kind}-{}", Uuid::new_v4()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn 只允许_http_https_绝对地址() {
        assert!(validate_http_url("https://x/a.pdf", "文件").is_ok());
        assert!(validate_http_url("http://x/a", "文件").is_ok());
        for bad in [
            "file:///C:/a.pdf",
            "data:application/pdf;base64,AAA",
            "javascript:alert(1)",
            "not a url",
        ] {
            assert!(validate_http_url(bad, "文件").is_err(), "{bad}");
        }
        let err = validate_http_url("https://u:p@x/a", "文件").unwrap_err();
        assert!(err.to_string().contains("账号密码"), "{err}");
    }

    #[test]
    fn 文件名主干清洗不产生目录层级() {
        assert_eq!(sanitize_component("report.pdf", NAME_MAX_CHARS), "report.pdf");
        assert_eq!(
            sanitize_component(r"..\..\evil:name?", NAME_MAX_CHARS),
            ".._.._evil_name_"
        );
        assert_eq!(sanitize_component("  a  ", NAME_MAX_CHARS), "a");
        assert_eq!(sanitize_component("tail...", NAME_MAX_CHARS), "tail");
        assert_eq!(sanitize_component("", NAME_MAX_CHARS), "");
        let long = "x".repeat(200);
        assert_eq!(
            sanitize_component(&long, NAME_MAX_CHARS).chars().count(),
            NAME_MAX_CHARS
        );
    }

    #[test]
    fn 取最后一段并去掉查询串() {
        assert_eq!(basename("https://x/a/report.pdf?token=1"), "report.pdf");
        assert_eq!(basename(r"C:\Users\a\报告.pdf"), "报告.pdf");
        assert_eq!(basename("plain.zip"), "plain.zip");
        assert_eq!(basename("https://x/dir/"), "");
    }

    #[test]
    fn 内网与本机地址不属于公网() {
        for raw in [
            "127.0.0.1",
            "127.1.2.3",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.1.1",
            "100.64.0.1",
            "0.0.0.0",
            "192.0.0.10",
            "198.18.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
        ] {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_public_ip(ip), "{raw} 属本机/内网/保留段，必须拒绝");
        }
        for raw in [
            "::1",
            "::",
            "fe80::1",
            "fc00::1",
            "fd12:3456::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
        ] {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_public_ip(ip), "{raw} 属本机/内网/保留段，必须拒绝");
        }
        for raw in ["1.1.1.1", "93.184.216.34", "8.8.8.8", "2606:4700::1111"] {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(is_public_ip(ip), "{raw} 是公网地址");
        }
    }

    #[test]
    fn 内网目标在发请求前就被拒绝() {
        // 不用 127.0.0.1：测试进程为本地 HTTP 服务保留了回环例外。
        let url = validate_http_url("http://10.0.0.1/never.png", "图片").unwrap();
        let err = get(&url, "image/*", 1024, "图片").unwrap_err();
        assert!(err.to_string().contains("本机或内网"), "{err}");
    }

    #[test]
    fn 转换地址内嵌私网_ipv4_时同样拒绝() {
        for raw in [
            // NAT64
            "64:ff9b::7f00:1",
            "64:ff9b::a00:1",
            "64:ff9b::c0a8:101",
            // 6to4
            "2002:7f00:1::",
            "2002:a00:1::",
            "2002:c0a8:101::",
            // Teredo（服务器 / 客户端私网两种编码都覆盖）
            "2001:0:7f00:1::1",
            "2001:0:1:2:3:4:a00:1",
            "2001:0:4136:e378:8000:63bf:7f00:1",
            // IPv4-compatible
            "::7f00:1",
            "::a00:1",
            // 本地 NAT64 段整体拒绝
            "64:ff9b:1::1",
        ] {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(!is_public_ip(ip), "{raw} 内嵌私网 IPv4，必须拒绝");
        }
        for raw in [
            "64:ff9b::808:808",
            "2002:808:808::",
            "2606:4700::1111",
        ] {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(is_public_ip(ip), "{raw} 内嵌公网 IPv4，可以放行");
        }
    }

    #[test]
    fn https_重定向到_http_被拒绝() {
        let current = validate_http_url("https://example.com/a", "文件").unwrap();
        let err = next_redirect(&current, "http://example.com/a", 0, "文件").unwrap_err();
        assert!(err.to_string().contains("降级"), "{err}");
        let ok = next_redirect(&current, "https://cdn.example.com/a", 0, "文件").unwrap();
        assert_eq!(ok.scheme(), "https");
    }

    #[test]
    fn 超过五次重定向被拒绝() {
        let current = validate_http_url("https://example.com/a", "文件").unwrap();
        assert!(next_redirect(&current, "/b", 4, "文件").is_ok());
        let err = next_redirect(&current, "/b", MAX_REDIRECTS, "文件").unwrap_err();
        assert!(err.to_string().contains("重定向次数"), "{err}");
    }

    /// 一次性 302：只接受一次连接，`Location` 由调用方给定。
    fn serve_redirect(location: String) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let head = format!(
                    "HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.flush();
            }
        });
        format!("http://{addr}/start")
    }

    /// 一次性 200：返回固定正文。
    fn serve_body(body: &'static [u8]) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(body);
                let _ = stream.flush();
            }
        });
        format!("http://{addr}/final")
    }

    #[test]
    fn 公网目标重定向到私有地址时逐跳拒绝() {
        let start = serve_redirect("http://10.0.0.1/secret".into());
        let url = validate_http_url(&start, "图片").unwrap();
        let err = get(&url, "image/*", 1024, "图片").unwrap_err();
        assert!(err.to_string().contains("本机或内网"), "{err}");
    }

    #[test]
    fn 重定向到另一个回环地址被拒绝() {
        // 测试只放行 127.0.0.1；127.0.0.2 仍按回环拒绝，证明第二跳重新校验。
        let start = serve_redirect("http://127.0.0.2/secret".into());
        let url = validate_http_url(&start, "图片").unwrap();
        let err = get(&url, "image/*", 1024, "图片").unwrap_err();
        assert!(err.to_string().contains("本机或内网"), "{err}");
    }

    #[test]
    fn 正常_http_重定向跟随并返回最终正文() {
        let final_url = serve_body(b"ok");
        let start = serve_redirect(final_url);
        let url = validate_http_url(&start, "文件").unwrap();
        let fetched = get(&url, "*/*", 1024, "文件").expect("正常重定向应成功");
        assert_eq!(fetched.bytes, b"ok");
        assert!(fetched.final_url.as_str().contains("/final"));
    }

    #[test]
    fn 重定向循环超过上限后停止() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for _ in 0..=MAX_REDIRECTS {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let head = format!(
                    "HTTP/1.1 302 Found\r\nLocation: http://{addr}/loop\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.flush();
            }
        });
        let url = validate_http_url(&format!("http://{addr}/loop"), "文件").unwrap();
        let err = get(&url, "*/*", 1024, "文件").unwrap_err();
        assert!(err.to_string().contains("重定向次数"), "{err}");
    }
}
