//! 仅采用当前用户的静态 HTTP 代理；不执行 PAC，也不读取环境变量。
//! 系统配置是代理端点的唯一来源，解析失败时保持直连，且不记录配置或目标 URL。

use reqwest::Url;

pub(super) fn for_url(url: &Url) -> Option<Url> {
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};

        let settings = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
            .ok()?;
        if settings.get_value::<u32, _>("ProxyEnable").ok()? != 1 {
            return None;
        }
        if !optional_string(&settings, "AutoConfigURL")?.is_empty() {
            return None;
        }
        // 静态代理明确启用时可作为自动检测的手动回退；这里不执行 WPAD。
        let server = settings.get_value::<String, _>("ProxyServer").ok()?;
        let bypass = optional_string(&settings, "ProxyOverride")?;
        select_proxy(url, &server, &bypass)
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        None
    }
}

#[cfg(windows)]
fn optional_string(settings: &winreg::RegKey, name: &str) -> Option<String> {
    match settings.get_value(name) {
        Ok(value) => Some(value),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(String::new()),
        Err(_) => None,
    }
}

#[cfg(any(windows, test))]
fn select_proxy(url: &Url, server: &str, bypass: &str) -> Option<Url> {
    if !matches!(url.scheme(), "http" | "https") || bypassed(url, bypass)? {
        return None;
    }
    let server = server.trim();
    let endpoint = if server.contains('=') {
        let mut selected = None;
        for entry in server.split(';').filter(|entry| !entry.trim().is_empty()) {
            let (protocol, endpoint) = entry.split_once('=')?;
            if protocol.trim().eq_ignore_ascii_case(url.scheme()) {
                if selected.is_some() {
                    return None;
                }
                selected = Some(endpoint.trim());
            }
        }
        selected?
    } else {
        server
    };
    if endpoint.is_empty()
        || endpoint.chars().any(char::is_whitespace)
        || endpoint.contains(['@', '\\', ';', '='])
    {
        return None;
    }
    let proxy = if endpoint.contains("://") {
        Url::parse(endpoint).ok()?
    } else {
        Url::parse(&format!("http://{endpoint}")).ok()?
    };
    if proxy.scheme() != "http"
        || proxy.host_str().is_none()
        || !proxy.username().is_empty()
        || proxy.password().is_some()
        || proxy.path() != "/"
        || proxy.query().is_some()
        || proxy.fragment().is_some()
        || proxy.port_or_known_default()? == 0
    {
        return None;
    }
    Some(proxy)
}

/// 不支持的 bypass 语法也返回 None，避免误把应绕过的请求交给代理。
#[cfg(any(windows, test))]
fn bypassed(url: &Url, bypass: &str) -> Option<bool> {
    let host = url.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    let mut matched = false;
    for pattern in bypass.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        if pattern.eq_ignore_ascii_case("<local>") {
            matched |= !host.contains('.')
                && host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_err();
            continue;
        }
        let (scheme_matches, pattern) = match pattern.split_once("://") {
            Some((scheme, pattern))
                if matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https") =>
            {
                (scheme.eq_ignore_ascii_case(url.scheme()), pattern)
            }
            Some(_) => return None,
            None => (true, pattern),
        };
        let (name, port) = if pattern.starts_with('[') {
            let end = pattern.find(']')?;
            let suffix = &pattern[end + 1..];
            (
                &pattern[..=end],
                if suffix.is_empty() {
                    None
                } else {
                    Some(suffix.strip_prefix(':')?)
                },
            )
        } else {
            match pattern.rsplit_once(':') {
                Some((name, port)) => (name, Some(port)),
                None => (pattern, None),
            }
        };
        let port_matches = match port {
            Some(port) => {
                let port = port.parse::<u16>().ok()?;
                if port == 0 {
                    return None;
                }
                url.port_or_known_default() == Some(port)
            }
            None => true,
        };
        if name.is_empty()
            || (!name.starts_with('[')
                && !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-.*?".contains(&b)))
        {
            return None;
        }
        let name = if name.starts_with('[') {
            let ip = name[1..name.len() - 1].parse::<std::net::Ipv6Addr>().ok()?;
            format!("[{ip}]")
        } else {
            name.trim_end_matches('.').to_ascii_lowercase()
        };
        matched |= scheme_matches && port_matches && wildcard_matches(&host, &name);
    }
    Some(matched)
}

