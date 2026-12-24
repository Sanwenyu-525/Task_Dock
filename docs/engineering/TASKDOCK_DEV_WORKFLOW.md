# TaskDock 项目专属开发工作流

> 文档状态：Proposed
> 文档类型：Engineering Governance
> 责任模块：Engineering Workflow
> 维护角色：架构治理
> 最后更新：2026-12-23
> 最后源码核对：未核对
> 核对基准：未核对
> 适用范围：Task Dock 仓库（Desktop / Mobile / Control Plane / Scripts）
> 事实依据：根 `AGENTS.md`；[DEVELOPMENT](../DEVELOPMENT.md)；[ACCEPTANCE_ROUTING](../ACCEPTANCE_ROUTING.md)；[QUALITY_GATES](QUALITY_GATES.md)；[21 样式治理](../ui-themes/21-style-component-governance.md) §3.2 / §7 / §8；[26 选型决策](../ui-themes/26-visual-variant-decisions-20261218.md)；[AGENT_SKILL_ROUTING](../AGENT_SKILL_ROUTING.md)；[ui-responsive-layout](../ui-responsive-layout.md) §7；`.agents/skills/*`
> 替代关系：无；上位约束为根 [AGENTS.md](../../AGENTS.md) 与各子目录 `AGENTS.md`，冲突时以 `AGENTS.md` 与源码为准

## 0. 这份文档是什么

- 把 [通用开发工作流](GENERAL_DEV_WORKFLOW.md) 落到 TaskDock：只写本仓库特有的入口、命令、红线、验收通道和文档归属。
- 只做「工作流 + 路由」：具体规则以引用的权威文档为准，不在本文复制一份；读完应知道「下一步去翻哪份文档的哪一节」。

## 1. 项目速览

- **形态**：Windows 桌面任务 / 启动器 / Agent 中枢（Tauri 2 + Rust；React + TypeScript + Vite + Zustand；SQLite）；另有 Android 伴随端 `apps/mobile/`、云端控制面 `services/personal-hub-control-plane/`、脚本 `scripts/`、本地补丁依赖 `vendor/native-tls/`。
- **规则分层（更具体者优先）**：

| 路径 | 规范 |
|---|---|
| 仓库根 | [AGENTS.md](../../AGENTS.md)（通用规则 + 必读入口） |
| `src/` | 无独立 AGENTS，按 [FRONTEND_ARCHITECTURE](../architecture/FRONTEND_ARCHITECTURE.md) |
| `src-tauri/` | `src-tauri/AGENTS.md` |
| `apps/mobile/` | `apps/mobile/AGENTS.md` |
| `services/personal-hub-control-plane/` | 同目录 `AGENTS.md` |
| `scripts/` | `scripts/AGENTS.md` |
| `vendor/native-tls/` | 同目录 `AGENTS.md` |

- 术语查 `CONTEXT.md`；文档按 [docs/README.md](../README.md) 索引**按需读取**：只读命中章节，不递归展开，不默认通读全仓。
- 事实优先级：代码与可复现输出 > 测试 / 真机证据 > 文档；历史通过不代表当前通过。

## 2. 开工（每次任务的第一步）

