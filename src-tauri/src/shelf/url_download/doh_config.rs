//! 只读取 Windows 当前 DNS 与机器登记 DoH 模板的交集，不内置解析商或执行外部命令。
//! 返回的 HTTPS endpoint 必须由调用方钉扎到 `server:443`，并保留模板主机的 TLS 校验。

use std::net::IpAddr;

use reqwest::Url;

pub(super) struct Resolver {
    pub(super) template: Url,
    pub(super) server: IpAddr,
}

pub(super) fn resolver_for(host: &str) -> Option<Resolver> {
    #[cfg(windows)]
    {
        windows::resolver_for(host)
    }
    #[cfg(not(windows))]
    {
        let _ = host;
        None
    }
}

#[cfg(any(windows, test))]
fn dns_name(raw: &str) -> Option<&str> {
    let host = raw.strip_suffix('.').unwrap_or(raw);
    if host.len() > 253 || !host.contains('.') || host.parse::<IpAddr>().is_ok() {
        return None;
    }
    for label in host.split('.') {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return None;
        }
    }
    let lower = host.to_ascii_lowercase();
    if [
        "localhost",
        "local",
        "invalid",
        "test",
        "example",
        "home.arpa",
        "internal",
        "onion",
    ]
    .iter()
    .any(|suffix| lower == *suffix || lower.ends_with(&format!(".{suffix}")))
        || host.rsplit('.').next()?.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    Some(host)
}

/// 只接受无参数 endpoint 或 RFC 8484 的单个 `{?dns}` 变量；调用方自行添加查询。
#[cfg(any(windows, test))]
fn template_for(raw: &str, server: IpAddr) -> Option<Url> {
    if !public_unicast(server)
        || raw.len() > 2048
        || raw
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
        || raw.contains('\\')
    {
        return None;
    }
    let endpoint = raw.strip_suffix("{?dns}").unwrap_or(raw);
    if endpoint.contains(['{', '}']) || !endpoint.starts_with("https://") {
        return None;
    }
    let url = Url::parse(endpoint).ok()?;
    if url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || endpoint.split('/').nth(2)?.contains(['@', '%'])
    {
        return None;
    }
    let host = url.host_str()?.trim_matches(['[', ']']);
    match host.parse::<IpAddr>() {
        Ok(ip) if ip == server => {}
        Ok(_) => return None,
        Err(_) => {
            dns_name(host)?;
        }
    }
    Some(url)
}

pub(super) fn public_unicast(ip: IpAddr) -> bool {
    if !super::is_public_ip(ip) {
        return false;
    }
    match ip {
        IpAddr::V4(ip) => !ip.octets().starts_with(&[192, 88, 99]),
        IpAddr::V6(ip) => {
            let s = ip.segments();
            s[0] & 0xe000 == 0x2000
                && !(s[0] == 0x2001 && s[1] < 0x0200)
                && s[0] != 0x2002
                && !(s[0] == 0x3fff && s[1] & 0xf000 == 0)
        }
    }
}

#[cfg(any(windows, test))]
fn hosts_contains(content: &str, host: &str) -> bool {
    content.lines().any(|line| {
        line.split('#')
            .next()
            .unwrap_or("")
            .split_ascii_whitespace()
            .skip(1)
            .any(|alias| alias.trim_end_matches('.').eq_ignore_ascii_case(host))
    })
}

#[cfg(windows)]
mod windows {
    use std::io::{ErrorKind, Read};
    use std::mem::size_of;
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    use std::path::PathBuf;

