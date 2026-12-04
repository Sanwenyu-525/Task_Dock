# 04｜开发路线、测试门禁与交付验收

## 1. 实施原则

-   先抽最小公共基础设施，再迁移两个业务。
-   不在同一轮同时重写 GraphEditor、Novel 数据模型和所有关系源。
-   先保证旧功能不退化，再增加图谱能力。
-   第一阶段不新增数据库表。
-   先用现有 IPC / Snapshot 组合投影；只有实测证明 IPC 往返或全量
    Snapshot 是瓶颈时才增加聚合服务。
-   每阶段单独测试、独立提交边界和记录证据。
-   共享工作树已有改动必须保留。

## 2. 阶段计划

### P0｜文档与基线

产物： - 本工程文档包。 - ADR-0030。 - Visual Workbench 与 Novel
文档索引更新。 - 当前 GraphEditor / SettingsGraphPanel 测试基线。

验收： - 文档链接真实存在。 - ADR 状态明确。 - 既有 dirty files
已审阅，不会覆盖其他 Agent 修改。 - 不把历史测试记录当成本轮测试。

### P1｜公共画布视口抽取

范围： - 新增 `src/components/graph-canvas/`。 - 抽取 pan / zoom / fit /
grid / coordinate conversion。 - GraphEditor 迁移到公共视口。 - 保留
GraphEditor 节点拖动、选择、连线、撤销、重做、保存和 AI proposal。 -
不修改 VisualDocument / GraphContent JSON Schema。 - 不改 Rust Renderer
/ 数据库 / MCP。

必须先做： - 读取当前 GraphEditor.tsx、graph-editor.css、graph-types.ts
的 Git diff。 - 读取
`GraphEditor.test.tsx`、`GraphEditorRenderer.test.tsx`、`GraphPreview.test.tsx`。 -
建立公共画布单测，再替换旧视口。 - 不允许一次性复制整套编辑器。

### P2｜Novel 全局子图 MVP

范围： - 抽离 `novelGraph.project.ts` 纯投影函数。 - 人物 /
世界观节点。 - 人物关系边、势力派生边。 -
全局网络布局，不再仅显示选中节点的环形邻居。 - 公共 GraphCanvas browse
模式。 - 节点卡片、边方向、hover 高亮、选中详情。 - 保留 Tree / List
等价视图。 - 不新增领域关系。

### P3｜桌面关系分页与状态完善

范围： - Tauri `novel_character_relation_list` 增加可选分页参数。 -
使用已有 `relation_list_page_in_conn()`。 - 返回 total / limit / offset
/ hasMore 或项目现有 Page 契约。 - 旧调用不传分页参数时兼容旧行为。 -
SettingsGraphPanel 增加关系分页游标、独立 loading / error / retry /
request sequence。 - 对项目切换和迟到响应增加测试。 - 不新增 migration。

### P4｜场景、时间线、剧情线与大纲关联

范围： - 场景 Snapshot + links。 - 时间线 Snapshot + eventLinks +
relations + presentations。 - StoryPlanning Snapshot + nodes / plotlines
/ nodePlotlines。 - 逐来源映射真实节点和边。 -
来源独立加载、独立错误和局部重试。 -
所有弱引用先验证目标存在；悬空目标进入诊断，不创建伪节点。 -
不把不同语义混为一类，例如事件发生时间 ≠ 章节叙事呈现顺序。

### P5｜对象级跳转与高级分析

范围： - 与工作空间负责人确认 `CreativeNavigationTarget` 统一契约。 -
节点详情可定位人物、设定、场景、事件、剧情线、大纲节点、章节。 -
路径分析支持方向语义和子图范围说明。 -
后续再评估角色弧光、关系阶段、Story Thread。

对象级导航若涉及工作空间全局路由，应由集成负责人统一修改，不能由图谱组件私自操作其他面板内部状态。

### P6｜原生 UI、性能和发布验收

-   Windows Tauri Dev 实机。
-   明暗主题。
-   窗口尺寸与 DPI。
-   大图性能。
-   完整回归。
-   证据截图和命令日志。

## 3. 文件修改边界

### 公共画布 Agent

允许新增： - `src/components/graph-canvas/*` -
`src/components/graph-canvas/*.test.tsx`

允许修改： - `src/components/collab/editors/GraphEditor.tsx` -
`src/components/collab/editors/graph-editor.css` - 相关测试

前提：先核对这些文件现有 diff，保留其他 Agent 的已完成修改。

禁止修改： - `src-tauri/src/collab/*` - `VisualDocument` 数据模型 -
小说领域模块 - 全局 CSS Token 定义（除非另行批准）

### Novel Graph Agent

允许新增： - `src/workbench/creative/novel/novelGraph/*` - Novel
图谱组件拆分文件与测试 -
`src/workbench/creative/novel/SettingsGraphPanel.tsx` -
`src/workbench/creative/novel/settingsGraph.css` -
`src/workbench/creative/novel/relationIpc.ts` - 对应 Tauri 小说关系 list
命令和测试（P3）

前提：先核对上述文件现有 diff 和迁移历史。

