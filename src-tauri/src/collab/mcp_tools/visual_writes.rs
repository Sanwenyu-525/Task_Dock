//! Root-scoped Visual Workbench MCP writes. Input decoding only; all mutations go through Core.

use base64::Engine as _;
use rusqlite::Connection;
use serde_json::{json, Value};

use crate::collab::actor::{Actor, Capability};
use crate::collab::assets::PendingVisualFiles;
use crate::collab::model::VisualInput;
use crate::collab::service::Core;
use crate::error::AppError;
use crate::mcp::tools::{
    outcome, require_revision, require_str, schema, CallOutcome, ToolCtx, ToolDef, ToolError,
};

use super::{actor_of, map_err};

pub const CREATE: &str = "taskdock_collab_create_workspace_visualization";
pub const ADD_LINK: &str = "taskdock_collab_add_visual_link";
pub const REMOVE_LINK: &str = "taskdock_collab_remove_visual_link";
pub const IMPORT: &str = "taskdock_collab_import_visual_asset";

// The HTTP MCP transport accepts 256 KiB total, including all JSON/envelope fields.
const MAX_IMAGE_BYTES: usize = 160 * 1024;
const MAX_IMAGE_BASE64: usize = MAX_IMAGE_BYTES.div_ceil(3) * 4;
const GRAPH_KINDS: &[&str] = &["flowchart", "architecture", "dataflow", "prototype", "diff"];

pub fn is_owned(name: &str) -> bool {
    matches!(name, CREATE | ADD_LINK | REMOVE_LINK | IMPORT)
}

pub fn is_link(name: &str) -> bool {
    matches!(name, ADD_LINK | REMOVE_LINK)
}

pub fn definitions() -> Vec<ToolDef> {
    let root = json!({"type":"string","description":"工作空间项目根 ID（不是规划项目 ID）"});
    let request = json!({"type":"string","minLength":1,"maxLength":128});
    let revision = json!({"type":"integer","minimum":1,"description":"当前可视化文档 revision"});
    vec![
        ToolDef {
            name: CREATE,
            description: "在工作空间项目根创建结构化画布；图片请用受控导入，固定版本模板请用 create_visual_from_template。",
            input_schema: schema(json!({
                "workspace_project_id":root,"requestId":request,
                "kind":{"type":"string","enum":GRAPH_KINDS},
                "title":{"type":"string","maxLength":200},"description":{"type":"string","maxLength":20000},
                "source_format":{"type":"string","enum":["json","mermaid"]},
                "source_content":{"type":"string"}
            }), &["workspace_project_id","requestId","kind","title","source_content"]),
            write: true,
        },
        ToolDef {
            name: ADD_LINK,
            description: "向同一项目根的文档添加弱关联；按文档 revision 检查并发。",
            input_schema: schema(json!({
                "workspace_project_id":root,"requestId":request,"expected_revision":revision,
                "document_id":{"type":"string"},"target_id":{"type":"string"},
                "target_kind":{"type":"string","enum":["issue","collab_plan","task","planning_feature","workspace_item"]},
                "relation":{"type":"string","enum":["related","evidence_for","illustrates","implements"]}
            }), &["workspace_project_id","requestId","document_id","expected_revision","target_kind","target_id"]),
            write: true,
        },
        ToolDef {
            name: REMOVE_LINK,
            description: "解除指定文档的弱关联，不删除关联目标；按文档 revision 检查并发。",
            input_schema: schema(json!({
                "workspace_project_id":root,"requestId":request,"expected_revision":revision,
                "document_id":{"type":"string"},"link_id":{"type":"string"}
            }), &["workspace_project_id","requestId","document_id","expected_revision","link_id"]),
            write: true,
        },
        ToolDef {
            name: IMPORT,
            description: "用标准 Base64 原图原子创建静态图或 Bug 标注文档；不接受路径或 URL，原图上限 160 KiB。",
            input_schema: schema(json!({
                "workspace_project_id":root,"requestId":request,
                "kind":{"type":"string","enum":["static_image","bug_annotation"]},
                "title":{"type":"string","maxLength":200},"description":{"type":"string","maxLength":20000},
                "filename":{"type":"string","maxLength":200},
                "content_base64":{"type":"string","minLength":1,"maxLength":MAX_IMAGE_BASE64}
            }), &["workspace_project_id","requestId","kind","title","filename","content_base64"]),
            write: true,
        },
    ]
}

fn validation(message: impl Into<String>) -> ToolError {
    ToolError::Failed(AppError::Validation(message.into()))
}

fn optional_str<'a>(args: &'a Value, key: &str) -> Result<Option<&'a str>, ToolError> {
    args.get(key)
        .map(|value| {
            value
                .as_str()
                .ok_or_else(|| validation(format!("{key} 必须是字符串")))
        })
        .transpose()
}

fn writable_document(
    core: &Core<'_>,
    actor: &Actor,
    root: &str,
    id: &str,
) -> Result<(), ToolError> {
    actor.require(Capability::VisualWrite).map_err(map_err)?;
    let doc = core
        .get_visual_in_workspace(actor, root, id)
        .map_err(map_err)?;
    core.resolve_visual_scope(actor, root)
        .and_then(|scope| scope.ensure_writable())
        .map_err(map_err)?;
    if doc.status == "archived" {
        return Err(ToolError::Authz("已归档的可视化文档为只读".into()));
    }
    Ok(())
}