    use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST,
        GAA_FLAG_SKIP_MULTICAST, GAA_FLAG_SKIP_UNICAST, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::{
        AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6, SOCKET_ADDRESS,
    };
    use windows_sys::Win32::System::SystemInformation::GetWindowsDirectoryW;
    use winreg::{
        enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY},
        RegKey,
    };

    use super::{dns_name, hosts_contains, template_for, Resolver};

    const PARAMETERS: &str = r"SYSTEM\CurrentControlSet\Services\Dnscache\Parameters";
    const POLICY: &str = r"SOFTWARE\Policies\Microsoft\Windows NT\DNSClient";

    pub(super) fn resolver_for(host: &str) -> Option<Resolver> {
        let host = dns_name(host)?;
        let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
        if !policy_allows(&machine)? || hosts_override(&machine, host)? {
            return None;
        }
        let known = key(&machine, &format!(r"{PARAMETERS}\DohWellKnownServers"))??;
        for server in active_servers()? {
            // 地址来自原生网卡枚举；注册表只按规范化 IP 精确取项，不枚举/猜测供应商。
            let Some(settings) = key(&known, &server.to_string())? else {
                continue;
            };
            let template: String = settings.get_value("Template").ok()?;
            if let Some(template) = template_for(&template, server) {
                return Some(Resolver { template, server });
            }
        }
        None
    }

    fn key(root: &RegKey, path: &str) -> Option<Option<RegKey>> {
        match root.open_subkey_with_flags(path, KEY_READ | KEY_WOW64_64KEY) {
            Ok(key) => Some(Some(key)),
            Err(error) if error.kind() == ErrorKind::NotFound => Some(None),
            Err(_) => None,
        }
    }

    fn dword(key: &RegKey, name: &str) -> Option<Option<u32>> {
        match key.get_value(name) {
            Ok(value) => Some(Some(value)),
            Err(error) if error.kind() == ErrorKind::NotFound => Some(None),
            Err(_) => None,
        }
    }

    fn policy_allows(machine: &RegKey) -> Option<bool> {
        for path in [POLICY, PARAMETERS] {
            let Some(settings) = key(machine, path)? else {
                continue;
            };
            if !matches!(dword(&settings, "DoHPolicy")?, None | Some(2 | 3))
                || !matches!(dword(&settings, "DohPolicySetting")?, None | Some(0))
                || !matches!(dword(&settings, "EnableAutoDoh")?, None | Some(1 | 2))
            {
                return Some(false);
            }
            if let Some(nrpt) = key(&settings, "DnsPolicyConfig")? {
                // 不自行重实现企业分域策略；有任意规则或枚举错误均不走备用解析。
                if nrpt.enum_keys().next().is_some() {
                    return Some(false);
                }
            }
        }
        if let Some(settings) = key(machine, r"SOFTWARE\Policies\Microsoft\Windows\Networking")? {
            if !matches!(dword(&settings, "DisableDoH")?, None | Some(0)) {
                return Some(false);
            }
        }
        Some(true)
    }

    fn hosts_override(machine: &RegKey, host: &str) -> Option<bool> {
        let mut directory = [0u16; 32768];
        let len = unsafe { GetWindowsDirectoryW(directory.as_mut_ptr(), directory.len() as u32) };
        if len == 0 || len as usize >= directory.len() {
            return None;
        }
        let root = PathBuf::from(String::from_utf16(&directory[..len as usize]).ok()?);
        let expected = root.join(r"System32\drivers\etc");
        let tcpip = key(
            machine,
            r"SYSTEM\CurrentControlSet\Services\Tcpip\Parameters",
        )??;
        match tcpip.get_value::<String, _>("DataBasePath") {
            Ok(path)
                if path.eq_ignore_ascii_case(r"%SystemRoot%\System32\drivers\etc")
                    || path.eq_ignore_ascii_case(&expected.to_string_lossy()) => {}
            Ok(_) => return None, // 非默认 hosts 位置不猜测展开规则，也不读取网络路径。
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => return None,
        }
        let file = match std::fs::File::open(expected.join("hosts")) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Some(false),
            Err(_) => return None,
        };
        let mut bytes = Vec::new();
        file.take(1024 * 1024 + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() > 1024 * 1024 {
            return None;
        }
        let content = std::str::from_utf8(&bytes).ok()?;
        Some(hosts_contains(content, host))
    }

    fn active_servers() -> Option<Vec<IpAddr>> {
        let flags = GAA_FLAG_INCLUDE_GATEWAYS
            | GAA_FLAG_SKIP_ANYCAST
            | GAA_FLAG_SKIP_MULTICAST
            | GAA_FLAG_SKIP_UNICAST;
        let mut size = 0;
        let status = unsafe {
            GetAdaptersAddresses(
                AF_UNSPEC as u32,
                flags,
                std::ptr::null(),
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if status != ERROR_BUFFER_OVERFLOW || size == 0 || size > 1024 * 1024 {
            return None;
        }
        // API 结果含指针字段，用 u64 缓冲区保证对齐；网卡变化导致变大时本次跳过。
        let mut buffer = vec![0u64; (size as usize).div_ceil(size_of::<u64>())];
        let status = unsafe {
            GetAdaptersAddresses(
                AF_UNSPEC as u32,
                flags,
                std::ptr::null(),
                buffer.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if status != NO_ERROR {
            return None;
        }
        let mut servers = Vec::new();
        let mut adapter = buffer.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        while !adapter.is_null() {
            let entry = unsafe { &*adapter };
            if entry.OperStatus == IfOperStatusUp && has_gateway(entry) {
                let mut dns = entry.FirstDnsServerAddress;
                while !dns.is_null() {
                    let record = unsafe { &*dns };
                    let (ip, scope) = socket_ip(&record.Address)?;
                    if scope == 0 && super::public_unicast(ip) && !servers.contains(&ip) {
                        servers.push(ip);
                    }
                    dns = record.Next;
                }
            }
            adapter = entry.Next;
        }
        Some(servers)
    }

    fn has_gateway(adapter: &IP_ADAPTER_ADDRESSES_LH) -> bool {
        let mut gateway = adapter.FirstGatewayAddress;
        while !gateway.is_null() {
            let entry = unsafe { &*gateway };
            if socket_ip(&entry.Address).is_some_and(|(ip, _)| !ip.is_unspecified()) {
                return true;
            }
            gateway = entry.Next;
        }
        false
    }

    fn socket_ip(address: &SOCKET_ADDRESS) -> Option<(IpAddr, u32)> {
        if address.lpSockaddr.is_null() || address.iSockaddrLength < 2 {
            return None;
        }
        let family = unsafe { (*address.lpSockaddr).sa_family };
        if family == AF_INET && address.iSockaddrLength as usize >= size_of::<SOCKADDR_IN>() {
            let value =
                unsafe { std::ptr::read_unaligned(address.lpSockaddr.cast::<SOCKADDR_IN>()) };
            return Some((
                Ipv4Addr::from(unsafe { value.sin_addr.S_un.S_addr }.to_ne_bytes()).into(),
                0,
            ));
        }
        if family == AF_INET6 && address.iSockaddrLength as usize >= size_of::<SOCKADDR_IN6>() {
            let value =
                unsafe { std::ptr::read_unaligned(address.lpSockaddr.cast::<SOCKADDR_IN6>()) };
            return Some((
                Ipv6Addr::from(unsafe { value.sin6_addr.u.Byte }).into(),
                unsafe { value.Anonymous.sin6_scope_id },
            ));
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registered_templates_require_https_and_an_exact_ip_binding() {
        let server = "8.8.8.8".parse().unwrap();
        for raw in [
            "https://dns.google/dns-query",
            "https://dns.google/dns-query{?dns}",
            "https://8.8.8.8/dns-query",
            "https://dns.google:443/dns-query",
        ] {
            assert!(template_for(raw, server).is_some());
        }
        for raw in [
            "http://dns.google/dns-query",
            "https://8.8.4.4/dns-query",
            "https://127.0.0.1/dns-query",
            "https://dns.google:444/dns-query",
            "https://user:secret@dns.google/dns-query",
            "https://@dns.google/dns-query",
            "https://dns.google/dns-query#fragment",
            "https://dns.google/dns-query?dns=value",
            "https://dns.google/dns-query{?dns,extra}",
            "https://dns.google/dns-query{dns}",
            "https://dns.google\\@evil.test/dns-query",
            " https://dns.google/dns-query",
        ] {
            assert!(template_for(raw, server).is_none(), "{raw}");
        }
        for server in [
            "10.0.0.1",
            "192.88.99.1",
            "::",
            "::1",
            "fe80::1",
            "fec0::1",
            "fc00::1",
            "2001:10::1",
            "2001:db8::1",
            "2002:808:808::1",
            "3fff::1",
        ] {
            assert!(
                template_for("https://dns.google/dns-query", server.parse().unwrap()).is_none()
            );
        }
    }

    #[test]
    fn local_names_and_forged_hosts_are_not_sent_to_a_public_resolver() {
        for host in [
            "localhost",
            "intranet",
            "host.local",
            "host.home.arpa",
            "host.internal",
            "host.test",
            "host.onion",
            "8.8.8.8",
            "127.1",
            "a..com",
            "user@domain.com",
            "-a.com",
            "a.com..",
        ] {
            assert!(dns_name(host).is_none(), "{host}");
        }
        assert_eq!(dns_name("WWW.Example.COM."), Some("WWW.Example.COM"));
        let hosts = "# 127.0.0.1 ignored.com\n0.0.0.0 first.com WWW.Example.COM. # aliases\n";
        assert!(hosts_contains(hosts, "www.example.com"));
        assert!(!hosts_contains(hosts, "example.com"));
        assert!(!hosts_contains(hosts, "ignored.com"));
    }
}
