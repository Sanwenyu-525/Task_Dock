//! 外部资产扩展字段独立于历史 DTO；旧索引只获得保守默认值，重扫后补齐事实。
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssetMetadata {
    pub asset_type: String,
    pub module_group: String,
    pub layer: String,
    pub visibility: String,
    pub catalog_scope: String,
    pub reuse_group: String,
    pub catalog_origin: String,
    pub aliases: Vec<String>,
    pub export_names: Vec<String>,
    pub line_end: Option<i64>,
    pub diagnostics: Vec<String>,
    pub style: Option<Value>,
    pub dependency_modules: Vec<String>,
    pub usage_locations: Vec<UsageLocation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageLocation {
    pub path: String,
    pub line: i64,
}

impl Default for AssetMetadata {
    fn default() -> Self {
        Self {
            asset_type: "react-component".into(),
            module_group: "external".into(),
            layer: "internal".into(),
            visibility: "private".into(),
            catalog_scope: "engineering".into(),
            reuse_group: "none".into(),
            catalog_origin: "detected".into(),
            aliases: Vec::new(),
            export_names: Vec::new(),
            line_end: None,
            diagnostics: vec!["历史索引尚未包含扩展元数据，请重新扫描".into()],
            style: None,
            dependency_modules: Vec::new(),
            usage_locations: Vec::new(),
        }
    }
}
