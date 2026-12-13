//! 逐跳选择直连、系统代理与手动 DNS 恢复，并维护一次图标发现的下载截止时间。

use std::time::Instant;

use super::{
    build_client, manual_dns, next_redirect, proxy_fetch, read_direct, resolve_target,
    system_proxy, FaviconDownload, Fetched, Hop, ReadMode, Target, TIMEOUT,
};
use crate::error::{AppError, AppResult};

impl FaviconDownload {
    pub(crate) fn new(force: bool, deadline: Instant) -> Self {
        Self {
            deadline,
            manual: force.then(manual_dns::ManualDns::default),
        }
    }

    pub(crate) fn get(
        &mut self,
        url: &reqwest::Url,
        accept: &str,
        max_bytes: u64,
        what: &str,
    ) -> AppResult<Fetched> {
        get_inner(url, accept, max_bytes, what, ReadMode::Full, Some(self))
    }

    pub(crate) fn get_prefix(
        &mut self,
        url: &reqwest::Url,
        accept: &str,
        max_bytes: u64,
        what: &str,
    ) -> AppResult<Fetched> {
        get_inner(
            url,
            accept,
            max_bytes,
            what,
            ReadMode::HeadPrefix,
            Some(self),
        )
    }
}

pub(super) fn get_inner(
    url: &reqwest::Url,
    accept: &str,
    max_bytes: u64,
    what: &str,
    mode: ReadMode,
    mut favicon: Option<&mut FaviconDownload>,
) -> AppResult<Fetched> {
    let per_resource = Instant::now() + TIMEOUT;
    let deadline = favicon
        .as_ref()
        .map_or(per_resource, |f| per_resource.min(f.deadline));
    let mut current = url.clone();
    let mut redirects = 0usize;
    loop {
        if Instant::now() >= deadline {
            return Err(AppError::Unavailable(format!("{what}下载超时，未保存")));
        }
        let target = resolve_target(&current, what)?;
        if Instant::now() >= deadline {
            return Err(AppError::Unavailable(format!("{what}下载超时，未保存")));
        }
        let allow_proxy = favicon.is_some();
        let manual = favicon.as_deref_mut().and_then(|f| f.manual.as_mut());
        let recovered = manual
            .as_ref()
            .and_then(|dns| dns.continued(&current, &target, deadline));
        let via_proxy = |dst: &Target, proxy: &reqwest::Url| {
            proxy_fetch::get(
                &current, dst, proxy, accept, max_bytes, what, mode, deadline,
            )
        };
        let hop = if let Some((dst, proxy)) = recovered {
            let reply = via_proxy(&dst, &proxy)?;
            if let Some(dns) = manual {
                dns.remember(dst);
            }
            reply
        } else {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(AppError::Unavailable(format!("{what}下载超时，未保存")));
            }
            let direct = build_client(&target, remaining, what)?
                .get(current.clone())
                .header(reqwest::header::ACCEPT, accept)
                .header(reqwest::header::ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
                .send();
            match direct {
                Ok(response) => read_direct(response, max_bytes, what, mode)?,
                Err(error) => {
                    let unavailable =
                        || AppError::Unavailable(format!("{what}下载失败：直连请求未完成"));
                    if !allow_proxy || !error.is_connect() {
                        return Err(unavailable());
                    }
                    let proxy = system_proxy::for_url(&current).ok_or_else(unavailable)?;
                    let original_route = if retryable_connection(&error) {
                        tracing::debug!("网站图标直连失败，使用系统代理连接已校验地址");
                        via_proxy(&target, &proxy)
                    } else {
                        // 原连接未通过 TLS 等建连检查。绝不接受该响应；手动刷新只可尝试不同的已校验 IP。
                        Err(proxy_fetch::ProxyFailure::Connect(unavailable()))
                    };
                    match original_route {
                        Ok(hop) => hop,
                        Err(proxy_fetch::ProxyFailure::Connect(original)) => {
                            let Some(dns) = manual else {
                                return Err(original);
                            };
                            let dst = dns
                                .resolve(&current, &target, deadline, true)
                                .ok_or(original)?;
                            tracing::debug!("手动刷新图标：使用系统备用 DNS 的已校验公网地址");
                            let reply = via_proxy(&dst, &proxy)?;
                            dns.remember(dst);
                            reply
                        }
                        Err(other) => return Err(other.into()),
                    }
                }
            }
        };
        match hop {
            Hop::Redirect(location) => {
                current = next_redirect(&current, &location, redirects, what)?;
                redirects += 1;
            }
            Hop::Complete(fetched) => return Ok(fetched),
        }
    }
}

// 仅在明确的连接级故障时尝试另一条路径。证书、HTTP 状态、正文及策略错误直接返回。
fn retryable_connection(error: &reqwest::Error) -> bool {
    use std::error::Error;
    use std::io::ErrorKind;
    if !error.is_connect() {
        return false;
    }
    let mut transient = error.is_timeout();
    let mut cause = error.source();
    while let Some(err) = cause {
        if err.is::<native_tls::Error>() {
            return false;
        }
        if let Some(io) = err.downcast_ref::<std::io::Error>() {
            transient |= matches!(
                io.kind(),
                ErrorKind::TimedOut
                    | ErrorKind::ConnectionRefused
                    | ErrorKind::ConnectionReset
                    | ErrorKind::ConnectionAborted
                    | ErrorKind::NetworkUnreachable
                    | ErrorKind::HostUnreachable
                    | ErrorKind::AddrNotAvailable
            );
        }
        cause = err.source();
    }
    transient
}
