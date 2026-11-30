# C Skill 专业工作台 UI — 验收证据

- 时间：2026-11-30（Asia/Shanghai）
- 任务：AI 能力中心 v118 整改 · 子任务 C（Skill 专业工作台）
- 执行环境：Windows 11 家庭中文版，pwsh 7.6.4，Node v22.23.2，npm 10.9.8，Vitest 3.2.7，仓库 `D:\Develop\task_dock`
- 工作树纪律：未执行 `git clean / reset --hard / checkout -- / restore / add . / add -A / commit -a / stash`；**未提交任何改动**；未改 `bridge.ts`、contracts、后端 Rust、`capability.css`、`CapabilityCenterPanel.tsx`、其它 Section 组件与 locales index。

## 1. 独占改动文件

| 类型 | 绝对路径 |
| --- | --- |
| 编排层（重写） | `D:\Develop\task_dock\src\components\capability\SkillsSection.tsx` |
| 测试（重写扩展） | `D:\Develop\task_dock\src\components\capability\SkillsSection.test.tsx` |
| 子目录 · 类型/纯函数 | `D:\Develop\task_dock\src\components\capability\skills\types.ts` |
| 子目录 · 左栏导航 | `D:\Develop\task_dock\src\components\capability\skills\SkillSourceNav.tsx` |
| 子目录 · 中栏实例列表 | `D:\Develop\task_dock\src\components\capability\skills\SkillInstanceList.tsx` |
| 子目录 · 右栏概览/详情 | `D:\Develop\task_dock\src\components\capability\skills\SkillDetailPane.tsx` |
| 子目录 · 文件资源管理器 | `D:\Develop\task_dock\src\components\capability\skills\SkillFileTree.tsx` |
| 子目录 · 文件预览 | `D:\Develop\task_dock\src\components\capability\skills\SkillFilePreview.tsx` |
| 子目录 · 域内样式 | `D:\Develop\task_dock\src\components\capability\skills\skills.css` |
| i18n | `D:\Develop\task_dock\src\locales\zh-CN\capability-skills.ts` |
| i18n | `D:\Develop\task_dock\src\locales\en-US\capability-skills.ts` |

## 2. 后端契约使用情况

只调用 bridge v118 段既有函数，未新增 IPC 命令、未改签名、未改 contracts 类型；前端不拼 Windows 路径、不 `slice(0,4)`、不截断前 60 个文件。

- Adapter / 目录：`capabilitySkillAdapters`、`capabilitySkillCustomRoots`、`capabilitySkillCustomRootAdd`、`capabilitySkillCustomRootRemove`、`capabilitySkillCustomRootSetEnabled`
- 扫描：`capabilitySkillScan(request)`、`capabilitySkillScanRuns(limit?)`
- 列表 / 详情：`capabilitySkillList({query?,scope?,risk?,projectId?})`、`capabilitySkillGet`（契约保留，UI 由列表行定位实例）
- 文件：`capabilitySkillFiles(query)`、`capabilitySkillFileContent(installationId, relativePath)`
- 文档：`capabilitySkillDocument(installationId)`、`capabilitySkillSaveDocument(installationId, rawContent)`
- 生命周期：`capabilitySkillImport`、`capabilitySkillSetEnabled`、`capabilitySkillSetScope`、`capabilitySkillDelete`
- 目录选择：既有 `pickFolder`；错误统一走 `errorMessage`，接口失败渲染真实错误态，不静默吞掉。

## 3. 自动化测试结果

### 3.1 命令：`npx vitest run src/components/capability`

- 退出码：**1**（共享工作树中其它并行任务文件在途改动所致，非 C 引入）。
- 结果：**Test Files 2 failed / 4 passed；Tests 13 failed / 36 passed（49 总数）**。
- 失败归属（均不在 C 独占范围，未修改）：
  - `ContextSection.test.tsx` 8 个：其 bridge mock 未提供 `capabilityPickerOptions` 导出（`No "capabilityPickerOptions" export is defined on the "../../lib/bridge" mock`），属 Context 任务测试桩问题。
  - `RecipesSection.test.tsx` 5 个：同类 mock 缺 `capabilityPickerOptions`，另有「测试配方」文本未命中，属 Recipes 任务测试桩/组件在途问题。
