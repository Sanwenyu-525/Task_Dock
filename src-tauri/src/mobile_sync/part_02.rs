use super::*;

#[cfg(windows)]
pub(crate) fn enumerate_ipv4_candidates() -> Vec<String> {
    use std::mem::size_of;
    use std::ptr::null_mut;

    use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
        GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};

    const FAMILY: u32 = AF_INET as u32;
    const FLAGS: u32 = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;

    let mut size: u32 = 0;
    // 第一次调用探测所需缓冲区大小（预期 ERROR_BUFFER_OVERFLOW 并回填 size）。
    let probe =
        unsafe { GetAdaptersAddresses(FAMILY, FLAGS, std::ptr::null(), null_mut(), &mut size) };
    if probe != ERROR_BUFFER_OVERFLOW || size == 0 {
        return Vec::new();
    }
    // 不能用 Vec<u8>：IP_ADAPTER_ADDRESSES_LH 含指针字段，缓冲区必须至少按指针宽度
    // 对齐。按 u64 分配后再 cast，避免 UB/未对齐读取；多出来的尾部字节不影响 API。
    let words = (size as usize + size_of::<u64>() - 1) / size_of::<u64>();
    let mut buffer = vec![0u64; words];
    let result = unsafe {
        GetAdaptersAddresses(
            FAMILY,
            FLAGS,
            std::ptr::null(),
            buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>(),
            &mut size,
        )
    };
    if result != NO_ERROR {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut adapter = buffer.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
    while !adapter.is_null() {
        let adapter_ref = unsafe { &*adapter };
        // OperStatus == 1 即 IfOperStatusUp（不引入 Ndis 常量之外的比较语义）。
        if adapter_ref.OperStatus == IfOperStatusUp {
            let mut unicast = adapter_ref.FirstUnicastAddress;
            while !unicast.is_null() {
                let entry = unsafe { &*unicast };
                let sockaddr = entry.Address.lpSockaddr;
                if !sockaddr.is_null()
                    && entry.Address.iSockaddrLength as usize >= size_of::<SOCKADDR_IN>()
                {
                    let sin = unsafe { &*(sockaddr.cast::<SOCKADDR_IN>()) };
                    if let Some(ip) = ipv4_from_sockaddr_in(sin) {
                        out.push(ip.to_string());
                    }
                }
                unicast = entry.Next;
            }
        }
        adapter = adapter_ref.Next;
    }
    out
}

/// 非 Windows：退回默认路由源地址单候选（过滤与选择逻辑与 Windows 相同）。
#[cfg(not(windows))]
pub(crate) fn enumerate_ipv4_candidates() -> Vec<String> {
    let Ok(socket) = UdpSocket::bind("0.0.0.0:0") else {
        return Vec::new();
    };
    if socket.connect("8.8.8.8:80").is_err() {
        return Vec::new();
    }
    let Ok(addr) = socket.local_addr() else {
        return Vec::new();
    };
    match addr.ip() {
        std::net::IpAddr::V4(v4)
            if !v4.is_loopback() && !v4.is_unspecified() && !v4.is_link_local() =>
        {
            vec![v4.to_string()]
        }
        _ => Vec::new(),
    }
}

/// 二维码内容：手机端扫码后可直接解析，也可退回手动输入。
///
/// 固定字段顺序便于测试与跨端解析；所有值做百分号编码，设备名可包含中文/空格。
/// v2 起额外携带 `tls=`：证书 SPKI SHA-256（64 位小写 hex），手机端据此做
/// 首字节起的指纹固定；`fp=` 仍是实例展示指纹（8 位十六进制，非密钥）。
pub fn build_pairing_uri(
    host: &str,
    port: u16,
    code: &str,
    server_name: &str,
    instance_id: &str,
    fingerprint: &str,
    tls_fingerprint: &str,
) -> String {
    format!(
        "taskdock://pair?v={}&host={}&port={}&code={}&name={}&instance={}&fp={}&tls={}",
        API_VERSION,
        percent_encode(host),
        port,
        percent_encode(code),
        percent_encode(server_name),
        percent_encode(instance_id),
        percent_encode(fingerprint),
        percent_encode(tls_fingerprint),
    )
}

/// RFC 3986 unreserved 之外的字节全部百分号编码（UTF-8）。
pub(crate) fn percent_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        let keep = byte.is_ascii_alphanumeric() || matches!(*byte, b'-' | b'_' | b'.' | b'~');
        if keep {
            out.push(*byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

pub(crate) fn load_or_create_instance_id(db: &Db) -> String {
    if let Ok(Some(value)) = db.get_setting(INSTANCE_KEY) {
        if let Some(id) = value.as_str() {
            let id = id.trim();
            if (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric()) {
                return id.to_string();
            }
        }
    }
    let id = Uuid::new_v4().simple().to_string();
    if let Err(e) = db.set_setting(INSTANCE_KEY, serde_json::Value::String(id.clone())) {
        tracing::warn!("持久化手机接入实例 ID 失败（本次使用临时 ID）: {e}");
    }
    id
}

pub(crate) fn host_display_name() -> String {
    let raw = std::env::var("COMPUTERNAME").unwrap_or_default();
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_DEVICE_NAME_CHARS)
        .collect();
    if cleaned.is_empty() {
        "Task Dock".to_string()
    } else {
        cleaned
    }
}

pub(crate) fn sanitize_device_name(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_DEVICE_NAME_CHARS)
        .collect();
    if cleaned.is_empty() {
        "Android 设备".to_string()
    } else {
        cleaned
    }
}

pub(crate) fn sanitize_platform(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .take(MAX_PLATFORM_CHARS)
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

/// 安装级设备标识：只接受 8–64 位 ASCII 字母/数字/`-`/`_`。
/// 缺失、非法或过短一律返回空串，按旧客户端处理（不去重），避免误撤销其他设备。
pub(crate) fn sanitize_device_uid(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() < MIN_DEVICE_UID_CHARS
        || trimmed.len() > MAX_DEVICE_UID_CHARS
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        String::new()
    } else {
        trimmed.to_string()
    }
}

/// 6 位十进制配对码。uuid v4 自带 122 位随机性，取模偏差可忽略；
/// 这里的码只是「屏幕到手机的短时信道」，真正凭据是成功后的 256 位令牌。
pub(crate) fn generate_pairing_code() -> String {
    let value = Uuid::new_v4().as_u128() % 1_000_000;
    format!("{value:06}")
}

/// 256 位设备令牌（64 位十六进制），只在配对响应里出现一次。
pub(crate) fn generate_device_token() -> String {
    let a = Uuid::new_v4().simple().to_string();
    let b = Uuid::new_v4().simple().to_string();
    format!("{a}{b}")
}

pub(crate) fn hash_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub(crate) fn fingerprint_of(instance_id: &str) -> String {
    let digest = Sha256::digest(instance_id.as_bytes());
    let mut out = String::with_capacity(8);
    for byte in digest.iter().take(4) {
        out.push_str(&format!("{byte:02X}"));
    }
    out
}

pub(crate) fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub(crate) fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}
