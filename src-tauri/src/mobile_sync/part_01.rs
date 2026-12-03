use super::*;

/// 共享状态：命令层与 HTTP 监听共用一个实例。
#[derive(Clone)]
pub struct MobileSyncState {
    inner: Arc<Mutex<Inner>>,
    /// 文件互传根目录（data_dir/mobile_files）。不可变，不需要放进互斥锁。
    files_root: std::path::PathBuf,
}

pub(crate) struct Inner {
    pub(crate) session: Option<PairingSession>,
    pub(crate) running: bool,
    pub(crate) bound_port: Option<u16>,
    pub(crate) error: Option<String>,
    pub(crate) server_name: String,
    pub(crate) instance_id: String,
    /// TLS 身份（自签证书 acceptor + SPKI 指纹）。加载成功后常驻；停止监听不清除，
    /// 状态页仍可展示指纹。None = 尚未加载（监听不可用，fail-closed）。
    pub(crate) tls: Option<tls::TlsIdentity>,
}

pub(crate) struct PairingSession {
    /// 会话 ID：配对请求处理期间若用户取消/重新生成，用于识别过期会话并补偿。
    pub(crate) id: String,
    pub(crate) code: String,
    pub(crate) expires_at: Instant,
    pub(crate) attempts: u32,
    pub(crate) paired: Option<PairedNotice>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PairedNotice {
    pub device_id: String,
    pub name: String,
    pub platform: String,
    pub paired_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MobileDevice {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    pub last_ip: Option<String>,
    pub revoked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PairingStatus {
    pub code: String,
    pub expires_in_secs: u64,
}

/// `mobile_sync_status` 返回给设置页的完整快照。
#[derive(Debug, Clone, Serialize)]
pub struct MobileSyncStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub lan_ip: Option<String>,
    pub base_url: Option<String>,
    pub server_name: String,
    pub instance_id: String,
    pub fingerprint: String,
    /// TLS 证书 SPKI SHA-256（64 位小写 hex）；尚未加载时为空串。
    pub tls_fingerprint: String,
    pub error: Option<String>,
    pub pairing: Option<PairingStatus>,
    pub paired_device: Option<PairedNotice>,
    pub devices: Vec<MobileDevice>,
}

/// `mobile_sync_start_pairing` 的响应：桌面端只负责展示，不保存二维码内容。
#[derive(Debug, Clone, Serialize)]
pub struct PairingOffer {
    pub code: String,
    pub expires_in_secs: u64,
    pub lan_ip: String,
    pub port: u16,
    pub server_name: String,
    pub instance_id: String,
    pub fingerprint: String,
    /// TLS 证书 SPKI SHA-256（64 位小写 hex）；已编入二维码 `tls=` 参数。
    pub tls_fingerprint: String,
    pub qr_payload: String,
}

/// 配对请求（HTTP 层反序列化）。
#[derive(Debug, Deserialize)]
pub struct PairRequest {
    pub code: String,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub platform: String,
    /// 手机端安装级标识：同一安装重新配对时替换旧授权。
    /// 旧客户端不传该字段时为空，保持原有「每次配对新增一条记录」的行为。
    #[serde(default)]
    pub device_uid: String,
}

/// 配对成功响应（只在此处返回一次明文令牌）。
#[derive(Debug, Serialize)]
pub struct PairOutcome {
    pub token: String,
    pub device_id: String,
    pub server_name: String,
    pub api_version: u32,
    pub paired_at: String,
}

/// 配对失败分类：HTTP 层映射为稳定错误码与状态码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PairFailure {
    /// 没有活动会话、已过期、已成功使用，或并发取消。
    Closed,
    /// 配对码错误（仍在尝试次数内）。
    InvalidCode,
    /// 尝试次数耗尽或会话被锁定。
    TooManyAttempts,
}

impl MobileSyncState {
    /// 创建状态并确保实例 ID 持久化。实例 ID 只用于二维码里的设备身份展示，
    /// 不是密钥；写入失败时使用临时 ID，配对仍可工作（重启后指纹变化）。
    pub fn new(db: &Db, files_root: std::path::PathBuf) -> Self {
        let instance_id = load_or_create_instance_id(db);
        let server_name = host_display_name();
        Self {
            inner: Arc::new(Mutex::new(Inner {
                session: None,
                running: false,
                bound_port: None,
                error: None,
                server_name,
                instance_id,
                tls: None,
            })),
            files_root,
        }
    }

