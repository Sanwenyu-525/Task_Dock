//! 代理只负责连接已校验的数字地址；站点 Host、TLS SNI 与证书校验仍使用原主机。
//! CONNECT 和响应体均交给 Hyper 解析，重定向由父模块逐跳校验。

use std::net::SocketAddr;
use std::time::Instant;

use bytes::Bytes;
use http_body_util::{BodyExt, Empty};
use hyper::client::conn::http1;
use hyper::{Request, Uri};
use hyper_util::rt::TokioIo;
use reqwest::header;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

use super::{
    head_end_offset, header_string, redirect_or_check, Fetched, Hop, ReadMode, Target,
    CONNECT_TIMEOUT,
};
use crate::error::{AppError, AppResult};

trait ProxyIo: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> ProxyIo for T {}
type BoxIo = Box<dyn ProxyIo>;

#[derive(Debug)]
pub(super) enum ProxyFailure {
    Connect(AppError),
    Other(AppError),
}

impl From<AppError> for ProxyFailure {
    fn from(error: AppError) -> Self {
        Self::Other(error)
    }
}

impl From<ProxyFailure> for AppError {
    fn from(error: ProxyFailure) -> Self {
        match error {
            ProxyFailure::Connect(error) | ProxyFailure::Other(error) => error,
        }
    }
}

/// 提前读完前缀、错误或超时时，取消驱动任务，避免连接在后台继续读取。
struct ConnectionTask(tokio::task::JoinHandle<Result<(), hyper::Error>>);

impl Drop for ConnectionTask {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(super) fn get(
    url: &reqwest::Url,
    target: &Target,
    proxy: &reqwest::Url,
    accept: &str,
    max_bytes: u64,
    what: &str,
    mode: ReadMode,
    deadline: Instant,
) -> Result<Hop, ProxyFailure> {
    if proxy.scheme() != "http" || !proxy.username().is_empty() || proxy.password().is_some() {
        return Err(failed(what, "不支持当前代理配置").into());
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| failed(what, "无法初始化代理下载客户端"))?;
    let result = runtime.block_on(async {
        tokio::time::timeout_at(
            deadline.into(),
            fetch(url, target, proxy, accept, max_bytes, what, mode),
        )
        .await
        .map_err(|_| failed(what, "下载超时，未保存"))?
    });
    // 系统 DNS 不可取消；不要在超时返回时继续等待 Tokio 阻塞池里的解析。
    runtime.shutdown_background();
    result
}

async fn fetch(
    url: &reqwest::Url,
    target: &Target,
    proxy: &reqwest::Url,
    accept: &str,
    max_bytes: u64,
    what: &str,
    mode: ReadMode,
) -> Result<Hop, ProxyFailure> {
    let io = tokio::time::timeout(CONNECT_TIMEOUT, connect_target(url, target, proxy, what))
        .await
        .map_err(|_| ProxyFailure::Connect(failed(what, "代理连接超时")))?
        .map_err(ProxyFailure::Connect)?;
    let (mut sender, connection) = http1::handshake::<_, Empty<Bytes>>(TokioIo::new(io))
        .await
        .map_err(|_| failed(what, "无法建立站点连接"))?;
    let _connection = ConnectionTask(tokio::spawn(connection));
    let mut response = sender
        .send_request(request(url, accept, what)?)
        .await
        .map_err(|_| failed(what, "网络请求未完成"))?;
    let length = response
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok()?.parse().ok());
    if let Some(location) = redirect_or_check(
        response.status(),
        response.headers(),
        length,
        max_bytes,
        what,
        mode,
    )? {
        return Ok(Hop::Redirect(location));
    }
    let content_type = header_string(response.headers(), header::CONTENT_TYPE);
    let content_disposition = header_string(response.headers(), header::CONTENT_DISPOSITION);
    let bytes = read_body(response.body_mut(), max_bytes, what, mode).await?;
    if bytes.is_empty() {
        return Err(AppError::Validation(format!("{what}下载失败：源站返回了空内容")).into());
    }
    Ok(Hop::Complete(Fetched {
        bytes,
        content_type,
        content_disposition,
        final_url: url.clone(),
    }))
}

