use super::*;

fn test_state(db: &Db) -> MobileSyncState {
    db.set_setting("mobile_sync_enabled", serde_json::json!(true))
        .unwrap();
    let state = MobileSyncState::new(
        db,
        std::env::temp_dir().join("taskdock-mobile-files-state-test"),
    );
    state.set_running(47822);
    // TLS 身份用真实自签证书（一次性生成后由测试目录缓存），保证
    // start_pairing / 二维码路径按生产逻辑走通。
    let tls_dir = std::env::temp_dir().join("taskdock-mobile-tls-state-test");
    let identity = tls::load_or_create(&tls_dir).expect("测试 TLS 身份");
    state.set_tls_identity(identity);
    state
}

fn start_session(state: &MobileSyncState) -> PairingOffer {
    // 测试环境不保证有局域网 IP：直接读取状态里的实例信息构造 offer，
    // 避免依赖宿主机网络。
    let mut inner = state.lock();
    let now = Instant::now();
    let code = generate_pairing_code();
    inner.session = Some(PairingSession {
        id: Uuid::new_v4().simple().to_string(),
        code: code.clone(),
        expires_at: now + Duration::from_secs(PAIRING_TTL_SECS),
        attempts: 0,
        paired: None,
    });
    let tls_fingerprint = inner
        .tls
        .as_ref()
        .map(|identity| identity.fingerprint().to_string())
        .unwrap_or_default();
    let (server_name, instance_id) = (inner.server_name.clone(), inner.instance_id.clone());
    let display_fingerprint = fingerprint_of(&instance_id);
    let qr_payload = build_pairing_uri(
        "192.0.2.10",
        47822,
        &code,
        &server_name,
        &instance_id,
        &display_fingerprint,
        &tls_fingerprint,
    );
    PairingOffer {
        code,
        expires_in_secs: PAIRING_TTL_SECS,
        lan_ip: "192.0.2.10".into(),
        port: 47822,
        server_name: server_name.to_string(),
        instance_id: instance_id.to_string(),
        fingerprint: display_fingerprint,
        tls_fingerprint,
        qr_payload,
    }
}

#[test]
fn pairing_code_is_always_six_digits() {
    for _ in 0..200 {
        let code = generate_pairing_code();
        assert_eq!(code.len(), 6);
        assert!(code.bytes().all(|b| b.is_ascii_digit()));
        assert!(code.parse::<u32>().unwrap() < 1_000_000);
    }
}

fn ips(values: &[&str]) -> Vec<String> {
    values.iter().map(|v| v.to_string()).collect()
}

#[cfg(windows)]
fn sockaddr_in_from_octets(
    octets: [u8; 4],
) -> windows_sys::Win32::Networking::WinSock::SOCKADDR_IN {
    use windows_sys::Win32::Networking::WinSock::{AF_INET, IN_ADDR_0_0, SOCKADDR_IN};

    let mut sin: SOCKADDR_IN = unsafe { std::mem::zeroed() };
    sin.sin_family = AF_INET as u16;
    unsafe {
        sin.sin_addr.S_un.S_un_b = IN_ADDR_0_0 {
            s_b1: octets[0],
            s_b2: octets[1],
            s_b3: octets[2],
            s_b4: octets[3],
        };
    }
    sin
}

#[cfg(windows)]
#[test]
fn windows_sockaddr_in_reads_address_not_port_bytes() {
    // SOCKADDR_IN 的前两字节是端口；必须从 sin_addr 读地址，否则 192.168.5.6
    // 会被读成 0.0.192.168（上一轮真实设备二维码异常的直接根因）。
    assert_eq!(
        std::mem::size_of::<windows_sys::Win32::Networking::WinSock::SOCKADDR_IN>(),
        16
    );
    for (octets, expected) in [
        ([192, 168, 5, 6], "192.168.5.6"),
        ([10, 0, 0, 8], "10.0.0.8"),
        ([172, 20, 1, 7], "172.20.1.7"),
    ] {
        assert_eq!(
            ipv4_from_sockaddr_in(&sockaddr_in_from_octets(octets))
                .map(|ip| ip.to_string())
                .as_deref(),
            Some(expected)
        );
    }
}