    /// 文件互传根目录（只读）。
    pub fn files_root(&self) -> &std::path::Path {
        &self.files_root
    }

    /// 数据目录（TLS 证书所在）。files_root 恒为 `<data_dir>/mobile_files`，
    /// 因此取父目录即数据目录；无父目录时退回当前目录（异常路径，加载证书会失败并显示）。
    pub fn data_dir(&self) -> std::borrow::Cow<'_, std::path::Path> {
        self.files_root
            .parent()
            .map(std::borrow::Cow::Borrowed)
            .unwrap_or_else(|| std::borrow::Cow::Owned(std::path::PathBuf::from(".")))
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn clear_session(&self) {
        self.lock().session = None;
    }

    pub(crate) fn set_running(&self, port: u16) {
        let mut inner = self.lock();
        inner.running = true;
        inner.bound_port = Some(port);
        inner.error = None;
    }

    fn set_stopped(&self) {
        let mut inner = self.lock();
        inner.running = false;
        inner.bound_port = None;
        inner.session = None;
    }

    fn set_error(&self, message: String) {
        let mut inner = self.lock();
        inner.running = false;
        inner.bound_port = None;
        inner.error = Some(message);
        inner.session = None;
    }

    pub(crate) fn is_running(&self) -> bool {
        self.lock().running
    }

    fn bound_port(&self) -> Option<u16> {
        self.lock().bound_port
    }

    pub(crate) fn server_name(&self) -> String {
        self.lock().server_name.clone()
    }

    /// 当前 TLS 身份（含 acceptor 与指纹）；未加载时为 None。
    pub fn tls_identity(&self) -> Option<tls::TlsIdentity> {
        self.lock().tls.clone()
    }

    /// 写入 TLS 身份（成功加载后调用一次；重复调用以最新为准）。
    pub fn set_tls_identity(&self, identity: tls::TlsIdentity) {
        self.lock().tls = Some(identity);
    }

