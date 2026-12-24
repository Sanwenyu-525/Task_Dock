# 启动体验（Boot Experience）— 状态机与事件协议 V1

> 2026-11-12 落地 V1；2026-11-29 架构验收整改 V1.1（见 §10）；2026-12-05 更新工作台品牌启动页与就绪交接。
> 任务级验收记录见 `tmp/acceptance/startup-experience-v1/`（不入库）；
> 本文是长期契约，修改任何一方实现前先改本文并同步对方文件。

## 1. 目标与组成

正常手动启动进入工作台，其占位显示品牌与实际加载阶段，超时提供「继续等待 / 重新加载 / 复制诊断」。主窗在后台加载自身页面，恢复已停靠的胶囊时只揭示就绪的胶囊区域。

| 部分 | 文件 | 职责 |
|---|---|---|
| 看门狗（经典脚本） | `public/boot/boot-watchdog.js` | 状态机、计时器、错误捕获、诊断直写、恢复按钮接线（先于模块脚本执行）；资源/CSP/入口脚本采样与动态导入状态机（2026-11-19 补）；延迟显现、关键/非关键错误分级、隐私清洗（2026-11-29 补） |
| TS 镜像 | `src/boot/bootProtocol.ts` | React 侧类型化入口 `bootStage/bootTiming/bootImportState/bootInit/bootReady/bootFail/markRenderTakeover`（API 缺失 no-op 安全） |
| 主窗占位界面 | `index.html` | 主题/语言提示读取器、胶囊面板矩形提示读取器（§2.3）、四态 DOM/CSS（启动位为品牌呼吸，§9.4）、内联兜底（看门狗缺失）、20s 保险、role 翻转 |
| 工作台占位界面 | `workspace.html` | 同一份看门狗的第二个宿主：品牌与阶段进度、主题/语言提示、四态 DOM/CSS、内联兜底、保险、role 翻转 |
| 主窗启动隔离 | `src/boot/mainBootstrap.ts` | 极轻量入口（零业务静态依赖），记录 bootstrap/main-import 阶段，动态 `import("../main")` 并捕获 rejection（2026-11-29 补） |
| 工作台启动隔离 | `src/workspace/bootstrap.ts` | 极轻量入口（零业务静态依赖），记录 bootstrap/main-import 阶段，动态 `import("./workspaceEntry")` 并捕获 rejection（2026-11-19 补） |

### 1.1 工作台窗口（2026-11-17）

工作台窗口（`workspace` label）由 Rust 隐藏创建，前端 8s 内未就绪会被强制显示
（`project_workspace_window.rs` 的 `STARTUP_REVEAL_TIMEOUT`）。此前 `workspace.html`
只有一个 `#root`，React 挂载前窗口是纯白，主线程被阻塞时用户只能看到标题栏的
「(未响应)」，没有任何启动/超时提示。现按同一协议补齐：

