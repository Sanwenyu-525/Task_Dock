# Task Dock

**常驻 Windows 桌面的本地优先工作空间与 AI Agent 工作台。** 把任务、文件、笔记、剪贴板、项目与 Agent 运行状态放在同一套界面和本地数据里。

![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-1.90%2B-000000?logo=rust&logoColor=white)
![Windows](https://img.shields.io/badge/Platform-Windows-0078D4?logo=windows&logoColor=white)

Task Dock 想解决的是桌面上的「切换成本」：记一件事要开一个 App，找文件要翻资源管理器，看 AI 干完没有要切到终端或另一个窗口。
日常操作集中在大型工作台；贴边胶囊、桌面舱与桌面微件提供快捷入口，需要完整页面时再回到工作台。

核心业务数据默认保存在本机 SQLite，不依赖账号或云服务；Personal Hub 等可选联网能力的当前边界见[数据与隐私](#数据与隐私)。

## 界面预览

以下为 2026-11-22 从真实运行的 Task Dock 截取的界面快照（WebView2 实例 + 隔离数据目录 + 演示数据），不是设计稿；项目界面仍在快速迭代，最新交互以当前版本为准。

![工作台首页](docs/screenshots/readme-20261122/01-home.png)

| **任务管理** | **任务管理（暗色）** |
|---|---|
| ![任务管理](docs/screenshots/readme-20261122/02-tasks.png) | ![任务管理暗色](docs/screenshots/readme-20261122/07-tasks-dark.png) |
| **Agent 监控（来源 → 实例 → 会话）** | **智能剪贴板（条目与内容预览）** |
| ![Agent 监控](docs/screenshots/readme-20261122/03-agents.png) | ![智能剪贴板](docs/screenshots/readme-20261122/04-clipboard.png) |
| **工作流** | **设置 · 外观与主题** |
| ![工作流](docs/screenshots/readme-20261122/05-workflows.png) | ![设置](docs/screenshots/readme-20261122/06-settings.png) |

> 图中的任务、剪贴板、Agent 会话、项目与工作流均为演示数据。采集条件与边界见
> [截图说明](docs/screenshots/readme-20261122/README.md)。

## 核心能力

- **统一工作台、贴边胶囊与桌面扩展**：大型工作台承载完整任务、项目、知识、浏览器与设置页面；贴边胶囊提供高频入口，支持主题 / 明暗 / 材质、导航自定义、命令面板与全局搜索。另提供初版**桌面层**（壁纸层胶囊与桌面舱）和可选**桌面壳层**（替换 Windows 任务栏，含开始菜单、Dock、托盘、快速设置、通知中心、多屏副任务栏与系统开关），两者仍在持续迭代与原生验收中。
- **任务、提醒与专注**：中文自然语言录入（「明天下午三点交周报」）、优先级与分类、重复规则、桌面提醒、延后与撤销、完成趋势统计；还有番茄钟、快速捕获小窗和跨模块全局搜索。
- **智能剪贴板**：文字 / 链接 / 富文本 / 图片 / 文件列表，连续截图自动分组，搜索筛选、批量复制、逐项粘贴到指定窗口、本机 OCR；敏感内容有启发式过滤，日志不记正文与路径。
- **多目录文件工作区**：递归分栏与标签页、跨窗格拖拽、复制 / 移动 / 重命名 / 删除（回收站或永久删除）、冲突整批决策、类型图标与缩略图、快速预览、搜索排序、批量重命名、目录对比与重复文件查找。
- **收集、笔记与效率工具**：快速捕获小窗、收集箱、长期笔记（分类 / 标签 / 自动保存 / 搜索 / 收集箱追加 / 暂存架引用）、文件暂存架（引用或托管）、一键工作流、六类桌面微件（今日任务、下一提醒、Agent 状态、快捷操作、专注计时、效率统计），以及「路线图与协作」中的内置路线图与协作中心。
- **五类专业项目工作空间**：开发、游戏、AI 漫剧、通用与小说五类项目容器，按领域组织事项、阶段、资源与任务；开发项目提供研发工作项、功能、任务与质量交付管理，游戏项目覆盖设计、资源、构建、测试与发布范围，AI 漫剧覆盖剧集 / 剧本、分镜、角色、场景与素材版本。
- **小说工作空间**：按卷章管理正文、自动保存、字数统计与版本修订；正文支持 Ctrl+滚轮 / 快捷键调字号并记住偏好、Ctrl+S 立即保存、Alt+↑/↓ 切换上下章、选中字数统计与阅读宽度记忆；提供人物档案与关系、世界观设定、章节资料与本章资料检查器、故事规划与大纲、时间线、场景、人物弧光、故事线、审校与连续性检查、设定关系图谱以及选章导出。外部资料支持扫描 TXT / Markdown，进入小说工作空间后自动登记绑定目录并增量扫描、监听目录变化刷新缓存（只刷新资料缓存，不自动导入），按正文内容结构给出正文 / 设定 / 大纲 / 其他候选（不依赖文件名），默认只勾选正文候选，可在文件与分节级别人工改判，导入前可预览冲突且绝不静默覆盖本地正文。
- **知识与 AI 能力中心**：知识库（引用 / 导入、索引、搜索、关联）、Skill 管理（扫描、导入、风险标注，只读不执行）、外部 MCP（stdio、工具清单、高风险确认与调用日志）、项目上下文装配与能力配方；默认关闭或只读，写入和外部调用需要显式授权与确认。
- **组件库**：可视化浏览 Task Dock 组件资产、真实预览与逐条 AI 提示词，也支持接入并扫描本地 React Web 项目。
- **内嵌浏览器与网址管理**：工作台一级「浏览器」模块基于 WebView2 渲染真实网页，具备多标签、历史、书签导入、下载、缩放、页内查找、站点静音、地址栏建议与快捷键等能力（仍在持续实现）；「应用与网址」合页管理常用网址、指定外部浏览器与 Favicon。
- **AI Agent 监控与接入**：自动发现本机 Agent，接入 Hooks 或宿主插件后，用「来源 → 实例 → 会话 → 轮次」展示运行状态；等待介入与失败汇聚到行动中心，并有工作统计与事件时间轴。
- **Android 伴随端**：本地优先，扫码局域网配对后支持任务 / 收集箱 / 笔记 / 生活记录增量同步、文件互传、系统分享接收、文档扫描、语音速记与投屏；桌面可控制 Android 屏幕镜像或独立虚拟屏，并提供白名单远程动作。手机同步走局域网而非云同步。
- **系统工具与数据安全**：备份与恢复、运行 / 安全 / 性能诊断与脱敏导出、资源管理与清理、托盘 / 开机自启、提示音与语音播报；安全保险箱提供独立本地 MVP（移动端与同步尚未接入，原生验收待完成）。

## AI Agent 支持

只采信 Agent 真实上报的事件——「已安装」不等于「已连接」。当前注册 10 个全功能适配器（5 个已有真实事件联调）和 11 个仅发现型来源。

| 状态 | Agent |
|---|---|
| 已有真实事件联调 | Codex、WorkBuddy / CodeBuddy、Qoder、DeepSeek Harness、OpenCode |
| 适配器已实现，真实会话待验证 | Claude Code、Cursor、Gemini CLI、ZCode；Trae / Trae CN（需在 Trae 内手动开启全局 Hooks） |
| 仅安装与运行发现 | Windsurf、Cline、Roo Code、Continue、Augment、Copilot、Antigravity、Kiro、Aider、OpenHands 等 |
| 任意 Agent | 本地 HTTP Bridge（`127.0.0.1:47821`，Bearer 令牌）或向 `agent-inbox` 目录投递事件文件 |

完整矩阵见 [AGENT_COVERAGE_MATRIX.md](AGENT_COVERAGE_MATRIX.md)。

## 安装与运行

桌面端当前仅支持 **Windows x64**（开发与验收环境为 Windows 11）；Android 伴随端源码位于 `apps/mobile`。仓库不托管安装包，请从源码运行或自行构建。

需要 Node.js 20.19+ / 22.12+、Rust 1.90+、Visual Studio Build Tools（含 Windows SDK）。Windows 11 已自带 WebView2。

```powershell
npm install
npm run tauri dev
```

Windows 上，所有重型构建（包括手动 Dev 与后台命令）走同一准入规则：启动前检查物理内存使用率，低于 85% 直接开始，达到或超过 85% 等待回落。不再区分手动/后台，也不再互斥排队。规则细节见 [DEVELOPMENT](docs/DEVELOPMENT.md#windows-本机重型构建并发)。

构建安装包：

```powershell
npm run tauri build      # 生成 NSIS / MSI 安装包
```

macOS / Linux 桌面端尚未支持，仅为规划项。

### 首次使用

1. 手动启动后进入大型工作台。正式版默认将数据库保存在 `%APPDATA%\com.taskdock.desktop`。
2. 在「任务」页选择「新建任务」添加第一条任务。
3. 到「应用与网址」页扫描本机应用、管理常用网址，收藏常用项后会出现在胶囊的应用面板。
4. 需要监控 AI Agent 时，到「Agent」页运行接入向导；宿主自己的安全确认（例如 WorkBuddy 的 `/hooks`）仍需手动完成。

要把胶囊放到屏幕边缘，可在托盘菜单或工作台的「设置 → 窗口与快捷键」选择「显示胶囊」。桌面层与桌面壳层可在胶囊的「桌面」面板中按需开启；它们仍处于初版与持续验收阶段。

### 默认快捷键

| 操作 | 快捷键 | 范围 |
|---|---|---|
| 显示 / 隐藏工作台 | `Ctrl+Alt+T` | 系统级 |
| 打开快速捕获窗口 | `Ctrl+Shift+Space` | 系统级 |
| 收集当前剪贴板到暂存架 | `Ctrl+Alt+G` | 系统级 |
| 打开 / 收起桌面舱 | `Ctrl+Alt+D` | 系统级 |
| 快速添加任务 | `Ctrl+K` | 应用内 |
| 打开剪贴板 | `Ctrl+Shift+C` | 应用内 |
| 全局搜索 | `Ctrl+Shift+F` | 应用内 |
| 切换主要页面 | `Ctrl+1` … `Ctrl+0` | 完整模式 |
| 切换工作空间呈现模式（沉浸 / 全局导航） | `Ctrl+Shift+I` | 完整模式 |

快捷键都可以在「设置 → 窗口与快捷键」里改。

## 数据与隐私

- 业务数据默认保存在本机 `%APPDATA%\com.taskdock.desktop`（SQLite 与本地文件），可用 `TASK_DOCK_DATA_DIR` 指向其他位置。
- Agent Bridge 只监听 `127.0.0.1` 并要求 Bearer 令牌；Agent 侧上报状态与轮次元数据，不保存对话正文。
- 剪贴板采集可整体关闭；敏感过滤默认开启，但它是启发式防线，不能保证识别所有密码与密钥。
- 手机同步走已配对设备间的局域网通道（配对与传输使用 TLS 并固定证书指纹），不是云同步；WebDAV / 文件云同步仍在规划中。
- Personal Hub 是独立的可选能力：设备身份、配对 / 撤销、在线状态与云端信令等控制面已有早期实现与测试，但远控会话（WebRTC、逐会话本机认证与授权、屏幕媒体流及远程输入）尚未实现；真实云部署、跨网与整套设备流程仍待验收，当前不能作为可用的远程控制能力。

## 当前边界与规划

- 桌面壳层与桌面层仍在快速迭代和 Windows 原生真机验收阶段；macOS / Linux 桌面端、WebDAV / 文件云同步、第三方插件平台仍为规划项。
- 安全保险箱已有独立本地 MVP，尚未接入移动端或同步，真机验收未完成；可视化工作台等模块仍有未实施或待验收部分，以各专题文档和实际界面为准。
- 功能规划目录截至 2026-11-20 登记 62 项（已实现 33 / 部分实现 24 / 待开发 5）；11 月底之后新增的桌面层、桌面壳层、内嵌浏览器、外部资料接入等模块以对应专题文档和实际界面为准。

## 技术栈

Tauri 2（Rust 1.90+ 后端 + WebView2）／React 19 + TypeScript 5.9 + Vite 7（自建组件层，无第三方 UI 框架）／Zustand 状态／SQLite（rusqlite）本地存储／Win32 与 WinRT 负责贴边、DWM 材质、通知、TTS 与 OCR；内嵌浏览器与多窗口能力复用 WebView2，编辑器使用 CodeMirror、docx-editor 与 PDF.js 等专项库。

## 文档与参与

- [docs/README.md](docs/README.md)：文档索引，按任务查章节
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) / [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)：架构与开发约定
- [docs/ROADMAP.md](docs/ROADMAP.md)：功能规划目录；应用内「路线图与协作」（`Ctrl+9`）内置路线图与 [src/lib/featureCatalog.ts](src/lib/featureCatalog.ts) 同源，截至 2026-11-20 登记 62 项（已实现 33 / 部分实现 24 / 待开发 5；之后新增模块以专题文档为准）
- 模块专题：[小说工作空间](docs/novel-workspace/00-总览与文档治理.md)（[外部资料接入](docs/novel-workspace/source-ingestion/README.md)）· [移动端](docs/mobile/README.md) · [桌面层](docs/features/desktop-layer/README.md) / [桌面壳层](docs/features/desktop-shell/README.md) · [组件库](docs/component-library/README.md)

## License

仓库根目录没有 `LICENSE` 文件，因此不声明开源许可证。版权与第三方依赖许可见 [NOTICE](NOTICE) 与 [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md)；复制、分发或商用前请与维护者确认。
