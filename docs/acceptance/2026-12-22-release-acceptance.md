# TaskDock 正式包构建与验收记录（2026-12-22）

## 1. 基线
- 仓库：`D:\Develop\task_dock`，分支 `main`，HEAD `ef10637`，版本 **0.5.0**（x64）。
- 构建方式：按确认，**直接基于当前工作树**打包（未走集成快照流程）。工作树另有 1087 项未提交改动，覆盖桌面壳、桌面层、胶囊、文件、剪贴板、浏览器、全局搜索、小说工作台、开发生命周期、移动端、个人枢纽同步。
- 构建机：Windows，Node 22，Cargo 1.95，16GB 内存；Rust 并发 `CARGO_BUILD_JOBS=1`。

## 2. 前置门禁
| 门禁 | 首版出包前 | 修复后（本次） |
|---|---|---|
| 根 `tsc --noEmit` | ✅ 通过 | ✅ 通过（exit 0） |
| 移动端 `tsc --noEmit` | ✅ 通过 | 未改动移动端 |
| 根全量 `vitest run` | ⚠️ 26 文件 / 60 用例失败，13485 通过，9 跳过 | 定向重跑 16 个文件全绿：**已修 47 条**；余 **13 条 / 8 文件**（均属未提交的进行中功能，见 §6） |
| `cargo check`（Rust） | — | ✅ 通过 |

### 出包前修复的阻断项（首版）
1. Tauri 版本偏移：node_modules 中 `@tauri-apps/api 2.13.0` / `plugin-dialog 2.9.0` 与 Rust crate `2.12.5` / `2.8.3` 跨 minor，CLI 硬中断。已按 lock 对齐为 `api 2.12.4`、`plugin-dialog 2.8.3`。
2. 类型错误 3 处（阻断前端 `tsc`）：`ScenePlanningPanel.tsx`（indexLabel 声明下移）、`SceneEntityPicker.tsx`（重复导入回退）、`DesktopIconTile.styles.test.ts`（postcss 回调改块语句）。

## 3. 桌面正式包产物
### 3.1 首版（验收用）
| 包 | 路径 | 大小 | SHA256 |
|---|---|---|---|
| NSIS 安装包 | `src-tauri\target\release\bundle\nsis\Task Dock_0.5.0_x64-setup.exe` | 42.71 MiB | `B1D0647C952CEAE427E853F05623032E6E74C064EB82EF686763573496CDBE01` |
| MSI 安装包 | `src-tauri\target\release\bundle\msi\Task Dock_0.5.0_x64_en-US.msi` | 51.03 MiB | `CAA33063F3246877BE93881A68D2C0EEC8FEFDAA04A5F5346D426CEC953A95FC` |

### 3.2 修复后重打（当前有效产物，17:35–17:36）
| 包 | 路径 | 大小 | SHA256 |
|---|---|---|---|
| NSIS 安装包 | `src-tauri\target\release\bundle\nsis\Task Dock_0.5.0_x64-setup.exe` | 42.76 MiB（44,833,415 B） | `FE2D07C43A141E85CFE355A180CD701048496A53117952C4326925EE5B323B31` |
| MSI 安装包 | `src-tauri\target\release\bundle\msi\Task Dock_0.5.0_x64_en-US.msi` | 51.04 MiB（53,522,432 B） | `5497B135384F6DFA28CEE1CB082A41B20BE91039323D1F8774FB9A94169CEE5D` |
| 运行时 exe | `src-tauri\target\release\task-dock.exe` | 84.59 MiB（88,695,808 B） | `9EEC298703B1990696E7C2F165B85BFCF3A6807D9617430BAFF2F8230775FB6D` |

- 二次构建：vite 1m35s（4397 模块，仅既存 chunk 体积告警）；Rust `Finished release profile in 22m49s`（142+ warnings，无 error）；NSIS 与 MSI 双包均重新生成。
- 安装验证：NSIS `/S` 静默安装 exit 0；安装目录文件时间戳更新为 17:34–17:36（task-dock.exe 88,695,808 B）。

## 4. 桌面端真机验收（首版安装包）
安装：本机已装于 `D:\one drive\OneDrive\桌面\Task Dock`（HKCU 卸载项 “Task Dock” 0.5.0），静默安装 5.5s，exit 0；快捷方式指向该目录。