#[cfg(windows)]
#[test]
fn windows_sockaddr_in_rejects_unspecified_and_non_ipv4() {
    assert_eq!(
        ipv4_from_sockaddr_in(&sockaddr_in_from_octets([0, 0, 0, 0])),
        None
    );
    let mut sin = sockaddr_in_from_octets([192, 168, 5, 6]);
    sin.sin_family = 23; // AF_INET6，不是 IPv4
    assert_eq!(ipv4_from_sockaddr_in(&sin), None);
}

#[cfg(windows)]
#[test]
fn windows_sockaddr_in_candidates_feed_pick_lan_ip() {
    let candidates: Vec<String> = [
        sockaddr_in_from_octets([198, 18, 0, 1]),  // TUN fake-ip
        sockaddr_in_from_octets([100, 64, 3, 9]),  // CGNAT
        sockaddr_in_from_octets([192, 168, 5, 1]), // 网关样地址
        sockaddr_in_from_octets([192, 168, 5, 6]), // 真实 WLAN 主机
        sockaddr_in_from_octets([172, 20, 1, 7]),
    ]
    .iter()
    .filter_map(ipv4_from_sockaddr_in)
    .map(|ip| ip.to_string())
    .collect();

    assert_eq!(pick_lan_ip(&candidates).as_deref(), Some("192.168.5.6"));
}

#[cfg(windows)]
#[test]
fn windows_sockaddr_in_no_valid_ipv4_yields_none() {
    let candidates: Vec<String> = [
        sockaddr_in_from_octets([0, 0, 0, 0]),
        sockaddr_in_from_octets([198, 18, 0, 1]),
        sockaddr_in_from_octets([127, 0, 0, 1]),
    ]
    .iter()
    .filter_map(ipv4_from_sockaddr_in)
    .map(|ip| ip.to_string())
    .collect();

    assert_eq!(pick_lan_ip(&candidates), None);
}

#[test]
fn pick_lan_ip_prefers_wlan_over_tun_fake_ip() {
    // TUN + WLAN：fake-ip 网段被过滤，选真实 WLAN 地址
    assert_eq!(
        pick_lan_ip(&ips(&["198.18.0.1", "192.168.5.6"])).as_deref(),
        Some("192.168.5.6")
    );
}

#[test]
fn pick_lan_ip_tun_only_yields_none() {
    // TUN-only（fake-ip + 基准网段全覆盖）+ 噪声地址：宁选 None 不给不可达地址
    assert_eq!(
        pick_lan_ip(&ips(&[
            "198.18.0.1",
            "198.19.200.7",
            "127.0.0.1",
            "169.254.10.5",
            "0.0.0.0",
        ])),
        None
    );
}

#[test]
fn pick_lan_ip_handles_multiple_virtual_adapters() {
    // 多虚拟网卡：TUN fake-ip + CGNAT 组网 + WLAN 网关 + WLAN 主机
    assert_eq!(
        pick_lan_ip(&ips(&[
            "198.18.0.1",
            "100.64.3.9",
            "192.168.5.1",
            "192.168.5.6",
            "172.20.1.4",
        ]))
        .as_deref(),
        Some("192.168.5.6")
    );
}

#[test]
fn pick_lan_ip_without_candidates_is_none() {
    assert_eq!(pick_lan_ip(&ips(&[])), None);
    // 非法值被忽略而非 panic
    assert_eq!(pick_lan_ip(&ips(&["not-an-ip", "999.1.1.1", ""])), None);
}

#[test]
fn pick_lan_ip_follows_private_network_priority() {
    // 192.168/16 > 10/8 > 172.16/12 > CGNAT 100.64/10
    assert_eq!(
        pick_lan_ip(&ips(&["10.0.3.7", "192.168.1.23"])).as_deref(),
        Some("192.168.1.23")
    );
    assert_eq!(
        pick_lan_ip(&ips(&["172.16.0.5", "10.1.2.3"])).as_deref(),
        Some("10.1.2.3")
    );
    assert_eq!(
        pick_lan_ip(&ips(&["100.64.1.5", "172.20.3.4"])).as_deref(),
        Some("172.20.3.4")
    );
}

