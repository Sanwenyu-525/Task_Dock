//! 外部 MCP 管理：session 领域。
//! 由 `external_mcp/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

#[path = "bounded_io.rs"]
mod bounded_io;
use bounded_io::{pump_stdout, read_stderr_line, OutputFrame};

// 按线上字节限制，包含换行；不截断JSON，也不因正常突发丢弃协议帧。
const MAX_STDOUT_LINE_BYTES: usize = 4 * 1024 * 1024;
const MAX_STDERR_LINE_BYTES: usize = 64 * 1024;
const STDOUT_QUEUE_CAPACITY: usize = 8;

// ── stdio 会话 ─────────────────────────────────────────────────────

/// 子进程允许继承的平台启动变量白名单（按平台裁剪）。
///
/// 外部 stdio Server 只需要定位解释器 / 临时目录 / 区域设置所必需的系统变量；
/// 父进程环境中的凭据、Token、代理配置等一律不进入子进程。
pub(crate) fn env_whitelist() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &[
            "SYSTEMROOT",
            "WINDIR",
            "COMSPEC",
            "PATHEXT",
            "PATH",
            "TEMP",
            "TMP",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "LANG",
            "TZ",
        ]
    }
    #[cfg(not(windows))]
    {
        &["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "USER"]
    }
}

/// 构造子进程最小环境（纯函数，便于单测）。
///
/// 1. 先按白名单从父进程环境中选取启动必需变量；
/// 2. 再叠加用户在 Server 配置中显式声明的键值；显式配置覆盖同名白名单变量；
/// 3. 白名单之外的父进程变量（含秘密）一律不进入结果。
///
/// 返回的键值对只用于 `Command::env`，不得写入日志、错误信息或调用记录。
pub(crate) fn build_child_env(
    parent: &[(String, String)],
    configured: &[(String, String)],
) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for key in env_whitelist() {
        if let Some((_, value)) = parent.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)) {
            out.push(((*key).to_string(), value.clone()));
        }
    }
    for (key, value) in configured {
        if let Some(slot) = out
            .iter_mut()
            .find(|(existing, _)| existing.eq_ignore_ascii_case(key))
        {
            slot.1 = value.clone();
        } else {
            out.push((key.clone(), value.clone()));
        }
    }
    out
}

pub(crate) struct Session {
    pub(crate) child: Child,
    pub(crate) stdin: ChildStdin,
    pub(crate) rx: Receiver<OutputFrame>,
    pub(crate) stderr: Arc<Mutex<VecDeque<String>>>,
    pub(crate) deadline: Instant,
    /// 当前阶段单次请求超时（连接阶段 / 调用阶段）。
    pub(crate) timeout: Duration,
    pub(crate) mode: ProtocolMode,
    pub(crate) protocol: String,
    pub(crate) next_id: i64,
}

impl Session {
    pub(crate) fn start(
        command: &str,
        args: &[String],
        env: &[(String, String)],
        timeout: Duration,
    ) -> Result<Self, String> {
        // 最小环境继承：清空父进程环境，只注入平台白名单 + 用户显式配置变量。
        let parent: Vec<(String, String)> = std::env::vars().collect();
        let child_env = build_child_env(&parent, env);
        let mut cmd: Command = crate::winproc::hidden(command);
        cmd.args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env_clear();
        for (key, value) in &child_env {
            cmd.env(key, value);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动 MCP Server 失败: {e}"))?;
        let stdin = child.stdin.take().ok_or("无法写入 MCP Server 标准输入")?;
        let stdout = child.stdout.take().ok_or("无法读取 MCP Server 标准输出")?;
        let stderr = child.stderr.take().ok_or("无法读取 MCP Server 标准错误")?;

        let (tx, rx) = mpsc::sync_channel(STDOUT_QUEUE_CAPACITY);
        std::thread::spawn(move || {
            pump_stdout(BufReader::new(stdout), tx, MAX_STDOUT_LINE_BYTES);
        });
        let stderr_buf = Arc::new(Mutex::new(VecDeque::new()));
        let stderr_sink = stderr_buf.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut bytes = Vec::new();
            loop {
                let truncated =
                    match read_stderr_line(&mut reader, MAX_STDERR_LINE_BYTES, &mut bytes) {
                        Ok((false, _)) => break,
                        Ok((true, truncated)) => truncated,
                        Err(_) => break,
                    };
                let line = String::from_utf8_lossy(&bytes);
                let mut excerpt = truncate_chars(line.trim_end_matches(['\r', '\n']), 300);
                if truncated {
                    excerpt.push_str(" [stderr行超过64KiB，已截断]");
                }
                let mut buf = stderr_sink.lock().unwrap_or_else(|e| e.into_inner());
                if buf.len() >= MAX_STDERR_LINES {
                    buf.pop_front();
                }
                buf.push_back(excerpt);
            }
        });