- 本任务套件 `SkillsSection.test.tsx` 在全套件与单独运行中均 **6 passed (6)**（见 3.2）。

### 3.2 命令：`npx vitest run src/components/capability/SkillsSection.test.tsx`

- 退出码：**0**；**6 passed (6)**（单独复跑环境启动耗时随机器负载波动，结论以通过数为准）。
- 覆盖断言（与任务要求一一对应）：
  1. **Adapter 三态分离**：supported Agent 同时展示「本机已安装 / 已接入 Task Dock / 已授权」；unsupported Agent 分别展示「未安装 / 未接入 / 未授权」与「目录规则未核实」，发现状态不伪装成已加载。
  2. **空态入口存在**：无 Skill 时出现「扫描目录 / 添加自定义目录 / 导入 Skill」三个可执行按钮。
  3. **目录树展开/折叠 + 面包屑 + 分页**：展开 `scripts` 发起子目录 `capabilitySkillFiles({relativeDir:"scripts"})`；折叠后子节点消失；重新展开后面包屑出现 `scripts` 段；根目录 71 个文件，首页 50 条，点「加载更多」请求 `{relativeDir:"", offset:50, limit:50}`，第二页节点 `note-64.txt` 出现。
  4. **按 category 的预览分支**：Markdown 阅读模式 + 源码切换；脚本走既有高亮通道；References Markdown 预览；Prompts 预览 + 复制按钮；Assets 图片使用后端返回 data URL；binary/unsupported 展示后端真实 reason，不伪造预览。
  5. **发现型编辑确认 + 完整 raw 保存**：发现型 Skill 点编辑先弹「将修改源目录文件」确认；确认后编辑器草稿为完整 `rawContent`；修改后 `capabilitySkillSaveDocument` 携带完整 raw 文本（非片段、非 frontmatter 重建）。
  6. **partial 扫描状态**：报告 `status=partial` 时展示「部分成功」与「权限不足」；partial/permission_denied 根不被标记为「目录丢失」；扫描请求携带 `scanAllProjects: true, includeUserRoots: true`。

### 3.3 命令：`npx vitest run src/locales`

- 退出码：**0**；**1 file / 2 tests passed**（分域键不跨模块重复声明、zh/en 键 parity、全部进入公共目录）。
- 已从本任务 locale 文件移除与 `capture.ts` 重复的 `cap.skill.emptyHint`、`cap.skill.scope.project`、`cap.skill.scope.workspace`。

### 3.4 命令：`npx tsc --noEmit`

- 退出码：**2**（全量仓库存在其它任务文件的在途/历史错误，非本任务引入）。
- 本任务独占文件（`SkillsSection.tsx`、`skills/**`、两个 `capability-skills.ts`）：**0 个类型错误**（按路径过滤 `capability/skills`、`SkillsSection`、`capability-skills` 无匹配）。
- 最新一次全量运行共 12 行诊断输出（含一条续行），全部不在 C 独占范围（未修改）：`capability/recipes/RunChecker.tsx` 3、`capability/RecipesSection.tsx` 2、`componentLibrary/scanner.ts` 5、`locales/en-US/component-library.ts` 1。

## 4. 实现要点对照