#[test]
fn pick_lan_ip_avoids_gateway_like_host_address() {
    // 同优先级内 .1 结尾（网关/虚拟网卡 host 侧）靠后，且与枚举顺序无关
    assert_eq!(
        pick_lan_ip(&ips(&["192.168.5.1", "192.168.5.6"])).as_deref(),
        Some("192.168.5.6")
    );
    assert_eq!(
        pick_lan_ip(&ips(&["192.168.5.6", "192.168.5.1"])).as_deref(),
        Some("192.168.5.6")
    );
    // 只有 .1 时仍然可用（不因惯例而拒绝唯一候选）
    assert_eq!(
        pick_lan_ip(&ips(&["192.168.5.1"])).as_deref(),
        Some("192.168.5.1")
    );
}

#[test]
fn pick_lan_ip_keeps_enumeration_order_for_equal_candidates() {
    // 同档并列保持首见顺序（可复现）
    assert_eq!(
        pick_lan_ip(&ips(&["203.0.113.7", "8.8.8.8"])).as_deref(),
        Some("203.0.113.7")
    );
}

#[test]
fn pick_lan_ip_filters_loopback_link_local_and_tun_noise() {
    assert_eq!(
        pick_lan_ip(&ips(&[
            "127.0.0.1",
            "169.254.9.9",
            "198.18.0.1",
            "192.168.7.8"
        ]))
        .as_deref(),
        Some("192.168.7.8")
    );
}

#[test]
fn pairing_uri_is_stable_and_percent_encodes_display_name() {
    let tls_fp = "a".repeat(64);
    let uri = build_pairing_uri(
        "192.168.1.10",
        47822,
        "042913",
        "我的 台式机",
        "abc123def456",
        "1A2B3C4D",
        &tls_fp,
    );
    assert_eq!(
        uri,
        format!(
            "taskdock://pair?v=2&host=192.168.1.10&port=47822&code=042913&\
                 name=%E6%88%91%E7%9A%84%20%E5%8F%B0%E5%BC%8F%E6%9C%BA&instance=abc123def456&\
                 fp=1A2B3C4D&tls={tls_fp}"
        )
    );
}

#[test]
fn pairing_offer_embeds_tls_fingerprint_in_qr_payload() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);
    let offer = start_session(&state);
    assert_eq!(offer.tls_fingerprint.len(), 64);
    assert!(offer
        .qr_payload
        .contains(&format!("tls={}", offer.tls_fingerprint)));
    assert!(offer.qr_payload.contains("v=2"));
}

#[test]
fn token_hash_is_sha256_and_never_equals_token() {
    let token = generate_device_token();
    assert_eq!(token.len(), 64);
    assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));
    let hash = hash_token(&token);
    assert_eq!(hash.len(), 64);
    assert_ne!(hash, token);
    assert_eq!(hash, hash_token(&token));
}

#[test]
fn pairing_succeeds_once_and_rejects_replay() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);
    let offer = start_session(&state);

    let outcome = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: offer.code.clone(),
            device_name: "Pixel 9".into(),
            platform: "android".into(),
            device_uid: String::new(),
        },
        Some("192.168.1.20".into()),
    )
    .unwrap();
    assert_eq!(outcome.api_version, API_VERSION);
    assert_eq!(outcome.token.len(), 64);

    // 同一配对码不能再次使用
    let replay = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: offer.code.clone(),
            device_name: "Pixel 9".into(),
            platform: "android".into(),
            device_uid: String::new(),
        },
        None,
    );
    assert_eq!(replay.unwrap_err(), PairFailure::Closed);

    // 只有哈希落库，明文令牌查不到
    let count: i64 = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM mobile_devices WHERE token_hash = ?1",
                rusqlite::params![outcome.token],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, 0);

    let devices = list_active_devices(&db).unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].name, "Pixel 9");
    assert_eq!(devices[0].last_ip.as_deref(), Some("192.168.1.20"));
    assert_eq!(
        devices[0].last_seen_at.as_deref(),
        Some(outcome.paired_at.as_str()),
        "配对成功即记录首次连接时间，避免桌面端显示「尚未连接」"
    );

    // 令牌可鉴权，撤销后立即失效
    assert!(
        authenticate_device(&db, &outcome.token, Some("192.168.1.21"))
            .unwrap()
            .is_some()
    );
    assert!(revoke_device(&db, &outcome.device_id).unwrap());
    assert!(authenticate_device(&db, &outcome.token, None)
        .unwrap()
        .is_none());
    assert!(list_active_devices(&db).unwrap().is_empty());
}

