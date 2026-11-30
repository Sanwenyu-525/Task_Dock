# 文件工作区整改（第二轮）：经验沉淀与实施记录

- 日期：2026-11-30（Asia/Shanghai）
- 模块：`workspace/files`、`workbench/context`、`transfer`（工作篮/剪贴板页签）
- 状态：**代码、测试、文档同轮落地；Windows WebView2 原生验收按 04 的清单执行/记录**
- 唯一功能台账：[`docs/features/files-workspace.md`](../../features/files-workspace.md)
- 验收矩阵：[`docs/acceptance/files-workspace.md`](../../acceptance/files-workspace.md)
- 测试矩阵：[`docs/testing/files-workspace.md`](../../testing/files-workspace.md)
- 总览路线图：[`docs/files-workspace/00-总览与开发路线图.md`](../00-总览与开发路线图.md)

> 本目录记录**第二轮整改**：上一轮验收失败后，架构负责人已逐项核对源码并确认缺陷；
> 本轮不再重复调查、不再输出泛泛的整改计划，而是以「缺陷 → 根因 → 修复 → 证据」的
> 方式直接落地。所有结论必须能在当前源码与测试输出中复现。

---

## 1. 这套文档解决什么问题

第一轮整改交付了方案和部分实现，但验收时暴露了三类问题：

1. **边界没有落到代码结构上**：工作篮底部发送区写在页签条件分支之外，剪贴板页签
   因此复用了工作篮的目标目录、移出与发送操作；页签计数也复用了工作篮的 selection。
2. **「看起来有数据」掩盖了真实状态**：上下文栏直接消费行动中心的全局 feed，
   Agent 快照缺失时用 `?? 0` 兜底，当前任务的「未设置/加载/失效/错误」被压缩成一个
   `!currentTask` 分支，用户无法判断自己看到的是真实 0、还没加载，还是引用已失效。
3. **样式作用域与选择器优先级靠注释约束**：检查器的搜索框被「弹窗面板变体」规则覆盖，
   快速预览的尺寸写在遮罩 className 的后代选择器上，测试还在强制旧选择器。

本目录把上述经验固化为五类可复用规范：现状审计、UI/交互规范、接口边界、测试验收矩阵、
给开发 Agent 的执行提示词。它**不建立第二份 Feature Registry**，功能 ID 与状态仍以
`docs/features/files-workspace.md` 为唯一事实源。

---

## 2. 文档地图

| 文档 | 内容 | 适用场景 |
|---|---|---|
| [`01-现状审计与目标架构.md`](01-现状审计与目标架构.md) | 六项缺陷的实测症状、代码级根因、目标结构与文件所有权 | 接手整改、复核根因、评审方案 |
| [`02-UI与交互整改规范.md`](02-UI与交互整改规范.md) | 工作篮/剪贴板页签、上下文栏状态、常用目录、检查器、快速预览、新建文件夹的交互口径 | 前端开发、UI 走查、验收对照 |
| [`03-分阶段实施计划与接口边界.md`](03-分阶段实施计划与接口边界.md) | 阶段拆分、Store/Bridge 变化、禁止新增项、回滚与兼容 | 排期、接口评审、代码合并 |
| [`04-测试与验收矩阵.md`](04-测试与验收矩阵.md) | 缺陷 → 自动化用例 → 命令 → 原生场景 → 证据 | 跑测试、真机验收、交付报告 |
| [`05-开发Agent执行提示词.md`](05-开发Agent执行提示词.md) | 可直接复用的执行提示词与硬约束 | 分派子 Agent、约束并行改动 |

---

## 3. 本轮修复一览（与 04 的证据一一对应）

| 编号 | 缺陷 | 关键文件 | 结论 |
|---|---|---|---|
| A | 剪贴板页签出现工作篮发送区，且借用工作篮 selection | `src/components/transfer/TransferPanel.tsx` | 发送区移入工作篮分支；剪贴板只用 `clipSelected`；新增「打开完整剪贴板」真实导航 |
| B | 上下文栏借用行动中心全局 feed；Agent 假 0；当前任务四态混为一谈 | `src/workbench/WorkbenchContextPane.tsx` | 独立 `actionsFeed(intervention, include_acked=false)`；五态当前任务；快照缺失显示「—」并可重试 |
| C | 常用目录无法浏览/编辑；`window.confirm`；删除失败文案错 | `WorkspaceFoldersDialog.tsx`、`useFilesWorkspaceStore.ts` | 接入 `pickFolder`；新增 `updateWorkspaceFolder` 复用既有 Bridge；统一 `ConfirmDialog`；错误文案区分 |
| D | 检查器搜索框被 panel variant 覆盖 | `src/components/files/preview/preview.css` | 宿主复合选择器提高优先级；保留 280–720 边界；修正 Store 过期注释 |
| E | 快速预览样式挂在遮罩 className 的后代上 | `files.css`、`styles-dialog.test.ts` | 作用域改为 `.ui-dialog.fw-preview-panel`；测试不再强制旧选择器 |
| F | 新建文件夹已存在，但失败反馈与入口唯一性缺证据 | `FilePane.*.test.tsx` | 仅补真实用户操作测试与视觉检查项，不重开发 |

