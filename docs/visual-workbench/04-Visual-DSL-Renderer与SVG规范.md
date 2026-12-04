# 04 · Visual DSL、Renderer 与 SVG 规范

> 文档生命周期：Proposed；结构化源数据是事实来源，SVG 是受控渲染产物或清洗后的静态资产。

## 0. 第二轮已采用的图表契约

图表预览调用 `collab_graph_render_preview({ sourceContent })`，导出读取已持久化的同一结构化内容；两者都进入 Rust `render_graph_svg`。坐标包括小数、尺寸、方向、颜色、节点形状、边标题与固定 Token 均由同一实现决定。浏览器用图片元素显示 SVG，不把外来标记注入页面。无坐标的历史或模板 DSL 用旧确定性回退；已给出的坐标不由渲染器重排，自动布局只能在编辑器主动执行。被验证的实现以[第二轮验收](12-第二轮整改验收报告.md)为准。下文白名单与演进原则是设计约束，不能拿原始 SVG 作为可编辑文档输入。

## 1. 格式概念

| 概念 | 说明 | 示例 |
|---|---|---|
| `sourceFormat` | 可编辑源内容编码 | json / 受限 mermaid |
| `kind` | 文档类型 | flowchart / prototype |
| `renderer` | 渲染器标识 | graph-svg-v1 / prototype-react-v1 |
| `exportFormat` | 导出格式 | svg / json |
| `assetMime` | 导入资产 MIME | image/png / 清洗后的 image/svg+xml |

禁止把 `exportFormat=svg` 当成 `sourceFormat=svg`。

## 2. 现有图表 DSL v1

```ts
interface GraphContent {
  nodes: GraphNode[];
  edges: GraphEdge[];
  layout: { direction: "TB" | "LR"; width?: number; height?: number };
}
interface GraphNode {
  id: string; label: string; kind: string;
  config?: Record<string, unknown>;
  x: number; y: number; color?: string;
}
interface GraphEdge {
  id: string; from: string; to: string; label?: string;
}
```

节点类型：
- flowchart：start / process / decision / end / note
- architecture：module / service / store / ui / external
- dataflow：source / process / store / sink

前端宽容解析不能替代后端写入校验。

## 3. 样式引用扩展

```json
{
  "schemaVersion": 1,
  "kind": "architecture",
  "stylePreset": {"id":"taskdock-blueprint","version":"1.0.0"},
  "nodes": [
    {"id":"n1","label":"外部 Agent","kind":"external","config":{},"x":80,"y":80}
  ],
  "edges": [],
  "layout": {"direction":"LR","width":960,"height":520}
}
```

旧文档没有 stylePreset 时使用旧默认样式，不重写旧数据。新文档记录样式版本和 hash。手动覆盖节点颜色必须经过颜色白名单。

## 4. 原型 DSL

沿用现有结构化原型：
- 页面、组件、props、style、events、state；
- 组件、style 字段和 event action 白名单；
- 页面/组件/文本/坐标/尺寸上限；
- 交互状态由纯函数状态机分发；
- 不执行模型提供的 JS。

修改前必须同时检查 `prototype-types.ts`、Rust `normalize_prototype()`、PatchOp 和 PrototypeRenderer，保持前后端字段一致。

## 5. Bug Annotation DSL

标注层和原图分离：

```json
{
  "schemaVersion": 1,
  "assetId": "va_...",
  "annotations": [
    {"id":"a1","shape":"rect","x":0.12,"y":0.18,"width":0.32,"height":0.14,
     "note":"按钮被遮挡","severity":"high"}
  ]
}
```

新 Schema 可采用 0–1 相对坐标；旧数据若为像素坐标，必须保留旧 Schema 解释并提供显式迁移，不得直接改变含义。

## 6. Renderer 契约

Renderer 是静态注册能力，不允许动态执行 Agent 上传代码。每个 Renderer 至少定义：
- validate；
- normalize；
- render；
- edit（如支持）；
- export；
- migrate（如支持）。

未知 Renderer 显示兼容占位与元数据，不白屏、不执行未知代码、不自动改写 kind。

### 6.1 第三轮：编辑交互的有效外观

编辑区与 SVG 对齐节点几何和形状、画布底色、字体、颜色、连线端点与标签。编辑 UI 消费 Rust 提供的受信渲染参数及形状描述，按固定样式身份加载；拖拽、缩放、控制点、多选和撤销在本地实时运行，不为 pointermove 发 IPC。保留 `visual_graph_preview.json` 作为跨边界的几何和样式夹具。


## 7. SVG

### 7.1 图表导出

当前 `visual::export_document(..., "svg")` 对 flowchart / architecture / dataflow 调用后端 `render_svg()`。增强要求：
- SVG 是结构化 DSL 的确定性派生；
- 文本 XML escape；
- Token/颜色经过白名单；
- 不输出 script、foreignObject、事件属性或外部 href；
- 限制节点、边、文本长度；
- 导出绑定文档版本。

### 7.2 任意 SVG 导入（后续能力）

不得直接把任意 SVG 写入 source_content 并通过 innerHTML 渲染。必须 Sanitizer：
- 元素白名单：svg、g、path、rect、circle、ellipse、line、polyline、polygon、text、tspan；
- 拒绝 script、foreignObject、on*、javascript:、data:、外部 http(s)、外部 use、CSS url、@import、expression；
- 限制文档大小和 path 复杂度；
- 清洗后作为受控静态资产；
- 不把清洗后的 SVG 当成可编辑图表 DSL。

### 7.3 当前契约修正

当前 DB enum 有 source_format=svg，但图表 normalize 只对 Mermaid 特殊解析，其余按 JSON 解析。实施时先盘点历史数据；新写入限制为 JSON/Mermaid；SVG 导出继续走 exportFormat；导入必须走独立 Sanitizer/Asset 流程；未检查历史数据前不删除旧枚举。

## 8. 自由画布路线

若增加 freeform_canvas，单独定义 shape/text/path/image/connector、group/layer/zIndex、坐标旋转、吸附网格、资源引用、SVG 导出和复杂度上限。先做 DSL、Renderer、编辑器与安全规范，再新增 kind。

## 9. 版本区分

- schemaVersion：源 DSL 版本；
- version：内容历史版本；
- revision：并发写入版本；
- rendererVersion：渲染器版本；
- resource version：模板/样式/提示词版本。

迁移必须是纯函数、可测试、可重复；失败时保留原始源数据。