#[test]
fn device_uid_requires_safe_8_to_64_chars() {
    let uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
    assert_eq!(sanitize_device_uid(""), "");
    assert_eq!(sanitize_device_uid("short"), "");
    assert_eq!(sanitize_device_uid("bad uid with spaces"), "");
    assert_eq!(sanitize_device_uid("bad/uid"), "");
    assert_eq!(sanitize_device_uid(&format!("  {uuid}  ")), uuid);
    assert_eq!(sanitize_device_uid(&"a".repeat(65)), "");
}

#[test]
fn pair_request_without_device_uid_deserializes_for_legacy_clients() {
    let request: PairRequest = serde_json::from_str(
        r#"{"code":"482913","device_name":"Android 手机","platform":"android"}"#,
    )
    .unwrap();
    assert_eq!(request.code, "482913");
    assert_eq!(sanitize_device_uid(&request.device_uid), "");
}

#[test]
fn repairing_same_device_uid_replaces_previous_authorization() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);
    let device_uid = "0f8fad5b-d9cb-469f-a165-70867728950e";

    let first_offer = start_session(&state);
    let first = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: first_offer.code,
            device_name: "Android 手机".into(),
            platform: "android".into(),
            device_uid: device_uid.into(),
        },
        Some("192.168.1.20".into()),
    )
    .unwrap();
    assert_eq!(list_active_devices(&db).unwrap().len(), 1);

    let second_offer = start_session(&state);
    let second = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: second_offer.code,
            device_name: "Android 手机".into(),
            platform: "android".into(),
            device_uid: device_uid.into(),
        },
        Some("192.168.1.21".into()),
    )
    .unwrap();

    let devices = list_active_devices(&db).unwrap();
    assert_eq!(devices.len(), 1, "同一安装重新配对后只保留一条有效授权");
    assert_eq!(devices[0].id, second.device_id);
    // 旧令牌立即失效，新令牌可用。
    assert!(authenticate_device(&db, &first.token, None)
        .unwrap()
        .is_none());
    assert!(authenticate_device(&db, &second.token, None)
        .unwrap()
        .is_some());
    // 旧记录是软删除，保留审计历史而不是物理删除。
    let revoked: i64 = db
        .with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM mobile_devices
                     WHERE id = ?1 AND revoked_at IS NOT NULL AND device_uid = ?2",
                rusqlite::params![first.device_id, device_uid],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(revoked, 1);
}

#[test]
fn legacy_pairing_without_device_uid_keeps_adding_rows() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);

    for _ in 0..2 {
        let offer = start_session(&state);
        complete_pairing(
            &db,
            &state,
            PairRequest {
                code: offer.code,
                device_name: "旧版手机".into(),
                platform: "android".into(),
                device_uid: String::new(),
            },
            None,
        )
        .unwrap();
    }

    // 旧客户端没有安装标识，无法安全判定是否为同一台设备，保持原行为。
    assert_eq!(list_active_devices(&db).unwrap().len(), 2);
}

#[test]
fn legacy_device_row_without_last_seen_at_falls_back_to_paired_time() {
    // 旧版本配对时 last_seen_at 写 NULL，手机配对后不主动 ping，桌面端一直显示「尚未连接」。
    // 读取时以 created_at（配对成功时间）补齐，旧记录无需重新配对即可恢复「最近连接」。
    let db = Db::open_in_memory().unwrap();
    let paired_at = "2026-12-26T06:53:03Z";
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO mobile_devices
               (id, name, platform, token_hash, created_at, last_seen_at, last_ip, revoked_at)
             VALUES ('legacy-device', 'Android 手机', 'android', 'legacy-hash', ?1, NULL, '192.168.0.103', NULL)",
            rusqlite::params![paired_at],
        )?;
        Ok(())
    })
    .unwrap();

    let devices = list_active_devices(&db).unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].last_seen_at.as_deref(), Some(paired_at));
}

#[test]
fn wrong_code_locks_session_after_max_attempts() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);
    let _offer = start_session(&state);

    for attempt in 1..MAX_PAIR_ATTEMPTS {
        let failure = complete_pairing(
            &db,
            &state,
            PairRequest {
                code: "000000".into(),
                device_name: String::new(),
                platform: String::new(),
                device_uid: String::new(),
            },
            None,
        );
        assert_eq!(
            failure.unwrap_err(),
            PairFailure::InvalidCode,
            "第 {attempt} 次"
        );
    }
    let last = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: "000000".into(),
            device_name: String::new(),
            platform: String::new(),
            device_uid: String::new(),
        },
        None,
    );
    assert_eq!(last.unwrap_err(), PairFailure::TooManyAttempts);
}

