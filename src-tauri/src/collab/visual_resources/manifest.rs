//! 内置资源清单（P1 冻结）。
//!
//! 版本一旦发布即不可变；新增内容必须新增版本，不得原地覆盖。
//! 这里只提供 builtin 资源，项目/全局自定义资源在后续 Catalog 持久化阶段接入。

use serde_json::{json, Value};

use super::templates;

pub struct ResourceSpec {
    pub id: &'static str,
    pub kind: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub version: &'static str,
    pub compatible_kinds: &'static [&'static str],
    pub tags: &'static [&'static str],
    pub content: Value,
}

const ALL_KINDS: &[&str] = &["flowchart", "architecture", "dataflow", "prototype"];
const GRAPH_KINDS: &[&str] = &["flowchart", "architecture", "dataflow"];

fn style(
    id: &'static str,
    name: &'static str,
    description: &'static str,
    tags: &'static [&'static str],
    content: Value,
) -> ResourceSpec {
    ResourceSpec {
        id,
        kind: "style_preset",
        name,
        description,
        version: "1.0.0",
        compatible_kinds: ALL_KINDS,
        tags,
        content,
    }
}

fn template(
    id: &'static str,
    name: &'static str,
    description: &'static str,
    kinds: &'static [&'static str],
    tags: &'static [&'static str],
    content: Value,
) -> ResourceSpec {
    ResourceSpec {
        id,
        kind: "template",
        name,
        description,
        version: "1.0.0",
        compatible_kinds: kinds,
        tags,
        content,
    }
}

fn recipe(
    id: &'static str,
    name: &'static str,
    description: &'static str,
    kinds: &'static [&'static str],
    tags: &'static [&'static str],
    content: Value,
) -> ResourceSpec {
    ResourceSpec {
        id,
        kind: "prompt_recipe",
        name,
        description,
        version: "1.0.0",
        compatible_kinds: kinds,
        tags,
        content,
    }
}

pub fn builtin_resources() -> Vec<ResourceSpec> {
    let mut out = builtin_styles();
    out.extend(builtin_templates());
    out.extend(builtin_recipes());
    out
}

fn builtin_styles() -> Vec<ResourceSpec> {
    vec![
        style(
            "taskdock-default",
            "TaskDock 默认",
            "蓝灰中性色，适配桌面浅色界面。",
            &["default", "light"],
            json!({
                "id": "taskdock-default", "version": "1.0.0",
                "tokens": {
                    "canvas": { "background": "#F7F9FC", "grid": "#E4EAF2" },
                    "color": { "primary": "#315B91", "surface": "#FFFFFF", "border": "#D8E0EA", "text": "#182536" },
                    "typography": { "fontFamily": "system", "titleSize": 18, "bodySize": 14, "captionSize": 12 },
                    "shape": { "radius": 10, "borderWidth": 1 },
                    "spacing": { "nodeGapX": 64, "nodeGapY": 40, "canvasPadding": 48 }
                }
            }),
        ),
        style(
            "taskdock-blueprint",
            "蓝图工程",
            "高对比蓝线框，适合架构与调用链。",
            &["blueprint", "architecture"],
            json!({
                "id": "taskdock-blueprint", "version": "1.0.0",
                "tokens": {
                    "canvas": { "background": "#0F2742", "grid": "#1C4A73" },
                    "color": { "primary": "#6FC3FF", "surface": "#12395C", "border": "#3C7FB1", "text": "#EAF6FF" },
                    "typography": { "fontFamily": "mono", "titleSize": 18, "bodySize": 14, "captionSize": 12 },
                    "shape": { "radius": 6, "borderWidth": 1 },
                    "spacing": { "nodeGapX": 56, "nodeGapY": 36, "canvasPadding": 40 }
                }
            }),
        ),
        style(
            "minimal-monochrome",
            "极简单色",
            "无彩色干扰，适合评审与打印。",
            &["minimal", "print"],
            json!({
                "id": "minimal-monochrome", "version": "1.0.0",
                "tokens": {
                    "canvas": { "background": "#FFFFFF", "grid": "#ECECEC" },
                    "color": { "primary": "#1F1F1F", "surface": "#FAFAFA", "border": "#BDBDBD", "text": "#1A1A1A" },
                    "typography": { "fontFamily": "system", "titleSize": 17, "bodySize": 13, "captionSize": 11 },
                    "shape": { "radius": 2, "borderWidth": 1 },
                    "spacing": { "nodeGapX": 52, "nodeGapY": 32, "canvasPadding": 40 }
                }
            }),
        ),
        style(
            "dark-technical",
            "深色技术",
            "深色画布与琥珀强调色，适合 Agent/MCP 链路。",
            &["dark", "technical"],
            json!({
                "id": "dark-technical", "version": "1.0.0",
                "tokens": {
                    "canvas": { "background": "#14181F", "grid": "#252C37" },
                    "color": { "primary": "#F2B84B", "surface": "#1D232D", "border": "#3B4654", "text": "#F1F4F8" },
                    "typography": { "fontFamily": "mono", "titleSize": 18, "bodySize": 14, "captionSize": 12 },
                    "shape": { "radius": 8, "borderWidth": 1 },
                    "spacing": { "nodeGapX": 60, "nodeGapY": 38, "canvasPadding": 44 }
                }
            }),
        ),
        style(
            "product-design",
            "产品设计",
            "柔和紫蓝与较大圆角，适合原型与用户旅程。",
            &["prototype", "product"],
            json!({
                "id": "product-design", "version": "1.0.0",
                "tokens": {
                    "canvas": { "background": "#F8F7FF", "grid": "#EDEAF8" },
                    "color": { "primary": "#5B5BD6", "surface": "#FFFFFF", "border": "#D9D6F0", "text": "#22203A" },
                    "typography": { "fontFamily": "system", "titleSize": 19, "bodySize": 14, "captionSize": 12 },
                    "shape": { "radius": 14, "borderWidth": 1 },
                    "spacing": { "nodeGapX": 72, "nodeGapY": 44, "canvasPadding": 48 }
                }
            }),
        ),
    ]
}

