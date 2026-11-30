# D2 外部 MCP 专业工作台 UI — 验收证据

- 时间：2026-11-30 19:45 (Asia/Shanghai)
- 任务：AI 能力中心 v118 整改 · 子任务 D2（外部 MCP Server，TaskDock 作为 Client 端）
- 执行环境：Windows 本地，pwsh 7，仓库 `D:\Develop\task_dock`
- 工作树纪律：未执行 `git clean / reset --hard / checkout / restore / add . / add -A / commit -a / stash`；**未提交任何改动**。

## 1. 独占改动文件

仅写入以下路径，未改动 `bridge.ts`、contracts、后端 Rust、`capability.css`、`CapabilityCenterPanel.tsx`、其它 Section 与 locales index。

| 类型 | 绝对路径 |
| --- | --- |
| 主组件（重写） | `D:\Develop\task_dock\src\components\capability\McpServersSection.tsx` |
| 测试（重写） | `D:\Develop\task_dock\src\components\capability\McpServersSection.test.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\McpServerList.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\McpDetailPanel.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\McpOverviewTab.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\McpToolsTab.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\McpCallDebugger.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\McpResourcesTab.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\McpPromptsTab.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\McpHistoryTab.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\JsonBlock.tsx` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\schema.ts` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\format.ts` |
| 子目录 | `D:\Develop\task_dock\src\components\capability\mcp\mcp.css` |
| i18n | `D:\Develop\task_dock\src\locales\zh-CN\capability-mcp.ts` |
| i18n | `D:\Develop\task_dock\src\locales\en-US\capability-mcp.ts` |

## 2. 后端契约使用情况

只调用 bridge 既有函数，未新增后端命令：

- `capabilityMcpServersList` / `capabilityMcpServerSave` / `capabilityMcpServerDelete`
- `capabilityMcpServerSetEnabled` / `capabilityMcpServerSetAllowHighRisk` / `capabilityMcpServerTest`
- `capabilityMcpServerCall(id, toolName, argsJson, authorizationId?)`
- `capabilityMcpCalls(serverId, offset, limit)`
- `agentMcpStatus`（仅 Server 端只读总览）

授权流程严格按冻结契约：首次调用不带 `authorizationId`；返回 `confirmation_required` 时展示确认面板，
用后端返回的一次性 `authorizationId` 再次调用；`disabled / denied / error` 展示真实原因；
成功展示 `report`（`ok / durationMs / isError / content / error`）。

## 3. 自动化测试结果

### 3.1 命令：`npx vitest run src/components/capability`

- 退出码：**0**
- 结果：**Test Files 6 passed (6)，Tests 49 passed (49)**，Duration 28.54s。
- 分文件：
  - RecipesSection.test.tsx — 5 passed
  - AgentAccessSection.test.tsx — 9 passed
  - ContextSection.test.tsx — 8 passed
  - KnowledgeSection.test.tsx — 10 passed
  - **McpServersSection.test.tsx — 11 passed**
  - SkillsSection.test.tsx — 6 passed

### 3.2 命令：`npx vitest run src/components/capability/McpServersSection.test.tsx`

- 退出码：**0**；**11 passed (11)**，Duration 2.53s（单文件运行 19.98s 含环境启动）。

覆盖断言（与任务要求一一对应）：

1. 双栏布局：`.cap-split.two` 存在，直接子 `.cap-col` 恰为 2 个，不再有中间空列。
2. 详情分区切换：概览 / Tools / Resources / Prompts / 历史 五个 `tab` 可切换。
3. Schema 表单生成与必填校验：`echo` 的必填 `text` 渲染为输入框；留空点「调用」出现「「text」为必填项」，
   `capabilityMcpServerCall` 未被调用；补齐后以 `JSON.stringify({text:"hello"})` 提交。
4. JSON 模式：非法 JSON（`{ not-json`）就地报「不是合法 JSON」，不提交请求。
5. `confirmation_required`：第一次调用 `authorizationId=null`；确认面板（alertdialog）展示工具名与风险；
   「确认并执行」后第二次调用携带返回的 `authorizationId="auth-1"`。