    /// 测试专用：不依赖局域网 IP 探测，直接放置一个活动配对会话。
    #[cfg(test)]
    pub fn start_session_for_test(&self, code: &str) {
        let mut inner = self.lock();
        inner.session = Some(PairingSession {
            id: Uuid::new_v4().simple().to_string(),
            code: code.to_string(),
            expires_at: Instant::now() + Duration::from_secs(PAIRING_TTL_SECS),
            attempts: 0,
            paired: None,
        });
    }
}

/// 后台监听主管：跟随设置启停与端口变更，负责绑定/释放监听。
///
/// 与 Agent HTTP 接入相同的策略：1s 轮询配置、绑定失败 5s 重试（日志限流），
/// 应用退出信号到达时立即停止，不留下悬挂任务。
pub fn spawn_supervisor(db: Arc<Db>, state: MobileSyncState) {
    tauri::async_runtime::spawn(async move {
        run_supervisor(db, state).await;
    });
}

pub(crate) async fn run_supervisor(db: Arc<Db>, state: MobileSyncState) {
    // 状态错误只在变化时记录，避免每个重试周期刷日志。
    let mut last_error: Option<String> = None;
    loop {
        if crate::agents::shutdown_signal::is_set() {
            state.set_stopped();
            tracing::info!("应用退出：手机接入监听停止");
            return;
        }

        let settings = Settings::load(&db).unwrap_or_default();
        if !settings.mobile_sync_enabled {
            if state.is_running() || state.bound_port().is_some() {
                tracing::info!("手机接入已关闭");
            }
            state.set_stopped();
            wait_or_shutdown(Duration::from_secs(1)).await;
            continue;
        }

        let port = settings.mobile_sync_port;
        if state.bound_port() == Some(port) {
            wait_or_shutdown(Duration::from_secs(1)).await;
            continue;
        }

        // TLS 身份（自签证书）只在首次需要时加载一次，之后常驻状态。
        // 加载失败 fail-closed：不回退明文监听，按绑定失败同样的节奏重试。
        let tls = match state.tls_identity() {
            Some(identity) => identity,
            None => match tls::load_or_create(state.data_dir().as_ref()) {
                Ok(identity) => {
                    state.set_tls_identity(identity.clone());
                    identity
                }
                Err(message) => {
                    if last_error.as_deref() != Some(message.as_str()) {
                        tracing::warn!("手机接入 TLS 初始化失败: {message}");
                        last_error = Some(message.clone());
                    }
                    state.set_error(message);
                    wait_or_shutdown(Duration::from_secs(5)).await;
                    continue;
                }
            },
        };

        match server::bind(port).await {
            Ok(listener) => {
                last_error = None;
                state.set_running(port);
                tracing::info!(
                    "手机接入监听 0.0.0.0:{}（TLS-only，仅局域网，需用户开启）",
                    port
                );
                server::serve(listener, db.clone(), state.clone(), port, tls.clone()).await;
                state.set_stopped();
            }
            Err(e) => {
                let message = format!("端口 {port} 绑定失败：{e}");
                // 绑定失败可能含系统错误（地址占用/权限），属于可诊断信息，
                // 不含用户数据；只在错误变化时记录一次，避免日志洪水。
                if last_error.as_deref() != Some(message.as_str()) {
                    tracing::warn!("手机接入{}", message);
                    last_error = Some(message.clone());
                }
                state.set_error(message);
                wait_or_shutdown(Duration::from_secs(5)).await;
            }
        }
    }
}

pub(crate) async fn wait_or_shutdown(duration: Duration) {
    tokio::select! {
        _ = crate::agents::shutdown_signal::wait() => {}
        _ = tokio::time::sleep(duration) => {}
    }
}

/// 设置页状态快照。DB 读取失败不影响监听状态展示；设备列表退化为空。
pub fn status(db: &Db, state: &MobileSyncState) -> MobileSyncStatus {
    let settings = Settings::load(db).unwrap_or_default();
    let lan_ip = detect_lan_ip();
    let devices = list_active_devices(db).unwrap_or_default();

    // 只在快照期间持锁：设备列表/网卡探测在上面完成，避免慢 DB 读阻塞配对请求。
    let (
        running,
        bound_port,
        server_name,
        instance_id,
        error,
        pairing,
        paired_device,
        tls_fingerprint,
    ) = {
        let mut inner = state.lock();

        // 过期会话在这里清理：状态查询是 UI 唯一轮询入口，避免过期码继续可用。
        let now = Instant::now();
        if let Some(session) = inner.session.as_ref() {
            if session.paired.is_none() && now >= session.expires_at {
                inner.session = None;
            }
        }

        let pairing = inner.session.as_ref().and_then(|session| {
            if session.paired.is_some() {
                return None;
            }
            let remaining = session.expires_at.saturating_duration_since(now);
            if remaining.is_zero() {
                return None;
            }
            Some(PairingStatus {
                code: session.code.clone(),
                expires_in_secs: remaining.as_secs(),
            })
        });
        let paired_device = inner
            .session
            .as_ref()
            .and_then(|session| session.paired.clone());

        (
            inner.running,
            inner.bound_port,
            inner.server_name.clone(),
            inner.instance_id.clone(),
            inner.error.clone(),
            pairing,
            paired_device,
            inner
                .tls
                .as_ref()
                .map(|identity| identity.fingerprint().to_string())
                .unwrap_or_default(),
        )
    };

    let port = bound_port.unwrap_or(settings.mobile_sync_port);
    MobileSyncStatus {
        enabled: settings.mobile_sync_enabled,
        running,
        port,
        lan_ip: lan_ip.clone(),
        // v2 起传输为 TLS-only；地址仅用于状态展示，真实连接由二维码里的
        // host/port + tls 指纹驱动。保留 http:// 形式会误导，改为 https://。
        base_url: lan_ip.as_ref().map(|ip| format!("https://{ip}:{port}")),
        server_name,
        fingerprint: fingerprint_of(&instance_id),
        instance_id,
        tls_fingerprint,
        error,
        pairing,
        paired_device,
        devices,
    }
}

/// 开始一次配对：同一时刻只保留一个会话，重新开始会作废旧码。
pub fn start_pairing(db: &Db, state: &MobileSyncState) -> AppResult<PairingOffer> {
    let settings = Settings::load(db).unwrap_or_default();
    if !settings.mobile_sync_enabled {
        return Err(AppError::Validation(
            "请先开启「允许手机连接」，再生成配对码".into(),
        ));
    }
    let lan_ip = detect_lan_ip().ok_or_else(|| {
        AppError::Unavailable("未检测到局域网 IPv4 地址；请确认已连接 Wi-Fi/有线网络后重试".into())
    })?;
    start_pairing_with_lan(db, state, &settings, &lan_ip)
}

/// 已通过开关校验、确定局域网地址后的配对会话创建（生产入口由 [`start_pairing`]
/// 转入；独立成函数是为了测试可注入固定地址与设置，不依赖宿主机网卡）。
pub(crate) fn start_pairing_with_lan(
    db: &Db,
    state: &MobileSyncState,
    settings: &Settings,
    lan_ip: &str,
) -> AppResult<PairingOffer> {
    let (server_name, instance_id, port, code, tls) = {
        let mut inner = state.lock();
        let Some(bound_port) = inner.bound_port else {
            return Err(AppError::Unavailable(
                "手机接入服务尚未就绪，请稍后重试".into(),
            ));
        };
        if bound_port != settings.mobile_sync_port {
            return Err(AppError::Unavailable(
                "手机接入端口正在切换，请稍后重试".into(),
            ));
        }
        // TLS 身份未就绪时不允许配对：二维码必须携带 SPKI 指纹作为信任锚。
        let Some(tls) = inner.tls.clone() else {
            return Err(AppError::Unavailable("TLS 证书尚未就绪，请稍后重试".into()));
        };
        let now = Instant::now();
        let session = PairingSession {
            id: Uuid::new_v4().simple().to_string(),
            code: generate_pairing_code(),
            expires_at: now + Duration::from_secs(PAIRING_TTL_SECS),
            attempts: 0,
            paired: None,
        };
        let code = session.code.clone();
        inner.session = Some(session);
        (
            inner.server_name.clone(),
            inner.instance_id.clone(),
            bound_port,
            code,
            tls,
        )
    };

    let fingerprint = fingerprint_of(&instance_id);
    let tls_fingerprint = tls.fingerprint().to_string();
    let qr_payload = build_pairing_uri(
        lan_ip,
        port,
        &code,
        &server_name,
        &instance_id,
        &fingerprint,
        &tls_fingerprint,
    );

    // 审计：用户主动发起配对（不含配对码与二维码内容）。
    audit_events::pairing_requested(db);

    Ok(PairingOffer {
        code,
        expires_in_secs: PAIRING_TTL_SECS,
        lan_ip: lan_ip.to_string(),
        port,
        server_name,
        instance_id,
        fingerprint,
        tls_fingerprint,
        qr_payload,
    })
}

/// 取消当前配对会话（幂等）。
pub fn cancel_pairing(state: &MobileSyncState) {
    state.clear_session();
}

/// 列出未撤销设备。
pub fn list_active_devices(db: &Db) -> AppResult<Vec<MobileDevice>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, name, platform, created_at, last_seen_at, last_ip, revoked_at
             FROM mobile_devices
             WHERE revoked_at IS NULL
             ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], map_device_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    })
}

