# E2 项目上下文 + 能力配方工作台 UI — 验收证据

- 时间：2026-11-30 20:35 (Asia/Shanghai)
- 任务：AI 能力中心 v118 整改 · 子任务 E2（项目上下文工作台 + 能力配方工作台）
- 执行环境：Windows 本地，pwsh 7，仓库 `D:\Develop\task_dock`
- 工作树纪律：未执行 `git clean / reset --hard / checkout / restore / add . / add -A / commit -a / stash`；**未提交任何改动**；未改 `bridge.ts`、contracts、后端 Rust、`capability.css`、`CapabilityCenterPanel.tsx`、其它 Section 与 locales index。

## 1. 独占改动文件

| 类型 | 绝对路径 |
| --- | --- |
| 主组件（重写） | `D:\Develop\task_dock\src\components\capability\ContextSection.tsx` |
| 主组件（重写） | `D:\Develop\task_dock\src\components\capability\RecipesSection.tsx` |
| 测试（重写） | `D:\Develop\task_dock\src\components\capability\ContextSection.test.tsx` |
| 测试（重写） | `D:\Develop\task_dock\src\components\capability\RecipesSection.test.tsx` |
| 上下文子目录 | `D:\Develop\task_dock\src\components\capability\context\ProfileList.tsx`（Profile 列表/默认徽标/设为默认） |
| 上下文子目录 | `D:\Develop\task_dock\src\components\capability\context\ResourceConfigPanel.tsx`（基础信息 + 四类资源选择器） |
| 上下文子目录 | `D:\Develop\task_dock\src\components\capability\context\ResourcePicker.tsx`（多选搜索选择器，无手输 ID） |
| 上下文子目录 | `D:\Develop\task_dock\src\components\capability\context\AssemblyPreviewPanel.tsx`（后端装配预览：sections/sources/budget/excluded） |
| 上下文子目录 | `D:\Develop\task_dock\src\components\capability\context\TaskBindingPanel.tsx`（任务级 Profile 绑定/解绑） |
| 上下文子目录 | `D:\Develop\task_dock\src\components\capability\context\shared.ts`（草稿类型/归属与风险映射/复合键） |
| 上下文子目录 | `D:\Develop\task_dock\src\components\capability\context\context.css`（域内样式，仅语义 Token） |
| 配方子目录 | `D:\Develop\task_dock\src\components\capability\recipes\RecipeList.tsx`（全局模板/项目配方分组列表） |
| 配方子目录 | `D:\Develop\task_dock\src\components\capability\recipes\StepEditor.tsx`（步骤编排 + 三类步骤专属配置） |
| 配方子目录 | `D:\Develop\task_dock\src\components\capability\recipes\MultiPicker.tsx`（步骤知识库多选选择器） |
| 配方子目录 | `D:\Develop\task_dock\src\components\capability\recipes\RunChecker.tsx`（prepare 检查/阻断/进度/取消/历史） |
| 配方子目录 | `D:\Develop\task_dock\src\components\capability\recipes\shared.ts`（状态映射 + 保存前校验） |
| 配方子目录 | `D:\Develop\task_dock\src\components\capability\recipes\recipes.css`（域内样式，仅语义 Token） |
| i18n | `D:\Develop\task_dock\src\locales\zh-CN\capability-context.ts` |
| i18n | `D:\Develop\task_dock\src\locales\zh-CN\capability-recipes.ts` |
| i18n | `D:\Develop\task_dock\src\locales\en-US\capability-context.ts` |
| i18n | `D:\Develop\task_dock\src\locales\en-US\capability-recipes.ts` |

## 2. 后端契约使用情况

只调用 bridge v118 段冻结函数，未新增命令、未改签名；失败均展示真实错误态，不吞错。

- 上下文：`capabilityContextList`、`capabilityContextGet`、`capabilityContextSave`、`capabilityContextDelete`、`capabilityContextOrphanToGlobal`、`capabilityContextDuplicate`、`capabilityContextSetDefault`、`capabilityContextTaskBindingGet`、`capabilityContextTaskBindingSet`、`capabilityPickerOptions`、`capabilityContextPreview`
- 配方：`capabilityRecipeList`、`capabilityRecipeGet`、`capabilityRecipeSave`、`capabilityRecipeDelete`、`capabilityRecipeDuplicate`、`capabilityRecipeExport`、`capabilityRecipeImport`、`capabilityRecipePrepareRun`、`capabilityRecipeRun`、`capabilityRecipeCancel`、`capabilityRecipeRuns`、`capabilityRecipeRunGet`
- 项目候选（既有通用命令，D1 同口径复用）：`workspaceProjectList`

## 3. 自动化测试结果

### 3.1 命令：`npx vitest run src/components/capability`

- 退出码：**0**
- 结果：**Test Files 6 passed (6)；Tests 43 passed (43)**，末次运行 Duration 40.57s（退出码 0）
- 本任务重写的两份测试：`ContextSection.test.tsx`（3）、`RecipesSection.test.tsx`（4）；其余 4 文件 36 项为并行任务既有测试，未改动。

### 3.2 命令：`npx tsc --noEmit`

- 退出码：**0**；错误输出 0 行（本任务文件与全仓均无类型报错）。
- 说明：`src/lib/componentLibrary/builtinManifest.generated.ts` 等生成文件本轮未出现报错。

### 3.3 命令：`npx vitest run src/locales`

- 退出码：**0**；Test Files 1 passed (1)；Tests 2 passed (2)，校验 zh/en 键集合一致、模块消息全部入册。

### 3.4 断言覆盖对照