fn builtin_templates() -> Vec<ResourceSpec> {
    vec![
        template(
            "feature-delivery-flow",
            "功能交付闭环",
            "需求 → 方案 → 拆解 → 开发验收 → 发布。",
            &["flowchart"],
            &["delivery", "flow"],
            templates::feature_delivery_flow(),
        ),
        template(
            "bug-diagnosis",
            "Bug 诊断与修复",
            "复现、证据、根因、修复、验收五步。",
            &["flowchart"],
            &["bug", "diagnosis"],
            templates::bug_diagnosis(),
        ),
        template(
            "system-architecture",
            "系统模块架构",
            "UI、命令层、Collab Core、存储与外部 Agent。",
            &["architecture"],
            &["architecture", "system"],
            templates::system_architecture(),
        ),
        template(
            "c4-container",
            "C4 Container",
            "用户、桌面应用、Agent 运行时、项目空间与存储。",
            &["architecture"],
            &["c4", "container"],
            templates::c4_container(),
        ),
        template(
            "data-flow-basic",
            "基础数据流",
            "输入、解析、存储、渲染/导出。",
            &["dataflow"],
            &["dataflow", "pipeline"],
            templates::data_flow_basic(),
        ),
        template(
            "agent-call-chain",
            "Agent / MCP 调用链",
            "外部 Agent、MCP、Core、鉴权与存储。",
            &["architecture"],
            &["agent", "mcp"],
            templates::agent_call_chain(),
        ),
        template(
            "user-journey",
            "用户旅程",
            "从发现问题到验收闭环的协作路径。",
            &["flowchart"],
            &["journey", "collab"],
            templates::user_journey(),
        ),
        template(
            "product-dashboard-wireframe",
            "产品仪表盘线框",
            "标题、趋势图、待办列表与主操作按钮。",
            &["prototype"],
            &["dashboard", "wireframe"],
            templates::product_dashboard_wireframe(),
        ),
        template(
            "form-workflow-prototype",
            "表单流程原型",
            "标题、输入、提交按钮与结果说明。",
            &["prototype"],
            &["form", "workflow"],
            templates::form_workflow_prototype(),
        ),
    ]
}

