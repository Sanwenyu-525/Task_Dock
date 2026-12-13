# 游戏空间 P1 状态一致性与对象工作台专项验收

核对日期：2026-12-07。源码起点：`main@d636ccd` 的共享工作树。本专项不暂存、不提交，不修改其他并行任务的文件，不改数据库或 IPC。

## 改动与原因

- `src/workbench/creative/game/overview/GameOverview.tsx`：概览阶段读数以 `projectId`、阶段快照、加载和错误一起保存。渲染时先按当前项目匹配，旧项目数据不跨一次渲染泄漏。请求失败仅保留同一项目的上次成功值。过期请求由 effect 清理与手动刷新序号双重隔离。真实响应的 `projectId` 不匹配时拒绝，不将 B 的首次失败写成 A 的刷新失败。
- `src/workbench/creative/game/GameContentDialog.tsx`：对象详情原先直接渲染不带所选对象约束的旧响应；切对象后，新对象周边读取与上个对象控制项可能短暂并存。项目切换现在重建对话框业务状态；对象详情需同时匹配项目及对象 ID，切换立即隐藏旧详情与写入口，清除上个对象的父层表单草稿与快照。同对象切页签/刷新不会清掉表单；子面板沿用对象 key。父层写入、打开引用及版本比较在途时可浏览当前对象页签，但暂不允许切到另一个对象或关闭；外部定位等待当前动作结束。未增加第二套数据、IPC 或布局壳。
- `src/workbench/creative/game/overview/GameOverview.test.tsx`：A→B 时立即隔离；B 首次读取失败；A 迟到不能覆盖 B；响应项目不匹配；连续刷新中过期成功和失败均不可覆盖最新结果；保留了原同项目刷新失败的场景。
- `src/workbench/creative/game/GameContentDialog.test.tsx`：新增键盘页签/草稿保留与不重复读取、A→B 对象详情/草稿隔离、跨项目响应形状和归属校验，以及关联保存未完成时阻止切到另一对象。

## 对象工作台审查

| 项 | 源码 / 组件检查 | 未验证 |
| --- | --- | --- |
| 选中态、键盘 | 复用 `SectionTabs` 的原生页签语义、方向键与 roving tabindex；未改统一样式。外层通用 `Dialog` 继续处理 Escape、焦点陷阱和焦点恢复。 | Windows 实体焦点、键盘顺序、窄窗轨道滚动、系统 DPI。 |
| 切页签与切对象 | `GameObjectWorkbench` 已打开页签保持挂载，不自动提交；对象身份变化时才重建子面板。父层旧对象数据和草稿现在同步隔离。 | 多次切换时慢速写入与系统原生文件选择联动。 |
| 加载 / 失败 / 只读 | 目录与详情已有加载、失败和重试分支；详情失败仍可重试，不开放该对象写入口。归档项目和归档对象沿用现有控制。 | 真机网络/IPC 故障注入。 |
| 密集数据及长内容 | 参数使用限制网格及窄宽媒体查询；对话框正文为公共滚动容器。目录继续限制读取 100 项，不把已有上限当作大数据验证结果。工程实现条目的标题与完整路径拼在单行省略文本中，当前没有展开或复制路径入口；窄窗可浏览不等于能完整核对路径。标为待独立真机复验的 UI 问题，不改共享样式。 | 真实普通/窄窗、Light/Dark、长标题/长路径及复杂参数，尚无前后截图。 |
| 文件拆分 | 当前对话框主要风险是对象读写共享状态；先补归属守卫。保留已有详情工作台和分区组件，后续若拆分，优先将纯目录展示和机制参数表独立，避免搬动请求和提交状态。 | 本轮不做结构拆分。 |

应补的专项风险：各分区之间并非共享同一请求，部分父层关联/影响/版本数据仍会在详情开启时预读。已证明切已打开页签不会重复读取详情，不等同于全链路性能去重。保存按钮遵循既有忙态；未声明所有跨业务动作已做全局互斥。本轮父层关联保存用延迟响应覆盖了切换阻断；归属于各子面板的独立写操作仍按各自原有生命周期执行，不将父层保护当作跨业务全局锁。

## 本轮证据

- 源码运行 `git diff --check -- src/workbench/creative/game/overview src/workbench/creative/game/GameContentDialog.tsx src/workbench/creative/game/GameContentDialog.test.tsx`：退出 0。
- 联合命令：`npm run test -- --run --maxWorkers=1 src/workbench/creative/development/lifecycle src/components/roadmap/PlanningWorkspace.focus.test.tsx src/workbench/creative/game/overview/GameOverview.test.tsx src/workbench/creative/game/GameContentDialog.test.tsx src/workbench/creative/game/lifecycle/GameLifecyclePanel.test.tsx src/components/capability/KnowledgeSection.navigation.test.tsx src/components/capability/KnowledgeSection.test.tsx src/components/capability/knowledge`。原始 [联合日志](../workspaces/development/evidence/lifecycle-operations-20261207/combined-vitest.log)：大型联合命令退出 1（其他模块 `LifecyclePlanningTask` 两条断言使用未加载的匹配器）；本专项 `GameOverview` 5/5、`GameContentDialog` 29/29、`GameLifecyclePanel` 8/8。联合测试已读取对象工作台首批改动，但不包含随后的待定 IPC 导航保护。
- 最终复跑：`npm run test -- --run --maxWorkers=1 src/workbench/creative/development/lifecycle/LifecyclePlanningTask.test.tsx src/workbench/creative/game/GameContentDialog.test.tsx`，[原始日志](../workspaces/development/evidence/lifecycle-operations-20261207/vitest-recheck.log)，退出 0。`GameContentDialog` 30/30，含新增长耗时写入导航测试；与未变的概览、游戏阶段套件合计 43/43。全量 TypeScript 检查未在本专项单独启动，不能从 Vitest 推断通过。
- Windows 原生验收前置：pywin32 可用，Vite 1420 已监听；已有 Debug EXE 早于本轮前端改动，尚未完成同源配套和本轮截图。检测时机器约 0.8 GiB 可用内存且其他工作占用构建资源，未启动原生实例，更未访问用户数据库。不将组件测试当作截图或真机结果。

结论：P1 修复及 P2 已覆盖交互的定向前端自动化通过（43/43）；P2 原生视觉验收 ENVIRONMENT BLOCKED，类型检查未经本专项验证，整体不标记完整 PASS。

## 后续：工程实现引用的长路径

- 仅调整 `GameContentDialog.tsx` 和 `game-content.css` 的展示：路径单独占一行，可换行并可选取；标题与元信息允许折行。状态和打开 / 移除规则不变。无路径仍显示「未登记路径」。
- 在 `GameContentDialog.test.tsx` 的引用详情用例中增加长中文路径和无路径回退断言，并保留原有文件打开、缺失禁用及移除验证。
- `npm run styles:guard -- --files src/workbench/creative/game/game-content.css` 和游戏空间 `git diff --check` 均退出 0。定向 Vitest 未启动：执行前可用内存 1220 MiB，低于本次 1536 MiB 门槛（预检退出 75）。Windows 窄窗、主题及截图未验证。上文 43/43 是上一轮结果，不包含本补丁。
