//! 外部 MCP 管理：discovery 领域。
//! 由 `external_mcp/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

pub(crate) fn is_method_not_found(error: &str) -> bool {
    error.contains("-32601") || error.to_ascii_lowercase().contains("method not found")
}

pub(crate) fn modern_version(result: &Value) -> Option<String> {
    if result.get("protocolVersion").and_then(Value::as_str) == Some(MODERN_PROTOCOL) {
        return Some(MODERN_PROTOCOL.to_string());
    }
    for key in ["supportedVersions", "protocolVersions", "versions"] {
        if let Some(items) = result.get(key).and_then(Value::as_array) {
            if items.iter().any(|v| v.as_str() == Some(MODERN_PROTOCOL)) {
                return Some(MODERN_PROTOCOL.to_string());
            }
        }
    }
    None
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub(crate) fn jsonrpc_error_text(error: &Value) -> String {
    let code = error.get("code").and_then(Value::as_i64).unwrap_or(0);
    let message = error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("未知错误");
    truncate_chars(&format!("MCP 错误 {code}: {message}"), 400)
}

pub(crate) fn parse_tools(raw: Vec<Value>, trusted: bool) -> Vec<McpToolInfo> {
    raw.into_iter()
        .filter_map(|tool| {
            let name = tool.get("name").and_then(Value::as_str)?.to_string();
            let description = tool
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let input_schema = tool
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object" }));
            let annotations = tool.get("annotations").cloned().unwrap_or(Value::Null);
            let (risk_level, risk_reasons) = assess_tool_risk(&name, &description, &annotations);
            let high_risk = risk_level == "high";
            Some(McpToolInfo {
                name,
                description,
                input_schema,
                high_risk,
                risk_level,
                risk_reasons,
                annotations,
                trusted,
            })
        })
        .collect()
}

pub(crate) fn parse_resources(raw: Vec<Value>) -> Vec<McpResourceInfo> {
    raw.into_iter()
        .filter_map(|item| {
            let uri = item.get("uri").and_then(Value::as_str)?.to_string();
            Some(McpResourceInfo {
                name: item
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                description: item
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                mime_type: item
                    .get("mimeType")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                uri,
            })
        })
        .collect()
}

pub(crate) fn parse_prompts(raw: Vec<Value>) -> Vec<McpPromptInfo> {
    raw.into_iter()
        .filter_map(|item| {
            let name = item.get("name").and_then(Value::as_str)?.to_string();
            Some(McpPromptInfo {
                name,
                description: item
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                arguments: item.get("arguments").cloned().unwrap_or(json!([])),
            })
        })
        .collect()
}

/// 工具风险分级（名称/描述静态分析 + ToolAnnotations + 用户信任策略）。
///
/// **annotations 是不可信 Server 的自述，不是安全边界**：
/// - `destructiveHint=true` 直接按 high；
/// - `readOnlyHint=true` 只有在没有静态危险信号时才降为 low；
/// - 没有 annotation 且名称/描述无信号的未知工具为 `unknown`，首次调用必须人工确认。
pub fn assess_tool_risk(
    name: &str,
    description: &str,
    annotations: &Value,
) -> (String, Vec<String>) {
    let text = format!("{} {}", name, description).to_ascii_lowercase();
    let mut reasons: Vec<String> = Vec::new();
    let mut high = false;
    let mut medium = false;

    let flag = |key: &str| annotations.get(key).and_then(Value::as_bool);
    if flag("destructiveHint") == Some(true) {
        high = true;
        reasons.push("annotations.destructiveHint=true（Server 声明可能破坏数据）".into());
    }
    let read_only = flag("readOnlyHint") == Some(true);
    if read_only {
        reasons.push("annotations.readOnlyHint=true（Server 自述，不能作为安全保证）".into());
    }
    if flag("idempotentHint") == Some(false) {
        medium = true;
        reasons.push("annotations.idempotentHint=false（重复调用可能产生副作用）".into());
    }
    if flag("openWorldHint") == Some(true) {
        medium = true;
        reasons.push("annotations.openWorldHint=true（可能访问外部世界）".into());
    }

    const HIGH_KEYWORDS: &[(&str, &str)] = &[
        ("delete", "名称/描述包含 delete"),
        ("remove", "名称/描述包含 remove"),
        ("drop", "名称/描述包含 drop"),
        ("kill", "名称/描述包含 kill"),
        ("exec", "名称/描述包含 exec"),
        ("shell", "名称/描述包含 shell"),
        ("spawn", "名称/描述包含 spawn"),
        ("run_", "名称/描述包含 run_"),
        ("write", "名称/描述包含 write"),
        ("format", "名称/描述包含 format"),
    ];
    const MEDIUM_KEYWORDS: &[(&str, &str)] = &[
        ("create", "名称/描述包含 create"),
        ("update", "名称/描述包含 update"),
        ("insert", "名称/描述包含 insert"),
        ("upload", "名称/描述包含 upload"),
        ("rename", "名称/描述包含 rename"),
        ("move", "名称/描述包含 move"),
        ("save", "名称/描述包含 save"),
        ("set_", "名称/描述包含 set_"),
        ("put_", "名称/描述包含 put_"),
        ("patch", "名称/描述包含 patch"),
    ];
    for (needle, reason) in HIGH_KEYWORDS {
        if text.contains(needle) {
            high = true;
            reasons.push((*reason).to_string());
        }
    }
    for (needle, reason) in MEDIUM_KEYWORDS {
        if text.contains(needle) {
            medium = true;
            reasons.push((*reason).to_string());
        }
    }

    let level = if high {
        "high"
    } else if medium {
        "medium"
    } else if read_only {
        "low"
    } else if annotations.is_null() {
        "unknown"
    } else {
        "medium"
    };
    (level.to_string(), reasons)
}

/// 兼容旧调用：只按名称/描述判断是否高风险。
pub fn is_high_risk(name: &str, description: &str) -> bool {
    assess_tool_risk(name, description, &Value::Null).0 == "high"
}