禁止： - 新建第二套人物/世界观关系表。 - 修改已发布 migration。 - 直接写
VisualDocument。 - 把 Novel Graph 业务逻辑放进
`src/components/graph-canvas`。

## 4. 自动化测试

### 公共画布单测

-   zoom clamp。
-   pointer anchor zoom。
-   screen ↔ world 坐标换算。
-   fitBounds：空 bounds、零宽高、超长内容、容器为 0。
-   pan 起止与 pointercancel。
-   lostpointercapture。
-   节点交互不触发背景平移。
-   read-only browse 模式不移动节点。
-   resize 不覆盖用户手动视口意图。
-   多画布 SVG ID 不冲突。

### GraphEditor 回归

运行： - `src/components/collab/editors/GraphEditor.test.tsx` -
`src/components/collab/editors/GraphEditorRenderer.test.tsx` -
`src/components/collab/editors/GraphPreview.test.tsx`

验证： - 节点拖动、选择、多选、连线、边选择。 - 自动布局。 - undo /
redo。 - dirty / save。 - 保存冲突和草稿保护。 - AI proposal 确认。 -
SVG 预览仍走 Rust Renderer。 - GraphContent 保存格式不变。

### Novel Graph 单测

-   节点 ID 命名空间不冲突。
-   人物关系方向保留。
-   多条同端点关系不被合并。
-   派生势力边只在唯一精确匹配时生成。
-   同名势力歧义跳过。
-   scene / event / outline / plotline 关系只从真实 ID 建立。
-   悬空弱引用不创建虚假节点。
-   部分 Snapshot 失败不清空其他来源。
-   项目切换时旧请求不回写。
-   relation paging offset / total / hasMore。
-   路径分析遵守方向模式。
-   过滤后路径只使用可见子图。
-   大图布局确定性和时间预算。
-   empty / no-edge / no-results / error 状态互不混淆。

## 5. 工程门禁

按当前 package scripts 和项目实际规范运行，至少包括：

``` bash
npm run typecheck
npx vitest run src/components/graph-canvas src/components/collab/editors/GraphEditor.test.tsx src/components/collab/editors/GraphEditorRenderer.test.tsx src/components/collab/editors/GraphPreview.test.tsx
npx vitest run src/workbench/creative/novel/SettingsGraphPanel.test.tsx src/workbench/creative/novel/novelGraph
npm run styles:guard -- src/components/graph-canvas/graph-canvas.css src/components/collab/editors/graph-editor.css src/workbench/creative/novel/settingsGraph.css
npm run docs:check
```

如果新增 Rust 分页命令，必须运行对应 Rust 单元 /
集成测试，并记录实际命令和退出码。不得只依赖 TypeScript mock 证明 SQL
分页正确。

注意： - 不要把当前历史报告中的测试结果冒充本轮结果。 - `docs:check`
通过不等于 `docs:check:strict` 通过。 - 若共享 Windows Cargo
环境空间不足，必须保留真实失败记录并选择隔离目标重试；不能跳过 Rust
测试后宣称通过。

## 6. 原生 UI 验收

必须在真实 Tauri Dev + 当前工作树前端验证：

    容器内容宽度 验收重点
  -------------- ------------------------------------
             320 工具栏折行、无横向溢出、画布可缩放
             520 筛选/详情折叠，画布主视图优先
             690 单列切换，画布不被面板挤压
            1040 中屏双栏/抽屉策略
            1440 完整三栏，画布主视觉足够大

另验： - Light / Dark。 - 100% / 125% / 150% 缩放。 -
pointer、wheel、键盘。 - 100 / 300 / 500 节点级数据集。 -
关系分页、切项目、归档项目。 -
画布截图中节点标签清晰、关系线可辨、无重叠严重区。

## 7. 最终验收标准

### 公共画布

-   GraphEditor 的现有编辑能力不退化。
-   Novel 和 Visual Workbench 使用同一视口基础设施。
-   公共层无业务 imports、无 IPC、无持久化。
-   画布平移、缩放、fit 行为一致。
-   样式主题可复用但业务语义独立。

### 小说图谱

-   全局子图展示当前可见范围内全部节点与关系，不再只显示选中节点的环形邻居。
-   所有关系均有真实来源，且方向明确。
-   关系详情能查看说明和证据。
-   大图使用分页 / 范围限制，不全量无上限读取。
-   当前子图 / 全项目总量区分清楚。
-   失败、空数据、无关系、筛选无结果状态不同。
-   归档项目只读。
-   画布布局不修改领域数据。
-   详情可返回原业务对象；若暂不支持对象级定位，必须明确提示只切换模块。

## 8. 回滚策略

-   P1：公共组件引入后如回归失败，可暂时让 GraphEditor
    使用原视口实现；不得删除新组件前先验证依赖。
-   P2：Novel Graph 可保留旧 GraphStage / ListStage 为
    fallback，切换由局部视图开关控制；不能删掉旧可访问视图。
-   P3：桌面分页参数为可选，出现问题时可回退为旧无分页调用；后端 helper
    不影响旧路径。
-   P4：每个 Snapshot Provider 可独立关闭，不影响人物 / 世界观基础图谱。
-   所有回滚不得 revert 其他 Agent 的修改。
