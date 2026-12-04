# Agent 执行提示词 01｜公共 GraphCanvas 抽取与 Visual Workbench 回归

你现在负责 Task Dock
的公共交互图谱画布基础设施。不是让你重新开发图形编辑器，也不是让你顺手重构
Visual Workbench。

## 一、任务目标

从现有 `GraphEditor` 中抽取最小、稳定、跨业务复用的视口基础设施：

-   画布坐标系。
-   背景网格。
-   平移。
-   缩放。
-   以指针为锚点缩放。
-   适应画布。
-   坐标转换。
-   pointer capture / cancel / lost capture 的稳定处理。

随后让原 `GraphEditor` 使用公共组件，但保留其所有业务编辑能力。

## 二、开发前必须调查

先执行并记录：

``` bash
git status --short
git diff -- src/components/collab/editors/GraphEditor.tsx
git diff -- src/components/collab/editors/graph-editor.css
git diff -- src/components/collab/editors/graph-types.ts
git diff -- src/components/collab/editors/graph-editor-theme.tsx
```

特别注意：共享工作树已有大量其他 Agent 修改。禁止
reset、checkout、clean、stash、覆盖或格式化无关文件。必须先识别上述文件中哪些修改属于其他任务，合并时保留。

阅读：

-   `src/components/collab/editors/GraphEditor.tsx`
-   `src/components/collab/editors/graph-types.ts`
-   `src/components/collab/editors/graph-editor-theme.tsx`
-   `src/components/collab/editors/GraphPreview.tsx`
-   `src/components/collab/editors/GraphEditor.test.tsx`
-   `src/components/collab/editors/GraphEditorRenderer.test.tsx`
-   `src/components/collab/editors/GraphPreview.test.tsx`
-   `docs/visual-workbench/13-第三轮整改验收报告.md`
-   `docs/visual-workbench/14-第三轮验收遗留问题复验-20261204.md`
-   本包 `01-shared-graph-canvas-architecture.md`

## 三、禁止事项

1.  不修改 GraphContent / GraphNode / GraphEdge JSON Schema。
2.  不修改 Rust `visual_render.rs`、`normalize_graph`、IPC
    命令和数据库。
3.  不改变 `collabVisualUpdate`、编辑会话、版本、保存和导出语义。
4.  不把 GraphEditor 的 palette / property panel / AI proposal
    搬入公共组件。
5.  不把 Novel 类型或逻辑写进公共组件。
6.  不把 GraphPreview 的静态 SVG `<img>` 变成公共交互实现。
7.  不新增大型图形库，除非先给出依赖分析并获得批准。
8.  不因抽取而删除现有测试。

## 四、实施步骤

### Step 1：先建立公共纯函数和类型

新增 `src/components/graph-canvas/`，最少包含：

-   `graph-canvas.types.ts`
-   `graph-canvas.geometry.ts`
-   `useGraphViewport.ts`
-   `GraphCanvasViewport.tsx`
-   `GraphCanvas.tsx`
-   `graph-canvas.css`
-   对应测试

实现： - `screenToWorld` - `worldToScreen` - `clampZoom` - `fitBounds` -
`zoomAtPoint` - `panBy`

所有数值校验 finite；空 bounds、零尺寸、未测量容器都必须安全降级。

### Step 2：实现视口组件

公共视口负责： - overflow hidden。 - 背景网格。 - world layer
transform。 - pan / zoom / fit。 - pointer lifecycle。 - 受控 viewport
state。 - browse / edit 两种交互模式。

`browse`： - 空白画布可平移。 - 节点可选择。 - 节点不允许拖动改变位置。

`edit`： - 空白画布可平移。 - 节点拖动由 GraphEditor 业务层处理。 -
公共层不得保存节点位置。

画布内节点和按钮交互不能触发背景平移。必须覆盖 pointercancel /
lostpointercapture。

### Step 3：迁移 GraphEditor

只迁移： - `zoom` - `pan` - 背景网格 - 视口 transform - 适应画布 /
坐标换算

保留： - `DragState` 中的 node drag 业务部分。 - selectedIds /
selectedEdgeId。 - connectFrom。 - history / future。 - applyLayout。 -
property panel。 - `useVisualEditorSession`。 - `collabVisualUpdate`。 -
AI proposal。 - export / preview。

若迁移需要修改原有指针处理，先写测试再修改。不能为了 API 适配而重写整个
GraphEditor。

### Step 4：测试

先跑新公共组件测试，再跑：

``` bash
npm run typecheck
npx vitest run src/components/graph-canvas src/components/collab/editors/GraphEditor.test.tsx src/components/collab/editors/GraphEditorRenderer.test.tsx src/components/collab/editors/GraphPreview.test.tsx
npm run styles:guard -- src/components/graph-canvas/graph-canvas.css src/components/collab/editors/graph-editor.css
```

测试必须覆盖： - pointer anchor zoom。 - zoom clamp。 - fitBounds。 -
resize 不覆盖用户意图。 - pan。 - pointercancel。 - node drag 不被 pan
抢占。 - read-only browse 不移动节点。 - GraphEditor 保存/undo/redo/AI
proposal 不退化。 - GraphPreview 仍使用 Rust Renderer。

## 五、交付报告

必须给出： 1. 修改文件清单。 2. 公共组件 API。 3. GraphEditor
哪些职责仍留在业务层。 4. 每条测试命令、退出码、实际通过数量。 5.
未覆盖的原生 UI 行为。 6. Git diff 与其他 Agent 在途修改保护说明。 7.
若有失败，说明根因和修复，不允许跳过门禁。