### 4.1 走查通过项（全程无错误边界/白屏）
| 模块 | 验收结果 |
|---|---|
| 启动 | boot-splash 后进入「Task Dock · 工作台」；状态栏 `构建 ef10637（构建时未提交）· release · 12-22 15:31`、C 盘 72.32 GB / D 盘 110.34 GB、v0.5.0、Agent 3 个会话 |
| 15 个主导航页 | 工作台、文件工作区、浏览器、能力中心、工作空间、收集与暂存、剪贴板、组件库、手机互传、安全保险箱、资源管理、Agent、微件、行动、工作流 —— 均有页头且渲染正常 |
| 应用 / 任务 | 应用页 25 应用 / 28 网址；任务页 23 待完成 / 1 今日到期 / 9 逾期 / 0 今日完成，列表正常 |
| 工作台页 | 当前开发任务 / 开发现场 / Agent 运行(0/0/0/2/0) / 验收工作台 / 任务交接包 / 需要处理 均渲染 |
| 文件工作区 | 4 窗格标签（群生纪、task_dock、桌面、Downloads）、路径 `D:\Develop\task_dock\docs\acceptance`、40 项列表、摘要栏 |
| 工作空间 | 小说《群生纪》概览；空态文案正常 |
| 设置页 | 16 个子分类全部正常；常驻导航 19/23 |
| 更多功能入口 / 全局搜索 / 快速创建 / 主题 | 生活、路线图与协作、帮助、诊断中心、自定义导航；搜索「验收」返回剪贴板/文件暂存/组件库分组（13 分类）；新建任务/新建项目/快速记录/收集内容；浅色/深色/跟随系统（深色渲染正常后切回浅色） |
| 胶囊 | 「收为胶囊」成功吸附右侧；分类：Agent 连接中断 / 任务 23 待办 9 逾期 / 收集箱 / 剪贴板 / 应用 / 规划中心 / 桌面 / 更多入口(3) / 工作台 / 收起为极简标签；打开任务面板（专注计时已暂停 剩余 18:00、7 分段、搜索、快速添加）；点「工作台」成功展开回主窗 |

### 4.2 验收发现的问题
| # | 级别 | 现象 |
|---|---|---|
| 1 | **ERROR（启动期）** | diagnostics：`module=settings action=get_settings window_id="notification" error_code=UNKNOWN_ERROR message="state not managed for field db on command get_settings. You must call .manage() before using this command"`（首版 16:36:01；上一版 2026-12-14 亦复现，为长期竞态） |
| 2 | WARN | 启动自动备份失败：`语音资产缺失或不可读（voice/dddd…d.wav）：IO 错误` |
| 3 | WARN | `first_ready` 4830ms > 3000ms 阈值（慢启动告警） |
| 4 | ERROR/WARN | `nav_website_favicon` 网站图标直连下载未完成（网络）；`nav_app_icon` “程序不存在或已被移动”（对应「动漫共和国概念版」程序不可用） |
| 5 | 测试基线 | 全量单测 26 文件 / 60 用例失败（见 §5） |

## 5. 本轮修复
### 5.1 启动期 `get_settings` 竞态（真实缺陷，已修复并经新包复验）
- **根因**：`tauri.conf.json` 中 `notification`、`capture`、`tab-hint` 三个辅助窗口默认 `create:true`，会在 Tauri setup 期间由配置自动创建并加载前端；首屏 IPC 抢在 `lib.rs` 的 `handle.manage(db)` 之前执行，`get_settings(db: State<Arc<Db>>)` 因状态尚未托管而报错。主窗口此前已通过 `create:false` + 手动创建规避了同一问题，但三个辅助窗口未跟进。
- **修复**（与 `context-menu` 既有模式一致）：
  - `src-tauri/tauri.conf.json`：`notification`、`capture`、`tab-hint` 三窗增加 `"create": false`（现 5 个窗口全部延迟创建）。
  - `src-tauri/src/notification_window.rs`、`quick_capture/mod.rs`、`tab_hint.rs`：新增 `ensure_*_window(app)`，在各自 `init(app)`（位于所有 `handle.manage(...)` 之后）用 `WebviewWindowBuilder::from_config` 按同一份配置创建窗口并挂接事件；创建失败只告警并保持原有回退（系统 toast / 跳过挂接），不阻断启动。
- **复验（修复后安装包，17:37 启动，session `ca7bb79d-…`）**：
  - 诊断日志仅 6 行：`工作台窗口创建成功` → `应用启动完成` → `first_ready slow` → `工作台前端首帧就绪` → 自动备份 WARN；**无 `get_settings` / `UNKNOWN_ERROR`**。
  - Win32 枚举进程 126832 顶层窗口：`Task Dock · 工作台`、`Task Dock` 可见；`Task Dock 快速捕获`、`Task Dock 通知` 等辅助窗均已创建且隐藏（延迟创建生效）。
  - 卸载注册项 0.5.0，安装目录文件 17:34–17:36 更新，版本与哈希对应 §3.2。

