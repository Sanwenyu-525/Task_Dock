//! url_download 的单元测试。
//!
//! 从 `url_download.rs` 拆出，保留 `use super::*` 访问父模块私有项；
//! 生产代码与测试分离，避免单文件随测试增长跨过规模阈值。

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
    assert_eq!(
        sanitize_component("report.pdf", NAME_MAX_CHARS),
        "report.pdf"
    );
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
    for raw in ["64:ff9b::808:808", "2002:808:808::", "2606:4700::1111"] {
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