#[cfg(any(windows, test))]
fn wildcard_matches(value: &str, pattern: &str) -> bool {
    let (value, pattern) = (value.as_bytes(), pattern.as_bytes());
    let (mut i, mut j, mut star, mut retry) = (0, 0, None, 0);
    while i < value.len() {
        if j < pattern.len() && (pattern[j] == b'?' || pattern[j] == value[i]) {
            i += 1;
            j += 1;
        } else if j < pattern.len() && pattern[j] == b'*' {
            star = Some(j);
            j += 1;
            retry = i;
        } else if let Some(index) = star {
            retry += 1;
            i = retry;
            j = index + 1;
        } else {
            return false;
        }
    }
    while j < pattern.len() && pattern[j] == b'*' {
        j += 1;
    }
    j == pattern.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn static_proxy_uses_http_transport_for_both_target_schemes() {
        for scheme in ["http", "https"] {
            let proxy = select_proxy(
                &target(&format!("{scheme}://example.test")),
                "127.0.0.1:8080",
                "",
            )
            .unwrap();
            assert_eq!(proxy.as_str(), "http://127.0.0.1:8080/");
        }
    }

    #[test]
    fn protocol_rules_select_only_the_requested_scheme() {
        let rules = "http=proxy.test:8080; HTTPS=secure-proxy.test:8081; socks=localhost:1080";
        assert_eq!(
            select_proxy(&target("https://example.test"), rules, "")
                .unwrap()
                .port(),
            Some(8081)
        );
        assert!(
            select_proxy(&target("https://example.test"), "http=proxy.test:8080", "").is_none()
        );
        assert!(select_proxy(
            &target("https://example.test"),
            "https=a.test;https=b.test",
            ""
        )
        .is_none());
    }

    #[test]
    fn unsupported_proxy_values_fall_back_to_direct() {
        for endpoint in [
            "",
            "socks5://proxy.test:1080",
            "https://proxy.test:8080",
            "user:secret@proxy.test:8080",
            "proxy.test/path",
            "proxy.test?query",
            "proxy.test#fragment",
            "proxy.test:0",
            "proxy.test:8080;other.test:8080",
            "proxy.test\\path",
        ] {
            assert!(select_proxy(&target("https://example.test"), endpoint, "").is_none());
        }
        assert!(select_proxy(&target("ftp://example.test"), "proxy.test:8080", "").is_none());
    }

    #[test]
    fn bypass_matches_exact_hosts_wildcards_and_local_names() {
        let rules = "EXACT.TEST;*.example.test;api?.service.test;<local>";
        for host in [
            "exact.test",
            "cdn.example.test",
            "api1.service.test",
            "intranet",
        ] {
            assert_eq!(
                bypassed(&target(&format!("https://{host}")), rules),
                Some(true)
            );
        }
        for host in [
            "notexact.test",
            "example.test",
            "exact.test.attacker.test",
            "api12.service.test",
            "127.0.0.1",
            "[::1]",
        ] {
            assert_eq!(
                bypassed(&target(&format!("https://{host}")), rules),
                Some(false)
            );
        }
    }

    #[test]
    fn bypass_honors_protocol_and_port_and_handles_ipv6() {
        let rules = "https://example.test:443;[::1]:8080";
        assert_eq!(bypassed(&target("https://example.test"), rules), Some(true));
        assert_eq!(bypassed(&target("http://example.test"), rules), Some(false));
        assert_eq!(
            bypassed(&target("https://example.test:444"), rules),
            Some(false)
        );
        assert_eq!(bypassed(&target("http://[::1]:8080"), rules), Some(true));
        assert_eq!(
            bypassed(&target("http://[::1]:8080"), "[0:0:0:0:0:0:0:1]:8080"),
            Some(true)
        );
    }

    #[test]
    fn unsupported_bypass_rules_do_not_enable_proxying() {
        for bypass in [
            "10.0.0.0/8",
            "<-loopback>",
            "example.test:invalid",
            "https://example.test/path",
        ] {
            assert!(
                select_proxy(&target("https://example.test"), "proxy.test:8080", bypass).is_none()
            );
        }
        assert!(select_proxy(&target("https://example.test"), "proxy.test:8080", "*").is_none());
    }
}