### 5.2 单测/契约修复（47 条转绿）
| 类别 | 文件 | 修复方式 |
|---|---|---|
| App 宿主外壳（21） | `App.test.tsx`、`App.shell.test.tsx` | store mock 补 `acquireTaskEvents: async () => () => undefined`（主窗挂载会订阅跨窗口任务事件） |
| 契约守卫（3） | `ipc-bypass-registry.test.ts` | 开发事项级验收新增端点，快照更新（11/9/11，归属 workbench） |
| | `native-dialog-guard.test.ts` | `TrayPanelList.tsx` 两处 `window.confirm` 改为异步 `ConfirmDialog`（不再阻塞 WebView） |
| | `bridge.contract.test.ts` | `lib/bridge.ts` 补导出 4 个遗漏桥域：`desktopLayerDrawer`、`desktopShellAppearance`、`desktopShellBanner`、`desktopShellTaskView` |
| | `workbenchCapability.test.ts` | capability 已按 WebView 授权（`webviews:["workspace"]`，避免内嵌浏览器子 WebView 继承 IPC），测试改为锁定该契约 |
| 本地化目录（2） | `locales/catalogs.test.ts`、`zh-CN/en-US` 的 `capability-knowledge.ts`、`files-operations.ts`、`index.ts` | 去掉重复键 `cap.kb.listTitle`；`files-operations.ts` 不再跨文件 spread editor 文案，改由 `index.ts` 合并；术语对照表 `skill-*-terms.ts` 不参与目录扫描 |
| Shelf Store（4） | `useShelfStore.addPaths.test.ts`、`useShelfStore.test.ts` | 断言补新增字段 `addedIds` |
| 表面样式（2） | `styles-ui/overlay.css`、`styles-themes.test.ts` | 修复真实 bug：`.ui-popover--glass` 把渐变 token `--surface-raised` 喂进 `color-mix()`（浏览器整条丢弃），改用实色 `--c-paper`；`.cap-close:hover` 改消费共享 `--cap-iconbtn-face-hover`，测试同步 |
| 通知样式（7） | `notifications/styles-notifications.test.ts` | 状态色已改为各状态直接消费全局 `--tone`（去掉 `--ntf-*` 别名），间距改 `--space-1-5`；断言按现契约重写 |
| 页面/栅格/导航（5） | `styles-pages.test.ts`、`styles-responsive-gutter.test.ts`、`devWorkbenchPanel.styles.test.ts`、`workbench/creative/novel/sceneBoardStage.css` | 任务视图 12-15 重排（分段占左两列、工具独占 76px 右列）更新断言；`ShelfListBoard`/`VaultHome` 拆分后修正测试取样路径；开发工作台 2/1/3 列响应式更新断言；场景看板下划线选择器改按 `[role="tab"][aria-selected="true"]`，不再改写 `.section-nav-item` 选中外观 |
| PowerShell 脚本（2） | `scripts/capsule-os-shot.ps1`、`desktop-shell/register-sparse-msix.ps1`、`win32-window-probe.ps1`、`with-agent-build.ps1` | 补 UTF-8 BOM（PowerShell 5.1 无 BOM 会把中文按 GBK 误读导致解析失败） |

### 5.3 观察项（未改代码，非本次构建缺陷）
- 自动备份 WARN：本机用户库 `voice_assets` 残留 2 条早期演示种子行 `va_seed_1/2`（sha 为 60 个 d/e，磁盘无文件），导致启动备份校验失败；代码不产生该数据。未擅自删除用户数据，可在设置→数据与备份中清理语音资产或手动删行。
- `first_ready` 慢启动：首版 4830ms、新包首次冷启动 9569ms（受当时内存紧张/首次扫描影响），仅告警不阻断；后续可专项优化辅助窗创建时序。
- `nav_website_favicon`（直连下载超时，网络环境）与 `nav_app_icon`（用户配置的「动漫共和国概念版」程序路径已不存在）属环境/用户数据提示。

## 6. 仍失败单测（13 用例 / 8 文件，均属未提交的进行中改动，未强改）
- 组件库样式库/清单重构（7）：`assetPrompt.r21.test.ts`、`assetPrompt.r21.realAssets.test.ts`、`catalogModel.test.ts`、`ComponentPreview.thumbnail.test.tsx`、`Inspector.interaction.test.tsx`、`lib/componentLibrary/componentManifest.test.ts`（2：public 组件模式 `metadata-only`、`.dl-capsule` 等样式选择器来源）。
- 胶囊文件拖放/暂存架拆分（3）：`panelConsistencyContract.test.ts`（2：`dropTargetAt`、`registerFileDropConsumer` 已随拆分迁移，契约测试仍按旧位置取样）、`FilesLite.drop.test.tsx`。
- 设置导航排序（2）：`NavigationVisibilitySection.reorder.test.tsx`（位置计数、写入合并与失败）。
- 帮助健康（1）：`help/__tests__/health.test.ts`（教程覆盖/翻译缺失）。

## 7. 未完成 / 后续
1. **Android 未重新打包**：保留历史缓存 `apps\mobile\android\app\build\outputs\apk\release\app-release.apk`（104.54 MB，旧产物）；release keystore 未配置，当前会回退 debug 签名。
2. 新包 GUI 复验：本轮通过诊断日志 + 顶层窗口枚举确认修复生效；`omni_device_use` CU 后端当前不可用，未对修复后包再做一轮完整点击走查（首版已全量走查）。
3. 余下 13 条失败用例建议随对应功能收尾一并更新（组件库样式库、暂存架拆分契约、导航排序、帮助健康）。
4. 建议将本轮修复按模块提交（Rust 窗口延迟创建 + 前端修复 + 测试契约同步）。