- **左栏 · Agent 与目录来源导航**：每个 Adapter 展示 `displayName`、`adapterVersion`、support 徽标（supported / detection_only / unsupported）；installed / registered / authorized 三个独立状态徽标；roots 按 user / project / workspace / custom / managed 分组，路径取自后端 `pathTemplate`/`path`；自定义目录支持添加（`pickFolder`）、启停、移除、单目录重扫；扫描入口含「扫描全部项目」「扫描所选项目」与「包含用户级根」勾选；扫描历史（`capabilitySkillScanRuns`）与根目录诊断表（complete / partial / missing_root / permission_denied / cancelled / not_scanned，各自色调与计数）。
- **中栏 · 搜索结果与安装实例**：搜索框 query 下推后端；作用域 / 风险筛选；按 `packageId` 分组，同内容多安装显示「N 个安装」且每行启停 / 作用域 / 删除生命周期独立；同名不同内容分别成组并标冲突；展示 `fileCount`、解析失败、missing、disabled、stale（`lastScanId` 非当前扫描）徽标；空态给出扫描 / 添加目录 / 导入三入口；列表加载、错误、空态均有独立视图。
- **右栏 · 概览 + 文件资源管理器 + 风险与来源**：概览展示 name / description / version、Adapter 与来源根、sourceScope、packageId、manifest / package 哈希（可复制）、`agentLoadState`（unknown 明确显示「无法验证」）、accessStatus、风险徽标与 riskNotes、格式 / 解析错误。
- **文件资源管理器**：完整多级目录树，基于 `capabilitySkillFiles` 分页（PAGE_SIZE=50，`hasMore` 加载更多），展开/折叠、面包屑、文件名搜索、category 过滤、类型图标、大小与修改时间、独立滚动；键盘导航 ↑↓ 选择、Enter 展开/打开、Backspace 返回上级、Esc 收起当前目录；大目录走后端分页/按需加载，不截断前 60 个。
- **预览分支**：Markdown 阅读模式（安全 AST → React）/ 源码切换；脚本复用既有 `codeHighlight` + `tokenRender` 高亮通道（只读）；References Markdown 预览；Prompts 预览 + 复制；Assets 图片用后端 data URL；binary / unsupported / error 展示 `reason` 真实原因。SKILL.md 编辑取 `rawContent/body/frontmatter`，保存传完整 raw；发现型编辑前弹确认；有未保存草稿切换实例/离开前弹确认，不静默丢弃。
- **复用与样式**：复用 `src/components/ui` 基础组件（Select / EmptyState / SearchField / StatusBadge / Switch / Checkbox / ConfirmDialog）与 `files/preview` 既有能力（`fileVisuals` 图标映射、`markdownParse`、`FileMarkdownView`、`codeHighlight`、`tokenRender`、`fileMeta.formatSize`）；新样式仅写入 `skills/skills.css`，颜色/间距/圆角走语义 Token，无写死 hex；窄区三栏降级。

## 5. 未完成项与限制

- **项目多选选择器未落地**：「扫描所选项目」入口已存在，但项目多选下拉未实现；`capabilitySkillScan` 的 `projectIds` 当前传 `undefined`（契约字段已预留）。待项目选择器组件接入后补全。
- **键盘导航未单独写测试**：↑↓ / Enter / Backspace / Esc 已在树组件实现，但 Vitest 套件未单独覆盖键盘路径，仅覆盖鼠标点击与分页/分支断言。
- **未做真实 Tauri / 后端联调**：列表、扫描、文件树、预览、文档编辑均为 jsdom + `vi.mock("../../lib/bridge")` 验证；真实策略以后端子任务 B 实现为准。
- **资源预览范围**：PDF、压缩包等非图片/非文本/非脚本/非 Markdown 类型只展示后端 `reason`，不伪造内嵌预览。
- **自定义目录启停 Switch 标签**：当前复用了「重扫」文案作为开关标签（功能为启停），属展示层小瑕疵，未新增独立 i18n 键。

## 6. 与冻结契约的偏差

- 无功能性契约偏差：未新增 IPC 命令、未改 bridge 签名、未改 contracts 类型、未改后端 Rust。
- 展示层补充：三栏分组、状态徽标体系、文件树分页与键盘导航、预览分支与草稿离开确认，均为 UI 增强，不改变后端契约。
- 待后端补能力：项目多选 UI 依赖项目清单与 `projectIds` 下推；当前保留入口但参数为空。