/// 撤销设备：令牌立即失效，记录保留用于审计。返回是否命中有效设备。
pub fn revoke_device(db: &Db, device_id: &str) -> AppResult<bool> {
    if device_id.trim().is_empty() {
        return Err(AppError::Validation("设备 ID 不能为空".into()));
    }
    let now = now_iso();
    let revoked = db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE mobile_devices SET revoked_at = ?1
             WHERE id = ?2 AND revoked_at IS NULL",
            rusqlite::params![now, device_id],
        )?;
        Ok(changed > 0)
    })?;
    // 审计：信任变更（高风险事件，写入失败可经诊断 ERROR 告警）。
    if revoked {
        audit_events::device_revoked(db, device_id);
    }
    Ok(revoked)
}

/// 完成配对：由 HTTP 层调用，返回一次性令牌。
///
/// 审计包装：成功落库 → `PAIRING_SUCCEEDED`（高风险），失败 → `PAIRING_FAILED`
/// （reason: invalid_code | too_many | closed）。审计写入失败不影响配对结果。
pub fn complete_pairing(
    db: &Db,
    state: &MobileSyncState,
    request: PairRequest,
    peer_ip: Option<String>,
) -> Result<PairOutcome, PairFailure> {
    let result = complete_pairing_inner(db, state, request, peer_ip.clone());
    match &result {
        Ok(outcome) => audit_events::pairing_succeeded(db, &outcome.device_id),
        Err(failure) => {
            audit_events::pairing_failed(db, pair_failure_reason(failure), peer_ip.as_deref())
        }
    }
    result
}