        Ok(Self {
            child,
            stdin,
            rx,
            stderr: stderr_buf,
            deadline: Instant::now() + timeout,
            timeout,
            mode: ProtocolMode::Legacy,
            protocol: String::new(),
            next_id: 1,
        })
    }

    pub(crate) fn next_id(&mut self) -> i64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub(crate) fn send(&mut self, value: &Value) -> Result<(), String> {
        let line = serde_json::to_string(value).map_err(|e| format!("序列化请求失败: {e}"))?;
        self.stdin
            .write_all(line.as_bytes())
            .and_then(|_| self.stdin.write_all(b"\n"))
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("写入 MCP Server 失败: {e}"))
    }

    pub(crate) fn recv_for(&mut self, id: i64) -> Result<Value, String> {
        loop {
            let now = Instant::now();
            if now >= self.deadline {
                return Err(self.timeout_error());
            }
            let wait = self.deadline.saturating_duration_since(now);
            match self.rx.recv_timeout(wait) {
                Ok(Ok(line)) => {
                    let Ok(value) = serde_json::from_str::<Value>(&line) else {
                        // 某些 Server 会把日志写到 stdout：忽略非 JSON 行。
                        continue;
                    };
                    if value.get("method").is_some() && value.get("id").is_some() {
                        // Server → Client 请求：本客户端不支持，明确回错误避免对端等待。
                        let reply = json!({
                            "jsonrpc": "2.0",
                            "id": value.get("id").cloned().unwrap_or(Value::Null),
                            "error": { "code": -32601, "message": "TaskDock MCP Client 不支持该方法" }
                        });
                        let _ = self.send(&reply);
                        continue;
                    }
                    if value.get("id").and_then(Value::as_i64) == Some(id) {
                        return Ok(value);
                    }
                }
                Ok(Err(error)) => return Err(error),
                Err(mpsc::RecvTimeoutError::Timeout) => return Err(self.timeout_error()),
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    let exit = self
                        .child
                        .try_wait()
                        .ok()
                        .flatten()
                        .and_then(|status| status.code());
                    return Err(
                        self.exit_error(&format!("MCP Server 已关闭标准输出（exit={exit:?}）"))
                    );
                }
            }
        }
    }

    pub(crate) fn timeout_error(&self) -> String {
        let stderr = self.stderr_snapshot();
        if stderr.is_empty() {
            "MCP Server 响应超时".into()
        } else {
            format!("MCP Server 响应超时；stderr: {stderr}")
        }
    }

    pub(crate) fn exit_error(&self, prefix: &str) -> String {
        // 子进程可能刚退出、stderr 读取线程尚未把最后一行放进缓冲。
        std::thread::sleep(Duration::from_millis(80));
        let stderr = self.stderr_snapshot();
        if stderr.is_empty() {
            prefix.to_string()
        } else {
            format!("{prefix}；stderr: {stderr}")
        }
    }

    pub(crate) fn stderr_snapshot(&self) -> String {
        let buf = self.stderr.lock().unwrap_or_else(|e| e.into_inner());
        buf.iter().cloned().collect::<Vec<_>>().join(" | ")
    }

    pub(crate) fn request_with_timeout(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        self.request_observed(method, params, timeout)
            .map_err(|(message, _, _)| message)
    }

    /// (错误、请求可能已发送、收到明确错误响应)。部分写入无法证明服务端未执行。
    pub(crate) fn request_observed(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, (String, bool, bool)> {
        let id = self.next_id();
        self.deadline = Instant::now() + timeout;
        let mut params = params;
        if self.mode == ProtocolMode::Modern {
            // 现代协议不使用 initialize 生命周期，改为每个请求携带客户端元数据。
            let meta = json!({
                "protocolVersion": MODERN_PROTOCOL,
                "clientInfo": { "name": "task-dock", "version": env!("CARGO_PKG_VERSION") }
            });
            match &mut params {
                Value::Object(map) => {
                    map.insert("_meta".into(), meta);
                }
                other => {
                    *other = json!({ "_meta": meta, "value": other.clone() });
                }
            }
        }
        self.send(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }))
        .map_err(|message| (message, true, false))?;
        let response = self
            .recv_for(id)
            .map_err(|message| (message, true, false))?;
        if response.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return Err(("MCP 响应缺少有效协议版本".into(), true, false));
        }
        if let Some(error) = response.get("error") {
            if response.get("result").is_some()
                || error.get("code").and_then(Value::as_i64).is_none()
                || error.get("message").and_then(Value::as_str).is_none()
            {
                return Err(("MCP 错误响应格式无效".into(), true, false));
            }
            return Err((jsonrpc_error_text(error), true, true));
        }
        response
            .get("result")
            .cloned()
            .ok_or_else(|| ("MCP 响应缺少 result".into(), true, false))
    }

    pub(crate) fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.request_with_timeout(method, params, self.timeout)
    }

    /// 协议协商：先 `server/discover`，支持 2026-07-28 走 modern；
    /// 不支持/不响应/方法不存在则回退 legacy `initialize`（有界等待，不无限挂起）。
    pub(crate) fn negotiate(&mut self) -> Result<(Value, String), String> {
        if let Ok(result) =
            self.request_with_timeout("server/discover", json!({}), DISCOVER_TIMEOUT)
        {
            if let Some(version) = modern_version(&result) {
                self.mode = ProtocolMode::Modern;
                self.protocol = version.clone();
                return Ok((
                    result.get("serverInfo").cloned().unwrap_or(json!({})),
                    version,
                ));
            }
        }
        self.mode = ProtocolMode::Legacy;
        let result = self.request(
            "initialize",
            json!({
                "protocolVersion": LEGACY_PROTOCOL,
                "capabilities": {},
                "clientInfo": { "name": "task-dock", "version": env!("CARGO_PKG_VERSION") }
            }),
        )?;
        self.send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))?;
        let protocol = result
            .get("protocolVersion")
            .and_then(Value::as_str)
            .unwrap_or(LEGACY_PROTOCOL)
            .to_string();
        self.protocol = protocol.clone();
        Ok((result, protocol))
    }

    /// 完整拉取分页列表（tools/resources/prompts 通用）。
    pub(crate) fn list_all(&mut self, method: &str, key: &str) -> Result<Vec<Value>, String> {
        let mut out: Vec<Value> = Vec::new();
        let mut cursor: Option<String> = None;
        for page in 0..MAX_PAGES {
            let params = match &cursor {
                Some(value) => json!({ "cursor": value }),
                None => json!({}),
            };
            let result = match self.request(method, params) {
                Ok(value) => value,
                Err(error) if page == 0 && is_method_not_found(&error) => {
                    // 未实现该方法不是连接失败：按空能力处理。
                    return Ok(Vec::new());
                }
                Err(error) => return Err(error),
            };
            if let Some(items) = result.get(key).and_then(Value::as_array) {
                out.extend(items.iter().cloned());
            }
            cursor = result
                .get("nextCursor")
                .and_then(Value::as_str)
                .map(str::to_string)
                .filter(|value| !value.is_empty());
            if cursor.is_none() {
                return Ok(out);
            }
        }
        Err(format!("MCP pagination limit exceeded（{MAX_PAGES} 页）"))
    }
}