#[test]
fn expired_session_is_closed_before_db_write() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);
    let offer = start_session(&state);
    {
        let mut inner = state.lock();
        inner.session.as_mut().unwrap().expires_at = Instant::now();
    }
    let failure = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: offer.code,
            device_name: "晚到的手机".into(),
            platform: "android".into(),
            device_uid: String::new(),
        },
        None,
    );
    assert_eq!(failure.unwrap_err(), PairFailure::Closed);
    assert!(list_active_devices(&db).unwrap().is_empty());
}

#[test]
fn cancelling_during_pair_write_is_compensated() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);
    let offer = start_session(&state);
    // 模拟并发取消：请求已通过校验后会话被替换
    let mut inner = state.lock();
    inner.session = None;
    drop(inner);

    let failure = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: offer.code,
            device_name: "被取消的设备".into(),
            platform: "android".into(),
            device_uid: String::new(),
        },
        None,
    );
    assert_eq!(failure.unwrap_err(), PairFailure::Closed);
    assert!(list_active_devices(&db).unwrap().is_empty());
}

#[test]
fn disabled_setting_rejects_pairing_even_with_active_session() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);
    let offer = start_session(&state);
    db.set_setting("mobile_sync_enabled", serde_json::json!(false))
        .unwrap();

    let failure = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: offer.code,
            device_name: "关闭后到达的手机".into(),
            platform: "android".into(),
            device_uid: String::new(),
        },
        None,
    );
    assert_eq!(failure.unwrap_err(), PairFailure::Closed);
    assert!(list_active_devices(&db).unwrap().is_empty());
}

#[test]
fn device_name_and_platform_are_sanitized() {
    assert_eq!(sanitize_device_name("  \u{0007}  "), "Android 设备");
    assert_eq!(sanitize_device_name("Pixel\n9"), "Pixel9");
    assert_eq!(sanitize_platform("ANDROID 16!"), "android16");
}

// ── 安全审计（security_audit_log v82）────────────────────────────

fn audit_rows(
    db: &Db,
) -> Vec<(
    String,
    Option<String>,
    Option<String>,
    String,
    Option<String>,
)> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT event_type, subject, reason_code, result, correlation_id
                 FROM security_audit_log ORDER BY created_at, id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })?;
        let out: Vec<_> = rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(AppError::from)?;
        Ok(out)
    })
    .unwrap()
}

