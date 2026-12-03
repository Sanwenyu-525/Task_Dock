//! 内置模板的结构化内容。
//!
//! 模板必须是真实可渲染的 DSL，而不是只有名字；图表统一输出 GraphContent v1，
//! 原型统一输出 ProtoContent v1。内容由 Catalog 计算 SHA-256 并以不可变版本发布。

use serde_json::{json, Value};

fn node(id: &str, label: &str, kind: &str, x: i64, y: i64) -> Value {
    json!({ "id": id, "label": label, "kind": kind, "config": {}, "x": x, "y": y })
}

fn edge(id: &str, from: &str, to: &str, label: &str) -> Value {
    json!({ "id": id, "from": from, "to": to, "label": label })
}

fn graph(kind: &str, direction: &str, nodes: Vec<Value>, edges: Vec<Value>) -> Value {
    json!({
        "schemaVersion": 1,
        "kind": kind,
        "stylePreset": { "id": "taskdock-default", "version": "1.0.0" },
        "nodes": nodes,
        "edges": edges,
        "layout": { "direction": direction, "width": 960, "height": 520 }
    })
}

fn component(id: &str, kind: &str, text: &str, x: i64, y: i64, w: i64, h: i64) -> Value {
    json!({
        "id": id, "type": kind, "x": x, "y": y, "w": w, "h": h,
        "props": { "text": text }, "style": {}, "events": {}
    })
}

fn prototype(name: &str, components: Vec<Value>) -> Value {
    json!({
        "schemaVersion": 1,
        "viewport": { "width": 400, "height": 640 },
        "pages": [{ "id": "page-1", "name": name, "components": components }],
        "state": {}
    })
}

pub fn feature_delivery_flow() -> Value {
    graph(
        "flowchart",
        "LR",
        vec![
            node("n1", "需求确认", "start", 40, 120),
            node("n2", "方案设计", "process", 200, 120),
            node("n3", "任务拆解", "process", 360, 120),
            node("n4", "开发与验收", "process", 520, 120),
            node("n5", "发布", "end", 680, 120),
        ],
        vec![
            edge("e1", "n1", "n2", "确认"),
            edge("e2", "n2", "n3", "拆解"),
            edge("e3", "n3", "n4", "执行"),
            edge("e4", "n4", "n5", "通过"),
        ],
    )
}

pub fn bug_diagnosis() -> Value {
    graph(
        "flowchart",
        "TB",
        vec![
            node("n1", "复现 Bug", "start", 120, 40),
            node("n2", "收集日志/证据", "process", 120, 130),
            node("n3", "定位根因", "process", 120, 220),
            node("n4", "修复并补回归", "process", 120, 310),
            node("n5", "证据验收", "end", 120, 400),
        ],
        vec![
            edge("e1", "n1", "n2", "复现"),
            edge("e2", "n2", "n3", "分析"),
            edge("e3", "n3", "n4", "修复"),
            edge("e4", "n4", "n5", "验证"),
        ],
    )
}

pub fn system_architecture() -> Value {
    graph(
        "architecture",
        "LR",
        vec![
            node("n1", "UI / WebView", "ui", 40, 120),
            node("n2", "Tauri Commands", "service", 200, 120),
            node("n3", "Collab Core", "module", 360, 120),
            node("n4", "SQLite", "store", 520, 120),
            node("n5", "外部 Agent / MCP", "external", 520, 260),
        ],
        vec![
            edge("e1", "n1", "n2", "invoke"),
            edge("e2", "n2", "n3", "调用"),
            edge("e3", "n3", "n4", "读写"),
            edge("e4", "n5", "n3", "工具调用"),
        ],
    )
}

pub fn c4_container() -> Value {
    graph(
        "architecture",
        "LR",
        vec![
            node("n1", "用户", "external", 40, 120),
            node("n2", "TaskDock 桌面应用", "module", 200, 120),
            node("n3", "本地 Agent 运行时", "service", 360, 60),
            node("n4", "项目工作空间", "module", 360, 180),
            node("n5", "SQLite / 文件资产", "store", 520, 120),
        ],
        vec![
            edge("e1", "n1", "n2", "使用"),
            edge("e2", "n2", "n3", "调度"),
            edge("e3", "n2", "n4", "承载"),
            edge("e4", "n4", "n5", "持久化"),
        ],
    )
}

pub fn data_flow_basic() -> Value {
    graph(
        "dataflow",
        "LR",
        vec![
            node("n1", "需求输入", "source", 40, 120),
            node("n2", "结构化解析", "process", 200, 120),
            node("n3", "可视化文档", "store", 360, 120),
            node("n4", "渲染 / 导出", "sink", 520, 120),
        ],
        vec![
            edge("e1", "n1", "n2", "输入"),
            edge("e2", "n2", "n3", "写入"),
            edge("e3", "n3", "n4", "读取"),
        ],
    )
}

pub fn agent_call_chain() -> Value {
    graph(
        "architecture",
        "LR",
        vec![
            node("n1", "外部 Agent", "external", 40, 120),
            node("n2", "MCP 工具层", "service", 200, 120),
            node("n3", "Collab Core", "module", 360, 120),
            node("n4", "Actor / Grant 校验", "module", 520, 60),
            node("n5", "SQLite / 资产", "store", 520, 180),
        ],
        vec![
            edge("e1", "n1", "n2", "调用"),
            edge("e2", "n2", "n3", "转发"),
            edge("e3", "n3", "n4", "鉴权"),
            edge("e4", "n3", "n5", "读写"),
        ],
    )
}

pub fn user_journey() -> Value {
    graph(
        "flowchart",
        "LR",
        vec![
            node("n1", "发现问题", "start", 40, 120),
            node("n2", "创建需求/Bug", "process", 200, 120),
            node("n3", "查看关联画布", "process", 360, 120),
            node("n4", "生成方案", "process", 520, 120),
            node("n5", "验收闭环", "end", 680, 120),
        ],
        vec![
            edge("e1", "n1", "n2", "记录"),
            edge("e2", "n2", "n3", "定位"),
            edge("e3", "n3", "n4", "协作"),
            edge("e4", "n4", "n5", "验收"),
        ],
    )
}

pub fn product_dashboard_wireframe() -> Value {
    prototype(
        "仪表盘",
        vec![
            component("c1", "heading", "项目仪表盘", 16, 16, 320, 40),
            component("c2", "chart", "近 7 天进度", 16, 72, 368, 180),
            component("c3", "list", "待处理事项", 16, 268, 368, 160),
            component("c4", "button", "新建任务", 16, 448, 140, 40),
        ],
    )
}

pub fn form_workflow_prototype() -> Value {
    prototype(
        "表单流程",
        vec![
            component("c1", "heading", "提交需求", 16, 16, 320, 40),
            component("c2", "input", "标题", 16, 72, 368, 40),
            component("c3", "input", "描述", 16, 128, 368, 80),
            component("c4", "button", "提交", 244, 240, 140, 40),
            component("c5", "text", "提交后生成草稿并进入评审。", 16, 300, 368, 40),
        ],
    )
}