- 静态占位在模块脚本之前存在，显现后展示软件图标、TaskDock 标题、副标题、五个能力图标
  与启动进度面板；4s 切换为「仍在初始化工作台…」，15s 显示恢复卡（继续等待 / 重新加载 /
  复制诊断信息）并沿用骨架垫底；诊断记录同 §6。主窗口在后台加载。恢复已停靠的胶囊时先裁成 1×1，再在前端就绪且轨道区域已建立后揭示。见[胶囊启动恢复](../ui-themes/13-capsule-redesign.md#十一启动停靠恢复先裁空白再显示2026-11-02)。
  静态页不显示模仿窗口控件；真实窗口控件由加载后的 React 顶栏提供，原有隐藏创建与
  8s 兜底显示策略保持不变。
- 就绪判据（2026-12-05）：设置成功、路由恢复完成、项目 hydrate 成功后，记录
  `workspace-ready` 再调用 `bootReady()`；设置或项目加载失败时，等 React 错误界面
  接管后调用 `bootReady()`，保留错误恢复操作，但不记录成功进度 100%。不能仅凭
  设置落定就移除工作台占位。
- 看门狗、20s 保险与 role 翻转规则与主窗口一致；工作台入口的 `workspaceEntry.tsx`
  补 `bootStage("modules")` / `bootStage("react-root")` / `bootStage("mounted")` /
  同步抛错 `bootFail`。
- **启动隔离（2026-11-19）**：入口链改为 `boot-watchdog.js → bootstrap.ts → 动态
  import("./workspaceEntry")`。此前直接加载 `main.tsx`，整个静态图（163 文件 / 455 import 边）
  下载解析完成前没有任何阶段信号，诊断只能显示「模块脚本尚未执行」。bootstrap
  不静态导入 React/外壳/页面，入口一执行即记录 `bootstrap-start`、`main-import-start`，
  resolve/fail 记 `main-import-resolved`/`main-import-failed`；失败调用 `fail()` 写
  `UI_BOOT_FATAL`。生产构建中入口 chunk 仅 ~1.7KB，main 保持独立动态 chunk。
- 阶段细化：`workspaceEntry.tsx` 对 `setWindowHostRole`/`installFeatureRegistry`/
  `installNativeDragBridge`/`initLocale`/`initWorkbenchWindowFrame` 分别记
  `init:<fn>:start`/`:end` 与耗时（`state.timings`），另记 `react-root`。所有时间取自
  watchdog 的单一 `performance.now()` 时间轴，不混用 `Date.now()`。

### 1.2 主窗口启动隔离（2026-11-29）

主窗口此前由 `index.html` 直接加载 `src/main.tsx`：静态依赖图（含全部业务样式与
`App`）解析完成前没有任何阶段信号，同步初始化函数抛错时模块主体直接中断，占位只能
等到 15s 超时才出现恢复卡（「退化为普通超时等待」）。现与工作台同构：

- 入口链：`boot-watchdog.js → src/boot/mainBootstrap.ts → 动态 import("../main")`。
  `mainBootstrap.ts` 零静态依赖，记录 `bootstrap-start` / `main-import-start` /
  `main-import-resolved|failed`，失败写 `main-import-failed` 阶段并调用 `fail()`。
- `src/main.tsx` 主体首行记 `modules`；全部同步初始化函数经 `bootInit(name, fn)`
  执行：记录 `init:<name>:start|end` 与耗时，抛错时以 `stage: "init:<name>"` 调用
  `bootFail` 后原样重抛（不吞原始异常，全局错误处理继续收到同一实例）。
- `src/main.tsx` 动态加载 `./mainApp` 时记录独立的 `app-import-*` 阶段与
  `state.appImport`（与 bootstrap 的 `mainImport` 分开，不能用同一名字覆盖）；
  `mainApp.tsx` 在 `createRoot` 前记 `react-root`、render 发起后记 `mounted`，
  同步抛错时带 name/stack 调用 `bootFail`。
- 主窗真实链：`bootstrap-start → main-import-start → main-import-resolved → modules →
  init:* → app-import-start → app-import-resolved → react-root → mounted → settings → ready`。


## 2. 状态机（`#boot-splash[data-state]`）

| 状态 | 进入条件 | 界面 |
|---|---|---|
| `boot` | 0ms（占位初始不显现，见 §2.1） | 主窗：品牌呼吸启动位（软件图标 + 双层呼吸光晕 + 三点波浪 + 状态行）；工作台：品牌与阶段进度面板 |
| `slow` | ≥4s 未 ready | 主窗：启动位切为带卡片底的慢启动说明（同一套品牌呼吸）；工作台：保留品牌与实际阶段进度，提示加载稍久 |
| `timeout` | ≥15s 未 ready | 恢复卡：继续等待（主）/ 重新加载 / 复制诊断信息 + 数据安全说明；工作台以骨架屏垫底（主窗无骨架，仅启动底） |
| `error` | 关键启动失败：入口模块脚本加载失败、必需动态导入 reject、同步初始化抛错、ready 前未捕获 JS 异常（ErrorBoundary 已接管的渲染错误除外）；或显式 `fail()` | 恢复卡：原因 + 重新加载 / 复制诊断信息；骨架屏隐藏（主窗无骨架） |
| 移除 | `ready()` | 160ms 淡出后 DOM 移除（未显现过则直接移除） |

规则：阈值 `SLOW_MS=4000` / `TIMEOUT_MS=15000` / `REVEAL_MS=150`（watchdog 与
bootProtocol.ts 跨文件由 `src/test/bootSplash.test.ts` 锁一致）；「继续等待」保持
`timeout` 恢复卡，更新等待说明，保留「重新加载 / 复制诊断」入口，且不再重设 15s
计时器（2026-11-19 修复：回到 `slow` 会隐藏恢复卡，导致提示中的恢复操作无法访问）；
重新加载只由用户点击触发（`location.reload()`），**禁止任何自动刷新/重试循环**；
启动计时器全局仅三个（reveal / slow / timeout），ready/error 全部清空。

### 2.1 延迟显现（2026-11-29）

正常启动不应看到启动占位。`#boot-splash` 初始 `opacity: 0; pointer-events: none`，
`REVEAL_MS=150`（120–180ms 区间）后由 watchdog / 内联脚本加 `is-visible` 类才淡入。
ready 早于 reveal 时直接移除 DOM（不等淡出）；fail 与 timeout 立即显现，恢复操作
不会因为延迟而不可见。CSS 只负责可见性，判定只存在于 watchdog（单一时序源）。

### 2.2 主题与语言镜像

- 主题：`taskdock.boot-theme`（见 §5）。
- 语言：预 React 阶段读 `taskdock.locale`（`zh-CN|en-US|system`）；`system` 按
  `navigator.language` 解析（`en*` → `en-US`，其余 → `zh-CN`）。解析结果写入
  `html[data-boot-locale]`，由占位内的内联填充器把 `data-boot-zh` / `data-boot-en`
  写回文本节点；watchdog 的动态文案（超时/错误/复制回执）使用同一判定。
  **不引入 i18n 管道**：这是启动页的最小镜像，React 接管后由正式 i18n 覆盖。

### 2.2·1 胶囊面板矩形提示（2026-12-17）

停靠态主窗（胶囊宿主）的页面仍是 `544×536`（垂直停靠）/ `536×504`（水平停靠）容器，
Win32 区域只保留「轨道 + 面板」。若 `#boot-splash` 按整容器居中，会在区域裁剪后
变成偏心的半截（旧骨架列表左右被切、慢启动卡片被面板左缘截断）。

- `CapsuleDock` 内的 `BootSplashHintSync` 在停靠展开（`docked-revealed`）时把面板在容器内的
  CSS 像素矩形写进 `localStorage["taskdock.boot-capsule"]`（`{ expanded, edge, panelWidth,
  rect: { x, y, w, h } }`）；几何来自 `src/boot/bootSplashHint.ts` 的 `bootSplashHintFor`
  （复用 `capsuleLayout` 的 `capsuleContainerSize` / `capsuleRegionsPhysical`，不另抄数字）。
  面板拖宽逐帧写入，落盘延迟 120ms 合帧；非展开态、收起为轨道/标签、解除停靠（组件卸载）
  时清除，避免重载读到过期矩形。
- `index.html` 的早期内联脚本（主题提示之后、`<style>` 之前）读取该键，只做数值白名单校验
  （有限数、非负、宽高 >0），通过后写 `html[data-boot-capsule="panel"]` 与
  `--boot-cap-x/y/w/h`；不重算几何。
- `src/boot/bootCapsuleCss.css`（仅注入 `index.html`）据此把 `.boot-stack`（启动位与恢复卡）
  固定到面板矩形内并居中，`#boot-splash` 去掉外层留白。折叠/标签态不写提示：启动位留在
  容器居中，正好落在轨道区域之外被裁掉，不会露出半截。
- 缺失 / 非法提示时退回整容器居中（旧行为）；`workspace.html` 不读取此提示。


## 3. 就绪语义（不看出错修正）

- **「`#root` 有子元素」不是就绪**（设置加载门 ShellBootState 期间工作区未就绪，V0 缺陷）。
- 阶段信号（只记时间不写诊断，首见为准）：
  - 两窗共有：`bootstrap-start` → `main-import-start` →
    `main-import-resolved`/`main-import-failed` → `modules`（入口模块主体开始执行，
    不再是「加载开始」）→ `init:<fn>:start`/`:end` → `react-root` → `mounted`
    （render 发起）→ `settings`（主窗设置落定；工作台设置成功）→ `ready`（bootReady）。
    工作台成功路径在 `ready` 前另记 `workspace-ready`（见 §3.1）。
  - 仅主窗：`app-import-start`/`app-import-resolved`/`app-import-failed`
    （`src/main.tsx` 动态加载 `./mainApp`，独立于 bootstrap 的 `main-import-*`）。
- 动态导入状态机：`state.mainImport`（bootstrap 入口）与 `state.appImport`
  （主窗 `mainApp`）各自 `not-requested → requested → pending → resolved/rejected`，
  禁止回退。区分「请求在途（pending）」与「从未请求」。
- `ready()`：设置落定（成功 → 工作区；失败 → ShellBootState 重试 UI）或 ErrorBoundary
  接管渲染时由 React 侧调用；幂等。此设置落定判据用于主窗；工作台需等待设置、路由恢复与
  项目 hydrate 均成功（`workspace-ready`），或设置/项目错误已由 React 接管。
- `fail()`：仅 React 无法渲染的关键失败。调用方必须给出**准确阶段**：
  动态导入失败用 `main-import-failed` / `app-import-failed`，同步初始化抛错用
  `init:<fn>`（`bootInit` 自动填写），render/createRoot 同步抛错用 `mounted`。
  `fail()` 只负责进入 error 态与写一次 `UI_BOOT_FATAL`，调用方仍须原样重抛异常。
- 主窗同步初始化统一经 `bootInit(name, fn)`（`src/boot/bootProtocol.ts`）：开始/结束
  都记录阶段与耗时，`fn` 抛错时调用 `bootFail`（带 name/message/stack）后重抛。
  工作台入口使用同一函数，两窗失败阶段口径一致。

### 3.1 工作台阶段进度（2026-12-05）

工作台显示「加载界面资源 / 读取应用设置 / 恢复工作环境 / 准备就绪」。前三项是实际工作
阶段，百分比表示已完成阶段数占三项的比例，不表示下载字节、耗时预测或剩余时间。

| 信号 | 完成状态 | 显示比例 |
|---|---|---|
| 初始 | 尚未收到完成信号 | 0% |
| `modules` | 界面入口模块已执行 | 33% |
| `settings`（成功） | 应用设置已读取成功 | 67% |
| `workspace-ready` | 设置、路由恢复与项目 hydrate 均成功 | 100% |

进度只随真实阶段信号推进，不按时间补齐、不新增推进计时器；加载失败或 React 错误界面接管
不能记为成功 100%。`ready()` 仍表示静态占位可交接给 React，与业务成功进度分开。


## 4. 双保险防「占位永久遮挡」

1. `bootReady()` 在 watchdog API 缺失时直接移除 `#boot-splash`（React 已接管）；
2. 两个宿主的内联兜底：watchdog 脚本 `error` 时立即把占位切到 `error` 态并显示
   「重新加载 / 复制诊断信息」；20s 后仍无 `window.__TASK_DOCK_BOOT__` 且占位还在，
   触发同一兜底而不是静默删除遮罩（2026-11-29 修正：此前 20s 直接删遮罩，用户只看到
   白屏/半成品，没有任何恢复入口）。兜底只绑定点击重载，不自动刷新。

## 4.1 关键错误与普通资源错误（2026-11-29）

| 类别 | 判定 | 处置 |
|---|---|---|
| 关键 | 模块入口 `<script type="module">` 加载失败；必需动态导入 reject；`bootInit` 同步抛错；ready 前未捕获 JS 异常（未被 ErrorBoundary 接管、且非 ResizeObserver 等良性消息） | `fail()` → error 恢复卡 + `UI_BOOT_FATAL` |
| 普通 | `<img>`/字体/媒体等非脚本资源失败；ErrorBoundary 已接管的渲染错误（错误实例带 `__taskdockBootHandled` 标记，且 `componentDidCatch` 会先 `bootReady`）；非模块 `<script>`/`<link>` 失败 | 只记入 `state.errors` / 终端诊断，**不改变启动状态** |

unhandledrejection 只有在能判定为模块加载失败（`ChunkLoadError` /
`Failed to fetch dynamically imported module` 等）时才升级为 fatal；其余在启动期只记录，
避免把可重试的业务失败误判成「界面无法启动」。模块加载失败的主路径仍由
bootstrap 的 `catch` 显式 `fail()`，不依赖文本匹配。

**React 接管后的页面级降级**：单个页面 chunk 或 hover 预加载失败不属于启动致命错误。
看门狗在 `ready` 后不再把模块加载 rejection 升级为 fatal；`FeatureView` 就地显示
「页面加载失败 + 重试」，其它页面与外壳继续可用（重试会重新请求，不复用失败 Promise）。
「致命 / 非致命」的边界因此是：**React 是否仍能接管渲染**，而不是某一次请求是否成功。


## 5. 主题提示镜像（防主题闪烁）

- localStorage 键 `taskdock.boot-theme`：`{"theme":"light|dark","preset":"frosted|dream-gradient"}`
  （解析后值，绝不存 `system`），由 `useSettingsStore` 的 `applyThemeToDom`/`applyPresetToDom`
  落 DOM 时写入（try/catch 全包）。
- index.html `<head>` 读取器（先于占位样式）白名单校验后设 `documentElement.dataset`；
  首次运行（无镜像）按系统偏好，属预期。

## 6. 诊断记录（各至多一次）

| 记录 | 时机 | 级别/错误码 |
|---|---|---|
| `boot_timeout` | 15s 未 ready 立即写（保「模块根本没执行」可见性） | WARN `UI_BOOT_TIMEOUT` |
| `boot_slow` | ready 终态且耗时 ≥4s 或有捕获错误 | WARN `UI_BOOT_SLOW` / ERROR `UI_BOOT_ERROR` |
| `boot_fatal` | 显式 fail() 或入口资源加载失败 | ERROR `UI_BOOT_FATAL` |

watchdog 经 `__TAURI_INTERNALS__.invoke("diagnostics_record")` 直写，不经 React 管道；
React 侧既有诊断（ErrorBoundary/globalErrors）不变。

### 6.1 诊断采样（2026-11-19，2026-11-29 修正）

为定位「模块脚本尚未执行」，watchdog 额外采集（全部限量、限长、同源过滤、去 query，
不记录任务正文/文件路径/凭证，字段容错）：

- **资源请求**：`performance.getEntriesByType("resource")` 快照 + `PerformanceObserver`
  增量；每条形如 `resourceName/initiatorType/startTime/duration/responseStatus/
  transferSize/decodedBodySize`。`responseStatus` 等字段在运行时不支持时为 null。
- **关键资源状态（2026-11-29 修正）**：`KEY_RESOURCES` 不再写死开发路径
  （旧值 `/src/workspace/bootstrap.ts`、`/src/workspace/main.tsx` 已不存在/与主窗无关）。
  现在从 `document.querySelectorAll('script[type="module"][src]')` 的实际 URL 推导
  （生产是 `/assets/…-hash.js`，开发是 `/src/boot/mainBootstrap.ts` 或
  `/src/workspace/bootstrap.ts`）；`/@vite/client` 仅当采样里真实出现 `/@vite/client`
  或入口路径以 `/src/` 开头时才列为关键资源（开发判据来自实际请求，不硬编码环境）。
  每项状态为下列之一并在复制诊断中显式标注：
  `completed`（已完成）/ `failed`（失败，含 `responseStatus≥400` 或脚本 error）/
  `pending`（已请求未完成，仅当存在入口脚本且性能采样可用）/ `not-requested`（未请求）/
  `unobserved`（未观察到：`PerformanceResourceTiming` 不可用，**不得当成 pending**）。
- **CSP**：监听 `securitypolicyviolation`，记 `blockedURI/violatedDirective/
  effectiveDirective/sourceFile/lineNumber`。**只记录不放宽 CSP**，`devCsp` 的修改必须
  有实际拦截证据。
- **入口脚本事件**：捕获阶段的 `load`/`error`，同时记 pathname 与 basename，用于把
  `failed` 状态映射回具体关键资源。
- **富错误**：动态导入失败记录错误 name/message/stack；message 与 stack 分别清洗
  （见 §6.3），stack 限 6 行 800 字符后随 `UI_BOOT_FATAL` 上报。
- `boot_timeout` 的 metadata 附 `mainImport`/`appImport`/资源计数/失败数/关键资源状态/
  CSP 数/阶段摘要，`boot_fatal` 附 errorName/错误栈，便于诊断中心离线分析。

### 6.2 复制诊断格式（固定，2026-11-29 统一两窗）

```
Task Dock 启动诊断
窗口: / 状态: / 总耗时: / 页面 URL: / 页面标题: / WebView UA: / document.readyState:
Bootstrap: / Main import: / Main module: / App import: / React root: / React mounted:
Settings settled: / Ready:
初始化函数耗时: / 资源请求总数: / 关键资源: / Pending 请求: / 未观察到: /
失败请求: / CSP 拦截: / 捕获错误: / 最近资源请求:
```

两窗使用同一格式；工作台没有 app-import / 部分阶段时显示「未到达 / not-requested」，
不再出现只对工作台有意义的「Workbench ready」。资源、错误、栈均限长，避免诊断内容过大。

### 6.3 诊断隐私（2026-11-29）

落库（`diagnostics_record`）与「复制诊断信息」读同一份已清洗的记录，规则一致：

- **URL**：只保留同源 `pathname`，**删除 query/hash**（旧版复制诊断会把
  `location.search` 原样带出，可能含一次性 token）。
- **绝对路径**：Windows 盘符路径、`/Users/…`、`/home/…` 一律压成 basename；
  stack 中的文件只留「文件名:行:列」与函数名。
- **凭证**：`token|secret|key|apikey|api_key|password|passwd|pwd|auth|authorization|
  session|credential|signature|sig` 的 `key=value` 值、`Bearer/Basic xxx`、JWT
  （`eyJ…` 三段式）统一替换为 `***`。
- **错误消息与堆栈分开处理**：message 走文本清洗（保留错误类型/模块名/阶段），
  stack 走路径压缩 + 凭证清洗；两者不互相截断，也不把 stack 拼进 message。
- 保留可定位信息：`error.name`、`stage`、函数名、文件 basename 与行列号。
- 回归测试：`src/boot/bootExperience.test.ts` 的「敏感 URL 与异常消息脱敏」。

## 7. 已知边界

- 预 React 占位提供中英双语镜像（§2.2），但语言偏好来自 `localStorage`；若数据库设置
  与 localStorage 不一致，React 接管后会纠正。诊断输出标签固定中文（支持取证口径稳定）。
- Edge/WebView2 在 `prefers-reduced-motion: reduce` 下平台级钳制动画时长（实测 0.01ms）；
  CSS 层同样显式停用呼吸光晕、三点波浪、工作台阶段圆环、骨架屏流光与恢复卡位移（见 §9.4），不依赖引擎钳制。
- 真机（custom-protocol）路径、真实 `diagnostics_record` 落库需按验收路由 C/E 通道人工验证；
  Playwright/Chromium 只能证明 DOM/CSS/状态机，不能替代 WebView2 冷启动与原生窗口行为。


## 8. Dev 冷启动依赖加载（2026-11-19）

排查时观察到 bootstrap 已执行，但 main 动态导入长时间处于 pending，无模块错误/CSP 拦截。
当前安装的 Vite 7 在裸导入解析中等待 `scanProcessing`，
因此仅设置 `holdUntilCrawlEnd: false` 仍无法绕过多页面业务图的依赖扫描。

`vite.config.ts` 改为 `optimizeDeps.noDiscovery: true`，显式预构建 React（包括 DOM 与 JSX
运行时）、Lucide、Floating UI 与 Zustand。Tauri API/插件及 PDF.js 是 ESM，按真实访问加载；
不为首屏主动下载 PDF。新增 CommonJS 依赖时必须检查并更新 `optimizeDeps.include`，否则浏览器
无法直接执行。参见 [Vite 依赖预构建说明](https://vite.dev/guide/dep-pre-bundling) 与
[配置契约](https://github.com/vitejs/vite/blob/v7.1.0/docs/config/dep-optimization-options.md)。

预热仅保留零业务静态依赖的 `workspace/bootstrap.ts`；不同时预热全部窗口与业务图。
桌面 watcher 忽略移动端目录、`tmp/`、`dist`/`dist-*` 与 `.preview*` 产物，防止大量缓存扫描
争抢文件读取，以及 Android 生成 `problems-report.html` 时触发桌面整页重载。
这些配置不改变生产构建、页面注册或后台服务生命周期。修改配置后需确认 Vite 实际完成重启；
再次执行 `npm run tauri dev` 只唤醒已有实例时，不能当作重新编译或冷启动验证。

如果 React 已就绪但原生进程仍无响应，还需核查窗口层。2026-11-20 已确认并修复阴影
同步持锁重入导致的主线程自锁，影响启动揭示、最小化恢复与热重载；调用栈、修复和真实
Debug 复测见 [原生阴影死锁记录](../development/2026-11-20-startup-shadow-deadlock.md)。

## 9. 启动占位布局契约（2026-11-24）

两个宿主（`index.html` 主窗口 / `workspace.html` 工作台窗口）的共用启动占位样式来自
`src/boot/bootSplashCss.css`（Token 区 + 布局区）；工作台另追加 `src/boot/bootShowcaseCss.css`
的品牌与进度样式（2026-12-05）。两个 HTML 的 `<style>` 里只留注入标记
`/* boot-splash-shared:inject */`，由 `src/boot/bootSplashInline.ts` 的 Vite 插件在 dev 与
build 的 `transformIndexHtml` 阶段把样式内联进去，不增加外部 CSS 请求。共用样式仍只有
一个来源，不再维护两份手抄副本（此前 519 行 × 2）。契约由 `src/test/bootSplash.test.ts`
锁定：HTML 不得再写具体规则、两宿主共用部分必须相同、样式本体必须满足下列各条、
缺标记直接抛错而不是静默产出无样式占位。

为什么不改成外部样式表 `<link>`：占位必须在 React 与业务样式之前就正确，而「资源加载失败」
本身就是启动错误分支——那次额外的样式表请求失败会让恢复卡变成无样式文本。为什么不放进
`styles*.css`：启动阶段不能依赖业务样式文件及其依赖链。

两个宿主共用看门狗与恢复协议；专属布局通过宿主注入隔离。工作台采用浅紫品牌启动页
（`bootShowcaseCss.css`，只注入 `workspace.html`）；主窗（胶囊宿主）采用品牌呼吸启动位，
并按胶囊面板矩形定位（`bootCapsuleCss.css`，只注入 `index.html`）。两者互不影响彼此的
样式；各自颜色与尺寸在归属样式源中维护，不在 HTML 中另抄一份 CSS。

### 9.1 安全居中与纵向溢出

- `#boot-splash` 用 `position: fixed; inset: 0`（不依赖 `100vh/100dvh`，规避 WebView2 在
  Windows DPI 缩放下的动态视口口径差异）+ `justify-content: flex-start`。
- 居中交给内层 `.boot-stack { margin-block: auto }`：内容矮时自动居中；内容高于视口时
  `auto` 收敛为 0，自动变成**贴顶 + 可滚动**，不再把顶部 Logo/标题裁掉。`padding-block: 6px`
  保证焦点环不被滚动容器裁切。
- 滚动：`overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain;
  scroll-padding-block: 10px`；父级留白 `padding: clamp(10px, 3vmin, 24px)`。
- 恢复卡 `#boot-recovery { width: 100%; max-width: 420px }`：父级负责左右安全留白，
  卡片不再用 `calc(100% - 48px)` 重复扣减同一份间距（原先窄窗下二次扣减，卡片宽度被吃成一条）。
- `#boot-skeleton` 固定在视口垫底（`position: fixed`），不随恢复卡滚动；`error` 态隐藏。

### 9.2 短高度四档（按内容可见性分段，不按「删操作」分段）

下表是共用恢复卡与原主窗布局的压缩规则。工作台品牌区宽度 ≤520px 时把五项能力分为
两行；高度 ≤350px 时隐藏能力区，高度 ≤210px 时简化为图标、标题与进度面板，隐藏副标题
与步骤行。上述简化不改变恢复卡的核心操作可达性；长英文、深色与短高度都须单独检查。

| 档位 | 处置 |
|---|---|
| ≤430px | 压缩 logo/字号/卡片内距，按钮 `min-height: 30px` |
| ≤260px | 隐藏纯装饰徽标与数据安全说明；`.boot-card-actions { order: 1 }` 让三个操作紧跟标题；详情限高 44px |
| ≤200px | 外边距 8px；`.boot-intro` 转横向紧凑一行；骨架屏只留关键行；详情限高 34px |
| ≤150px | 按钮 `min-height: 24px`，字号 11/标题 12，详情限高 26px |

2026-11-24 原布局在 264×112（窗口点击区下限）实测：卡片 248×94、三个恢复按钮同屏可见、外层 6px 纵向滚动可及、
Tab 序列包含可滚动详情区与全部按钮。**任何档位都不得隐藏核心操作**（继续等待 / 重新加载 /
复制诊断信息）。`error` 态只留「重新加载 / 复制诊断信息」属既有状态机语义（fatal 时继续等待
无意义），不是为省空间的折衷。

### 9.3 长内容与焦点

- `.boot-card-detail` 保留完整错误文本：`max-height: 88px` + `overflow-y: auto` +
  `overflow-wrap: anywhere`，删除 `-webkit-line-clamp`（长路径/长堆栈必须能读全、能选中复制）。
- 可滚动区域会进入 Tab 序列，故补 `:focus-visible` 描边，避免 Chromium 默认黑框。
- 按钮允许换行（`white-space: normal`）、`min-height` 保命中区、`max-width: 100%`。

### 9.4 骨架屏与动态效果

- **主窗（胶囊宿主）启动位：品牌呼吸（2026-12-17）**。软件图标（`/src-tauri/icons/128x128@2x.png`，
  64px）+ 双层呼吸光晕（`boot-halo`，2.6s 错峰扩散）+ `Task Dock` 名称 + 三点波浪
  （`boot-dots i`，1.3s 错峰上浮）+ 状态文案；结构与 [19 §3.D BootSplash](../ui-themes/19-ui-component-library.md)
  的公共组件同构。主窗不再显示工作台骨架屏，旧的紫块 `.boot-logo` 与 `.boot-spinner` 已移除。
- 骨架屏是**中性布局占位**：无假任务数据、无伪造百分比，只留结构块。仅 `workspace.html`
  在 `timeout` 恢复卡垫底显示；工作台正常与慢启动使用 §3.1 的真实阶段面板。骨架颜色走同一份
  `--boot-sk-*` Token（浅/深两套，**只跟明暗走、不按预设微调**），不借用业务 Token。
  极小窗口可简化骨架屏（≤200px 只留首屏关键行）。
- `prefers-reduced-motion: reduce`：呼吸光晕 / 图标缩放 / 三点波浪、工作台当前阶段圆环与
  骨架屏流光全部 `animation: none`（光晕隐藏、三点保留 0.55 透明度静态可见，指示不消失；
  流光静态底透出）、恢复卡 `boot-rise` 位移取消（用同特异性后置选择器压 `timeout`/`error`），
  状态切换只留颜色/边框的静态反馈。§7 里「3s 减速旋转」的描述已作废。

验收脚本：`tmp/acceptance/boot-home-responsive/boot-splash-shots.mjs`（从 **dist 构建产物**
取样式与 DOM 做 fixture，2 宿主 × 6 尺寸（264×112 / 280×140 / 340×280 / 400×380 / 400×560 /
960×600）× 4 状态 × 明暗 = 96 组合，截图与诊断 JSON 同目录 `shots/`）。源 HTML 已不含具体
样式，因此 fixture 必须读 `dist/`（脚本会校验 `justify-content: flex-start` 是否存在，缺则报
「先 npm run build」）。

## 10. 2026-11-29 架构验收整改（V1.1）

本节记录本次整改的根因与协议增量；上文的 §1–§6 已是整改后的契约。

### 10.1 根因

1. **主窗同步初始化失败退化为超时**：`src/main.tsx` 直接执行 `initLocale` /
   `installFeatureRegistry` 等同步函数，没有 try/catch；任一抛错会中断模块主体，
   `import("./mainApp")` 永不发起，用户要等 15s 才看到「启动超时」，且诊断里没有失败阶段。
2. **两窗阶段不对称**：工作台有 `bootstrap-start`/`main-import-*`，主窗没有；`mainApp`
   动态导入没有阶段；`react-root` 只在工作台记录。诊断无法回答「主窗卡在哪一段」。
3. **KEY_RESOURCES 过时**：写死 `/src/workspace/bootstrap.ts` 与 `/src/workspace/main.tsx`，
   后者早已改名 `workspaceEntry.tsx`；生产构建中两者都不存在，`pendingExpected()` 把
   「从未请求的生产哈希 chunk」误报成 pending。
4. **隐私泄漏面**：复制诊断拼接 `location.search`（可能含一次性 token）；错误 message
   只截断不清洗，绝对路径/`token=…`/JWT 可进入诊断与恢复卡；落库与复制两条路径清洗规则
   不一致（stack 清洗、message 不清洗）。
5. **错误分级过粗**：任意 `script`/`link` error 在 modules 前都判 fatal，且未捕获 JS
   异常完全不 fatal；ErrorBoundary 已接管的渲染错误可能被看门狗二次判成启动失败。
6. **看门狗缺失无恢复**：`boot-watchdog.js` 加载失败时，20s 保险只是删除遮罩，窗口停在
  空白/半成品，没有错误说明与重新加载入口。
7. **启动页首帧即显现**：正常启动也会闪一下占位；且初始 `#boot-splash` 没有可见性
   控制，无法实现「快速启动不显示启动页」。

### 10.2 本次改动要点

- 新增 `src/boot/mainBootstrap.ts`，`index.html` 入口改为
  `boot-watchdog.js → mainBootstrap.ts → import("../main")`，与工作台同构。
- `src/main.tsx`：全部同步初始化经 `bootInit`；`import("./mainApp")` 记录
  `app-import-*`；失败阶段分别为 `init:<fn>` / `app-import-failed`。
- `src/mainApp.tsx`：`react-root` 阶段 + 带 name/stack 的 `bootFail` + `mounted`。
- `boot-watchdog.js`：`REVEAL_MS=150` 延迟显现；关键/非关键错误分级；URL query 删除、
  message/stack 双清洗、凭证遮罩；关键资源状态由 DOM + 实际请求推导（五态，缺
  PerformanceResourceTiming 为 `unobserved`）；`appImport` 状态；复制诊断统一两窗格式。
- `index.html` / `workspace.html`：语言镜像、内联兜底（error 态 + 重载）、20s 保险改为
  触发兜底；数据安全说明改为不承诺「不会造成数据丢失」，只说明不删除已保存数据。
- `bootSplashCss.css`：占位初始不可见，`is-visible` 淡入；未显现即 ready 时直接移除。
- `ErrorBoundary`：渲染错误实例打 `__taskdockBootHandled` 标记，看门狗据此不判 fatal。

### 10.3 验收口径

- Vitest（jsdom/vm）：`src/boot/bootExperience.test.ts` 覆盖 14 项启动场景与
  致命/非致命分级；`src/boot/bootstrapStages.test.ts` / `bootstrapFailure.test.ts`
  锁两窗 bootstrap 的成功/失败链路；`src/test/bootSplash.test.ts` 锁静态契约与阈值；
  `src/boot/bootProtocol.test.ts` 锁协议镜像；`src/boot/bootRecovery.test.ts`
  锁「继续等待」与迟到 ready。
- 真实浏览器（Playwright/Chromium）验证 264×112 三个操作可点、Tab/Enter 可用、明暗与
  中英切换；**不能替代** WebView2 冷启动与原生窗口验收。
- Tauri Dev/Release 真机：仍需隔离实例与独立数据目录，按 §5.4 证据要求单独留证。
- CSP（2026-11-29 核对）：`tauri.conf.json` 的 `csp`/`devCsp` 均为
  `script-src 'self' 'unsafe-inline'`，同源 `/boot/boot-watchdog.js`、两个宿主的内联
  兜底与 Vite 模块入口均在白名单内；本次整改未放宽 CSP，新增 `mainBootstrap.ts`
  仍走同源模块请求，无需修改 `tauri.conf.json`。