#[test]
fn pairing_lifecycle_writes_audit_events() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);

    // 1. 发起配对（注入固定地址，不依赖宿主机网卡）
    let offer = start_pairing_with_lan(
        &db,
        &state,
        &Settings::load(&db).unwrap_or_default(),
        "192.0.2.10",
    )
    .unwrap();
    assert_eq!(audit_rows(&db)[0].0, audit_events::EVENT_PAIRING_REQUESTED);

    // 2. 配对成功：subject 是库内新设备 UUID（高风险事件）
    let outcome = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: offer.code.clone(),
            device_name: "Pixel 9".into(),
            platform: "android".into(),
            device_uid: String::new(),
        },
        Some("203.0.113.55".into()),
    )
    .unwrap();
    let rows = audit_rows(&db);
    let succeeded = rows
        .iter()
        .find(|r| r.0 == audit_events::EVENT_PAIRING_SUCCEEDED)
        .unwrap();
    assert_eq!(succeeded.1.as_deref(), Some(outcome.device_id.as_str()));
    assert_eq!(succeeded.3, audit_events::RESULT_OK);

    // 3. 配对码错误 → invalid_code（subject 是 /24 网段，不是完整 IP）
    let next_offer = start_pairing_with_lan(
        &db,
        &state,
        &Settings::load(&db).unwrap_or_default(),
        "192.0.2.10",
    )
    .unwrap();
    let failure = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: "000000".into(),
            device_name: String::new(),
            platform: String::new(),
            device_uid: String::new(),
        },
        Some("203.0.113.55".into()),
    );
    assert_eq!(failure.unwrap_err(), PairFailure::InvalidCode);
    let rows = audit_rows(&db);
    let failed = rows
        .iter()
        .find(|r| {
            r.0 == audit_events::EVENT_PAIRING_FAILED && r.2.as_deref() == Some("invalid_code")
        })
        .unwrap();
    assert_eq!(failed.1.as_deref(), Some("203.0.113.0/24"));

    // 4. 尝试次数耗尽 → too_many
    for _ in 1..MAX_PAIR_ATTEMPTS {
        let _ = complete_pairing(
            &db,
            &state,
            PairRequest {
                code: "000000".into(),
                device_name: String::new(),
                platform: String::new(),
                device_uid: String::new(),
            },
            Some("203.0.113.55".into()),
        );
    }
    let rows = audit_rows(&db);
    assert!(rows
        .iter()
        .any(|r| r.0 == audit_events::EVENT_PAIRING_FAILED && r.2.as_deref() == Some("too_many")));

    // 5. 会话已用尽/取消 → closed（作废旧码后重放旧码）
    let _ = start_pairing_with_lan(
        &db,
        &state,
        &Settings::load(&db).unwrap_or_default(),
        "192.0.2.10",
    );
    state.clear_session();
    let failure = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: next_offer.code,
            device_name: String::new(),
            platform: String::new(),
            device_uid: String::new(),
        },
        None,
    );
    assert_eq!(failure.unwrap_err(), PairFailure::Closed);
    let rows = audit_rows(&db);
    assert!(rows
        .iter()
        .any(|r| r.0 == audit_events::EVENT_PAIRING_FAILED
                && r.2.as_deref() == Some("closed")
                // 无来源地址时不编造 subject
                && r.1.is_none()));

    // 审计失败不影响业务结果：成功配对已在上游断言（outcome 正常返回）。
    assert!(
        audit_rows(&db)
            .iter()
            .filter(|r| r.0 == audit_events::EVENT_PAIRING_SUCCEEDED)
            .count()
            == 1
    );
}

#[test]
fn revocation_and_auth_failures_write_audit_events() {
    let db = Db::open_in_memory().unwrap();
    let state = test_state(&db);
    let offer = start_pairing_with_lan(
        &db,
        &state,
        &Settings::load(&db).unwrap_or_default(),
        "192.0.2.10",
    )
    .unwrap();
    let outcome = complete_pairing(
        &db,
        &state,
        PairRequest {
            code: offer.code,
            device_name: "Pixel 9".into(),
            platform: "android".into(),
            device_uid: String::new(),
        },
        Some("203.0.113.55".into()),
    )
    .unwrap();

    // 成功鉴权（常态轮询）不写审计
    assert!(
        authenticate_device(&db, &outcome.token, Some("203.0.113.55"))
            .unwrap()
            .is_some()
    );
    let before = audit_rows(&db).len();

    // 未知令牌 → AUTH_FAILED，subject 是 /24 网段
    assert!(
        authenticate_device(&db, &"b".repeat(64), Some("203.0.113.66"))
            .unwrap()
            .is_none()
    );
    let rows = audit_rows(&db);
    assert_eq!(rows.len(), before + 1);
    let auth = rows.last().unwrap();
    assert_eq!(auth.0, audit_events::EVENT_AUTH_FAILED);
    assert_eq!(auth.1.as_deref(), Some("203.0.113.0/24"));
    assert_eq!(auth.2.as_deref(), Some("unauthorized"));
    assert_eq!(auth.3, audit_events::RESULT_DENIED);

    // 格式非法令牌同样 AUTH_FAILED
    assert!(
        authenticate_device(&db, "not-a-token", Some("203.0.113.66"))
            .unwrap()
            .is_none()
    );
    assert_eq!(audit_rows(&db).len(), before + 2);

    // 撤销命中 → DEVICE_REVOKED（subject=库内 UUID）
    assert!(revoke_device(&db, &outcome.device_id).unwrap());
    let rows = audit_rows(&db);
    let revoked = rows
        .iter()
        .find(|r| r.0 == audit_events::EVENT_DEVICE_REVOKED)
        .unwrap();
    assert_eq!(revoked.1.as_deref(), Some(outcome.device_id.as_str()));

    // 撤销未命中（重复撤销）不重复写审计
    assert!(!revoke_device(&db, &outcome.device_id).unwrap());
    assert_eq!(
        audit_rows(&db)
            .iter()
            .filter(|r| r.0 == audit_events::EVENT_DEVICE_REVOKED)
            .count(),
        1
    );
}
