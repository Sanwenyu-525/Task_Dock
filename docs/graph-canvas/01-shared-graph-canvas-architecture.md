# 01｜Shared Graph Canvas 公共画布架构规范

## 1. 目标与非目标

### 1.1 目标

提供跨业务可复用的图形画布基础设施，统一：

-   画布视口和世界坐标系。
-   背景网格和画布裁剪。
-   平移、缩放、适应画布、重置视口。
-   屏幕坐标与世界坐标换算。
-   指针捕获、指针取消和拖拽边界。
-   可选的缩放锚点行为。
-   统一的键盘和无障碍基础设施。
-   统一语义 Token 的画布表面视觉。

### 1.2 非目标

公共画布不负责：

-   `VisualDocument`、`collabVisualUpdate`、版本、AI
    proposal、保存和导出。
-   NovelCharacter、Worldview、Scene、Timeline、Plotline 等领域实体。
-   数据库、IPC、MCP、项目权限和业务审计。
-   业务节点类型、业务关系名称和证据。
-   统一强制的节点卡片样式。
-   自动替所有图表选择布局算法。

公共层不能导入 `src/components/collab` 或
`src/workbench/creative/novel`。

## 2. 推荐架构

``` text
src/components/graph-canvas/
├── GraphCanvas.tsx
├── GraphCanvasViewport.tsx
├── useGraphViewport.ts
├── graph-canvas.types.ts
├── graph-canvas.geometry.ts
├── graph-canvas.css
├── GraphCanvas.test.tsx
└── useGraphViewport.test.ts
```

文件可根据项目组件规模规范合并，但必须保持以下职责：

  ----------------------------------------------------------------------------------
  单元                                唯一职责
  ----------------------------------- ----------------------------------------------
  `GraphCanvas`                       组合视口、背景、世界坐标内容层；提供统一容器

  `GraphCanvasViewport`               pointer / wheel / pan / zoom / fit 的交互容器

  `useGraphViewport`                  纯视口状态与坐标变换，不访问业务数据

  `graph-canvas.types`                通用尺寸、坐标、视口和网格类型

  `graph-canvas.geometry`             纯几何工具，如 bounds、fit scale、坐标换算

  `graph-canvas.css`                  只负责公共画布视觉，不写业务节点私有样式
  ----------------------------------------------------------------------------------

首期不要求把 GraphEditor
的节点选择、撤销栈和节点编辑全部抽象进公共层。先抽取最稳定、跨场景一致的视口能力，避免形成过度泛化的图形引擎。

## 3. 推荐公共类型

``` ts
export interface GraphPoint {
  x: number;
  y: number;
}

export interface GraphSize {
  width: number;
  height: number;
}

export interface GraphBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GraphViewportState {
  pan: GraphPoint;
  zoom: number;
}

export type GraphGridStyle = "dots" | "lines" | "none";

export interface GraphCanvasThemeTokens {
  background: string;
  grid: string;
  surface: string;
  border: string;
  text: string;
  accent: string;
}
```

约束：

-   `pan` 使用视口 CSS 像素。
-   节点坐标和 `worldSize` 使用世界坐标。
-   `zoom` 是正数比例，首期建议限制
    `0.35–2.5`，具体值按原编辑器兼容性验证。
-   不将业务颜色、人物类型、节点语义塞入公共类型。
-   所有输入必须校验有限数值，禁止 NaN / Infinity。
-   `fitBounds` 必须处理空 bounds、零宽高和容器尚未测量的情况。

## 4. 建议组件 API

以下为设计契约，实际 TSX 签名由 Agent 按项目现有组件规范落地：

``` tsx
<GraphCanvas
  ariaLabel="关系图谱画布"
  worldSize={{ width, height }}
  viewport={viewport}
  onViewportChange={setViewport}
  minZoom={0.35}
  maxZoom={2.5}
  grid="dots"
  gridSize={24}
  interactionMode="browse"
  fitBounds={contentBounds}
>
  <GraphEdgesLayer />
  <GraphNodesLayer />
</GraphCanvas>
```

必要能力：

-   `interactionMode="browse"`：背景可平移，节点可选择；节点不允许拖动修改位置。
-   `interactionMode="edit"`：背景可平移；节点拖动由编辑器业务回调处理；公共层不保存节点。
-   `viewport`
    支持受控模式；如提供非受控模式，必须保证外部项目切换时可重置。
-   `onViewportChange` 只返回新的 `{pan, zoom}`，不传 DOM Event。
-   `worldSize` 决定世界坐标空间，不代表窗口实际尺寸。
-   `fitBounds` 将指定内容边界适配到当前视口并留出 padding。
-   `render children` 必须处于同一世界坐标层，且由一个 transform
    统一缩放/平移。
-   不在每个节点上分别计算缩放坐标。

## 5. 视口算法契约

### 5.1 屏幕 / 世界坐标

正向：

`screen = world * zoom + pan`

反向：

`world = (screen - pan) / zoom`

禁止在业务组件中重复写不同版本的坐标换算。

### 5.2 缩放锚点

滚轮缩放应尽量保持指针下方的世界坐标不漂移：