fn builtin_recipes() -> Vec<ResourceSpec> {
    let output = json!({
        "format": "json", "schemaVersion": 1,
        "requiredTopLevelFields": ["schemaVersion", "kind", "nodes", "edges", "layout"]
    });
    let graph_quality = json!([
        "节点 label 来自真实源码/文档，不编造模块",
        "不确定关系标记 unknown，不伪造调用",
        "节点数不超过 200，边只连接已存在的节点"
    ]);
    let forbidden = json!([
        "不要输出 HTML/SVG/JS 作为 sourceContent",
        "不要自动改写用户已有文档",
        "不要引用未提供的资源版本"
    ]);
    vec![
        recipe(
            "feature-visualization",
            "功能可视化",
            "把需求/方案转成可执行的流程图。",
            &["flowchart"],
            &["feature", "flowchart"],
            json!({
                "id": "feature-visualization", "version": "1.0.0",
                "goal": "把功能需求与验收路径转成流程图",
                "compatibleKinds": ["flowchart"],
                "requiredContext": ["需求标题与描述", "验收要求", "关联方案"],
                "recommendedTemplateId": "feature-delivery-flow",
                "recommendedStylePresetId": "taskdock-default",
                "systemInstructions": "先读需求与方案，再按真实步骤生成流程图；节点使用 start/process/decision/end。",
                "userPromptTemplate": "基于以下需求生成 {{kind}}：\n{{context}}\n输出 GraphContent JSON。",
                "outputContract": output.clone(),
                "qualityChecklist": graph_quality.clone(),
                "forbiddenBehaviors": forbidden.clone()
            }),
        ),
        recipe(
            "bug-diagnosis-visual",
            "Bug 诊断可视化",
            "把复现、证据、根因、修复、验收串成闭环。",
            &["flowchart", "static_image", "bug_annotation"],
            &["bug", "evidence"],
            json!({
                "id": "bug-diagnosis-visual", "version": "1.0.0",
                "goal": "可视化 Bug 复现与修复证据链",
                "compatibleKinds": ["flowchart", "static_image", "bug_annotation"],
                "requiredContext": ["复现步骤", "日志/截图证据", "预期与实际结果"],
                "recommendedTemplateId": "bug-diagnosis",
                "recommendedStylePresetId": "taskdock-default",
                "systemInstructions": "证据引用真实附件或日志片段；缺失信息标记 unknown，不补造日志。",
                "userPromptTemplate": "基于 Bug 详情生成诊断流程：\n{{context}}",
                "outputContract": output.clone(),
                "qualityChecklist": graph_quality.clone(),
                "forbiddenBehaviors": forbidden.clone()
            }),
        ),
        recipe(
            "system-architecture-visual",
            "系统架构可视化",
            "输出模块、命令层、存储与外部依赖的架构图。",
            &["architecture"],
            &["architecture", "system"],
            json!({
                "id": "system-architecture-visual", "version": "1.0.0",
                "goal": "输出真实系统边界与依赖关系",
                "compatibleKinds": ["architecture"],
                "requiredContext": ["仓库目录与模块入口", "IPC/服务边界", "存储与外部集成"],
                "recommendedTemplateId": "system-architecture",
                "recommendedStylePresetId": "taskdock-blueprint",
                "systemInstructions": "只画代码中存在的模块；依赖方向必须能从 import/调用点证明。",
                "userPromptTemplate": "基于以下源码事实生成架构图：\n{{context}}",
                "outputContract": output.clone(),
                "qualityChecklist": graph_quality.clone(),
                "forbiddenBehaviors": forbidden.clone()
            }),
        ),
        recipe(
            "dataflow-visual",
            "数据流可视化",
            "输入、处理、存储与输出链路。",
            &["dataflow"],
            &["dataflow", "pipeline"],
            json!({
                "id": "dataflow-visual", "version": "1.0.0",
                "goal": "把数据从输入到产出的路径结构化",
                "compatibleKinds": ["dataflow"],
                "requiredContext": ["数据来源", "处理/校验步骤", "落库或导出目标"],
                "recommendedTemplateId": "data-flow-basic",
                "recommendedStylePresetId": "taskdock-default",
                "systemInstructions": "节点只使用 source/process/store/sink；每步说明输入与输出。",
                "userPromptTemplate": "生成数据流图：\n{{context}}",
                "outputContract": output.clone(),
                "qualityChecklist": graph_quality.clone(),
                "forbiddenBehaviors": forbidden.clone()
            }),
        ),
        recipe(
            "agent-call-chain-visual",
            "Agent 调用链可视化",
            "Agent、MCP、Core、鉴权与存储的调用路径。",
            &["architecture"],
            &["agent", "mcp"],
            json!({
                "id": "agent-call-chain-visual", "version": "1.0.0",
                "goal": "展示外部 Agent 到业务核心的调用链",
                "compatibleKinds": ["architecture"],
                "requiredContext": ["工具注册表", "Actor/Grant 校验", "Core 方法与存储"],
                "recommendedTemplateId": "agent-call-chain",
                "recommendedStylePresetId": "dark-technical",
                "systemInstructions": "工具名与参数必须来自实际注册表；未知节点标记 unknown。",
                "userPromptTemplate": "生成 Agent/MCP 调用链：\n{{context}}",
                "outputContract": output.clone(),
                "qualityChecklist": graph_quality.clone(),
                "forbiddenBehaviors": forbidden.clone()
            }),
        ),
        recipe(
            "product-prototype-visual",
            "产品原型可视化",
            "生成结构化原型页面，不执行模型 JS。",
            &["prototype"],
            &["prototype", "product"],
            json!({
                "id": "product-prototype-visual", "version": "1.0.0",
                "goal": "把交互需求转成白名单组件原型",
                "compatibleKinds": ["prototype"],
                "requiredContext": ["页面目标", "关键操作与状态", "组件/文案约束"],
                "recommendedTemplateId": "product-dashboard-wireframe",
                "recommendedStylePresetId": "product-design",
                "systemInstructions": "只使用 heading/text/button/input/list/chart 等白名单组件；事件只用 navigate/openModal/closeModal/toggle/setValue。",
                "userPromptTemplate": "生成 ProtoContent JSON：\n{{context}}",
                "outputContract": json!({
                    "format": "json", "schemaVersion": 1,
                    "requiredTopLevelFields": ["schemaVersion", "viewport", "pages", "state"]
                }),
                "qualityChecklist": json!([
                    "页面不超过 20 页，组件不超过上限",
                    "坐标/尺寸在画布内，文案贴合需求",
                    "不输出任何可执行 JS 或 HTML"
                ]),
                "forbiddenBehaviors": forbidden.clone()
            }),
        ),
    ]
}