async fn connect_target(
    url: &reqwest::Url,
    target: &Target,
    proxy: &reqwest::Url,
    what: &str,
) -> AppResult<BoxIo> {
    // 同一连接时限内尝试已校验的 DNS 地址；代理不会获得可重新解析的目标域名。
    let mut last_error = failed(what, "没有可用的站点地址");
    for addr in &target.addrs {
        let connection = async {
            let io = tunnel(proxy, *addr, what).await?;
            if url.scheme() == "https" {
                tls(io, &target.host, what).await
            } else {
                Ok(io)
            }
        }
        .await;
        match connection {
            Ok(io) => return Ok(io),
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

async fn tunnel(proxy: &reqwest::Url, addr: SocketAddr, what: &str) -> AppResult<BoxIo> {
    let host = proxy
        .host_str()
        .ok_or_else(|| failed(what, "代理缺少主机名"))?
        .trim_matches(['[', ']']);
    let port = proxy
        .port_or_known_default()
        .ok_or_else(|| failed(what, "代理缺少端口"))?;
    let socket = TcpStream::connect((host, port))
        .await
        .map_err(|_| failed(what, "无法连接代理"))?;
    let io: BoxIo = Box::new(socket);
    let (mut sender, connection) = http1::handshake::<_, Empty<Bytes>>(TokioIo::new(io))
        .await
        .map_err(|_| failed(what, "无法建立代理连接"))?;
    let _connection = ConnectionTask(tokio::spawn(connection.with_upgrades()));
    let authority = addr.to_string();
    let request = Request::builder()
        .method(hyper::Method::CONNECT)
        .uri(authority.as_str())
        .header(header::HOST, authority.as_str())
        .body(Empty::<Bytes>::new())
        .map_err(|_| failed(what, "无法初始化代理请求"))?;
    let mut response = sender
        .send_request(request)
        .await
        .map_err(|_| failed(what, "代理隧道请求未完成"))?;
    if !response.status().is_success() {
        return Err(failed(what, "代理未能建立安全隧道"));
    }
    let upgraded = hyper::upgrade::on(&mut response)
        .await
        .map_err(|_| failed(what, "代理隧道建立失败"))?;
    Ok(Box::new(TokioIo::new(upgraded)))
}

async fn tls(io: BoxIo, host: &str, what: &str) -> AppResult<BoxIo> {
    // 默认系统 CA、证书链及主机名验证；不要用 numeric CONNECT 目标替代 SNI。
    let connector =
        native_tls::TlsConnector::new().map_err(|_| failed(what, "无法初始化安全连接"))?;
    let stream = tokio_native_tls::TlsConnector::from(connector)
        .connect(host.trim_matches(['[', ']']), io)
        .await
        .map_err(|_| failed(what, "安全连接或证书校验失败"))?;
    Ok(Box::new(stream))
}

fn request(url: &reqwest::Url, accept: &str, what: &str) -> AppResult<Request<Empty<Bytes>>> {
    let mut url = url.clone();
    url.set_fragment(None);
    let uri: Uri = url
        .as_str()
        .parse()
        .map_err(|_| failed(what, "无法初始化站点地址"))?;
    let authority = uri
        .authority()
        .ok_or_else(|| failed(what, "站点地址缺少主机名"))?;
    Request::builder()
        .uri(
            uri.path_and_query()
                .map(|part| part.as_str())
                .unwrap_or("/"),
        )
        .header(header::HOST, authority.as_str())
        .header(header::ACCEPT, accept)
        .header(header::ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
        .header(header::USER_AGENT, super::USER_AGENT)
        .header(header::CONNECTION, "close")
        .body(Empty::new())
        .map_err(|_| failed(what, "无法初始化站点请求"))
}

async fn read_body(
    body: &mut hyper::body::Incoming,
    max_bytes: u64,
    what: &str,
    mode: ReadMode,
) -> AppResult<Vec<u8>> {
    let mut bytes = Vec::with_capacity(max_bytes.min(64 * 1024) as usize);
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| failed(what, "读取中断"))?;
        let Ok(data) = frame.into_data() else {
            continue;
        };
        let remaining = max_bytes.saturating_sub(bytes.len() as u64);
        if mode == ReadMode::Full && data.len() as u64 > remaining {
            return Err(AppError::Validation(format!(
                "{what}超过 {max_bytes} 字节上限，未保存"
            )));
        }
        bytes.extend_from_slice(&data[..data.len().min(remaining as usize)]);
        if mode == ReadMode::HeadPrefix {
            if let Some(end) = head_end_offset(&bytes) {
                bytes.truncate(end);
                break;
            }
            if bytes.len() as u64 >= max_bytes {
                break;
            }
        }
    }
    Ok(bytes)
}

fn failed(what: &str, reason: &str) -> AppError {
    AppError::Unavailable(format!("{what}下载失败：{reason}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::Full;
    use hyper::{service::service_fn, Response};
    use std::{convert::Infallible, net::TcpListener, thread, time::Duration};

    // 隐藏长度提示，确保客户端的流式大小限制也覆盖 chunked 响应。
    struct Chunked(Full<Bytes>);
    impl hyper::body::Body for Chunked {
        type Data = Bytes;
        type Error = Infallible;
        fn poll_frame(
            mut self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Result<hyper::body::Frame<Bytes>, Infallible>>> {
            std::pin::Pin::new(&mut self.0).poll_frame(cx)
        }
    }

    fn proxy(body: &'static str, status: u16) -> (reqwest::Url, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let task = thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async move {
                    let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                    let (socket, _) = listener.accept().await.unwrap();
                    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
                    let service = service_fn(move |mut request: Request<hyper::body::Incoming>| {
                        let tx = tx.clone();
                        async move {
                            assert_eq!(request.method(), hyper::Method::CONNECT);
                            assert_eq!(request.uri().to_string(), "93.184.216.34:8080");
                            assert_eq!(request.headers()[header::HOST], "93.184.216.34:8080");
                            tx.send(hyper::upgrade::on(&mut request)).await.unwrap();
                            Ok::<_, Infallible>(Response::new(Empty::<Bytes>::new()))
                        }
                    });
                    let outer = tokio::spawn(async move {
                        hyper::server::conn::http1::Builder::new()
                            .serve_connection(TokioIo::new(socket), service)
                            .with_upgrades()
                            .await
                            .unwrap();
                    });
                    let upgraded = rx.recv().await.unwrap().await.unwrap();
                    let service =
                        service_fn(move |request: Request<hyper::body::Incoming>| async move {
                            assert_eq!(request.headers()[header::HOST], "origin.invalid:8080");
                            assert_eq!(request.uri().to_string(), "/icon.png?sig=private");
                            assert!(!request.headers().contains_key(header::PROXY_AUTHORIZATION));
                            Ok::<_, Infallible>(
                                Response::builder()
                                    .status(status)
                                    .header(header::CONTENT_TYPE, "image/x-icon")
                                    .header(header::LOCATION, "/next.ico")
                                    .body(Chunked(Full::new(Bytes::from_static(body.as_bytes()))))
                                    .unwrap(),
                            )
                        });
                    // 前缀、重定向或超限时客户端可以提前关闭连接。
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(upgraded, service)
                        .await;
                    outer.await.unwrap();
                });
        });
        (
            reqwest::Url::parse(&format!("http://{addr}")).unwrap(),
            task,
        )
    }

    fn download(body: &'static str, status: u16, limit: u64, mode: ReadMode) -> AppResult<Hop> {
        let (proxy, task) = proxy(body, status);
        let url =
            reqwest::Url::parse("http://origin.invalid:8080/icon.png?sig=private#part").unwrap();
        let target = Target {
            host: "origin.invalid".into(),
            addrs: vec!["93.184.216.34:8080".parse().unwrap()],
        };
        let result = get(
            &url,
            &target,
            &proxy,
            "image/*",
            limit,
            "图标",
            mode,
            Instant::now() + Duration::from_secs(3),
        );
        task.join().unwrap();
        assert!(!matches!(result, Err(ProxyFailure::Connect(_))));
        result.map_err(Into::into)
    }

    #[test]
    fn 源站状态和空正文错误不属于连接失败() {
        assert!(download("unavailable", 503, 32, ReadMode::Full).is_err());
        assert!(download("", 200, 32, ReadMode::Full).is_err());
    }

    #[test]
    fn tls失败继续尝试后续数字地址() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let proxy_addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let task = thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async move {
                    let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                    for authority in ["93.184.216.34:443", "1.1.1.1:443"] {
                        let (mut socket, _) =
                            tokio::time::timeout(Duration::from_secs(2), listener.accept())
                                .await
                                .expect("TLS 失败后应尝试后续地址")
                                .unwrap();
                        let mut request = Vec::new();
                        while !request.ends_with(b"\r\n\r\n") {
                            request.push(socket.read_u8().await.unwrap());
                            assert!(request.len() < 4096);
                        }
                        assert!(String::from_utf8(request)
                            .unwrap()
                            .starts_with(&format!("CONNECT {authority} HTTP/1.1\r\n")));
                        socket
                            .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                            .await
                            .unwrap();
                        // CONNECT 成功后关闭隧道，触发 TLS 错误，不提供任何 HTTP 正文。
                        socket.shutdown().await.unwrap();
                    }
                });
        });
        let url = reqwest::Url::parse("https://origin.invalid/icon.png").unwrap();
        let target = Target {
            host: "origin.invalid".into(),
            addrs: vec![
                "93.184.216.34:443".parse().unwrap(),
                "1.1.1.1:443".parse().unwrap(),
            ],
        };
        let result = get(
            &url,
            &target,
            &reqwest::Url::parse(&format!("http://{proxy_addr}")).unwrap(),
            "image/*",
            32,
            "图标",
            ReadMode::Full,
            Instant::now() + Duration::from_secs(5),
        );
        task.join().unwrap();
        assert!(matches!(result, Err(ProxyFailure::Connect(_))));
    }

    #[test]
    fn 数字地址隧道保留原站点主机及端口() {
        let result = download("icon", 200, 32, ReadMode::Full).unwrap();
        let Hop::Complete(fetched) = result else {
            panic!("应返回内容")
        };
        assert_eq!(fetched.bytes, b"icon");
        assert_eq!(fetched.content_type.as_deref(), Some("image/x-icon"));
    }

    #[test]
    fn 分块响应超限失败且前缀在头部结束() {
        let error = download("123456", 200, 5, ReadMode::Full).err().unwrap();
        assert!(error.to_string().contains("上限"));
        let result = download("<head>ok</HEAD><body>large", 200, 32, ReadMode::HeadPrefix).unwrap();
        let Hop::Complete(fetched) = result else {
            panic!("应返回内容")
        };
        assert_eq!(fetched.bytes, b"<head>ok</HEAD");
        let result = download("123456", 200, 5, ReadMode::HeadPrefix).unwrap();
        let Hop::Complete(fetched) = result else {
            panic!("应返回内容")
        };
        assert_eq!(fetched.bytes, b"12345");
    }

    #[test]
    fn 重定向返回公共逻辑而非代理自动跟随() {
        let result = download("redirect", 302, 1, ReadMode::Full).unwrap();
        let Hop::Redirect(location) = result else {
            panic!("应返回重定向")
        };
        assert_eq!(location, "/next.ico");
    }
}
