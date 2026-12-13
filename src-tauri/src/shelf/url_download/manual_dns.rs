//! 一次手动刷新专用。只有系统解析全为公网且原代理连接失败，才尝试系统已配置的加密解析器。
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::time::Instant;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use reqwest::Url;

use super::{doh_config, doh_wire, proxy_fetch, system_proxy, Hop, ReadMode, Target};

#[derive(Default)]
pub(super) struct ManualDns {
    // 只在本次刷新共享经校验的答复，不跨请求、代理或系统配置长期缓存。
    answers: HashMap<String, Vec<IpAddr>>,
}

impl ManualDns {
    /// 已用备用地址取得响应，此次刷新中由该页面声明的资源可沿用同一路径。
    pub(super) fn continued(
        &self,
        url: &Url,
        local: &Target,
        deadline: Instant,
    ) -> Option<(Target, Url)> {
        if self.answers.is_empty() {
            return None;
        }
        let proxy = system_proxy::for_url(url)?;
        Some((self.resolve(url, local, deadline, false)?, proxy))
    }

    pub(super) fn remember(&mut self, target: Target) {
        self.answers.insert(
            target.host,
            target.addrs.into_iter().map(|addr| addr.ip()).collect(),
        );
    }

    pub(super) fn resolve(
        &self,
        url: &Url,
        local: &Target,
        deadline: Instant,
        require_new: bool,
    ) -> Option<Target> {
        if url.scheme() != "https"
            || Instant::now() >= deadline
            || local.addrs.is_empty()
            || local
                .addrs
                .iter()
                .any(|addr| !doh_config::public_unicast(addr.ip()))
        {
            return None;
        }
        if let Some(ips) = self.answers.get(&local.host) {
            return alternative(url, local, ips, require_new);
        }
        let resolver = doh_config::resolver_for(&local.host)?;
        let proxy = system_proxy::for_url(&resolver.template)?;
        let endpoint = Target {
            host: resolver.template.host_str()?.to_owned(),
            // Windows 为这台 DNS 服务器登记的模板提供 TLS 名称，连接地址直接来自适配器。
            addrs: vec![SocketAddr::new(resolver.server, 443)],
        };
        let mut ips = Vec::new();
        for qtype in [1, 28] {
            let wire = doh_wire::question(&local.host, qtype)?;
            let mut query = resolver.template.clone();
            query
                .query_pairs_mut()
                .append_pair("dns", &URL_SAFE_NO_PAD.encode(wire));
            let hop = proxy_fetch::get(
                &query,
                &endpoint,
                &proxy,
                "application/dns-message",
                65_535,
                "加密 DNS",
                ReadMode::Full,
                deadline,
            )
            .ok()?;
            // 不把域名或查询重定向给未配置的解析服务。
            let Hop::Complete(reply) = hop else {
                return None;
            };
            if !reply
                .content_type
                .as_deref()?
                .split(';')
                .next()?
                .trim()
                .eq_ignore_ascii_case("application/dns-message")
            {
                return None;
            }
            ips.extend(doh_wire::addresses(&reply.bytes, &local.host, qtype)?);
        }
        alternative(url, local, &ips, require_new)
    }
}

fn alternative(url: &Url, local: &Target, ips: &[IpAddr], require_new: bool) -> Option<Target> {
    if local
        .addrs
        .iter()
        .any(|addr| !doh_config::public_unicast(addr.ip()))
        || ips.iter().any(|ip| !doh_config::public_unicast(*ip))
    {
        return None;
    }
    let port = url.port_or_known_default()?;
    let mut addrs = Vec::new();
    for ip in ips {
        let addr = SocketAddr::new(*ip, port);
        if (!require_new || !local.addrs.contains(&addr)) && !addrs.contains(&addr) {
            addrs.push(addr);
        }
    }
    if addrs.is_empty() {
        return None;
    }
    Some(Target {
        host: local.host.clone(),
        addrs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shelf::url_download::FaviconDownload;

    #[test]
    fn only_explicit_refresh_can_use_secondary_dns() {
        assert!(FaviconDownload::new(false, Instant::now()).manual.is_none());
        assert!(FaviconDownload::new(true, Instant::now()).manual.is_some());
    }

    #[test]
    fn alternate_keeps_hostname_and_port_and_checks_the_whole_answer() {
        let url = Url::parse("https://www.example.test:8443/a").unwrap();
        let first: IpAddr = "1.1.1.1".parse().unwrap();
        let second: IpAddr = "8.8.8.8".parse().unwrap();
        let local = Target {
            host: "www.example.test".into(),
            addrs: vec![SocketAddr::new(first, 8443)],
        };
        assert!(alternative(&url, &local, &[first], true).is_none());
        assert!(alternative(&url, &local, &[first], false).is_some());
        assert!(
            alternative(&url, &local, &[second, "127.0.0.1".parse().unwrap()], false).is_none()
        );
        let new = alternative(&url, &local, &[first, second, second], true).unwrap();
        assert_eq!(new.host, local.host);
        assert_eq!(new.addrs, [SocketAddr::new(second, 8443)]);
    }
}