| 任务要求 | 测试用例 |
| --- | --- |
| 默认 Profile 由 `isDefault` 决定，不按最近更新推断 | `ContextSection v118 > 默认徽标只由 isDefault 决定…`：默认行含「默认」徽标；对非默认行点「设为默认」断言 `capabilityContextSetDefault("p-global")` |
| 选择器不出现 ID 输入框 | `…资源选择器不出现手输 ID 文本框…`：无 ID 占位输入框，四类选择器 aria-label 存在，候选来自 `capabilityPickerOptions` |
| 装配预览展示 sources/budget/excluded 原因与截断 | `…装配预览展示 sources、预算占用、截断提示与被排除资源逐条原因`：断言 preview 入参、来源标签、`已用 3200 / 4000 字符`、截断提示、排除原因 |
| prepare 阻断时禁止运行 | `RecipesSection v118 > prepare 存在阻断时禁止运行…`：阻断原因可见，`capabilityRecipeRun` 未被调用 |
| 确认步骤后带 `authorizationId` 调 run | `…逐个确认步骤后，带 authorizationId 调用 recipeRun`：断言 `recipeRun("r1", null, [{index:0, authorizationId:"auth-1"}])` |
| 取消后不继续 | `…运行中可取消，取消后不继续启动后续步骤`：`capabilityRecipeCancel("run-2")` 被调用，`recipeRun` 调用次数不增加 |
| 历史展示步骤输出与 indeterminate 区分 | `…运行历史展示步骤输出；indeterminate 与失败区分显示结果未知提示`：步骤输出 JSON 可见，「可能已产生外部副作用」未知提示可见 |

## 4. 功能实现要点

### 4.1 项目上下文工作台

- 三段式：Profile 列表（名称/归属/默认徽标/条目数摘要）｜资源配置｜装配预览；任务绑定面板置于配置栏下方；预览与编辑区各自独立滚动（CSS `overflow-y: auto`）。
- 四类资源（知识库 / Skill / MCP 工具 / 任务）全部走搜索选择器，候选来自 `capabilityPickerOptions`；已选项 chip 展示作用域与风险；无任何手输数据库 ID 的文本框。
- 装配预览调用真实后端 `capabilityContextPreview`：展示 profileId/profileName/projectId、各 section（kind/title/chars/items）、sources（kind/id/label/path）、budget（maxChars/usedChars/truncated + 分节字符数）、excluded（kind/id/label/reason，原因逐条可读）；预算截断显式徽标提示；提供查询语句与 maxChars 输入。
- 草稿保护：未保存切换 Profile 弹确认框；`beforeunload` 原生兜底；默认 Profile 删除确认中附加回退说明。
- 任务绑定：任务候选搜索选择器，展示当前绑定与解除绑定；绑定 Profile 失效时展示归属冲突提示。
- 页脚明示：Agent 实际权限以 `agent_access` 为准，本页只做装配预览，不改权限/上下文加载逻辑。

### 4.2 能力配方工作台

- 列表分组：`projectId` 为空=全局模板，非空=项目配方；展示步骤数、启用状态、最近运行状态与时间。
- 顺序步骤编排：上移/下移/插入/删除；三种固定步骤（知识检索 / MCP 工具调用 / 保存笔记）专属配置；保存前真实校验（必填、参数 JSON 可解析、limit 1–20）。
- 运行检查器：先 `prepareRun`；阻断列出逐条 blockReasons 并禁止运行；需确认步骤逐个弹确认（风险/工具/参数摘要/警告），确认后带 `approvals[{index, authorizationId}]` 调 `run`；进度按步轮询展示 running/succeeded/failed/indeterminate；提供 `cancel`；历史列表 + 单次运行步骤输出（durationMs/error/output），indeterminate 与失败区分显示「结果未知」提示。
- 全局模板读取私有资源前必须显式选择运行项目，面板文案解释后端阻断原因；无「一勾选确认整次运行」；未引入无限画布或第二套工作流引擎。

## 5. 未完成项与偏差

1. **授权令牌字段类型缺口**：TS 契约 `CapabilityRecipeRunPlanStep` 未列 `authorizationId`，但 07 分工要求 prepare 下发一次性令牌。UI 从步骤对象防御性读取 `authorizationId`（本地 `PlanStepWithToken` 类型断言），令牌缺失时以空串提交；待 E1/主协调者在契约类型补字段后可移除 cast。
2. **解除绑定语义**：契约未单列解绑命令，UI 以 `capabilityContextTaskBindingSet(taskId, "", projectId)` 解除绑定；空串语义以后端 E1 实现为准，需联调确认。
3. **列表排序**：任务将名称/归属排序标为可选项；本轮未加排序控件，列表顺序以后端返回为准。
4. **配方草稿切换保护**：上下文侧实现了切换/关闭草稿确认；配方侧切换配方未做同等确认弹窗（任务未硬性要求），保存前有参数校验兜底。
5. **真机/打包联调未覆盖**：本轮为前端 Vitest + tsc 层证据；后端 E1 并行实现中，未做 Tauri 原生联调、截图或打包验收。
6. **复用既有通用命令**：项目归属/运行项目候选复用既有 `workspaceProjectList`（不在 v118 冻结命令清单内，D1 同口径）。

## 6. 遗留风险

- 后端 prepare 计划步骤若不下发 `authorizationId`，确认后提交的授权令牌为空串，高风险步骤可能被后端拒绝；需联调核对令牌来源。
- 轮询间隔 1s 仅在 `status === "running"` 时生效；后端若新增中间态需在 `running` 判定中补充。