pub(crate) fn pair_failure_reason(failure: &PairFailure) -> &'static str {
    match failure {
        PairFailure::InvalidCode => "invalid_code",
        PairFailure::TooManyAttempts => "too_many",
        PairFailure::Closed => "closed",
    }
}

/// 配对主体逻辑（审计由 [`complete_pairing`] 包装）。
///
/// 分三段加锁：校验（不持锁做 DB IO）→ 落库 → 回填会话。第二段期间用户取消或
/// 重新生成会话时，落库后的设备会补偿删除，避免出现「已取消但仍被授权」。
pub(crate) fn complete_pairing_inner(
    db: &Db,
    state: &MobileSyncState,
    request: PairRequest,
    peer_ip: Option<String>,
) -> Result<PairOutcome, PairFailure> {
    let code = request.code.trim().to_string();
    let name = sanitize_device_name(&request.device_name);
    let platform = sanitize_platform(&request.platform);
    let device_uid = sanitize_device_uid(&request.device_uid);

    // 0. 关闭开关可能先于监听循环生效（最长 2s 窗口）：以设置为准 fail-closed，
    // 绝不在用户已关闭手机接入后继续签发令牌。
    if !Settings::load(db)
        .map(|settings| settings.mobile_sync_enabled)
        .unwrap_or(false)
    {
        return Err(PairFailure::Closed);
    }

    // 1. 校验码与尝试次数
    let session_id = {
        let mut inner = state.lock();
        let Some(session) = inner.session.as_mut() else {
            return Err(PairFailure::Closed);
        };
        if session.paired.is_some() {
            return Err(PairFailure::Closed);
        }
        if Instant::now() >= session.expires_at {
            inner.session = None;
            return Err(PairFailure::Closed);
        }
        if session.attempts >= MAX_PAIR_ATTEMPTS {
            return Err(PairFailure::TooManyAttempts);
        }
        if !constant_time_eq(&session.code, &code) {
            session.attempts = session.attempts.saturating_add(1);
            if session.attempts >= MAX_PAIR_ATTEMPTS {
                return Err(PairFailure::TooManyAttempts);
            }
            return Err(PairFailure::InvalidCode);
        }
        session.id.clone()
    };

    // 2. 落库：明文令牌不落库，只保存 SHA-256 哈希
    let token = generate_device_token();
    let token_hash = hash_token(&token);
    let device_id = Uuid::new_v4().to_string();
    let paired_at = now_iso();
    let server_name = state.lock().server_name.clone();
    let last_ip = peer_ip.filter(|ip| !ip.is_empty());

    let inserted = db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO mobile_devices
               (id, name, platform, token_hash, created_at, last_seen_at, last_ip, revoked_at, device_uid)
             VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, NULL, ?7)",
            rusqlite::params![
                device_id,
                name,
                platform,
                token_hash,
                paired_at,
                last_ip,
                if device_uid.is_empty() {
                    None
                } else {
                    Some(device_uid.as_str())
                }
            ],
        )?;
        Ok(())
    });
    if let Err(e) = inserted {
        tracing::warn!("手机配对写入设备失败: {e}");
        return Err(PairFailure::Closed);
    }

    // 3. 回填会话；若会话已被取消/替换，撤销刚落库的设备（补偿）
    let notice = PairedNotice {
        device_id: device_id.clone(),
        name: name.clone(),
        platform: platform.clone(),
        paired_at: paired_at.clone(),
    };
    let accepted = {
        let mut inner = state.lock();
        match inner.session.as_mut() {
            Some(session) if session.id == session_id && session.paired.is_none() => {
                session.paired = Some(notice);
                // 成功即作废配对码（单次使用）
                session.code.clear();
                true
            }
            _ => false,
        }
    };
    if !accepted {
        let _ = db.with_conn(|conn| {
            conn.execute(
                "DELETE FROM mobile_devices WHERE id = ?1",
                rusqlite::params![device_id],
            )?;
            Ok(())
        });
        return Err(PairFailure::Closed);
    }

    // 4. 同一安装重新配对：撤销该安装此前的有效授权，列表只保留最新一条。
    //    放在会话回填之后执行——若会话已被取消/替换，上面只补偿删除本次新行，
    //    不会误伤此前仍有效的旧授权。撤销失败不让配对失败：新令牌已签发，
    //    下一轮同 uid 配对会继续收敛旧记录。
    if !device_uid.is_empty() {
        if let Err(e) = db.with_conn(|conn| {
            conn.execute(
                "UPDATE mobile_devices SET revoked_at = ?1
                 WHERE device_uid = ?2 AND id <> ?3 AND revoked_at IS NULL",
                rusqlite::params![paired_at, device_uid, device_id],
            )?;
            Ok(())
        }) {
            tracing::warn!("手机重新配对撤销旧授权失败: {e}");
        }
    }

    // last_ip 已在插入时记录配对来源；后续 ping 会刷新 last_seen_at。

    Ok(PairOutcome {
        token,
        device_id,
        server_name,
        api_version: API_VERSION,
        paired_at,
    })
}