pub fn authorize_replay(
    ctx: &ToolCtx,
    conn: &Connection,
    name: &str,
    args: &Value,
    entity_type: &str,
    entity_id: &str,
) -> Result<(), ToolError> {
    let root = require_str(args, "workspace_project_id")?;
    let expected_type = if is_link(name) {
        "visual_link"
    } else {
        "visual"
    };
    if entity_type != expected_type || entity_id.is_empty() {
        return Err(validation("幂等审计对象无效"));
    }
    // A deleted link has no live row; the authorized document remains its scope
    // for replay. The dispatcher checks the full request fingerprint (including document ID).
    let doc_id = if is_link(name) {
        require_str(args, "document_id")?
    } else {
        entity_id.into()
    };
    writable_document(&Core::new(conn), &actor_of(ctx), &root, &doc_id)
}

pub fn call(
    ctx: &ToolCtx,
    name: &str,
    args: &Value,
    conn: Option<&Connection>,
    files: Option<&mut PendingVisualFiles>,
) -> Result<CallOutcome, ToolError> {
    let request_id = require_str(args, "requestId")?;
    if request_id.chars().count() > 128 {
        return Err(validation("requestId 不得超过 128 字符"));
    }
    // The transport publishes JSON Schemas but does not evaluate additionalProperties.
    // In particular, do not silently accept path/url or unpinned resource fields.
    let definition = crate::mcp::tools::tool_defs()
        .iter()
        .find(|def| def.name == name)
        .ok_or_else(|| validation("未知可视化写工具"))?;
    let supplied = args
        .as_object()
        .ok_or_else(|| validation("工具参数必须是对象"))?;
    if supplied
        .keys()
        .any(|key| definition.input_schema["properties"].get(key).is_none())
    {
        return Err(validation("参数包含此可视化工具不支持的字段"));
    }
    let root = require_str(args, "workspace_project_id")?;
    let core = Core::new(conn.ok_or_else(|| validation("缺少写事务"))?);
    let actor = actor_of(ctx);
    let (value, entity, id) = match name {
        CREATE => {
            let kind = require_str(args, "kind")?;
            if !GRAPH_KINDS.contains(&kind.as_str()) {
                return Err(validation("图片请使用受控可视化资产导入工具"));
            }
            let format = optional_str(args, "source_format")?.unwrap_or("json");
            if !matches!(format, "json" | "mermaid") {
                return Err(validation("source_format 只允许 json 或 mermaid"));
            }
            let doc = core
                .create_visual_in_workspace(
                    &actor,
                    &root,
                    None,
                    &VisualInput {
                        title: require_str(args, "title")?,
                        description: optional_str(args, "description")?.unwrap_or("").into(),
                        kind,
                        source_format: format.into(),
                        source_content: require_str(args, "source_content")?,
                        plan_id: None,
                        preview_asset: None,
                        authoring_mode: None,
                    },
                )
                .map_err(map_err)?;
            let id = doc.id.clone();
            (serde_json::to_value(doc), "visual", id)
        }
        ADD_LINK | REMOVE_LINK => {
            let id = require_str(args, "document_id")?;
            let expected = require_revision(args)?;
            if expected < 1 {
                return Err(validation("expected_revision 必须大于零"));
            }
            let link = if name == ADD_LINK {
                core.add_visual_link_checked(
                    &actor,
                    &root,
                    &id,
                    expected,
                    &require_str(args, "target_kind")?,
                    &require_str(args, "target_id")?,
                    optional_str(args, "relation")?,
                )
            } else {
                core.remove_visual_link_checked(
                    &actor,
                    &root,
                    &id,
                    expected,
                    &require_str(args, "link_id")?,
                )
            }
            .map_err(map_err)?;
            let id = link.id.clone();
            (serde_json::to_value(link), "visual_link", id)
        }
        IMPORT => {
            let files = files.ok_or_else(|| validation("缺少资产回滚保护"))?;
            let filename = require_str(args, "filename")?;
            if filename.chars().count() > 200 || filename.contains(['/', '\\', ':']) {
                return Err(validation("filename 只能是文件名，不允许路径或 URL"));
            }
            let kind = require_str(args, "kind")?;
            if !matches!(kind.as_str(), "static_image" | "bug_annotation") {
                return Err(validation("kind 只允许 static_image 或 bug_annotation"));
            }
            let encoded = args
                .get("content_base64")
                .and_then(Value::as_str)
                .ok_or_else(|| validation("缺少 content_base64"))?;
            if encoded.is_empty() || encoded.len() > MAX_IMAGE_BASE64 {
                return Err(validation("图片编码为空或超过 160 KiB 图片上限"));
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .map_err(|_| validation("content_base64 必须是标准 Base64 图片内容"))?;
            if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
                return Err(validation("图片为空或超过 160 KiB 上限"));
            }
            let doc = core
                .import_visual_image_bytes(
                    &actor,
                    &root,
                    None,
                    &require_str(args, "title")?,
                    optional_str(args, "description")?.unwrap_or(""),
                    &kind,
                    &filename,
                    bytes,
                    files,
                )
                .map_err(map_err)?;
            let id = doc.id.clone();
            (serde_json::to_value(doc), "visual", id)
        }
        _ => return Err(validation("未知可视化写工具")),
    };
    Ok(outcome(
        value.map_err(|error| map_err(AppError::from(error)))?,
        entity,
        id,
        None,
    ))
}