1. `git status --short` + 看暂存区 → 明确并声明本次写入范围；未提交 / 未跟踪改动默认属于其他任务。
2. 读路径上的 `AGENTS.md` 与相关文档章节；涉及 Rust / Tauri / IPC / 数据库 / Agent / 剪贴板 / 窗口，先读 [ARCHITECTURE.md 开发边界](../ARCHITECTURE.md#开发边界)；涉及拆分先读 [CODING_STANDARDS §11](CODING_STANDARDS.md#11-代码规模与模块拆分) 与 [QUALITY_GATES §7](QUALITY_GATES.md#7-代码规模与模块拆分门禁)。
3. 判断任务类型 → 选验收通道（§4）→ 定完成标准与失败判据。
4. 确认内存条件（§3 构建纪律）。
5. 需要 Skill 时按 [AGENT_SKILL_ROUTING](../AGENT_SKILL_ROUTING.md) 选 `.agents/skills/` 里对应的一个并实际读取（现有 7 个：`spec-one-round-review`、`taskdock-acceptance`、`taskdock-audit-repair`、`taskdock-performance-audit`、`taskdock-remediation-prompt`、`taskdock-ui-acceptance`、`taskdock-ux-review`）。

## 3. 构建与命令门禁

- 根 `npm run typecheck` / `npm test` **只覆盖桌面前端 `src/**`**；移动端在 `apps/mobile/` 下运行 `npm test`；控制面在 `services/personal-hub-control-plane/` 下运行 `npm test`。
- `npm run build` = `tsc --noEmit && vite build`；`cargo test` / `cargo clippy --all-targets --all-features` 在 `src-tauri/` 内执行，`cargo test` 需先有 `dist/`。
- 守卫（按改动面选）：`arch:guard`（架构）、`size:guard`（文件规模；pre-commit / CI 挂 `size:guard:staged`）、`styles:guard`（样式字面值）、`docs:check` / `docs:check:strict`（文档）、`npm run test:scripts`（脚本）。
- UI 改动对应的必跑守卫测试表见 [21 §8](../ui-themes/21-style-component-governance.md#8-守卫测试与本地检查)（改 Token / 主题、弹层、页面适配层、入口 import、滚动骨架、组件、横向导航、文档、构建产物各有对应测试）。
- 文档改动只检查链接与规则一致性（`npm run docs:check`），不必启动应用或打包。
- **Windows 本机重型构建准入（2026-12-19 修订）**：只看物理内存使用率——**低于 85% 直接构建，≥85% 等回落**；不再查系统提交余量，也不设单路名额互斥。手动 `npm run tauri dev`、后台命令、子代理、worktree 一视同仁，统一走共享入口（[DEVELOPMENT: Windows 本机重型构建并发](../DEVELOPMENT.md#windows-本机重型构建并发)）；不要绕过共享入口使用 `build:raw` / `tauri:raw`。
- 不终止别人的进程、端口或 Dev 实例；Dev 实例优先复用现有实例验收（[DEVELOPMENT §2.3 Dev 功能验收操作规范](../DEVELOPMENT.md#23-dev-功能验收操作规范)），先确认实例运行的是当前代码。

## 4. 验收路由（Dev-First）

四步：定目标与失败判据 → 判断行为层 → 选最低干扰通道 **A → B → C → D → E → F** → 必要时组合并逐项标注（每条结论写明：通道 + 可观察结果 + 证据路径 + 未覆盖边界）。

| 通道 | 用途 | 本仓库手段 |
|---|---|---|
| A 静态与自动化 | 逻辑、契约、迁移、类型 | `npm test`、`npm run build`、`cargo test` / `cargo clippy` |
| B 隔离浏览器预览 | CSS / 布局 / 主题走查 | `scripts/make-preview.mjs` + `scripts/serve-preview.mjs`（`http://localhost:4173/preview.html`） |
| C CDP + 真实 WebView2 | 真实点击 / 输入 / 键盘、DOM、计时 | 真实 exe + `--remote-debugging-port`；`scripts/acceptance/` 下 `cdp-main-window.mjs`、`cdp-bridge.mjs`、`joint-ui-drive.mjs`，`scripts/native-cdp.mjs` |
| D 可访问性结构 | role / aria / 文本结构 | 在 C 中读真实 WebView2 的 `role`、`aria-*`、`accessibility snapshot`（无常驻 UIA 脚本） |
| E Win32 / DWM 原生 | 区域裁剪、圆角、合成、DPI、资源 | `scripts/native-verify.ps1`（含 `corner-lab.ps1` + `check-corners.py`）、`scripts/diagnose-corner.ps1`、`scripts/capture-native.ps1` |
| F 物理操作 | 手感、系统级命中、通知可见 | computer-use 物理鼠标 / 键盘（须先获授权） |

- **默认环境是 Dev 实例，不是安装包**；Dev 结论只写「Dev 功能验收：通过 / 部分通过 / 不通过 / 证据不足」，**不写**「Release 正式验收通过」，不生成 `buildId`。
- Release 专属（安装 / 升级 / 卸载、正式性能、DWM 材质交付结论）→ [INTEGRATION_BUILD](../INTEGRATION_BUILD.md)；正式包只来自集成快照。
- **硬边界（不得外推）**：页面截图 ≠ 桌面合成；`PrintWindow` 不能证明窗口背后透出；API 返回成功 ≠ 像素正确；mock 不能冒充真实运行；`dispatchEvent()` / DOM `.click()` 不算真实交互；`#[ignore]` 不计通过。
- Windows 原生自动验收走 `scripts/acceptance/isolated_desktop.py`，只连该桌面的验收实例；隔离不可用写 `ENVIRONMENT BLOCKED`。
- 安装 / 升级 / 卸载，以及移动光标、抢前台或操作其他应用前**须获授权**。
- 证据六要素、四态结论与报告格式见 [ACCEPTANCE_ROUTING](../ACCEPTANCE_ROUTING.md) §6 / §8；证据不足不得记为通过。

## 5. UI / 样式（本仓库权重最高的规范区）

- **必读**：[FRONTEND_ARCHITECTURE §5](../architecture/FRONTEND_ARCHITECTURE.md)（前端 UI 约束）；[21 §3.2 用户确认的全局 UI 规范（2026-12-10）](../ui-themes/21-style-component-governance.md#32-用户确认的全局-ui-规范2026-12-10)、§7 禁止项、§8 守卫测试；[26 视觉方案选型决策（2026-12-18）](../ui-themes/26-visual-variant-decisions-20261218.md)；[ui-responsive-layout](../ui-responsive-layout.md)。
- **组件库**：统一出口 `src/components/ui/index.ts`；先复用 `.ui-*`、`.surface-card`、`.ui-list-row`、`.ui-list-card`；新基元要有「组件文件 + `XxxProps` + `index.ts` 导出 + 最小测试 + 文档条目 + 使用示例」；业务外壳不进 `ui/`；不改既有公开契约（导出名、Props、`aria-*`、`.ui-*` 类名）。
- **弹层**：锚定浮层 `Popover`、右键 `PointerMenu`、模态 `Dialog` / `ConfirmDialog`、操作菜单 `DropdownMenu`；统一 `useOverlayLayer`；层级用 `--z-*` 与 `overlayStack`，不自建 Escape、不靠调 z-index、不自建定位补丁；嵌套弹层传 `rootRef`；危险确认默认焦点在「取消」。
- **禁止项（21 §7）**：原生 `<select>`（已清零，须保持）、裸 `z-index` 数字、用 `title` 做控件提示（改 `data-tip` + `aria-label`，文本截断保留 `title`）、硬编码 hex、新增 `!important`、新造页面级卡片基类、重复焦点环。
- **按钮顺序**：同一操作组「确认 / 保存等执行操作在前，取消在最右」；直接按此顺序写 JSX，使 DOM、视觉、Tab 顺序一致，不许用 CSS `order` 重排。
- **响应式（桌面端）**：最小可测窗口 960 DIP；按 [ui-responsive-layout §7](../ui-responsive-layout.md#7-验证方式) 测 960 / 1200 / 1440 / 1920，受影响断点按 −1 / 断点 / +1 px，DPI 100 / 125 / 150 / 200%；13 寸 1440×768、24 寸 1920×1080 只作设备落点参考；960 以下不作通过条件。页面布局按容器真实宽度（`@container`），不按外窗宽度写死断点。**HTML 原型**以 13 / 24 寸桌面宽度为主，320 / 400px 仅兜底。
- **CSS 组织**：按功能域分文件，聚合入口只做 `@import`；新 CSS 写文件头注释（功能域 / 职责 / 作用域 / 层归属）；> 8KB 的页面 CSS 追加新功能先评估拆分；新 CSS 不新增字面值（`styles:guard`）；组件共置 CSS 是有限例外（现有 3 个），新增需架构评审。
- **巨型 CSS 拆分**：只移动文本、不改声明；用脚本做逐节点 / 逐声明等价性校验；域文件规模参考 [CODING_STANDARDS §11](CODING_STANDARDS.md#11-代码规模与模块拆分)（普通源码 ≤ 400 行，新增原则上 ≤ 400 行，> 500 行必须拆分）；已拆：`styles-resource` 18 域、`novel/css` 21 域、`files.css` 23 域等。
- **原型流程（用户习惯）**：先出 4 套视觉方案 → 用户逐组选 → 定稿落组件库 / 风格库 → 再同步正式 UI；多套方案必须「同一功能、只换样式」；原型用在线 HTML + 截图交付，改版覆盖发布到同一链接。
- **视觉验收**：外框对齐只是底线，还要核对视觉轴（标签、正文首行、图标、折叠箭头）；改前 / 改后同内容、状态、主题、缩放、取景截全图并逐张看；不只量 DOM；交付说明剩余问题（位置、现象、影响、原因、状态），区分已修复 / 仍存在 / 缺证据。
- **冻结契约**：资源管理左侧「概览」选中态冻结——无用户明确授权不得改其底色、边框、内描边、字重、圆角或可见表现（[AGENTS.md](../../AGENTS.md) §6、21 文档）。

## 6. 移动端（apps/mobile）专属

- 开工先读 `apps/mobile/AGENTS.md`。
- **硬边界**：网络只限用户已配对的局域网，所有请求走证书固定的 `secureFetch`；不接云端模型、外部地图等新网络边界；前台服务类型只允许投屏用 `mediaProjection`，禁止 `location`；后台只做「仅拉取」（WorkManager 最短约 15 分钟）；新增原生依赖要单独说明体积影响并取得用户同意。
- **真机验收基准**：vivo V2323A / Android 16 / 360dp 宽 + 系统手写体；覆盖安装确认数据保留；看 logcat 有无 FATAL / ANR / ReactNativeJS 异常；覆盖模拟器测不到的通知、扫码、深色、主屏小组件等。
- **交付**：写明 APK 版本号 / versionCode / SHA-256 / 安装时间；未真机验证要写清原因（如 `adb devices` 无设备）。
- 测试在 `apps/mobile/` 下运行；文档在 `docs/mobile/` 按编号归属。

## 7. Git 与共享工作区（本仓红线）

- **禁止**：`git clean`、`reset --hard`、`checkout -- <path>`、`restore <path>`、`add .`、`add -A`、`commit -a`；不自行 merge / rebase、切换或创建分支、改 Git 配置、清暂存区；不 push、不打标签；默认禁止 stash（确需按 [DEVELOPMENT §8.6](../DEVELOPMENT.md#86-冲突与共享文件) 确认归属与授权）。
- **提交（获得授权后）**：精确路径 `git add <file...>` → `git diff --cached` 复核 → `git commit` → 复核暂存区与剩余工作树；不夹带他人改动；同一文件混入他人改动时在交付中说明。
- **工作树可能同时有多个会话 / 子代理在改**（数百个未提交文件是常态）：只动自己范围，不「整理」工作树。
- **并发**：独立文件共享工作区；写入交集与共享枢纽必须唯一所有者串行，先读双方 diff，不整文件覆盖；公共契约先协调负责人、顺序与兼容边界；worktree 按需使用（`npm run worktree` 系列守卫 + [DEVELOPMENT §8](../DEVELOPMENT.md#八多-agent-并行协作与-worktree-隔离)）。
- **不提交**：用户数据库、剪贴板正文 / 图片、密钥 / 令牌、个人路径、敏感日志、临时产物。
- **提交信息**：Conventional Commits + 作用域，如 `fix(workbench): ...`、`refactor(styles): ...`、`docs(agents): ...`。

## 8. 文档治理

- 一条规则只有一个归属文档，其他地方链接引用；改动同步原归属文档；不新建重复手册；不覆盖历史决策与验收证据。
- ADR：新决策写新 ADR；修订旧决策追加「YYYY-MM-DD 修订」段，不改写历史。
- 文档状态五维（`Draft` / `Proposed` / `Active` …）：`Proposed` 不能冒充已批准；没核对源码不得填核对日期与 commit。
- 源码与文档冲突：先判断是实现偏离设计还是文档过期，不自动把源码当正确设计；偏离 Accepted ADR 要修复实现或用新 ADR 替代。
- 文档改动后运行 `npm run docs:check`；改规范时加 `docs:check:strict`；新增长期文档在 [docs/README.md](../README.md) 找归属并登记。

## 9. 交付格式（本仓库口径）

每次交付按五段回答：

1. **改动**：文件 + 做了什么（为什么）。
2. **验证记录**：命令 + 退出码 / 用例数 / 截图路径；自动检查、实际操作、未测分开写。
3. **文档同步**：改了哪些文档，或「不涉及」。
4. **未覆盖 / 风险**：未执行（写明原因）、环境阻塞（写清环境）、遗留观察项。
5. **状态**：未提交 / 已提交 + 哈希（未 push 写明）；待用户决定的事项。

## 10. 一页检查清单

- **开工前**：`git status --short` → 读 AGENTS / 相关章节 → 声明写入范围 → 定验收通道 → 确认内存 < 85% → 选 Skill。
- **改完**：定向测试 → 按影响扩大 → 对应守卫（arch / size / styles / docs）→ 文档同步 → `docs:check`。
- **交付前**：不自动提交；获授权才精确路径 `git add`；按五段式交付；未测如实写。
- **UI 专项**：先查复用与 Token → 按 21 §7 禁止项自查 → 跑对应守卫测试 → 改前后真实截图 → 剩余问题写清。