/// 校验设备令牌并刷新最近连接时间。令牌无效/已撤销返回 `None`。
///
/// 鉴权失败（格式非法或未知/已撤销令牌）写 `AUTH_FAILED` 审计事件；
/// 成功鉴权是常态轮询路径，**不写**审计，避免事件表被心跳淹没。
pub fn authenticate_device(
    db: &Db,
    token: &str,
    peer_ip: Option<&str>,
) -> AppResult<Option<MobileDevice>> {
    let token = token.trim();
    // 令牌固定 64 位十六进制；格式不符直接拒绝，避免无意义的哈希查询。
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        audit_events::auth_failed(db, peer_ip);
        return Ok(None);
    }
    let hash = hash_token(token);
    let device = db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, name, platform, created_at, last_seen_at, last_ip, revoked_at
             FROM mobile_devices
             WHERE token_hash = ?1 AND revoked_at IS NULL",
        )?;
        stmt.query_row(rusqlite::params![hash], map_device_row)
            .optional()
            .map_err(AppError::from)
    })?;

    if let Some(device) = device.as_ref() {
        let now = now_iso();
        let ip = peer_ip.unwrap_or("").to_string();
        let _ = db.with_conn(|conn| {
            if ip.is_empty() {
                conn.execute(
                    "UPDATE mobile_devices SET last_seen_at = ?1 WHERE id = ?2",
                    rusqlite::params![now, device.id],
                )?;
            } else {
                conn.execute(
                    "UPDATE mobile_devices SET last_seen_at = ?1, last_ip = ?2 WHERE id = ?3",
                    rusqlite::params![now, ip, device.id],
                )?;
            }
            Ok(())
        });
    } else {
        audit_events::auth_failed(db, peer_ip);
    }
    Ok(device)
}

pub(crate) fn map_device_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MobileDevice> {
    Ok(MobileDevice {
        id: row.get(0)?,
        name: row.get(1)?,
        platform: row.get(2)?,
        created_at: row.get(3)?,
        last_seen_at: row.get(4)?,
        last_ip: row.get(5)?,
        revoked_at: row.get(6)?,
    })
}