1.  计算 pointer 相对画布左上角的屏幕坐标。
2.  根据旧 zoom 计算 pointer 对应的世界坐标。
3.  更新 zoom 并 clamp。
4.  重新计算 pan，使同一世界坐标仍落在相同屏幕坐标。

如果当前 WebView 的 wheel 行为需要 Ctrl/Meta
才缩放，必须通过实机验证后统一，不允许在两个业务中行为不同。

### 5.3 适应画布

`fitBounds(bounds, viewportSize, padding)`：

-   内容为空：回到默认 zoom 和中心位置。
-   容器尺寸为 0：延迟到下一次有效测量，不写入 NaN。
-   zoom 取宽高两个适配比例的较小值，再 clamp。
-   bounds 中包含节点实际尺寸，不只计算节点左上角。
-   结果居中。
-   窗口 resize
    后不应无条件覆盖用户手动平移/缩放意图；只有初次加载、显式点击"适应画布"或图数据结构发生明确重排时才自动
    fit。

### 5.4 平移与指针生命周期

必须覆盖：

-   pointerdown / pointermove / pointerup。
-   pointercancel。
-   lostpointercapture。
-   指针离开画布。
-   多指触控的降级行为。
-   拖动开始时记录基准状态，避免累计误差。
-   画布内控件不触发背景平移。
-   `touch-action` 和 WebView pointer 行为实际验证。

## 6. GraphEditor 适配边界

GraphEditor 当前 `DragState` 同时包含 `node` 和 `pan` 两种状态。抽取时：

-   将 pan / zoom / fit / coordinate conversion 迁移到公共 Hook/组件。
-   GraphEditor 保留 node drag、multi-select、edge select、connect
    mode、undo/redo、dirty、save、AI proposal。
-   不改变 GraphContent、GraphNode、GraphEdge JSON Schema。
-   不改变 Rust `normalize_graph`、`render_graph_svg`、IPC
    命令或数据库结构。
-   原有节点 160×56、方向 TB/LR、边锚点和样式 preset 行为保持。
-   编辑器保存只由原有 `useVisualEditorSession` / `collabVisualUpdate`
    负责。
-   不能因画布抽取导致 Novel 依赖 GraphEditor。

## 7. Novel 适配边界

Novel 图谱使用同一公共视口：

-   节点数据由 Novel 自己的 projector 生成。
-   节点卡片由 Novel 自己的 `GraphNodeCard` 渲染。
-   关系线由 Novel 自己的 `GraphRelationEdge` 渲染。
-   只读模式禁止拖动节点改变业务位置。
-   用户拖动空白区域只平移画布。
-   选中节点和选中边由 Novel 管理。
-   详情检查器由 Novel 管理。
-   画布布局是派生 UI 状态，不写入小说实体字段。

## 8. 主题复用

### 8.1 复用原则

可复用 `getGraphEditorTheme()` 返回的 `tokens` 作为受控样式来源；不能把
`GraphEditorTheme.shapes` 当作所有业务节点的统一形状表。

-   `tokens.background / grid / surface / border / text / primary`
    可以映射到公共画布。
-   字体、圆角、边框宽度可作为样式 token。
-   流程图 `start / decision / store / module` 形状仍属于 GraphEditor。
-   小说人物、地点、事件等节点必须有自己的语义图标与类型色。
-   不在 Novel CSS 中硬编码主题颜色；使用全局 Design System Token。
-   样式预设只改变整体视觉皮肤，不能改变节点领域含义。

### 8.2 样式读取

-   继续复用 Rust 端固定资源版本和 SHA-256 校验。
-   主题缓存必须以 `{id, version, sha256}` 为键。
-   样式读取失败应显示可读错误或降级到应用主题；不能让图谱空白。
-   不允许把外部 Agent 提供的任意 CSS、SVG path 或 HTML 注入画布。

## 9. 性能和稳定性

首期建议基线：

-   普通交互目标：60 FPS 体验；至少确保 30 FPS 下拖动不明显卡顿。
-   首期可见节点上限由 Novel 数据分页控制，不由公共画布静默截断。
-   画布层只做 transform，不在每次 pointermove 时重建整个节点数据投影。
-   大图布局使用 `useMemo` /
    稳定输入缓存；不要在每次选择节点时重跑布局。
-   不在 pointermove 中触发 IPC、数据库或全图 BFS。
-   视口裁剪作为优化项，先基于真实数据压测再决定。
-   React 节点层和 SVG 边层使用稳定 key。
-   SVG marker、pattern 等 ID 必须使用 `useId()`
    或稳定命名空间，避免多画布冲突。

## 10. 明确禁止

-   复制 GraphEditor 全部代码后改名为 NovelGraphCanvas。
-   把 GraphContent / VisualDocument 变成跨业务唯一数据模型。
-   公共层直接调用 Tauri IPC。
-   公共层持有业务保存逻辑。
-   用 `<img src="data:image/svg+xml">` 承载需要交互的业务节点。
-   在公共组件中硬编码小说类型和关系名称。
-   为了"通用"而创建大型插件系统、全局事件总线或过度抽象的渲染注册表。