6. High 风险：`write_file` 展示「高风险：每次调用都需要后端确认令牌」与「只是偏好设置，不构成执行授权」说明。
7. 禁用 Server：显式展示「已禁用：所有执行入口将被后端拒绝」；所有「调用」按钮 `disabled`；不发起调用。
8. Resources：标注「当前版本不支持读取 Resource」，列出声明的 URI，提供「复制 URI」，不渲染伪造内容。
9. Prompts：标注「当前版本不支持获取 Prompt 详情」，列出名称，提供「复制名称」。
10. 调用历史：成功 / 失败两条记录、耗时 `12 ms` / `340 ms`、错误 `permission denied`；展开只显示元数据（记录 ID / 工具 / 时间 / 结果 / 耗时 / 错误），不含正文。
11. 回归：敏感启动参数脱敏展示（`secret-value` 不出现在界面），导出默认剔除、勾选包含秘密后才出现；新增保存真实参数，编辑未改参数时保留原值。

### 3.3 命令：`npx vitest run src/i18n`

- 退出码：**0**；**4 files / 39 tests passed**（zh/en 键集合一致、占位符一致、无未注册插值）。

### 3.4 命令：`npx tsc --noEmit`

- 退出码：**2**（全量仓库存在其它任务文件的历史/在途错误，非本任务引入）。
- 本任务独占文件（`src/components/capability/McpServersSection.tsx`、`src/components/capability/mcp/**`、
  两个 `capability-mcp.ts`）：**0 个类型错误**（按路径过滤无匹配）。
- 全量错误归属（按文件分组，共 685 行）：
  - `src/lib/componentLibrary/builtinManifest.generated.ts` — 661（生成文件，其他任务范围，任务说明已豁免）
  - `src/lib/componentLibrary/scanner.ts` — 10
  - `src/components/capability/skills/*`（SkillDetailPane / SkillInstanceList / SkillFilePreview / SkillsSection）— 12
  - `src/components/capability/RecipesSection.tsx` — 1
  - 以上均不在 D2 独占范围内，未修改。

## 4. 实现要点对照

- 左栏 Server 列表：连接状态（unknown/ok/failed/disabled）、transport、命令摘要、最近错误；空态提供「添加外部 MCP Server」入口。
- 右栏详情：概览（serverInfo、tools/resources/prompts 数量、lastConnectedAt、安全说明、陈旧提示）、Tools、Resources、Prompts、调试与调用历史。
- 工具调用：Schema 表单（string/number/boolean/enum/array/object，必填标记与类型校验）↔ JSON 原始编辑器，切换保留内容；提交前真实校验（JSON 可解析、必填、类型、enum 取值），错误就地提示，无效请求不发出。
- 风险提示：风险等级 + 风险原因；Medium/Unknown 首次确认提示；High 每次后端确认提示；`allowHighRisk` 仅偏好说明；annotations 标注为不可信提示。
- 请求/响应分区独立滚动；响应支持格式化 JSON / 原始文本切换、复制、错误诊断（耗时、错误码/消息）；调用完成后刷新历史。
- 复用既有能力：`src/components/ui` 基础组件（Dialog / ConfirmDialog / Switch / StatusBadge / EmptyState / SectionTabs）、`lib/clipboard` 复制、`files/preview/codeHighlight` 高亮；新样式仅写入 `mcp/mcp.css`，颜色/间距/圆角走语义 Token。
- 状态完整：加载、错误横幅、禁用横幅、陈旧提示、空态均有覆盖。

## 5. 未完成项与限制

- 未做真实 Tauri/后端联调：调用、授权令牌、连接测试均为 jsdom + `vi.mock("../../lib/bridge")` 验证；真实策略以后端为准。
- Resource 读取、Prompt 获取/预览后端能力未实现，UI 按契约明确标注「当前版本不支持」，未伪造内容。
- Schema 校验为轻量校验（必填、基础类型、enum、复合类型 JSON 可解析），未覆盖完整 JSON Schema 约束（minLength / pattern / 嵌套对象逐项校验 / 数组元素校验）。
- 历史记录仅展示后端已记录元数据；调用正文与参数不落历史（与后端记录范围一致）。

## 6. 与冻结契约的偏差

- 无功能性契约偏差：未新增 IPC 命令、未改 bridge 签名、未改 contracts 类型；Server 端（外部 Agent 连 TaskDock）仅保留只读总览，Server 管理仍归属设置页与 A 持有范围。
- 展示层补充：概览「能力数量」「陈旧提示」、调试器风险原因/annotations 标签、历史分页「加载更多」为 UI 增强，不改变后端契约。