/// 检测用于二维码/状态展示的局域网 IPv4。
///
/// v0.16.1（2026-11-13）：原先用 UDP connect 默认路由取源地址，TUN 代理
///（Clash/Meta fake-ip 198.18.0.0/15）环境会把虚拟网卡地址当「局域网地址」，
/// 二维码 host 对手机不可达、扫码配对主路径失效。改为枚举本机全部单播 IPv4
/// 后由 [`pick_lan_ip`] 纯函数选择；选择失败返回 None——宁可拒绝生成二维码，
/// 也不给不可达地址（fail-closed）。
pub fn detect_lan_ip() -> Option<String> {
    pick_lan_ip(&enumerate_ipv4_candidates())
}

/// 从候选地址中选择最合适的局域网 IPv4（纯函数，可单测）。
///
/// 过滤：回环 / 未指定 / 链路本地（169.254/16）/ 198.18.0.0-15（RFC 2544 benchmark，
/// TUN fake-ip 网段）。
/// 优先级：192.168/16 > 10/8 > 172.16/12 > 其他私网（CGNAT 100.64/10）> 其他；
/// 同优先级内主机位为 `.1` 结尾者靠后（x.x.x.1 惯例是网关/虚拟网卡 host 侧）；
/// 同分并列保持枚举顺序（首个优先），同一组地址的选取结果可复现。
pub(crate) fn pick_lan_ip(candidates: &[String]) -> Option<String> {
    let mut best: Option<(u8, bool, Ipv4Addr)> = None;
    for raw in candidates {
        let Ok(ip) = raw.trim().parse::<Ipv4Addr>() else {
            continue;
        };
        if ip.is_loopback() || ip.is_unspecified() || ip.is_link_local() {
            continue;
        }
        let octets = ip.octets();
        // 198.18.0.0/15：RFC 2544 基准测试网段，Clash/Meta 等 TUN fake-ip 常用，
        // 局域网设备不可达。
        if octets[0] == 198 && (octets[1] == 18 || octets[1] == 19) {
            continue;
        }
        let priority = if octets[0] == 192 && octets[1] == 168 {
            0u8
        } else if octets[0] == 10 {
            1
        } else if octets[0] == 172 && (16..=31).contains(&octets[1]) {
            2
        } else if octets[0] == 100 && (octets[1] & 0b1100_0000) == 0b0100_0000 {
            // 100.64.0.0/10 运营商级 NAT（Tailscale 等虚拟组网常用）
            3
        } else {
            4
        };
        let gateway_like = octets[3] == 1;
        let better = match best {
            None => true,
            Some((best_priority, best_gateway_like, _)) => {
                priority < best_priority
                    || (priority == best_priority && best_gateway_like && !gateway_like)
            }
        };
        if better {
            best = Some((priority, gateway_like, ip));
        }
    }
    best.map(|(_, _, ip)| ip.to_string())
}

/// 枚举本机全部单播 IPv4 地址（只取 Up 状态适配器）。
///
/// Windows 实现：iphlpapi `GetAdaptersAddresses`（跳过 anycast/multicast/DNS 列表），
/// 遍历适配器链表与其单播地址链表；回环/隧道/虚拟网卡地址交给 [`pick_lan_ip`] 按地址段过滤。
#[cfg(windows)]
pub(crate) fn ipv4_from_sockaddr_in(
    sockaddr: &windows_sys::Win32::Networking::WinSock::SOCKADDR_IN,
) -> Option<Ipv4Addr> {
    use windows_sys::Win32::Networking::WinSock::AF_INET;

    if sockaddr.sin_family != AF_INET as u16 {
        return None;
    }
    // SOCKADDR_IN 的前两个字节是 sin_port；IPv4 地址在 sin_addr 联合体里。
    // 直接按 in_addr 的字节视图取值，不依赖 SOCKADDR.sa_data 的固定偏移，也不做
    // 主机/网络字节序猜测：s_b1..s_b4 就是网络序的四个地址字节。
    let addr = unsafe { sockaddr.sin_addr.S_un.S_un_b };
    let ip = Ipv4Addr::new(addr.s_b1, addr.s_b2, addr.s_b3, addr.s_b4);
    // 0.0.0.0 是“未指定地址”，不能作为二维码 host；回环/链路本地交给 pick_lan_ip。
    if ip.is_unspecified() {
        None
    } else {
        Some(ip)
    }
}