---

## 4. 事实优先级与更新规则

1. 代码与可复现输出 > 测试/真机证据（命令、时间、退出码、证据路径）> 文档。
2. 任何 `PASS` 必须绑定当时的 commit / buildId 与命令输出，不能跨 HEAD 继承。
3. 行为或接口变化时，同步更新：本目录对应规范 → `docs/testing/files-workspace.md` →
   `docs/acceptance/files-workspace.md` → `docs/features/files-workspace.md`。
4. 未执行的项目必须写「未执行」；环境阻塞写 `ENVIRONMENT BLOCKED`；证据不足不得记为通过。
5. Feature Registry 统一按实际 **52 项 / 23 P0 / 19 P1 / 10 P2 / 24 TESTING / 17 PARTIAL / 11 PLANNED**
   统计，不得再复制旧的 51 项口径。

---

## 5. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-30 | 建立本目录与五份规范；六项缺陷同轮修复；补充目标 Vitest 用例；更新总览、UI_SPEC、测试/验收/功能台账统计口径 |
| 2026-11-30 | 完成 Windows WebView2 原生验收取证；04/acceptance §24.3/testing §25.4 回填 PASS/PARTIAL/未验证 与截图路径 |
| 2026-11-30 | 第三轮复验 **CONDITIONAL PASS**：回写原始体验目标；N-D1/N-D2 由 PASS 改 FAIL；登记上下文实时性、检查器 120px、快速预览尺寸策略、上下文交互、工作篮空间与常用目录收尾要求 |
| 2026-11-30 | 第三轮整改落地：上下文 `lastLoadedAt` 实时刷新、检查器容器查询去反压、快速预览四类尺寸、上下文入口/作用域、工作篮 footer 与抽屉高度、常用目录文案/三态；目标 7 文件 157/157；原生 D1/D2 复测；文档回填实测与 BLOCKED |

---

## 6. 本轮验收结论（2026-11-30 第三轮整改后）

- **基线**：审计起点 `main @ da6d98e`；原生取证时工作树由其他 Agent 推进到 `58dd49b`，
  断线重连后又推进到 `e114ad1`（未触碰本任务文件），本轮全程未 reset/clean/覆盖他人改动。
  原生证据来自隔离 debug 实例 buildId `676fec`（Vite HMR 应用当时工作树）。
- **代码提交**：`a456948`（`fix(files-workspace): 完成第三轮定向整改与验收回填`，28 文件，
  +1163/-132）；本文档绑定提交紧随其后。
- **静态检查**：`npm run typecheck`、`npm run styles:guard`（10 个样式文件）均 exit 0；
  `npm run docs:check` 报告模式 exit 0，2 个错误属其他 Agent 的 AI 能力中心文档，与本轮无关。
- **全量回归**：546 个测试文件运行超过 30 分钟未收敛，已主动停止；期间 `WorkbenchShell`
  5s 契约用例受全量并发负载出现超时。未改超时/断言；该次全量不用于 PASS。
- **自动化 PASS**：目标 7 文件 **157/157**（含上下文 19、Transfer 10、WorkspaceFolders 12、
  FileTextPreview 14+3、QuickPreview 31、previewKind 68），exit 0。
- **文件域**：历史 `FileTextPreview.test.tsx` + `FileList.layout.test.tsx` 联合 **43/43**
  通过，旧失败未复现；文件域全量 54 文件 **651/652**，唯一失败为其他 Agent 在途
  `Popover.tsx` portal 表达式与旧源码断言失配，未改、未代交。
- **原生 PASS**：检查器 280/360 输入 198/196 CSS px 且实际搜索跳转；520 输入 160.8、
  单行；720 DOM 强制 360.8、单行（拖动 `BLOCKED`）；快速预览阅读/源码/工作/媒体/紧凑
  五态空间策略；上下文首页四作用域/入口；工作篮固定列与窄窗抽屉；常用目录常规/窄窗；
  深色与浅色主题。
- **原生 BLOCKED**：上下文实时刷新/加载/失效/错误/旧快照、剪贴板真实选择加入工作篮、
  焦点归还（锁屏、无故障注入、无剪贴板条目）。
- 证据：`docs/screenshots/files-workspace-remediation-20261130/round3/`（17 张）；
  Feature Registry 仍按 **52 项 / 23 P0 / 19 P1 / 10 P2**，不新增功能计数。
  **PARTIAL/未验证/BLOCKED 不计入 PASS。**

