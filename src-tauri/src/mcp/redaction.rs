//! MCP 数据出口的本机路径安全投影。
//!
//! 共享业务 DTO（`WorkspaceProject`、`ProjectSummary`、`ProjectDetail`、
//! `ContextBundle` 等）仍然保留桌面端所需的路径字段；只有进入 MCP 响应前
//! 才在本模块统一剔除。这样不会改变 REST / CLI / 桌面预览的公共语义。
//!
//! 默认策略：MCP 不返回任何本机绝对路径。未来如确需在 MCP 暴露路径，必须
//! 由调用方先完成 `workspace.read` + 对应根目录授权，并保证路径位于授权根内；
//! 不得因为持有 `knowledge.read` / `skills.read` 就自动获得文件系统路径。

use serde_json::{Map, Value};

/// 可能承载本机路径的字段名（大小写不敏感）。
///
/// 只匹配明确的路径字段，避免误删业务字段。`path` 用于 `BundleSource.path`、
/// 工作区条目路径等通用 DTO；如某个业务对象确有非路径语义的 `path`，应在
/// 投影前转换为专用字段，不能在 MCP 出口恢复绝对路径。
const LOCAL_PATH_KEYS: &[&str] = &[
    "path",
    "rootpath",
    "root_path",
    "sourcepath",
    "source_path",
    "filepath",
    "file_path",
    "localpath",
    "local_path",
    "absolutepath",
    "absolute_path",
    "workspacepath",
    "workspace_path",
    "importdirs",
    "import_dirs",
];

fn is_local_path_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    LOCAL_PATH_KEYS.contains(&lower.as_str())
}

/// 递归剔除 JSON 对象中的本机路径字段；数组逐项处理。
///
/// 该函数只做字段级投影，不解析字符串内部内容。MCP 出口不得把路径放入
/// 非路径字段；新增 DTO 字段时应复用本函数并在测试中验证。
pub fn redact_local_paths(value: &mut Value) {
    match value {
        Value::Object(map) => redact_object(map),
        Value::Array(items) => {
            for item in items {
                redact_local_paths(item);
            }
        }
        _ => {}
    }
}

fn redact_object(map: &mut Map<String, Value>) {
    map.retain(|key, _| !is_local_path_key(key));
    for value in map.values_mut() {
        redact_local_paths(value);
    }
}

/// 返回已投影的 JSON 值，便于资源/工具出口直接序列化。
pub fn redacted_value(mut value: Value) -> Value {
    redact_local_paths(&mut value);
    value
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn removes_path_fields_at_any_depth_without_touching_business_fields() {
        let mut value = json!({
            "projectId": "p1",
            "rootPath": "D:\\private\\project",
            "summary": { "root_path": "D:\\private\\project", "name": "演示" },
            "sources": [
                { "id": "s1", "path": "C:\\Users\\me\\doc.md", "title": "文档" },
                { "id": "s2", "sourcePath": "C:\\Users\\me\\skill", "title": "Skill" }
            ],
            "nested": { "deep": { "file_path": "C:\\temp\\x.txt", "value": 1 } }
        });
        redact_local_paths(&mut value);
        assert_eq!(value["projectId"], "p1");
        assert_eq!(value["summary"]["name"], "演示");
        assert_eq!(value["sources"][0]["id"], "s1");
        assert_eq!(value["sources"][0]["title"], "文档");
        assert!(value["sources"][0].get("path").is_none());
        assert!(value["sources"][1].get("sourcePath").is_none());
        assert_eq!(value["nested"]["deep"]["value"], 1);
        assert!(value["nested"]["deep"].get("file_path").is_none());
        assert!(value.get("rootPath").is_none());
        assert!(value["summary"].get("root_path").is_none());
    }
}
