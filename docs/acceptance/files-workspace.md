# 文件工作区验收矩阵

## 快速预览直接编辑、查找与 DOCX 页面缩放（2026-12-08）

隔离 Windows Dev 中，从文件 A 快速预览切到 B，点击「编辑」后打开 B，可继续切换相邻文件。保存 B 后从列表重开核对磁盘内容，关闭编辑器后原选区仍为 A。700px 视口验证了查找按钮聚焦输入框、查找替换、浅色与深色控件样式，首次 Esc 仅关闭查找，第二次才打开未保存确认。DOCX 在同一宽度从 66% 放大到 75%，再恢复适应宽度。页面实际尺寸变化，保存按钮保持禁用，原文件 SHA-256 一致。证据见 `tmp/acceptance/file-editor-polish-20261208/`。

## 快速预览中删除文件（2026-12-08）

独立 Windows 桌面使用现有 Debug 后端和当前 Vite 前端，分别以三份合成文本和三张已成功解码的 PNG 验收。Escape 只取消确认。依次删除中间项、末项和唯一项后，预览分别显示下一项、上一项和空态，底层列表与磁盘同步。Windows 回收站索引按原路径查到六项。定向组件回归 6 文件、78 项通过，覆盖报告缺失时停留在当前预览。原生结果和截图见 `tmp/acceptance/quick-preview-delete-20261208/report.md`。

## 磁盘、目录大小与 ZIP（2026-12-06）

本轮覆盖磁盘卷详情及系统动作、目录大小与取消、ZIP 创建/预览/解压及既有文件任务队列接入。
本轮新增基础链已实现，最终前端联合回归 15 文件 / 187 项、隔离 Windows Dev 12 项 / 12 项通过。
当前结论限于下表实际覆盖的范围；Rust 单元编译阻断、真实网络操作和 Release 不计作通过。

早期单轮 10/10 后的复跑发现了同名目录改名拒绝访问和产物选中回显问题；前者按 [ADR-0043](../adr/0043-windows-archive-publication.md)
改为独占最终目录，后者修复设置回声与目录选区清理。最终同一 EXE 的结果为
`tmp/acceptance/files-windows-tools-20261206/native-2026-12-06T11-35-40-694Z-8f042b/results.json`，
12/12 通过，SHA-256 `942a3a47ca2e15d68241e0a651082dda065a85e76915f7dfcc6aaa62a1fa59bc`，来源与结束时源码一致性均验证。
早期结果和中间失败目录保留为历史，不替代最终轮次。

| 检查 | 本轮状态 | 判定边界 |
|---|---|---|
| 前端定向自动化 | 本轮定向范围已验证 | 最新源码联合回归 15 文件 / 187 项，含产物回显、设置恢复和项目作用域；日志 `tmp/acceptance/files-windows-tools-20261206/ui-final.log`，单独修复证据 `selection-regression.json` 不累加。命令及范围见[测试 §37](../testing/files-workspace.md#37-磁盘目录大小与-zip2026-12-06) |
| 全仓类型 | 未通过 | 仅 `ComponentLibraryPanel.test.tsx:141` 的既有 TS2769；日志 `typecheck-final.log`，非本轮文件 |
| Rust 单元 | ENVIRONMENT BLOCKED | `lib test` 被小说来源测试和代理下载模块 5 处编译错误阻断，未执行本轮 Rust 用例；日志 `rust-tests.log`。不否认已运行的当前 Dev 二进制证据 |
| ZIP 原生文件读写及产物 | 本轮 Dev 基础场景通过 | 外部 Python ZIP、真实字节和空目录、连续同名四份、源替换及穿越拒绝、菜单/确认/队列/DOM 选中、损坏内容失败后回收本次产物并保留已有文件均通过 |
| ZIP 复杂边界 | 未执行 | 原生取消、大包、外来内容注入及占用导致的 rollback-incomplete 场景未覆盖；不以 CRC 夹具代替全部清理边界 |
| 目录大小原生操作 | 本轮 Dev 基础场景通过 | 目录详情主动统计与真实 IPC 字节一致；原生取消竞态、权限/重解析点/预算边界未验；整卷容量不等于可读文件大小和 |
| 卷详情与系统窗口 | 部分验证 | 真实卷详情、容量边界文案和所选卷根目录导航通过；外部 Explorer 与 Windows 驱动器属性窗口未执行 |
| 真实网络盘映射/断开、USB/光驱/无盘符设备 | 未执行 | 不操作用户实际磁盘或网络映射来补证 |
| Release、安装升级与卸载 | 未执行 | 无本轮正式构建证据，不据 Dev 或自动化升级为通过 |

### 2026-12-06 文件导航的窄窗与键盘复验

独立 Windows 桌面的 Task Dock Dev 使用含 7 个文件的测试目录。在 675px 视口打开长中文名 JSON，标题文字约 770px、可用宽度约 450px。用 Shift+Tab 聚焦标题后，完整路径气泡可读到扩展名，无横向或纵向裁切。编辑并切到只读 DOCX 时，确认框同时给出源文件与目标文件名。分别验证继续编辑与保存后切换，核对落盘内容，再从列表重开 JSON 确认修改。只读 DOCX 页脚显示切换和关闭快捷键。

在同一 WebView2 的两套预设下分别检查 PDF 的浅色、深色布局：窄窗页脚同时容纳说明与操作按钮，聚焦的文件箭头有可见焦点环。PDF 切到图片后，「下一个文件」提示随即改为归档文件名，文件序号的读屏文本包含当前图片名。已核对可访问文本，未运行读屏软件。日志与截图在 `tmp/acceptance/file-ux-20261206/run-20261206-170826/`。

### 2026-12-06 快速预览与编辑窗口的两侧文件导航

在独立桌面的 Task Dock Dev 实例中，打开含 7 个文件的目录，分别进入编辑和快速预览。在 1200px 视口中，两侧按钮均为 40×40px；用同一 WebView2 模拟 675px 视口后均为 32×32px。测量两侧按钮与正文的边界，确认按钮垂直居中且与正文没有重叠。滚动 149 行文本后，按钮位置保持不变。

从文件列表打开 JSON，在编辑器内点击左侧箭头到 Markdown，再连续按右方向键经过 JSON 切到 DOCX。回到正文后，方向键移动光标。分别验证继续编辑、放弃并切换、保存并切换，核对磁盘内容，关闭窗口后底层列表仍选中最初的 JSON。预览三页 PDF 时，输入页码、PageDown 和 PageUp 仅改变页码，文件序号保持「文件 5 / 7」。从图片切到不支持的文件并返回时，弹窗尺寸稳定。日志与截图见 `tmp/acceptance/file-browse-stage-20261206/run-20261206-164459/`。

### 2026-12-06 编辑窗口连续切换文件

在独立桌面复用手动 Dev 的 1421 端口，从文件列表中间打开 JSON，切到 Markdown 和 DOCX。编辑器跳过旧 DOC，显示「文件 2 / 3」并在首尾禁用对应箭头。文本和 DOCX 正文内的方向键保留给光标，标题栏内的方向键可切换文件。对未保存的文本分别选择继续编辑、放弃并切换、保存并切换，核对草稿与磁盘字节；随后在快速预览中切换到相邻文件。原生操作日志与截图见 `tmp/acceptance/file-editor-navigation-20261206/run-20261206-160650/`。保存冲突、保存过程中继续输入和异步读取迟到的分支见 `FileEditorDialog.test.tsx`。

在同一套原生操作中，选中 JSON 的一个字符，点击 A+ 将字号从 14 调到 15，再用 Ctrl+滚轮调回 14。选区保留，保存按钮仍禁用，磁盘字节与打开前一致。证据见 `tmp/acceptance/file-editor-navigation-20261206/run-20261206-161534/`。

### 2026-12-06 多页 DOCX 保存后在 WPS 重开

在隔离的 Task Dock Dev 文件工作区打开一份 A4 中文巡检记录，分别在第 1 页正文、表格第 48 行和末页图注把「待核」改为「已核」，保存到原文件并经原生接口读回。用 WPS 文字 12.1.0.15990 分别打开原件和保存件并导出 PDF 对照。

两份文档均为 5 页。第 2、3、4 页分别包含表格第 1–18、19–37、38–52 行，每页都重复表头。第 1 页的文字环绕图和第 5 页的行内图均保持原位置和大小。以 144 DPI 逐页比较，三处改字区域之外的像素差异为 0。DOCX 内两张原图字节一致。该结果覆盖这份样本的三处等长中文替换。

本地证据在 `tmp/acceptance/file-editor-multipage-20261206/`，包括 `run-20261206-154608/roundtrip.json`、`wps-original-confirmed.json`、`wps-edited.json`、`wps-layout-comparison.json`、`structure.json` 和五页对照图 `wps-pages.png`。

### 2026-12-06 独立文件编辑与 Word 重开

在文件工作区选中一个 DOCX，点击「编辑」，把合成巡检记录的「尚待复核」改为「已经复核」后保存。Microsoft Word 16.0.14334 在独立 Windows 桌面重开了输出。逐格核对三行三列的表格，嵌入 PNG 字节相同；原件与输出在 Word 窗口中的表格、图题与图片区域逐像素一致。结论限该样本。

最终复测在独立桌面复用手动 Dev 的 1421 端口和本轮编译的原生程序，通过 `fs_editor_read` / `fs_editor_save` 读写样本，再用 Word 重开。另在 CodeMirror 中编辑 JSON，Ctrl+S 后核对 UTF-8 BOM 与 CRLF。外部程序改写同一文件后再次保存，界面提示冲突、保留草稿，磁盘仍是外部写入的内容。

本地证据见 `tmp/acceptance/file-editor-20261206/` 下的 `run-20261206-153435/acceptance.log`、`comparison.json` 和 Word 对照图 `before.png`、`after.png`。本轮覆盖开发态及 Microsoft Word，WPS、复杂多页文档与安装包未执行。

### 2026-12-06 办公文件快速预览

在隔离桌面的 Debug WebView2 中，从文件工作区选中条目并按空格打开。Word、Excel、PowerPoint 各测新旧两种格式，另外检查 ODT、ODS、ODP 和带中文的 RTF。还在侧栏检查了 Word，验证了 README、JSON5、Kotlin 脚本、NFO 的文本预览，共 20 项通过。多页 Word 和演示可翻到第二页，工作簿可切换到第二张表。用户报告的旧 DOC 在排版解析器拒绝该文件后显示了 954 个字符的正文。验收仅记录字符数和匹配结果。此轮覆盖开发态，未执行安装包测试。

本地证据位于 `tmp/acceptance/office-preview-20261206/run-20261206-142504/results.json`，相邻 `screenshots/` 保存公开或合成样本的界面截图。

> Windows Phase 1 当前复核（2026-12-04），基线 `main@ec779f3`：见 [独立验收报告](../files-workspace/windows-integration/02-Phase1修复与独立验收报告-20261204.md)。原 2026-12-03 文档并入、编译阻断及旧 Dev 结果为历史证据，不继承为当前结果；Dev 不替代 Release。

- 日期：2026-11-18
- 阶段：**R9 校准**（Phase 1 基线 + Phase 2 批次 1 实现 + r8 验收记录，三个阶段明确区分）
- 功能台账：[docs/features/files-workspace.md](../features/files-workspace.md)
- 测试矩阵：[docs/testing/files-workspace.md](../testing/files-workspace.md)
- 验收方法论：[docs/ACCEPTANCE_ROUTING.md](../ACCEPTANCE_ROUTING.md)、[AGENTS.md](../../AGENTS.md)

> 本文件只登记验收状态与证据要求，不替代测试日志。任何 `PASS` 必须能追溯到指定
> `buildId`/commit、命令、退出码与证据路径；目前没有任何 `PASS`。
>
> **口径说明**：§2 矩阵的「当前状态」按**最新一轮证据**登记（r8 为最新完整记录）；
> `PARTIAL` 表示已执行部分验收（A 通道单测 / B 通道预览 mock），但完整链路（Rust 单测、
> 正式构建、原生）尚未闭环；历史 r6/r7 结论只作风险提示。Phase 1 基线（36 NOT EXECUTED）
> 与 r8 记录分别见 §3 与 §3.2，不互相覆盖。

---

## 1. 当前验收基线

| 项目 | 事实 |
|---|---|
| 分支/工作树 | `main`；工作树含多个任务未提交/未跟踪改动（bridge.ts、locales、collab 等），不属于文件工作区交付 |
| 最近文件工作区验收 | r8 结论 **部分通过**（A 通道通过；B 通道 mock 范围内通过；C 通道部分执行；Rust 与正式构建 ENVIRONMENT BLOCKED），见 §3.2 |
| 最近正式构建 | r7 的 `b09-desktop-r1..r6` 全部失败；r8 未发起构建（代码经外部定时提交进入基线，无独立交付提交） |
| 可用正式包 | 无（不得复用更早轮次产物冒充本轮） |
| R8 覆盖范围 | P0 批次 1：FW-NAV-001/002、FW-FILE-004、FW-INFO-001、FW-SYS-001、FW-OPS-003、FW-SEARCH-001/002（8 项） |

### 1.1 状态口径

| 状态 | 含义 |
|---|---|
| `PASS` | 指定 buildId 上，自动化 + 必要原生证据齐全，结论可复核 |
| `FAIL` | 指定 buildId 上复现失败，有现象/复现/证据 |
| `PARTIAL` | 部分场景通过，其余未覆盖或有缺陷 |
| `NOT EXECUTED` | 本轮未执行；不代表通过或失败 |
| `NOT IMPLEMENTED` | 功能尚未实现 |
| `BLOCKED` | 环境/外部依赖阻塞，单列原因 |
| `N/A` | 该层不适用（如纯元数据功能无需原生窗口） |

### 1.2 与唯一台账的对齐（2026-11-27 Phase 0）

- 本矩阵现在覆盖唯一台账 `docs/features/files-workspace.md` 的全部 **62 个 Feature ID**（2026-12-03
  新增 10 个 Windows 能力项，见 §2.7）。ID 集合对齐，不等于状态对齐：台账记实现阶段
  （`TESTING/PARTIAL/PLANNED`），本矩阵记验收结论（`NOT EXECUTED/PARTIAL/PASS` 等）。
- 状态**以台账为准**，本矩阵只记录证据与结论；两边不一致时先改台账，再改这里。
- 历史轮次的 `PASS` 不继承：任何 `PASS` 必须绑定当时的 commit / buildId。

---

## 2. 全量验收矩阵（62 项，一个都不能漏）

> 「UI/API/自动化」列描述**当前代码是否存在入口/契约/测试文件**；
> 「原生」列描述是否已有原生证据；「当前状态」是验收结论。
> r8 已部分验收的 8 项标 `PARTIAL`（证据见 §3.2）；其余已实现项统一为
> `NOT EXECUTED`，历史 r6/r7 结论另注；未实现项为 `NOT IMPLEMENTED`。
> `NOT EXECUTED` ≠ 通过：正式构建与原生验收仍然缺位。

### 2.1 布局、导航、选择与拖拽

| Feature ID | 功能 | UI | API | 自动化 | 原生 | 本轮状态 |
|---|---|---|---|---|---|---|
| FW-LAYOUT-001 | 多窗格布局与标签会话 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED（历史 r7 PARTIAL） |
| FW-NAV-001 | 地址栏/面包屑/路径输入/复制路径 | 有（路径历史下拉已实现） | 有 | 有（r8 通过） | 未验证 | PARTIAL（r8 B 通道：路径历史/跳转 mock 通过；原生未验证） |
| FW-NAV-002 | 前进/后退/上一级 | 有（Alt+Left/Right/Up 已实现） | 有 | 有（r8 通过） | 未验证 | PARTIAL（r8 B 通道：Alt 导航 mock 通过；原生未验证） |
| FW-SELECT-001 | 文件选择系统 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED（历史 r7 PARTIAL） |
| FW-SELECT-002 | 矩形框选 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED（历史 r7 PARTIAL） |
| FW-DRAG-001 | 应用内文件拖拽 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-DRAG-002 | 外部 OS 拖入/拖出 | 有 | 有 | 有（未执行） | 未验证（OLE 需 F 通道） | NOT EXECUTED |

### 2.2 文件剪贴板与操作

| Feature ID | 功能 | UI | API | 自动化 | 原生 | 本轮状态 |
|---|---|---|---|---|---|---|
| FW-FILE-001 | 文件复制 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-FILE-002 | 文件剪切 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-FILE-003 | 文件粘贴 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-FILE-004 | 文件剪贴板状态 | 部分（r8：剪切态视觉与清理入口缺失） | 部分 | 有（r8 通过） | 未验证 | PARTIAL（r8：payload/粘贴可用通过；剪切态视觉与清理入口缺失，R9 修复中） |
| FW-FILE-005 | 系统文件剪贴板互通（双来源/最近写入判断/粘贴到指定文件夹） | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-RENAME-001 | 重命名/批量重命名 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-OPS-001 | 文件操作任务队列 | 有 | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-OPS-002 | 文件操作进度 | 部分（无字节/速度/暂停） | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-OPS-003 | 文件操作预演 | 有（前后端+对话框+门禁待 R9 收紧） | 有 | 有（r8 前端通过；Rust 单测未执行） | 未验证 | PARTIAL（r8：前端单测/组件通过；Rust 与原生未执行；确认门禁待收紧） |
| FW-OPS-004 | 冲突处理 | 部分（整批策略） | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-UNDO-001 | 文件操作撤销/重做 | 无（仅布局撤销） | 无 | 无 | 未实现 | NOT IMPLEMENTED |

### 2.3 搜索、筛选、信息与预览

| Feature ID | 功能 | UI | API | 自动化 | 原生 | 本轮状态 |
|---|---|---|---|---|---|---|
| FW-SEARCH-001 | 多目录搜索 | 有（项目/固定目录来源已实现） | 有 | 有（r8 通过） | 未验证 | PARTIAL（r8：搜索用例通过；新来源组件测试与原生未验证） |
| FW-SEARCH-002 | 搜索条件 | 有（大小区间/隐藏项已实现） | 有 | 有（r8 通过） | 未验证 | PARTIAL（r8：隐藏项/大小区间用例通过；时间区间仍为近似） |
| FW-SEARCH-003 | 搜索生命周期 | 有 | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-FILTER-001 | 文件筛选 | 部分（固定 chips） | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-FILTER-002 | 筛选预设 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-INFO-001 | 文件详细信息 | 部分（多选摘要已实现；侧边详情面板无） | 部分 | 有（r8 摘要走查通过；Rust 单测未执行） | 未验证 | PARTIAL（r8：访问时间/属性/多选摘要 mock 通过；属性对话框夹具崩溃已定位，R9 修复；原生对照未执行） |
| FW-PREVIEW-001 | 文件预览 | 部分（无 PDF/Office） | 有 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-PREVIEW-002 | 目录内嵌文件检查器 | 有（始终内联，无浮层） | 有 | 有（`FilePane.inspector`、`FilesWorkspacePanel.inspectorPanes`、`FilesWorkspacePanel.previewPane`） | 有（R14.2.2 Dev 原生 19/19 含第 15–19 项；2026-11-28 移除浮层后新增响应式 Dev 取证） | PARTIAL（Dev 原生通过；无 Release buildId，见 §18） |
| FW-PREVIEW-003 | Markdown 阅读/源码双模式 | 有 | 有 | 有（`markdownParse`、`FileTextPreview`） | 未验证 | PARTIAL（自动化存在；原生未逐项执行） |
| FW-PREVIEW-004 | 文件内搜索 | 有 | 有 | 有（`textSearch`、`FileTextPreview`） | 未验证 | PARTIAL（自动化存在；原生未逐项执行） |
| FW-PREVIEW-005 | CSV/TSV 表格与 JSON 树形视图 | 有 | 有 | 有（`csvParse`、`jsonTree`、`FileTextPreview`） | 未验证 | PARTIAL（自动化存在；原生未逐项执行） |

### 2.4 系统、压缩、工作区与项目

| Feature ID | 功能 | UI | API | 自动化 | 原生 | 本轮状态 |
|---|---|---|---|---|---|---|
| FW-SYS-001 | 系统集成命令 | 有（打开方式/终端/Windows 属性入口已实现） | 有 | 部分（r8 右键入口 mock 通过；真实命令未执行） | 未验证 | PARTIAL（r8：入口存在性通过；错误反馈吞异常待 R9 修复；原生弹窗未执行） |
| FW-SYS-002 | 右键系统操作菜单 | 部分 | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-ARCHIVE-001 | 压缩与解压 | 有（创建/解压菜单与确认） | 有（预览/既有队列/按需结果） | 本轮见页首记录 | 本轮 Dev 基础链通过 | PARTIAL（Rust/复杂边界未验） |
| FW-WORKSPACE-001 | 多目录工作区 | 部分 | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-WORKSPACE-002 | 目录状态保持 | 部分 | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-WORKSPACE-003 | 多目录联合搜索 | 有（部分） | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-COLLECT-001 | 智能文件收集（暂存架） | 有（复用暂存架） | 有 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-COLLECT-002 | 多目录暂存→统一投递 | 部分 | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-PROJECT-001 | 项目文件工作空间 | 部分（单根目录） | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-PROJECT-002 | 项目目录角色 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |

### 2.5 收藏、标签、集合、关系

| Feature ID | 功能 | UI | API | 自动化 | 原生 | 本轮状态 |
|---|---|---|---|---|---|---|
| FW-FAV-001 | 收藏夹 | 部分（仅固定目录） | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-FAV-002 | 最近访问 | 部分（仅目录） | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-TAG-001 | 文件颜色与标签 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-COLLECTION-001 | 文件收藏集 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-RELATION-001 | 文件关系与项目引用 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |

### 2.6 智能、自动化、历史、设备与回收站

| Feature ID | 功能 | UI | API | 自动化 | 原生 | 本轮状态 |
|---|---|---|---|---|---|---|
| FW-AUTO-001 | 文件自动化 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-SMART-001 | 大文件分析 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-SMART-002 | 重复文件 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED（历史 r6 部分通过） |
| FW-SMART-003 | 相似图片 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-HISTORY-001 | 文件变更时间线 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-DEVICE-001 | 跨设备文件传输 | 部分（设置页） | 部分 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-RECYCLE-001 | 回收站索引视图 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED |
| FW-COMPARE-001 | 文件夹对比 | 有 | 有 | 有（未执行） | 未验证 | NOT EXECUTED |

### 2.7 Windows 系统能力（Phase 1；当前证据按轮次追踪）

> 以下 10 项由 [`docs/files-workspace/windows-integration/`](../files-workspace/windows-integration/README.md)
> 并入后登记；2026-12-03 Phase 1 已实现 `FW-WIN-001/002` 与 `FW-WIN-003` 的基础展示，
> 历史 Dev 轮在 2026-12-04 曾完成三项交互修复并在隔离实例复核；但正式 Release 验收仍未执行，
> 故本矩阵保持 `NOT EXECUTED`/`NOT IMPLEMENTED`，Dev 证据不转 PASS。
> 不继承任何历史证据。测试计划见 [`docs/testing/files-workspace.md §29`](../testing/files-workspace.md)。

| Feature ID | 功能 | UI | API | 自动化 | 原生 Dev | Release 验收状态 |
|---|---|---|---|---|---|---|
| FW-WIN-001 | Windows Known Folders | 有（常用位置；不可用禁用行） | 有 | 有（Rust 单测 + 组件） | 第二轮 Dev 已验证本机适用场景；见 §28.5 | NOT EXECUTED |
| FW-WIN-002 | 统一 Volume Catalog | 有（卷行展开详情，复用同一库存） | 有 | 有（Rust 单测） | 历史见 §28.5；本轮新增入口见页首记录 | NOT EXECUTED |
| FW-WIN-003 | 卷详情与容量 UI | 有（完整详情、挂载点与系统动作） | 有（复用库存/Explorer/属性/刷新） | 本轮见页首记录 | 本轮详情和卷根导航通过，外部窗口未验；历史见 §28.5 | NOT EXECUTED |
| FW-WIN-004 | 安全文件属性修改 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-WIN-005 | 文件夹大小分析 | 有（目录详情/卷详情显式扫描） | 有（资源扫描/取消） | 本轮见页首记录 | 本轮主动扫描字节已核对，复杂边界未验 | NOT EXECUTED |
| FW-VIEW-001 | 分组与详细信息列增强 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-CLIP-002 | 文件工作区复制到系统剪贴板 | 有（显式系统导出） | 有 | 有（历史 B2） | 历史证据见 §32.1，不计作本轮 | NOT EXECUTED |
| FW-NET-001 | 网络驱动器映射与断开 | 有（原生映射入口/所选盘符断开确认） | 有（原生映射/身份复核/非强制断开） | 本轮见页首记录 | 本轮未执行真实映射/断开 | NOT EXECUTED |
| FW-DEV-001 | 外接设备安全弹出 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |
| FW-SHELL-001 | 可选 Windows Shell 原生更多菜单 | 无 | 无 | 无 | 未实现 | NOT IMPLEMENTED |

---

## 3. 统计

| 当前状态 | 数量 |
|---|---|
| `PASS` | **0** |
| `FAIL` | **0** |
| `PARTIAL` | **13** |
| `NOT EXECUTED` | **35** |
| `NOT IMPLEMENTED` | **14** |
| `BLOCKED` | **0** |
| 合计 | **62** |

> 13 个 `PARTIAL`：r8 的 8 项（FW-NAV-001、FW-NAV-002、FW-FILE-004、FW-INFO-001、FW-SYS-001、
> FW-OPS-003、FW-SEARCH-001、FW-SEARCH-002，证据见 §3.2），加上 Phase 0 补齐的 4 项预览
> （FW-PREVIEW-002 有 R14.2.2 Dev 原生证据；FW-PREVIEW-003/004/005 只有自动化用例），以及本轮
> 基础 Dev 链通过但 Rust/复杂边界仍未覆盖的 ZIP（FW-ARCHIVE-001）。
> `PARTIAL` ≠ 通过：上述各项的 Rust 单测、正式构建与原生验收均未闭环，不得标 PASS。
> 35 个 `NOT EXECUTED` 为已有入口/契约但未在本轮正式构建上验收的项，含当前目录大小、网络驱动器
> 与历史 B2 系统导出；r6/r7 和其他历史结论只说明其原有范围。
> 14 个 `NOT IMPLEMENTED` 为尚无实现项；当前本轮状态与执行结果以页首记录和唯一台账为准。
> （Phase 1 基线统计为 0 PARTIAL / 36 NOT EXECUTED / 11 NOT IMPLEMENTED，见 §9 变更记录。）
> 口径（2026-12-14）：本表按**验收项**计数 62 项，与 [需求台账](../features/files-workspace.md) 的 63 项功能
> 不等价，两表不必对齐；`FW-SEARCH-004` 按决策不单列验收项。

### 3.0 PARTIAL 项明细（r8 证据映射）

| Feature | r8 已验证 | r8 未验证（缺口） |
|---|---|---|
| FW-NAV-001 | 路径历史下拉、跨目录显示与清空（B 通道 mock） | 原生交互、无效路径显式反馈 |
| FW-NAV-002 | Alt+Up/Left/Right 导航与面包屑同步（B 通道 mock） | 原生快捷键、关闭标签历史清理断言 |
| FW-FILE-004 | 剪贴板 payload/来源/粘贴可用（单测 + B 通道） | 剪切态视觉、清理入口（R9 修复）、与系统剪贴板隔离原生断言 |
| FW-INFO-001 | 多选摘要（6 项/大小/类型分布，B 通道） | 属性对话框真实数据（夹具缺字段）、Rust 单测、Explorer 对照 |
| FW-SYS-001 | 右键含打开方式/终端/Windows 属性入口（B 通道 + 静态） | 真实系统命令执行、失败反馈（R9 修复）、原生弹窗 |
| FW-OPS-003 | 预演阈值/参数透传/对话框组件用例 | Rust `preview_transfer` 单测（已编写未执行）、确认门禁（R9 收紧）、原生大批量 |
| FW-SEARCH-001 | 项目/固定目录来源单测 | 新来源组件测试、原生 |
| FW-SEARCH-002 | 隐藏项/大小区间单测 | 时间区间（现为「最近 N 天」近似）、原生 |

### 3.1 Phase 2 批次 1 实现进度（2026-11-18）

| Feature | 实现 | 前端定向测试 | Rust 测试 | 原生/正式构建 |
|---|---|---|---|---|
| FW-NAV-001 | 路径历史下拉 + 清除 | Store 用例通过 | — | 未验证 |
| FW-NAV-002 | Alt+Left/Right/Up | 面板用例通过 | — | 未验证 |
| FW-FILE-004 | 剪贴板 payload/清理/来源 | 单测通过 | — | 未验证 |
| FW-INFO-001 | 访问时间/属性/多选摘要 | 未单独覆盖 | 已编写未执行 | 未验证 |
| FW-SYS-001 | 打开方式/终端/原生属性 | 未单独覆盖 | 命令编译未报错 | 未验证 |
| FW-OPS-003 | 预演后端 + 对话框 + 接入 | 单测/组件通过 | 已编写未执行 | 未验证 |
| FW-SEARCH-001 | 项目/固定目录来源 | 搜索用例通过 | — | 未验证 |
| FW-SEARCH-002 | 大小区间/隐藏项 | 搜索用例通过 | — | 未验证 |

> 上表只表示「实现进度」，不是验收通过。本批 `npm run typecheck` 通过，
> `src/lib/filesWorkspace` + `src/components/files` 全量前端回归 **36 文件 / 341 用例通过**；
> Rust 测试与原生/正式构建仍未执行。正式验收仍需在合格构建上按本矩阵执行。

### 3.2 Phase 2 批次 1 验收记录（r8，2026-11-18）

| 项 | 结果 | 证据 |
|---|---|---|
| A 通道：前端定向回归 | **通过**：36 文件 / 341 用例，exit 0 | `tmp/acceptance/files-workspace/round8/logs/A1-vitest.log` |
| A 通道：`npm run typecheck` | **通过**：exit 0 | `tmp/acceptance/files-workspace/round8/logs/A2-typecheck.log` |
| A 通道：Rust `cargo check/build/test` | **ENVIRONMENT BLOCKED**：rustc 连续 3 次 `STATUS_STACK_BUFFER_OVERRUN`（非编译诊断），debug 二进制随后丢失 | 调度日志 `h-mwm3q70x-b5ecfd`、`m-mwm38sse-3abe33`、`m-mwm3893f-7974a5` |
| B 通道：预览 harness（内存 mock） | **通过（mock 范围）**：Alt+Up/Left/Right 目录切换、跨目录后「最近目录」显示 `MyGame`、多选摘要（6 项 / 5.5 KB / 类型分布）、复制后空白右键「粘贴」可用、右键含「打开方式…/在终端中打开/Windows 属性…」 | `tmp/acceptance/files-workspace/round8/logs/32-preview-wb.json`、`34-preview-paste.json` |
| C 通道：隔离实例 + CDP | **部分执行**：实例启动（独立 `TASK_DOCK_DATA_DIR`）、进入文件工作区、打开路径对话框、打开夹具目录、刷新 27 项；随后 debug 二进制丢失，交互中断 | `tmp/acceptance/files-workspace/round8/logs/12-open-result.json`、`13-refresh-toolbar.json` |
| 正式构建 / 原生验收 | **未执行**：本批代码未进入任何集成快照（`snap-09` 仅含 r7） | `tmp/integration/snapshots/snap-09.json` |

本轮发现（详见 `tmp/acceptance/files-workspace/round8/report.md`）：

- `P2` FW-FILE-004：剪切后行无视觉标记，`clearFwClipboard` 无 UI 入口；目标 UI 未完成，状态下调为 PARTIAL。
- `P3` 预览夹具：`make-preview.mjs` 的 `fs_stat` 未同步 `accessedMs/attributes`，打开「属性」时
  `propsData.attributes.length` 抛 TypeError 并被 error boundary 捕获，属夹具滞后而非产品缺陷；
  建议同步夹具，避免后续走查误判。
- `P1` 流程风险：本批改动被外部定时提交混入基线提交（`9b025a4`），无法形成独立交付提交，
  正式 `task verify → ready → snapshot` 链路需等下一次未混入的交付提交才能干净执行。

本轮结论：**部分通过**（A 通道通过，B 通道 mock 范围内通过，C 通道部分执行，Rust 与正式构建阻塞）；
当时登记的 47 项 Feature 全部 **0 PASS**（现矩阵已补齐到 51 项，见 §1.2）。

### 3.3 R9 缺陷修复验收记录（r9，2026-11-19）

| 项 | 结果 | 证据 |
|---|---|---|
| A 通道：前端全量回归 | **通过**：38 文件 / 370 用例，exit 0（r8 基线 36/341 → +2 文件 / +29 用例） | `tmp/acceptance/files-workspace/round9/logs/`（调度 `l-mwmbct95-918c3a`） |
| A 通道：`npm run typecheck` | **通过**：exit 0 | 同上 |
| A 通道：`npm run cargo -- check` | **通过**：exit 0（r8 rustc 崩溃未复现，环境阻塞解除） | 调度 `m-mwmbgxrq-1d57c2` |
| A 通道：Rust `file_workspace::` 单测 | **通过**：66/66（mt.exe 嵌清单后直调测试 exe；`--lib` 绕过其他任务在途的 `virtual_display_live.rs` 编译错误） | `round9/logs/fw-rust-test.log` |
| B 通道：预览 harness（剪切态/属性/预演门禁走查） | 待执行 | — |
| C/E 通道：隔离实例原生验收（剪切/属性/系统动作/预演） | 待执行 | — |
| 正式构建 | 待执行（交付提交后走 `snapshot create` → `build --snapshot`） | — |

r9 修复范围（对应 §3.2 的 r8 发现）：

- `FW-FILE-004`（r8 P2）：剪切态订阅 + `is-cut` 视觉 + 「已剪切 N 项/取消剪切」横幅与
  右键清理入口已实现，单测覆盖；状态回升 `TESTING`（原生待验收）。
- `FW-INFO-001`（r8 P3）：属性对话框空值兜底 + `make-preview` 夹具补齐 `accessedMs/attributes`，
  属性对话框不再崩进 error boundary（6 例组件测试）。
- `FW-OPS-003`（安全门禁）：Rust `measure_tree` 元数据失败不再伪完整；`complete=false` 时
  对话框禁止直接确认（勾选「只处理可访问项」后方可继续）；确认前二次验证目标/源/冲突。
- `FW-SYS-001`：系统动作不再吞异常，失败有 toast 与单条诊断。

---

## 4. 验收通道与证据要求

| 层 | 通道 | 最低证据 |
|---|---|---|
| 纯逻辑/契约/迁移 | A | 命令、工作目录、退出码、用例数、日志 |
| DOM/视觉/窄窗 | B | `npm run build` + `make-preview.mjs` + `serve-preview.mjs` 截图/断言 |
| 真实 WebView2 交互 | C | 真实实例 + CDP 端口 + locator 操作与可观察结果 |
| 可访问性结构 | D | 真实 `role/aria-*` 或 accessibility snapshot |
| Win32/DWM/几何 | E | 独立数据目录、区域回读、桌面合成截图 |
| 物理拖拽/系统命中/通知 | F | 授权后的真实鼠标/键盘操作与桌面截图 |

硬边界：

- 页面截图不证明桌面合成；`PrintWindow` 不证明背景透出。
- mock IPC / jsdom 不证明真实文件系统写入。
- 设置命令返回成功不证明像素/文件结果正确。
- `dispatchEvent()` / DOM `.click()` 不算真实交互。
- 单测与预览不能替代原生窗口和系统层。

---

## 5. 验收执行顺序（Phase 2 起）

1. 先取得**集成快照 + 正式构建**（`npm run integrate:status` / `batch plan` / `build --snapshot`），
   `status=succeeded` 且 `dirty=false` 才可验收。
2. 按 P0 → P1 → P2 分批；同一 `buildId` 可并行验收不同模块，各写各的记录。
3. 每个 Feature 按「UI 入口 → API → 自动化 → 原生 → 证据 → 状态」逐项填入本矩阵。
4. 失败项记录：buildId、现象、复现步骤、期望/实际、证据路径、责任 Feature。
5. 修复后必须产生新交付提交 → 新快照 → 新构建 → 定向复测 + 受影响链路回归；
   不得用旧版本通过结论证明新版本通过。

---

## 6. 问题清单模板（P0–P3）

```text
[P0/P1/P2/P3] 标题
- Feature ID：
- 构建/commit：
- 现象：
- 复现步骤：
- 期望：
- 实际：
- 根因（若已定位）：
- 影响面：
- 证据路径：
- 修复建议/责任模块：
- 状态：OPEN / FIXED / VERIFIED / WONTFIX
```

判定口径：

- **P0**：数据丢失、安全泄露、崩溃、核心流程不可用。
- **P1**：主要功能错误或严重仓库/数据风险。
- **P2**：边界错误、次要缺陷、文档与实现不一致。
- **P3**：体验/格式/低风险改进。

---

## 7. 最终报告必填项（所有 62 个 ID）

1. 任务范围、构建 ID、commit、快照、`dirty`、运行环境。
2. 逐 Feature 结论：UI / API / 测试 / 原生 / 状态；未实现写 `NOT IMPLEMENTED`。
3. P0–P3 问题清单（现象/根因/影响/证据）。
4. 命令与结果（工作目录/退出码/时间/日志）。
5. 已验证 / 未验证项及原因；`ENVIRONMENT BLOCKED` 单列。
6. 遗留风险与后续建议。
7. 证据路径（`tmp/acceptance/files-workspace/<round>/`）。
8. 结论只允许：**通过 / 部分通过 / 不通过 / 证据不足**。

---

## 8. 本轮结论

- 本轮仅完成开发前基线与矩阵登记；**未执行任何验收**。
- 任何 Feature 不得标记 `PASS`；不得据此发布或宣称“文件工作区完成”。
- 下一步需用户确认后进入 P0 开发，并在正式构建上按本矩阵逐项验收。

## 9. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-18 | 建立 Phase 1 验收矩阵：47 个 Feature 全量登记；本轮 0 PASS / 35 NOT EXECUTED / 12 NOT IMPLEMENTED |
| 2026-11-18（r8 更正） | 更正统计口径：已实现 36 项（非 35）、未实现 11 项（非 12）；全部已实现项在正式构建层面 NOT EXECUTED |
| 2026-11-18（r9 校准） | 按 r8 证据把 8 项（FW-NAV-001/002、FW-FILE-004、FW-INFO-001、FW-SYS-001、FW-OPS-003、FW-SEARCH-001/002）从 NOT EXECUTED 更正为 PARTIAL；统计 0 PASS / 8 PARTIAL / 28 NOT EXECUTED / 11 NOT IMPLEMENTED；Phase 1 基线、Phase 2 批次 1 实现进度（§3.1）、r8 验收记录（§3.2）三个阶段明确区分 |
| 2026-11-19（R10 方案） | 登记 §10 R10 验收方案（场景 A–E + 报告要求），FW-LAYOUT-001 扩展标签会话模型；本轮未执行任何测试/构建/原生验收，不产生 PASS |
| 2026-11-27（Phase 0 对齐） | 矩阵从 47 行补齐到 **51 行**，新增 FW-PREVIEW-002（有 R14.2.2 Dev 原生证据）、FW-PREVIEW-003/004/005（仅自动化）；统计改为 0 PASS / 12 PARTIAL / 28 NOT EXECUTED / 11 NOT IMPLEMENTED / 合计 51；新增 §1.2 与台账的状态口径说明。本轮未执行任何测试，不产生 PASS，也不改写历史行 |
| 2026-12-03（Windows 并入） | 新增 §2.7 与 §28，登记 10 个 Windows 能力（`FW-WIN-001`–`005`、`FW-VIEW-001`、`FW-CLIP-002`、`FW-NET-001`、`FW-DEV-001`、`FW-SHELL-001`）；全部 `NOT IMPLEMENTED`，未执行任何测试/原生/Release；统计更新为 0 PASS / 12 PARTIAL / 29 NOT EXECUTED / 21 NOT IMPLEMENTED / 合计 62。历史行与历史结论未改写 |
| 2026-12-03（Windows Phase 1） | `FW-WIN-001/002` 已有 Rust 单测、`FW-WIN-003` 已有前端单测；三项仍无原生/Release 证据，矩阵转为 `NOT EXECUTED`，统计更新为 0 PASS / 12 PARTIAL / 32 NOT EXECUTED / 18 NOT IMPLEMENTED / 合计 62。本节不产生 PASS |
| 2026-12-04（Phase 1 修复） | 修复三项 P2/P3：不可用 Known Folder 禁用态、卷标/文件系统/类型/状态/缓存态详情、路径占位符转义。组件测试 3/3、既有面板 16/16、`placeDetail` 5/5 通过；隔离 debug 构建与真实 Dev 对话框/IPC/桌面回归已验证。仍无正式 Release 构建，矩阵不转 PASS，统计不变 |

## 10. R10 验收方案（2026-11-19，未执行）

> 本轮只登记方案与证据要求。任何结论必须在**合格构建**（`status=succeeded` 且 `dirty=false`）
> 上按 §4 通道执行并留存证据后，才允许写 PASS；代码完成 ≠ 验收通过。
> 报告写入 `tmp/acceptance/files-workspace/round10/report.md`。

### 10.1 场景 A：标签名称（通道 B + C）

1. 添加目录 `D:\Test\正文` → 进入 `第一卷` → 标签仍显示「正文」。
2. 再进入 `第一章` → 标签仍「正文」；返回父目录 → 标签正确。
3. 悬停标签 → Tooltip 显示「正文 + `D:\Test\正文`」，标签文字不含完整长路径、超长省略。
4. 打开两个同名「正文」不同父路径 → Tooltip 可区分。
5. 目录改名/移动后标签路径状态同步、无错乱。

### 10.2 场景 B：分割窗格会话（通道 B + C）

2026-12-06 补充当前规则的验收场景；本节仍为待执行清单，不沿用 R10 的历史检查结果。

1. 打开三个标签，激活第二个、进入子目录、改视图/排序、加类型筛选。
2. 向右分割 → 新窗格只含复制后的当前标签；原窗格三个标签都在。
3. 两窗格显示相同当前目录、会话状态一致但 tabId 不同。
4. 新窗格进入其他目录 → 原窗格不变；原窗格切换标签 → 新窗格不变。
5. 多次分割：横向/纵向/嵌套/中间窗格关闭/重启恢复结构不损坏。
6. 从「打开文件夹」选择与当前目录不同的目录，分别向左/右/上/下分栏 → 新标签从所选目录开始，原窗格会话不变，不继承原标签的历史或筛选。
7. 来源窗格无标签时重复选择目录后分栏 → 仍打开所选目录；无标签直接分割不创建窗格。
8. 取消选择、目录无效或布局容量不足 → 不增加标签或窗格，不留下错误布局。

### 10.3 场景 C：窗格关闭与空窗格管理（通道 B + C）

1. 建立无标签、空白标签、正常目录窗格 → 顶部右侧均有同一专用关闭按钮；标签 x 与窗格关闭作用可区分。
2. 分别从专用按钮关闭三种状态的窗格 → 无标签窗格直接移除；有标签窗格按现有规则转移标签，容量不足时显示提示，可收纳后恢复。
3. 「关闭所有空窗格」→ 只移除无标签窗格，空白标签和正常目录窗格保留；右键中的「关闭空窗格」同样只在无标签窗格出现。
4. 全部窗格为空时执行 → 至少保留一个。
5. 最后一个窗格关闭入口禁用且 Tooltip 正确；空白标签不会被误判为空窗格。
6. 关闭空窗格不触发任何文件 IPC（日志/网络断言）。
7. 缩窄窗格、打开多个长名称标签并横向滚动 → 关闭及菜单控件始终在顶部右侧可达，不随标签滚动或被裁切。

### 10.4 场景 D：持久化（通道 A + C + E）

1. 多标签、多窗格、不同子目录、改排序/视图 → 保存模板 → 重启。
2. 检查标签名称（openedPath 名）、当前路径、导航历史、窗格数量/比例。
3. 应用旧模板 → 完整恢复（含旧数据缺 openedPath 的兜底）。
4. 旧持久化数据升级后再次保存/恢复稳定，不丢标签/窗格/比例。

### 10.5 场景 E：布局稳定性（通道 B + C + E）

单窗格 / 双栏横向 / 双栏纵向 / 三窗格 / 四窗格 / 多次嵌套分割 / 关闭中间窗格 /
关闭最后一个空窗格 / 窗口缩小放大 / 保存恢复——不得出现无法恢复状态或白屏。

### 10.6 R10 报告必填（除 §7 通用项外）

- 产品规则逐条落地确认（§8 的 9 条）。
- 代码变更表：修改/新增文件、修改/新增方法、数据结构变化、持久化变化。
- 测试结果分列：标签名称 / 持久化 / 分割 / 空窗格 / UI / 性能 / TypeScript / Rust / Windows 原生。
- 构建结果：commit、snapshotId、buildId、build status、安装包路径（无则写未执行）。
- 遗留问题区分：已完成 / 部分完成 / 未完成 / 环境阻塞。
- 明确「代码实现」与「真实验收」的区分；无证据项不得标 PASS。

## 11. R10 实现与验证状态（2026-11-19）

> 本节只登记**已真实执行**的检查；原生与正式构建未执行，因此 R10 相关能力**仍不得标 PASS**。

| 项 | 结果 | 证据 |
|---|---|---|
| 数据模型/持久化实现 | 完成 | `useFilesWorkspaceStore.ts`、`model.ts`、`persist.ts`（见架构 §12.9） |
| 分割/空窗格 UI | 完成 | `FilePane.tsx`、`FilesWorkspacePanel.tsx` |
| 视觉修复 | 代码完成（像素未验收） | `files.css`、`styles-ui.css`（`.ui-tooltip` pre-line） |
| 前端全量回归 | **通过**：45 文件 / 475 用例，exit 0（2026-11-19 更正：原记 474，按原始日志 `tmp/acceptance/files-workspace/round10/logs/r10-vitest-full-2.log` 的 `Test Files 45 passed (45)` / `Tests 475 passed (475)` 修正） | 本轮命令见测试矩阵 §12 |
| TypeScript | **通过**：exit 0 | 同上 |
| Rust `cargo check` | **通过**：exit 0（109s） | 调度 `m-mwn10usc-5b5f4e` |
| 集成快照 | 未执行 | — |
| 正式构建（buildId/安装包） | 未执行 | — |
| Windows 原生验收（场景 A–E） | 未执行 | — |

**FW-LAYOUT-001 状态**：保持 `TESTING`（自动化通过、原生未验证），不标 PASS。
**待真机验证项**：标签名恒为起始目录名、Tooltip 两行与边界、分割会话独立、空窗格关闭/批量清空、
最后一个窗格保护、重启恢复（openedPath/历史/比例）、搜索框单层焦点、筛选栏紧凑度、表头像素对齐。

## 12. R11 空目录右键修复状态（2026-11-19）

> 缺陷：真实空目录（0 项）的内容区空白右键弹出 WebView2 原生菜单，无法新建文件夹/新建文件/
> 粘贴/刷新。根因与四种情况边界见架构文档 §12.10。

| 项 | 结果 | 证据 |
|---|---|---|
| 修复实现 | 完成：`.fw-body-empty` 复用 `onBodyContextMenu` | `src/components/files/FilePane.tsx` |
| 新增专项测试 | **通过**：6 用例，exit 0 | `src/components/files/FilePane.emptyDirectoryContextMenu.test.tsx` |
| 失败对照（回归有效性） | 预期失败：移除 `onContextMenu` 后 `defaultPrevented=false` | 本轮终端记录，未另存日志 |
| 文件工作区全量回归 | **通过**：46 文件 / 481 用例，exit 0 | `tmp/acceptance/files-workspace/round11/logs/r11-vitest-full.log` |
| TypeScript | **通过**：exit 0 | `tmp/acceptance/files-workspace/round11/logs/r11-tsc.log` |
| 集成快照 / 正式构建 / Windows 原生 | 见 `tmp/acceptance/files-workspace/round11/empty-directory-context-menu.md`（未完成前不得标 PASS） | — |

**范围**：只修空目录右键；不新增 Store/IPC/迁移/全局右键拦截，不改 `.fw-empty-pane` 语义，
不把 `FilePane` 迁到 `PointerMenu`（列为独立改造评审）。

## 13. R12 交互收尾与第一阶段文件内容预览（2026-11-19）

> 本节只登记**本轮真实执行**的结果。B 通道＝浏览器 harness（真实组件 + IPC 桩 + 真实 pdf.js/Chromium 渲染）；
> C 通道＝Windows 原生窗口（正式构建包），本轮**未执行**（见 §13.6）。

### 13.1 R11 收尾：右键菜单关闭生命周期

| 场景 | 结果 | 证据 |
|---|---|---|
| 点击菜单外部空白 → 关闭 | PASS（B 通道，真实 DOM 事件） | `pane-shots.mjs` 输出 `MENU_AFTER_OUTSIDE 0`；截图 `shots/pane-context-closed.png` |
| 窗口失焦 → 关闭 | PASS（自动化） | `FilePane.contextMenuClose.test.tsx`「窗口失焦关闭」 |
| Escape → 关闭 | PASS（B 通道 + 自动化） | `MENU_AFTER_ESCAPE 0`；截图 `shots/pane-context-escape.png`；用例「Escape 关闭，且只关这一层」 |
| 点击菜单项 → 关闭并执行操作 | PASS（自动化） | 用例「菜单项执行后关闭，并触发对应操作」 |
| 关闭后再次右键 → 新位置重新打开 | PASS（B 通道 + 自动化） | `MENU_REOPEN 1`；用例「关闭后再次右键在新位置重新打开」 |
| 快速连续右键不同位置 → 只有一个菜单实例 | PASS（自动化） | 用例「快速连续右键不同位置：不产生多个菜单实例」；实现为 `FreeMenu` 按 `x:y` 重建实例 |
| 菜单内部 pointerdown 不误关 | PASS（自动化） | 用例「菜单内部 pointerdown 不误关」 |
| 卸载不残留菜单/监听器 | PASS（自动化） | 用例「组件卸载时菜单随之移除，后续事件不报错」 |

### 13.2 刷新目录反馈

| 场景 | 结果 | 证据 |
|---|---|---|
| 点击后立即有过程反馈 | PASS（B 通道） | `REFRESH_DURING {"busy":"true","spinning":true,"status":"正在刷新…","rows":7}`；截图 `shots/pane-refreshing.png` |
| 刷新期间保留旧列表（不闪空态） | PASS（B 通道） | 同一采样中 `rows:7`（旧条目仍在） |
| 成功后结束并显示「已更新」 | PASS（B 通道） | `REFRESH_AFTER {"busy":"false","status":"已更新"}`；截图 `shots/pane-refreshed.png` |
| 失败有反馈且保留旧列表 | PASS（自动化） | `FilePane.refresh.test.tsx`「刷新失败：结束 loading、显示行内错误、保留旧列表」 |
| 连续点击不产生重复请求 | PASS（自动化） | `dirCache.refresh.test.ts`「同一路径并发刷新合并为同一个 Promise」；`FilePane.refresh.test.tsx`「连续点击合并为一次请求」 |
| 旧请求晚到不覆盖新结果 | PASS（自动化） | `dirCache.refresh.test.ts`「旧刷新晚到不覆盖新刷新结果（序号裁决）」 |
| 不同窗格刷新状态独立 | PASS（自动化） | `FilePane.refresh.test.tsx`「不同窗格的刷新状态互相独立」 |
| 工具栏与右键菜单同一入口 | PASS（自动化） | `FilePane.refresh.test.tsx`「右键菜单刷新与工具栏共用同一入口」 |

### 13.3 第一阶段文件内容预览（FW-PREVIEW-001）

| 类型 | 走查结果 | 证据（B 通道真实渲染） |
|---|---|---|
| 图片（SVG → Blob URL） | PASS | `poster.svg {"stage":"image","hasImg":true}`；截图 `shots/preview-image-svg.png` |
| 文本/代码（TS） | PASS | `main.ts {"stage":"text","hasText":true}`；行号 + 高亮 + 编码/语言/行数芯片；截图 `shots/preview-code-ts.png` |
| 文本（Markdown） | PASS | `notes.md {"stage":"text","hasText":true}`；截图 `shots/preview-text-md.png` |
| 大文本截断提示 | PASS | `access.log` 命中截断分支；截图 `shots/preview-text-truncated.png` |
| PDF 渲染 | PASS | `report.pdf {"stage":"pdf","hasCanvas":true,"canvasSize":"356x505"}`（pdf.js 真实渲染当前页）；截图 `shots/preview-pdf.png` |
| PDF 翻页 | PASS | 翻页后计数 `第 2 / 3 页`；截图 `shots/preview-pdf-page2.png` |
| 音频自定义控制条 | PASS | `theme.wav {"audio":true,"play":true,"seek":true,"err":""}`；截图 `shots/preview-audio.png` |
| 不支持格式（DOCX） | PASS | `spec.docx` 显示「该类型不支持内嵌快速预览，可使用系统默认程序打开。」；截图 `shots/preview-unsupported.png` |
| 视频 | PARTIAL | 自动化覆盖 token 获取/释放与错误态；**未取得可播放视频样本**（环境无 ffmpeg/媒体夹具），原生播放未验证 |

### 13.4 自动化测试结果（本轮）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npx tsc --noEmit` | 0 | 全项目类型检查通过 |
| `npx vitest run src/components/files src/lib/filesWorkspace --maxWorkers=1` | 0 | **49 文件 / 520 用例通过** |
| `npx vitest run src/components/files/preview/previewKind.test.ts` | 0 | 63 用例通过（格式矩阵） |
| `npx vitest run src/lib/filesWorkspace/dirCache.refresh.test.ts` | 0 | 6 用例通过（刷新入口） |
| `npx vitest run src/components/files/FilePane.refresh.test.tsx` | 0 | 4 用例通过（刷新反馈） |
| `npx vitest run src/components/files/FilePane.contextMenuClose.test.tsx` | 0 | 8 用例通过（右键生命周期） |
| `npx vitest run src/components/files/QuickPreviewDialog.preview.test.tsx` | 0 | 26 用例通过（预览矩阵/竞态/释放） |
| `npx vite build --outDir dist-r12 --emptyOutDir=false` | 0 | pdf.js 独立 chunk（451 KiB）+ worker 资源（1.3 MiB）+ `dist-r12/pdfjs/`（CMap/字体/WASM 3.6 MiB）均产出 |

### 13.5 本轮结论

- **FW-PREVIEW-001**：`PARTIAL`。第一阶段功能（图片/文本代码/PDF/视频/音频）已实现并通过自动化 + B 通道真实渲染走查；
  **正式构建包上的原生验收（C 通道）与 Office 内嵌渲染未完成**，因此不得标 PASS。
- **右键菜单关闭（R11 收尾）**：`PASS`（自动化 + B 通道真实事件）。
- **刷新反馈（R12）**：`PASS`（自动化 + B 通道真实事件）。

### 13.6 未执行 / 阻塞项（必须如实记录）

| 项 | 状态 | 原因 |
|---|---|---|
| Windows 原生窗口验收（C 通道，真实安装包） | **BLOCKED** | 本轮未能从集成快照产出正式安装包：Rust 依赖编译在并行构建下崩溃（`STATUS_STACK_BUFFER_OVERRUN`，`image`/`windows` crate），且共享 `src-tauri/target` 被其他在途构建占用（`.cargo-lock` 拒绝访问）。 |
| 正式构建 buildId / 安装包 / snapshotId | **未执行** | 同上；`npx vite build` 在 `dist/` 上还会被环境安全删除守卫拦截（`SAFE_DELETE_BULK_CONFIRM_REQUIRED`），本轮改用 `--outDir dist-r12` 验证打包。 |
| 视频播放（真实编码） | **NOT EXECUTED** | 环境无 ffmpeg 与媒体样本，无法生成可播放视频夹具；仅自动化覆盖 token 生命周期与错误态。 |
| 中文字形显示 | 环境限制 | 走查用的 headless Chromium 缺少中文字体，截图中汉字呈窄形占位；**布局/几何/交互结论有效，字形渲染需在原生 WebView2 复核**。 |

## 14. R14 预览系统与检查器 Dev 验收（2026-11-23）

- 通道：**Dev 功能验收**（真实 `vitest` jsdom + 生产打包），未推进 Release 状态机、未生成 `buildId`。
- 范围：FW-PREVIEW-001（升级）、FW-PREVIEW-002/003/004（新增）、FW-INFO-001（侧栏详情部分）。
- 事实来源：源码 + `docs/testing/files-workspace.md §14` 的命令输出。

### 14.1 必测场景逐项结论

| # | 场景 | 结论 | 证据/说明 |
|---|---|---|---|
| 1 | 单选文件自动预览 | Dev 通过 | `FilesWorkspacePanel.previewPane.test.tsx`「活动窗格单选」；读取 1 次 |
| 2 | 多选文件显示统计 | Dev 通过 | 同上「多选显示统计」；无 `.fw-preview-code`、未读文件 |
| 3 | 文件夹选择显示信息 | Dev 通过（纯函数层） | `previewSelection.test.ts` 文件夹身份与「不递归」口径；组件空态由 `FilePreviewContent` 覆盖 |
| 4 | 活动窗格切换 | Dev 通过 | 非活动窗格上报被忽略；渲染层按 `paneId === activePaneId` 二次校验 |
| 5 | 标签切换 | Dev 部分覆盖 | 依赖 `FilePane` effect（dirPath/selection 变化）；面板层用同一快照链路；未做真实标签点击的端到端用例 |
| 6 | 关闭右侧面板 | Dev 通过 | 关闭按钮写 store，`aria-label` 检查器节点消失 |
| 7 | Alt+P 开关 | Dev 通过 | 两次 `keydown` 断言 store 布尔值翻转 |
| 8 | 调整面板宽度 | Dev 通过（键盘） | ←/→ ±16、Shift ±40、Home/End、Enter 复位；指针拖拽只有代码路径，未在 jsdom 断言几何 |
| 9 | 窗口缩小/放大 | 未验证 | jsdom 无布局；断点（<900px → 浮层）只做代码审查 |
| 10 | 快速切换 50 个文件 | Dev 通过（回归） | `QuickPreviewDialog.lifecycle` 既有「50 个视频」用例；文本侧靠 `key={path}` 重挂载 |
| 11 | 关闭预览后媒体资源释放 | Dev 通过 | 既有 lifecycle 用例（token 恰好释放一次） |
| 12 | PDF worker 释放 | Dev 通过 | 既有 PDF 销毁链路用例未改动 |
| 13 | 图片 Blob URL 释放 | Dev 通过 | 既有图片用例 |
| 14 | 视频音频 token 释放 | Dev 通过 | 既有用例 |
| 15 | 旧请求晚到不覆盖新文件 | Dev 通过 | 既有「晚到响应」用例 + 选择联动 paneId 校验 |
| 16 | Markdown 源码/阅读切换 | Dev 通过 | `FileTextPreview.test.tsx`：切换后 `fsReadText` 仍为 1 次 |
| 17 | 文本长行自动换行 | Dev 通过（状态） | `data-wrap="true"` 默认；CSS `pre-wrap + overflow-wrap:anywhere` |
| 18 | 文本文件内搜索 | Dev 通过 | 阅读/源码两种模式各 2 命中、当前命中唯一、清空后 0 |
| 19 | 编码错误与截断 | Dev 通过（回归） | 既有编码/截断用例保持通过 |
| 20 | 不支持格式回退 | Dev 通过 | 既有 `.exe` 用例：不读文本、显示 unsupported；本轮补信息头部 |

### 14.2 通过项与缺口

- **Dev 功能验收：部分通过**。
  - 通过：预览内容管线、Markdown 双模式、文件内搜索、检查器开关/选择联动/授权命令、
    资源释放回归、类型判定回归、生产打包。
  - 未通过/未执行：原生窗口视觉与 DPI、真实指针拖拽几何、标签切换端到端、窄窗浮层实测、
    正式安装包验收。
- 没有把「既有通过结论」复制到本轮：上表所有 Dev 通过项都有本轮执行记录；未执行项明确标注。

### 14.3 构建与正式验收状态

| 项 | 状态 | 说明 |
|---|---|---|
| `npm run typecheck` | 通过 | 退出码 0 |
| `npm run build` | **ENVIRONMENT BLOCKED** | `vite` 清空 `dist/` 被安全删除守卫拦截（249 文件 / 阈值 50）；`tsc` 与 2296 模块转换均已通过 |
| `npx vite build --emptyOutDir false` | 通过 | 退出码 0，23.72s；`dist/` 中会同时保留旧哈希产物（守卫禁止批量删除），正式发布前应在无守卫环境执行一次 `npm run build` |
| Release 正式验收（snapshot/build/accept） | **未执行** | 本轮为 Dev 功能验收，按规范不推进状态机、不生成 `buildId` |

### 14.4 本轮结论

**Dev 功能验收：部分通过。** 预览系统与右侧检查器已达到「可交付评审」状态；在完成
Windows 原生视觉/DPI 走查与一次干净的 `npm run build` 之前，不得标记 `PASS`。

### 14.5 结构化视图增补（Dev 功能验收，2026-11-23）

| # | 场景 | 结论 | 证据 |
|---|---|---|---|
| 1 | `.csv` 打开即表格：表头、行号列、列名 | Dev 通过 | `FileTextPreview.test.tsx`「默认表格模式」：`thead` 列名 = 数据首列、`tbody` 2 行、首格 = `Alice` |
| 2 | 表格 ↔ 源码切换不重新读盘 | Dev 通过 | 同一用例链断言 `fsReadText` 恰好 1 次；源码模式出现 `fw-preview-code` 与查找框 |
| 3 | 首行表头手动纠正 | Dev 通过 | 点击 `fw.preview.csv.headerToggle` 后 `thead` 消失、数据行由 1 变 2 |
| 4 | `.json` 默认树形：只展开根、逐层展开、全部展开/收起 | Dev 通过 | 可见行 3 → 6 → 1；全程 `fsReadText` 1 次 |
| 5 | 非法 JSON 回退源码并说明原因 | Dev 通过 | 无 `fw-json-tree`、chip `fw.preview.json.fallbackChip`、树形模式按钮 `disabled`、提示条带解析器消息 |
| 6 | `.jsonc` 保持源码视图（允许注释） | Dev 通过（判定层） | `previewKind.test.ts` 结构化口径用例：`isJsonExt("jsonc") === false` 且 kind 仍为 `text` |
| 7 | 表格与树的文件内查找 | 明确不支持 | 结构化模式不显示查找框；切到源码视图可查找（设计见 architecture §15.8） |
| 8 | 原生窗口 / DPI 下黏性表头、600 行渲染上限 | Dev 通过（2026-11-23 21:47 原生窗口） | `run-20261123-214707/screenshots/02-csv-table.png`（黏性表头 + 行号列）、`08-large-csv.png`（700×45 → 600×40 并给出「切到源码视图」提示）；滚动帧率仍未测量，见 §14.7 |

**结论**：结构化视图子项为 **Dev 功能验收：通过（行为与预算）**，但**不改变 §14.4 的总体结论**：
原生视觉/DPI 走查与一次干净的 `npm run build` 完成前，`FW-PREVIEW-005` 保持 `TESTING`，不得标 `PASS`。
（原生窗口部分已于当晚 21:47 补验，见 §14.7；干净 `npm run build` 仍受阻。）

### 14.7 原生窗口 Dev 验收（复用 1420，2026-11-23 21:47）

- 通道：**Dev 功能验收**，真实 `task-dock.exe`（debug，含当前前端改动）。
- 前端来源：**复用已运行的 Vite 1420**（脚本未启动第二个 dev server，也未关闭它）。
- 附加方式：`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<空闲端口>` + Playwright `connectOverCDP`；
  按 `__TAURI_INTERNALS__.metadata.currentWindow.label` 区分主窗口（`main`）与完整工作台（`workspace`），
  不靠 URL 猜窗口。
- 隔离：`TASK_DOCK_DATA_DIR` 与 `WEBVIEW2_USER_DATA_FOLDER` 都指向运行目录，不触碰真实用户数据。
- 脚本：`node scripts/acceptance-files-structured-preview.mjs`（`--keep` 可保留窗口供探针复核）。

| # | 场景 | 结论 | 实测证据 |
|---|---|---|---|
| 1 | 工作区按持久化布局直达夹具目录 | 通过 | 列出 6 个夹具文件 |
| 0 | `workbench_open_window(target=files)` 直达 | 通过（修复后复验） | 返回成功并直接落到文件工作区；修复前返回「未知的工作台导航目标: files」，见下方修复记录 |
| 1b | 检查器同步预览 / 弹窗打开时挂起 | 通过 | 选中后检查器出现 `.fw-csv-table`；弹窗打开后检查器表格消失（不双解析） |
| 2 | CSV 表格视图 | 通过 | 表头 `sku,name,city,price,note,stock`，数据 12 行，首格 `SKU-001`，meta `12 行 × 6 列 / 分隔符 ,` |
| 3 | 表头开关 | 通过 | 点「首行作为表头」后数据行 12 → 13，`thead` 消失 |
| 4 | 源码模式 | 通过 | 模式段 `[表格 | 源码]`；切源码后表格消失、查找框出现 |
| 5 | JSON 树形视图 | 通过 | 默认可见 9 行 → 展开全部 45 行；chip `45 个节点 / 深度 8` |
| 6 | 非法 JSON 回退 | 通过 | 无树、chip「已回退源码」、树形按钮禁用（段 `[树形(禁用) | 源码]`） |
| 7 | TSV 分隔符 | 通过 | meta `8 行 × 5 列 / 分隔符 Tab` |
| 8 | 700×45 大 CSV | 通过 | 1460–1765ms 出表（单次采样，非 p50）；渲染 600 行并提示「完整内容请切到源码视图」 |
| 9 | Markdown 回归 | 通过 | `.md` 阅读模式仍保留查找框 |
| 10 | 运行期错误 | 通过 | `pageerror=0`、`console.error=0` |

- 环境：工作台视口 **1200×760 CSS px、`devicePixelRatio=1.25`**（Windows 125% 缩放的实机环境，非 headless 默认值）。
- 证据：修复前 `run-20261123-214707/`（11 项，rail 绕过），修复后 `run-20261123-220408/`
  （12 项含「0 直达 files 路由」，`summary.md`、`acceptance.log`、`screenshots/` 10 张含
  `02-csv-table.png`、`05-json-tree.png`、`08-large-csv.png`）。

**本轮发现并修复的问题（P2：工作台导航白名单漏项）**

| 项 | 内容 |
|---|---|
| 现象 | 主窗口请求打开「文件工作区」时 `workbench_open_window` 返回「未知的工作台导航目标: files（允许: home, workbench, workspace, ...）」 |
| 影响 | 所有走结构化导航到 `files` 的入口（胶囊/主窗口快捷入口/外部调用）都会失败；只能进工作台后手动点 rail，错误文案还会让人误判功能不存在 |
| 根因 | Rust `project_workspace_window.rs` 的 `WORKBENCH_TABS` 白名单漏登记 `files`、`life`、`vault`、`capability` 四项（前端 `workbenchLayout.ts` 的 `WORKBENCH_ROUTES` 早已包含） |
| 修复 | 白名单按前端顺序补齐四项，并在注释里写明「改一侧必须同步另一侧」；新增 Rust 回归用例 `workbench_tabs_match_frontend_routes`（逐项断言白名单 == 前端 23 个路由，且每个都能通过 `normalize_workbench_target`） |
| 验证 | `npm run cargo -- test --lib project_workspace_window::` → 30 passed；`npm run cargo -- build` 退出码 0（4m05s）；重建后原生验收 12/12（`run-20261123-220408`） |

- **未验证**：表格滚动帧率（无 instrumentation，只记录出表耗时）、多档 DPI（100%/150%/200%）、多显示器、
  PDF 内搜索、Office/ZIP 预览。
- 结论：**FW-PREVIEW-005 的原生 Dev 验收通过**；因干净 `npm run build` 仍被删除守卫拦截，台账继续保持
  `TESTING`，不标 `PASS`、不推进 Release 状态机。

### 14.6 本轮环境阻塞记录

| 项 | 状态 | 说明 |
|---|---|---|
| Windows 原生 `npm run tauri dev` 走查 | **已补验（非 `tauri dev` 启动）** | 未另起 dev server：复用已运行的 Vite 1420 + `src-tauri/target/debug/task-dock.exe` + CDP 附加完成原生窗口走查，见 §14.7；`tauri dev` 全流程本身仍未单独执行 |
| 验收提交 | **未提交** | `FilesWorkspacePanel.tsx` 与 `files.css` 同时含本任务与另一 Agent 的 `ui-resizer` 收敛改动（`fw-divider ui-resizer`、`styles-resizer.css`），无法按精确路径分离；不代提交、不整文件覆盖 |

### 14.8 R14.1 预览缺陷修复（Dev 原生验收，2026-11-23 23:26）

- 通道：**Dev 功能验收**，真实 `task-dock.exe`（debug）+ 原生 WebView2，复用已运行的 Vite 1420；不推进 Release 状态机、不生成 `buildId`。
- 脚本：`node scripts/acceptance-files-r14-1.mjs`（`--keep` 保留窗口）；隔离 `TASK_DOCK_DATA_DIR` / WebView2 缓存。
- 环境：工作台视口 1200×760 CSS px，`devicePixelRatio=1.25`（Windows 125% 实机）。

| # | 场景 | 结论 | 实测证据 |
|---|---|---|---|
| 1 | 工作区列出夹具 | 通过 | 3 项：`07-tone.wav` / `08-long.txt` / `09-live.txt` |
| 2 | 检查器读取文本 | 通过 | 选中 `09-live.txt` 后正文含 `VERSION=1` |
| 3 | 外部改写同路径文件（size 变化）→ 工具栏刷新 | 通过 | 脚本原地覆盖为 `VERSION=2`，点「刷新目录」后正文切到 V2，无需重启/重开窗口 |
| 4 | 页面切走释放音频、切回恢复 | 通过 | 切到「任务」后 `.tab-content-files` `hidden=true`、`.fw-preview-audio` 实例 0、检查器显示「未激活」；切回后音频组件重新挂载 |
| 5 | 页面切走期间外部改写 → 切回自动重列 | 通过 | 在任务页把文件改为 `VERSION=3`，切回文件页重新选中后正文 V3（不点刷新按钮） |
| 6 | 预览弹窗与检查器互斥 | 通过 | 弹窗音频实例 1、检查器音频 0、检查器挂起提示可见 |
| 7 | 检查器拖拽宽度并持久化 | 通过 | 360px → 454px，`file_workspace_layouts.states.global.previewPane.width=454`，`ui-resizer-dragging` 已清理 |
| 8 | 运行期错误 | 通过 | `pageerror=0`、`console.error=0` |

- 前端回归：`npx vitest run src/components/files` **42 文件 / 470 passed**；`npm run typecheck` 首次 23:19 通过，
  23:30 复跑时被两个并行任务文件阻塞（`DataBackupSettingsPage.tsx:184`、`comic/AssetsPanel.tsx:412`），
  `tsc` 输出 0 条命中 R14.1 改动路径，详见 `docs/testing/files-workspace.md §14.6`。
- 结论：**R14.1 的 Dev 原生验收 8/8 通过**（`tmp/acceptance/files-workspace/round14-1/run-20261123-232621/`，含 `summary.md`、`acceptance.log`、`screenshots/` 7 张）。
- 仍不标 `PASS`：干净 `npm run build` 仍被删除守卫拦（§14.6）、150%/200% DPI 与多显示器、滚动帧率、
  原生「默认程序打开失败」toast 未测（由单测覆盖）。
- 台账口径：`FW-PREVIEW-001～005` 保持 `TESTING`；本轮修复只更新条目事实，不改变 Feature ID 与状态。

### 14.9 候选 Release 包 R14.1 验收（2026-11-24 20:03）

- 对象：`tmp/release-candidate/20261124-1958/`（工作区构建候选包，**非正式 `buildId`**，不可用于 `integrate accept`）。
- 包哈希核对：NSIS `A0D0FA9A…C343B`、MSI `47C2870F…D4335`，与 `BUILD_INFO.md` 完全一致；产物时间 2026-11-24 19:58。
- 入包核对：生产 `dist/` 内含 R14.1 文案（`当前页面未激活`、`搜索仅覆盖已渲染`），构建起点 19:45 晚于本轮源码改动，确认修复已入包。
- 运行时通道：`FW_EXE=<exe> node scripts/acceptance-files-r14-1.mjs`（release 模式，不启动 Vite，原生 WebView2 + CDP，1200×760 / DPR 1.25，隔离数据目录）。

| 被测二进制 | SHA256 | 结果 | 证据 |
|---|---|---|---|
| `src-tauri/target-integration/release/task-dock.exe` | `93225713…2320F` | **9/9 PASS** | `tmp/acceptance/files-workspace/round14-1/run-20261124-200607/` |
| 已安装副本 `tmp/acceptance/clipboard-encryption/release-20261124-1958/install/task-dock.exe` | `D2D948D4…46B6`（0.5.0，43,452,416 字节） | **9/9 PASS** | `tmp/acceptance/files-workspace/round14-1/run-20261124-200629/` |

- 覆盖项：夹具、V1 读取、外部改写（size 变）→刷新 V2、**等长改写（size 270→270 不变 / mtime 变）→刷新 V2b**、切页音频归零/切回恢复、切页期间改写 V3 自动重列、弹窗互斥、拖拽 360→454 持久化、`pageerror=0`/`console.error=0`。原生层面同时证明了 revision 不只依赖 size。
- 安装说明：安装动作由并行的剪贴板验收任务先期执行（同一候选包），本轮未重复安装/覆盖；只对已安装副本与 release 二进制做运行期验收。
- 仍不标 `PASS`：未执行升级/卸载/签名校验；未覆盖 150%/200% DPI、多显示器、滚动帧率；候选包含共享工作区未提交改动，结论不能替代正式集成 buildId 验收。
- 台账口径不变：`FW-PREVIEW-001～005` 保持 `TESTING`。

## 15. R14.2 检查器嵌入目录窗格（2026-11-24）

### 15.1 需求与改动范围

- 需求：预览检查器不再是工作区右侧的独立列，改为嵌进**目录窗格**（与列表同卡片、共享标签栏/工具栏/状态条）。
- 改动位置：`src/components/files/FilePane.tsx`（`renderInspector` 插槽 + `.fw-pane-body`/`.fw-pane-content` + 主体宽度 ResizeObserver）、
  `src/components/files/FilesWorkspacePanel.tsx`（`renderInspector` 逐层透传 + `fitPreviewPaneWidth`，删除工作区级检查器列与 `has-preview`/`is-preview-overlay`）、
  `src/components/files/files.css`（窗格主体布局 + 检查器去掉自带边框/圆角、浮层改以窗格主体为基准）。
- 行为变化：检查器位置随 `activePaneId` 移动；宽度基准改为窗格主体宽度；窄窗格（<900px）退回窗格内浮层抽屉；
  选中操作条绝对定位基准改为内容列，不再遮挡检查器底部操作。持久化键 `previewPane { open, width }` 不变，旧设置照常读取。

### 15.2 验证与证据

| 项目 | 结果 | 证据 |
|---|---|---|
| `npm run typecheck` | 退出码 0 | — |
| `npx vitest run src/components/files` | **46 文件 490 passed**（首轮并行负载下曾有 1 例 `FileTextPreview` 6000 行用例超时，单独复跑通过；收尾全绿） | 见 [测试记录 §15](../testing/files-workspace.md) |
| `npx vitest run src/components/files/FilePane.inspector.test.tsx` | 3 passed | 新用例 |
| `npx vitest run src/components/files/FilesWorkspacePanel.previewPane.test.tsx` | 9 passed | 含内嵌位置与宽度收敛 2 例 |
| 静态 CSS 走查（Chrome headless 截图） | 内联/浮层两种形态结构正确 | `tmp/acceptance/files-workspace/round14-2/harness-both.png` |

**Dev 功能验收：未执行（ENVIRONMENT/CONTENTION）。** 1420 端口上已有非本轮的 dev 实例在运行，
未抢占其窗口与数据；本轮结论仅覆盖 jsdom 结构/行为与静态样式走查，不证明 WebView2 真机观感。

### 15.3 遗留与风险

- 多窗格切换活动窗格时检查器随窗格搬家的视觉连续性未在真机观察（结构上有用例，观感无证据）。
- 真机 DPR（125%/150%/200%）、明暗与材质组合、拖拽手感未验。
- `FileTextPreview` 6000 行用例对并行负载敏感，属既有抖动，另案处理（不在本轮修）。
- 共享工作区存在其他在途任务的未提交改动，本轮未提交（避免把他人改动带入同一次提交）。

### 15.4 第二轮与第三轮反馈：检查器头部、工具栏与缩放条压缩（2026-11-24）

- 第二轮反馈原文：「箭头指向的遮罩区域占的面积太大，空间利用率不够」；按截图逐点采样确认列表侧是纯白（无遮罩层），
  因此按箭头落点判定为检查器顶部 chrome——`FileTextPreview` 工具栏在 360px 宽容器里 `flex-wrap` 成 3-4 行，
  `FileInfoHeader`（panel 变体）的元信息把「大小 / · / 日期 / 路径」拆成 4 个独立子项，撑到约 150px，
  正文被推低；截图里「A 12 A+ 复制内容」行左端被裁切，说明按钮行还横向溢出。
- 第三轮反馈（两张截图，无文字）：红框圈住整个「头信息 + 页签 + 工具栏 + 编码条」，红箭头指向图片预览
  悬浮缩放条的「适应窗口」「原始比例」两个按钮——按钮文字被压成「适应窗/口」「原始比/例」两行，HUD 反而变高。
  同时暴露第一轮方案的真实缺陷：紧凑规则写在 `@container fw-inspector (max-width: 520px)`，
  而当时的检查器宽度上限正是 520px，用户窗口下该查询未命中，整块 chrome 仍是「旧」高度
  （上限已在本节之后的 §15.5 提到 720）。
- 改动：`preview/FileTextPreview.tsx`（段按钮/复制按钮文字加 `fw-preview-segment-label`/`fw-preview-copy-label` + 复制按钮补状态化 `aria-label`、无查询不渲染匹配计数）、
  `preview/FileInfoHeader.tsx`（「大小 · 修改时间」收进 `fw-file-head-facts`）、
  `preview/FileImagePreview.tsx` / `preview/FilePdfPreview.tsx`（HUD 按钮文字包进 `fw-preview-hud-label`，补 `aria-label`/`data-tip`——隐藏文字后仍可读）、
  `preview/preview.css`（紧凑规则改为**宿主类 `.fw-preview-pane` 作用域**：隐藏标签文字、查找框 140-320px、头信息「大小 · 时间 + 截断路径」并排一行；
  另修 HUD：按钮 `white-space: nowrap` + `flex: 0 0 auto`，容器 `flex-wrap: wrap`）、
  `files.css`（同一宿主作用域收紧 `.fw-preview-pane-head` 6/6/4/8、`.fw-preview-pane-tabs` 2px 6px、页签高度保持 24px（不低于 WCAG 2.5.8 命中尺寸）、`.fw-preview-pane-actions` 4px 8px）。
- 结果（Chrome headless 实测 `getBoundingClientRect`，见 `harness.html?metrics=1`）：404px 与 520px 检查器
  `head=58 / tabs=29 / toolbar=39（一行）/ meta=23`，**正文起点距检查器顶部 149px**；360px 工具栏两行、**180px**；280px 下限 181px。
  改动前同结构是 5 行头信息（含孤立的「·」）+ 3 行工具栏，估约 300px；宽度 >520px 的快速预览弹窗样式不变。
- 验证：`npm run typecheck` 退 0；`src/components/files/preview` 8 文件 165 passed、`FilePreviewPane.test.tsx` 22 passed（合跑时机器负载下出现过 1 例超时，单跑与 `--maxWorkers=1` 均全绿）；
  静态走查 `tmp/acceptance/files-workspace/round14-2/harness-dense.png`（1200×560 内嵌 / 404px / 760×460 浮层 / 280px 下限 / 520px 上限 + 图片 HUD）。
- 未覆盖：原生 WebView2 真机截图复核（仍属 `ENVIRONMENT/CONTENTION`，1420 实例属别的会话，未抢占）与高 DPI 折行位置。

### 15.5 第四轮反馈：检查器宽度上限 520 → 720（2026-11-24）

- 反馈原文：「预览面板宽度怎么这么小？」——检查器宽度上限写死 `PREVIEW_PANE_MAX_WIDTH = 520`，
  窗口拉宽后右侧最多只能到 520px，余量全给了列表。
- 改动：`src/lib/filesWorkspace/persist.ts`（`PREVIEW_PANE_MAX_WIDTH` 520 → 720，`normalizePreviewPane` 钳制范围同步，
  旧存档 520 及以下照常读取、不需要迁移）；
  `src/components/files/FilesWorkspacePanel.tsx`（新增导出 `previewPaneMaxWidth(availableWidth) = max(280, min(720, 可用宽度 - 340))`，
  `fitPreviewPaneWidth` 复用它，并把 `maxWidth` 传给检查器）；
  `src/components/files/FilePreviewPane.tsx`（新增 `maxWidth` 属性：拖拽 `clampWidth`、`aria-valuemax`、键盘 `End`
  全部收敛到 `min(720, 宿主可用宽度)`，不再出现「拖到 700 却只画出 520」的错位）；
  `preview/preview.css`（查找框上限 320px → `min(420px, 55%)`，宽检查器里不再留一条死白）。
- 效果与边界：720 是硬天花板，实际宽度仍由 `availableWidth - 340` 决定（列表不会被压到 340px 以下）；
  窗格 <900px 仍走窗格内浮层抽屉；`availableWidth = 0` 时只返回硬天花板、渲染退回持久化宽度。
- 验证：`FilePreviewPane.test.tsx`（23，新增「宿主上限收敛」用例：`maxWidth=560` 时 `aria-valuemax`/End/步进都收到 560）、
  `FilesWorkspacePanel.previewPane.test.tsx`（9，`fit` 用例改为 600px→600、800px→720，并覆盖 `previewPaneMaxWidth`）、
  `previewPanePersist.test.ts`（5）共 **37 passed**；`npm run typecheck` 除另一任务在途文件
  `src/components/shelf/ShelfWorkspace.tsx`（22:42 被他人改动，TS6133 未使用导入）外无新增错误。
- 静态走查：`harness.html` 增加 720px 组；`?metrics=1` 实测 720px 检查器 `HEAD=58 TABS=29 TOOLBAR=39 META=23`，
  正文起点 **149px**（与 404/520 一致，工具栏仍是一行），截图 `inspector-720.png`。
- 未覆盖：原生 WebView2 真机拖动到 720 的手感与 150%/200% DPI 下的观感。

## 16. R14.2 媒体生命周期、Tab 无障碍与快速预览一致性（Dev 原生验收，2026-11-24）

> 并行的「检查器嵌入目录窗格」切片负责布局，本节负责媒体生命周期、Tabs WAI-ARIA、
> 快速预览请求索引与版本一致性；两者共用同一工作区，互不覆盖。

- 通道：**Dev 功能验收**，真实 debug `task-dock.exe` + 原生 WebView2，复用已运行的 Vite 1420；
  不推进 Release 状态机、不生成 `buildId`；提交范围仅限本任务路径，不含他人在途改动。
- 脚本：`node scripts/acceptance-files-r14-1.mjs`（已扩展为 14 项）；隔离 `TASK_DOCK_DATA_DIR` 与
  WebView2 缓存；工作台视口 **1200×760 CSS px / devicePixelRatio=1.25**。
- 证据目录：`tmp/acceptance/files-workspace/round14-1/run-20261124-215806/`
  （`summary.md`、`acceptance.log`、`gui.log`、`vitest-*.log`、`typecheck.log`、`screenshots/` 13 张）。

| # | 场景 | 结论 | 实测证据 |
|---|---|---|---|
| 1 | 工作区列出夹具（含视频） | 通过 | 4 项：`07-tone.wav` / `08-long.txt` / `09-live.txt` / `10-clip.mp4` |
| 2 | 检查器读取文本 V1 | 通过 | 正文含 `VERSION=1` |
| 3 | 外部改写（size 变）→刷新 → V2 | 通过 | 正文切到 V2，无需重开窗口 |
| 3b | 等长改写（size 270→270，仅 mtime 变）→刷新 → V2b | 通过 | 预览切到「第 9 版」，证明 revision 不只依赖 size |
| 4 | 页面切走/切回检查器音频 | 通过 | 切到「任务」后 `.tab-content-files hidden=true`、音频实例 0、显示未激活；切回重新挂载 |
| 5 | 切走期间外部改写 → 切回自动重列 | 通过 | 重新选中后正文 V3，无需手动刷新 |
| 6 | 弹窗与检查器互斥 | 通过 | 弹窗音频 1 / 检查器音频 0 / 检查器挂起 |
| 7 | 检查器宽度模式 | 通过 | 当前窄窗格为浮层（无 resizer），实宽 380px，无拖拽残留；内联拖拽断言仅在 resizer 存在时执行 |
| 9 | 音频真实播放 → 切页暂停并释放 | 通过 | 点击自定义播放按钮后 `paused=false`；切页后旧元素 `paused=true`、`srcAttr=null`、`srcProp=""`；**同一 token 探测：释放前可加载元数据，释放后返回媒体错误 4（协议 404）** |
| 10 | 视频真实播放 → 切页暂停并释放 | 通过 | 原生控制条点击后 `paused=false`；切页后 `paused=true`、`srcAttr=null`；token 探测同「前可加载 / 后 404」 |
| 11 | 弹窗关闭 → 音频暂停并释放 | 通过 | 关闭后旧元素 `paused=true`、`srcAttr=null`；token 探测释放后 404 |
| 12 | Tab 键盘导航 | 通过 | `ArrowRight` → `fw-preview-tab-details` 选中、preview panel `hidden`、焦点在 details；`Home` → 回到 preview tab 且 panel 可见 |
| 13 | 弹窗文件版本变化 → 显式刷新 | 通过 | 外部写 V5 后仅出现「刷新预览」提示、正文仍 V3；点击刷新后正文 V5，`.fw-preview-stage` 仍只有 1 个（无重复播放器/文档） |
| 14 | 运行期错误 | 通过 | `pageerror=0`；非预期 `console.error=0`；另有 3 条 token 探针**预期** 404 |

**关键修复与失败对照**

- 首跑 `run-20261124-212624` 为 **8 PASS / 3 FAIL**：直接 `HTMLMediaElement.play()` 在 WebView2 无用户手势时
  长时间 pending，最终被 `pause()` 打断（`The play() request was interrupted by a call to pause()`）。
  脚本改为**真实点击**（音频自定义播放按钮、视频原生控制条）后，`paused=false` 稳定成立。
- 同时发现并修复了 StrictMode 下的清理时序问题：`useStopMediaOnUnmount` 不能在 effect 销毁回调里同步清源，
  否则 StrictMode 的「挂载→销毁→再挂载」会把刚挂载的媒体元素变成无 `src` 空元素。现改为微任务中执行，
  且仅当元素 `isConnected === false`（真实卸载或 URL 换 key）才停止，避免误停与重复释放。
- token 释放不能靠包装 `window.__TAURI_INTERNALS__.invoke` 取证：该属性
  `writable=false / configurable=false`，赋值与 `defineProperty` 都被拒绝。因此改用**行为探针**：
  对同一 token 以 `?probe=<ts>` 绕开媒体缓存再次加载，释放前 `loadedmetadata`，释放后 404。
  这同时证明了「停止播放」与「后端凭证失效」两件不同的事都发生。

**回归与结论**

- `npm run typecheck`：退出码 **0**（本轮收尾时并行任务错误已消失）。
- `npx vitest run src/components/files`：默认并发首轮 45/46 文件、489/490 用例，唯一失败为既有
  `FileTextPreview.test.tsx`「6000 行搜索范围」5s 超时；该文件单独复跑 **14/14**，全量
  `--maxWorkers=2` 复跑 **46 文件 / 490 passed**。详见 `docs/testing/files-workspace.md §16`。
- 结论：**R14.2（媒体生命周期 / Tab 无障碍 / 快速预览一致性）Dev 原生验收 14/14 通过**。
- 仍不标 `PASS`：本轮未重新构建候选包或正式 `buildId`（现有 `20261124-1958` 包不含本节代码）；
  150%/200% DPI、多显示器、滚动帧率、默认程序不可用 toast 未在原生复测；`FW-PREVIEW-001～005`
  保持 `TESTING`。快速预览采用「打开期间内容稳定 + 变化提示 + 显式刷新」，未实现目录事件自动换内容，
  避免播放器/PDF Worker 抖动；用户需接受该版本语义。

## 17. R14.2.1 生命周期、请求身份与检查器多窗格（Dev 原生验收，2026-11-26）

- 通道：**Dev 功能验收**，真实 debug `task-dock.exe` + 原生 WebView2；不推进 Release 状态机、不生成
  `buildId`；本轮全部改动未提交、未推送（用户要求先完成独立验收）。
- 脚本：`node scripts/acceptance-files-r14-1.mjs`（本轮扩展为 **19 项**：原 1~14 回归 + 15~19 新增）。
- 环境：二进制 `src-tauri\target\debug\task-dock.exe`（mtime `2026-11-26T11:27:47Z`，
  SHA256 `5234A2653A4002C52D1A64F9CA52FC71FF961033AD46906632B661737009A464`）；Vite 由脚本自启在
  **1421**（该二进制的内嵌 devUrl 为 1421，与 `tauri.conf.json` 当前 1420 不一致，脚本按启动日志里的
  实际端口回退，见 §17.3）；隔离 `TASK_DOCK_DATA_DIR` 与 `WEBVIEW2_USER_DATA_FOLDER`；CDP 18021。
- 证据目录：`tmp/acceptance/files-workspace/round14-2-1/run-20261126-200554/`
  （`summary.md`、`acceptance.log`、`gui.log`、`vite.log`、`screenshots/` 18 张）。

### 17.1 新增用例（多窗格与尺寸）

| # | 场景 | 结论 | 实测证据 |
|---|---|---|---|
| 15 | 单窗格内联 + 720px 硬上限 | 通过 | 窗口 1400×820 CSS px（dpr 1.25），窗格实测 **1173px**，检查器 **内联** `is-overlay=false`、宽 **720**（传入持久化 800 被上限钳制）、resizer=1、实例/标签/面板各 1 |
| 16 | 双窗格：活动窗格切换 + 旧媒体释放 | 通过 | 1600×900，两窗格各 528px；左窗格音频检查器 `host=0`、`audio=1`；切到右窗格后 `active=1`、`host=1`、检查器 1、标签 1、面板 1、`audio=0`，右侧正文为 `VERSION=5`；**左窗格音频 token：切换前可加载，切换后 404（media-error-4）** |
| 17 | 四宫格：依次激活 4 个窗格 | 通过 | 1600×960；逐步 `{i,a,h,n}` = `{0,0,0,1} {1,1,1,1} {2,2,2,1} {3,3,3,1}`——活动序号、检查器宿主序号、实例数三项同步，任意时刻只有一个检查器 |
| 18 | 窄窗格退回浮层（380 上限） | 通过 | 1200×760、ratio 0.2 → 左窗格 214px；先选文件再 `Alt+P` 打开检查器：`is-overlay=true`、宽 **184**（=窗格宽，≤380）、resizer=0 |
| 19 | 窗口尺寸变化（内联 ↔ 浮层） | 通过 | 单窗格 + `detailOpen=false`：1400 窗口 → 窗格 1173、内联、宽 360；缩到 820 → 窗格 593、**浮层 380**；恢复 1400 → 内联、宽仍 360（持久化值未被浮层改写） |

回归 1~13 与 14 全部通过（`PASS 19 / FAIL 0`）：工作区列出夹具、V1/V2/V2b/V3 版本刷新、页面切走释放与
切回重列、弹窗与检查器互斥、Tab 键盘导航、弹窗版本提示与显式刷新、音频/视频真实播放后切页暂停并释放
token；运行期 `pageerror=0`、非预期 `console.error=0`（另有 4 条 token 探针**预期** 404）。

### 17.2 脚本侧修正（不是产品缺陷，但影响可复现性）

| 现象 | 根因 | 处理 |
|---|---|---|
| 首跑 `run-20261126-193126` 卡在「主窗口页面」 | 二进制的**编译期内嵌 devUrl** 是 `localhost:1421`，`tauri.conf.json` 现为 1420；1420 上有别的实例，1421 没人听 → Rust 预检失败弹窗退出 | 增加 `FW_VITE_PORT`；首启失败时从 `gui.log` 的「开发服务器预检失败: <url>」解析真实端口，按该端口重启一次 Vite 并重连 |
| `waitFor 超时（Vite 1421）` | Vite 在 Windows 上只监听 `::1`，原探测固定 `127.0.0.1` | `portOpen` 双栈（先 IPv4 再 `::1`）；`isAppUrl` 由硬编码 `/1420/` 改为按已服务端口集合匹配 |
| 逐用例 `seedTree` 写入后被上一用例的节流持久化盖掉（表现为「种子没生效、仍是上一用例的 1 个窗格」） | 页面卸载/挂载期间的 debounce 写回与脚本 `update_settings` 竞争 | `seedTree` 改成「先重载让旧页面停写 → 写种子 → 回读校验（窗格数与 `detailOpen`，不符重写一次）→ 再重载」 |
| 双/四窗格点击行被浮层检查器拦截（`fw-preview-pane` 盖住列表） | 浮层在窄窗格里覆盖整块窗格，属产品既有交互（真实用户也点不到被覆盖的行） | 脚本改点行名左侧 `position:{x:24,y:9}`；窄窗格用例改「先选文件、再 `Alt+P` 开检查器」的真实顺序 |

### 17.3 结论与仍未验证

- 结论：**R14.2.1（P2-01 播放失败释放 token、P2-02 请求身份、P2-03 play Promise 竞态、P2-04 检查器多窗格、
  `live` 目录身份）Dev 原生验收 19/19 通过**。
- 仍未验证（保持 `TESTING`，不得据此标 `PASS`）：
  - 浮层检查器在窄窗格里「点击外部/选中即关闭」的期望行为未定义（当前需 `Alt+P` 或工具栏切换），
    属体验项（P3），本轮不改交互；
  - 150%/200% DPI、多显示器、真实滚动帧率、系统媒体键/设备占用导致的播放中断；
  - 本轮未构建候选包或正式 `buildId`（用户要求先独立验收，且未提交），现有候选包不含本节代码；
  - `src-tauri\target\debug\task-dock.exe` 由并行 Agent 构建（本轮只做前端与测试改动，Rust 无修改），
    二进制与 HEAD 的对应关系以 `git status` 为准：本轮未提交任何改动。

## 18. R14.2.2 错误分类收尾与来源指纹（Dev 原生验收，2026-11-26）

- 通道：**Dev 功能验收**；真实 debug `task-dock.exe` + 原生 WebView2；不推进 Release 状态机、不生成
  `buildId`；本轮改动**未提交、未推送**。
- 命令：`FW_ROUND=round14-2-2 FW_VITE_PORT=1420 node scripts/acceptance-files-r14-1.mjs`
  （A 额外设 `FW_TYPECHECK=1`，用于产出独立 `typecheck.log`）。
- 环境：二进制 `src-tauri\target\debug\task-dock.exe`（mtime `2026-11-26T13:30:44Z`，SHA256
  `FAD9E88AB886D588407353940173EB0AE4743272DF5382351F6D821F77343E5B`，由并行 Agent 构建，本轮 Rust 无改动）；
  该二进制内嵌 devUrl 已变为 **1420**，因此复用已在运行的 Vite 1420（脚本不启动、不关闭），
  **Vite 实际地址由吸附页面 URL 记录为 `http://localhost:1420/`**；CDP 18021；隔离
  `TASK_DOCK_DATA_DIR` 与 `WEBVIEW2_USER_DATA_FOLDER`。

本轮共跑三次，全部保留、逐次说明（**不把成功那次当唯一结果，也不把环境失败记成代码通过**）：

| 轮次 | 证据目录 | 退出码 | 结果 | 说明 |
|---|---|---|---|---|
| A | `run-20261126-213543/` | 0 | **PASS 19 / FAIL 0** | 带 `FW_TYPECHECK=1`，`typecheck exit=0`；18 张截图 |
| B | `run-20261126-221035/` | 1 | 18/19：第 19 项「窗口尺寸变化」宽态窗格实测 865（期望 ≈1173），检查器仍是浮层 | 窗口未真正到 1400×820；同脚本随后复跑 C 即通过 → 判为窗口管理与并行实例抢占导致的**环境抖动**，不记作代码缺陷 |
| C | `run-20261126-221313/` | 0 | **PASS 19 / FAIL 0** | 复跑；18 张截图；`typecheck` 未设变量，summary 明写「未执行」 |
| D | `run-20261126-222938/` | 1 | 18/19：第 15 项「单窗格内联 + 720px 上限」窗格实测 **973**（期望 ≈1173）、检查器 633 | 窗口 `getWindowBounds` 已到 1400×820，但 WebView2 视口尚未重排就取了几何 → **脚本判定时机问题**，据此加固 |
| E | `run-20261126-223246/` | 0 | **PASS 19 / FAIL 0** | 加固后复跑；第 15 项窗格 1173、检查器 720；第 19 项 `宽Win` 记录 1400×820；HEAD 起止均为 `6656f51` |

A 之后脚本只改过两处纯文本（汇总标题字符串与文件头注释），随后均已回退；由于没有保留 A 时的脚本副本，
无法用哈希证明两者等同，因此「脚本通过 19/19」以最新一轮 **E** 为依据，typecheck 证据取自 A。

D 的失败暴露了 `resizeWindow` 的真实缺陷：`Browser.getWindowBounds` 只反映原生窗口，WebView2 的视口重排
滞后于窗口尺寸变化，原实现一命中尺寸就立刻返回，几何探针读到的是上一轮布局（973 = 1200 宽时的窗格）。
加固后 `resizeWindow` 追加「等视口重排」：记录调整前 `clientWidth/Height`，尺寸命中后轮询到该值发生变化
且连续两次一致（最多 3s），再返回实测值；仍保留最多 3 次重设、超时返回 `ok:false` 而不伪造通过。
B/D 两次失败均**不改判为代码缺陷**，但也不再归为「无法归因的环境抖动」——D 已定位到脚本时机并修复。

条目与 R14.2.1 §17.1 相同（1~14 回归 + 15~19 多窗格/尺寸），本轮每次都是全量重跑，没有沿用上一轮结论。
第 18 项窄窗格浮层实测 `is-overlay=true`、宽 **184**（窗格 214）、`resizer=0`。

### 18.1 P3-02 来源指纹（本轮新增）

以 **E（最后加固后的脚本）** 的 `provenance.json` 为准；C/A 单列对照，差异原因是并行 Agent 持续提交与写盘。

| 字段 | E（`run-20261126-223246`） | C（`run-20261126-221313`） | A（`run-20261126-213543`） |
|---|---|---|---|
| Git HEAD | `6656f51f41c3aaec931df5d40bbc434b817ae2ba` | 同左 | `5bbab9bebeded02d946b93370cc34627cec8d9a5` |
| HEAD 起止 | 起 = 止 = `6656f51`，`headChanged=false`（「运行期间 HEAD 未变化」） | 未记录（该能力在本轮风险处置阶段才加入） | 未记录 |
| 工作区脏状态 | `dirty`，71 项（逐条 `git-status.txt`） | `dirty`，38 项 | `dirty`，61 项 |
| HEAD↔工作区差异 SHA256 | `30079248A7FF012B6ABDF48538535F9B443A37CA97DCCDAFA2D827E789E88E6E`（未跟踪 46 个） | `E8049541DDBDF5AA775C3C3AA69B7E1F1FEB8DFD2DA7ACC4245489B38B88B77F`（未跟踪 42 个） | `510336038B66575E97BD511977A5FC5388C087528E188E4D090F01F9627D94A2`（未跟踪 66 个） |
| 二进制 SHA256 | `FAD9E88A…343E5B` | 同左 | 同左 |
| Vite 实际地址 | `http://localhost:1420/`（取自吸附页面 URL） | 同左 | 同左 |
| 测试时间 | `2026-11-26T14:32:46Z` → `2026-11-26T14:34:43Z` | `2026-11-26T14:13:13Z` → `2026-11-26T14:15:35Z` | `2026-11-26T13:35:43Z` → `2026-11-26T13:38:45Z` |
| 测试结果 | PASS 19 / FAIL 0 | PASS 19 / FAIL 0 | PASS 19 / FAIL 0 |
| typecheck | 未执行（未设 `FW_TYPECHECK=1`） | 未执行（同左） | 独立 `typecheck.log`，`typecheck exit=0` |

E 与 C 之间脚本已改动（`resizeWindow` 视口等待 + HEAD 起止监控），因此**不能拿 C 的指纹或结论冒充 E**；
两轮 HEAD 相同但脏状态不同（71 vs 38），差异指纹也因此不同。E 使用的脚本 SHA256 为
`D98B4CEF3ECB2349D81F80BB05F0BE25F149E80D218FDA683F126423DB1C0462`；本轮改动涉及的各文件最终指纹见
`tmp/acceptance/files-workspace/round14-2-2/source-fingerprints-risk.txt`（源码与文档一并记录）。

差异指纹算法固定为
`sha256('HEAD-DIFF' + 'git diff HEAD --binary' + 每个未跟踪文件的 'UNTRACKED <path> <sha256>')`，
所以 HEAD 不同、未跟踪文件不同时指纹必然不同——这正是「不许拿旧指纹冒充本轮」的原因。

实现要点（`scripts/acceptance-files-r14-1.mjs`）：

- 新增 `collectGitProvenance()`：`git rev-parse HEAD`、`git status --porcelain` → `git-status.txt`、
  `git diff HEAD --binary` + 未跟踪文件逐个哈希 → 差异 SHA256；**git 不可用或命令失败时只写
  「未记录（原因）」，不填推测值**。
- 新增 `collectProvenance()`：二进制 SHA256/mtime（dev 与 release 都记录，不再只在 RELEASE 输出）、
  Vite 实际地址（`startGuiOnce` 吸附到页面时记录 `page.url()`）、开始/结束时间、PASS/FAIL 计数；
  `summary.md` 增「来源指纹」段，同时落机器可读 `provenance.json`。
- 新增 `runTypecheckLog()`：`FW_TYPECHECK=1` 才执行，独立 `typecheck.log` 记录 started/exit/finished；
  默认不跑，**保持脚本原有耗时与行为**（不设置该变量时 summary 明写「未执行」）。
- 脚本命名：汇总标题仍是既有的「R14.2.1 文件预览缺陷收敛 · Dev 桌面验收」，本轮未改标题文案，
  轮次只由 `FW_ROUND` 决定证据目录；本节内容以 `summary.md` 的实际字段为准，不看标题里的轮次号。

### 18.2 P3-03 窄窗格浮层历史记录（2026-11-26；2026-11-28 已移除浮层）

探测脚本：`tmp/acceptance/files-workspace/round14-2-2/probe/probe-overlay.mjs`，报告
`overlay-report.json` + `screenshots/01~11*.png`（真实指针事件，1200×760 CSS px，dpr 1.25，ratio 0.2）。

| 观察项 | 实测 |
|---|---|
| 浮层覆盖范围 | 左窗格 216×568；浮层 `position:absolute`、贴右、上下贴满，宽 `min(380, 86%)` = **184px（≈85% 窗格宽）**，高 **425px（≈75% 窗格高）**，`z-index:6`；左侧只剩 **31px** 未被覆盖 |
| 关闭入口 | 头部关闭按钮（`fw.inspector.close`）、工具栏「文件检查器」（`.fw-preview-toggle`）、`Alt+P` 三者改同一状态；工具栏 `aria-pressed` 与开关同步（开=true / 关=false）。实测三种入口都生效 |
| `Alt+P` 与工具栏一致性 | `Alt+P` 打开 → `aria-pressed=true`；工具栏再点 → 关闭、`aria-pressed=false`；头部关闭按钮 → 关闭。无第二个「只关不恢复焦点」的分支 |
| 打开期间能否切换选择 | **可以，但仅限未覆盖区**：点行中心（覆盖区）命中浮层内容，选择不改变；点左侧 31px 窄条能选中下面一行，浮层内容随之更新为新文件；点另一个窗格会切换活动窗格，浮层跟到新活动窗格（仍是 1 个实例） |
| 是否需要点击外部关闭 | **当前不实现**：点浮层外部（另一窗格正文/行）会照常作用于下面的列表并改变选择，浮层不关闭；`Escape` 也不关闭浮层，只清空选择（检查器退回「未选择文件」空态） |
| 结论 | 本轮只记录，不改布局与交互。若要加「点击外部关闭」，必须先解决「外部点击是否仍改变选择」的冲突，属交互决策，需先确认方案 |

### 18.3 `NotAllowedError` 分支的原生端到端取证（注入式）

系统级 `NotAllowedError` 在本应用**无法稳定构造**：原生窗口创建后文档即 `hasBeenActive=true`（未发生任何
用户交互），即使加 `--autoplay-policy=document-user-activation-required`，`play()` 也不会被策略拒绝。
因此改为「原生页面 + 注入 rejection」：在真实 WebView2 页面里覆写 `HTMLMediaElement.prototype.play`，
按 `window.__fwPlayMode` 分别 reject `NotAllowedError`/`EncodingError`/`Error`，验证组件真实的三档分支、
真实 Alert 文案、真实 token 释放与重试。

探测脚本 `tmp/.../round14-2-2/probe/probe-play-blocked3.mjs`，报告 `blocked-play3-report.json`，
截图 `screenshots/25-blocked3-ready.png`、`26-blocked3-{NotAllowedError,EncodingError,generic}.png`。

| 场景 | 渲染文案（实测） | 音频元素 | token 前 → 后 | 重试 |
|---|---|---|---|---|
| `NotAllowedError` | 预览失败：播放被系统或浏览器策略阻止；请再次点击播放，或检查系统声音输出与应用权限。 | 已卸载（`audioPresent=false`） | `ok=true` → `media-error-4` | 重新取得 token（`retryToken.ok=true`） |
| `EncodingError` | 预览失败：媒体格式不受支持或解码失败；可用默认程序打开。 | 同上 | 同上 | 同上 |
| 普通 `Error` | 预览失败：媒体播放失败，请重试；如仍失败可用默认程序打开。 | 同上 | 同上 | 同上 |

`summary={"total":3,"passed":3,"retryReacquiredToken":true}`；三例均出现 `role=alert` 与重试按钮。
**证据级别说明**：这是「真实组件 + 真实 WebView2 + 真实 DOM 事件」的端到端验证，但 rejection 由探针注入，
不等于系统策略真实拒绝，故只证明「分类→文案→释放→重试」链路成立，不替系统级复现。

前两条探针保留为反例：v1（真实点击后等 6.5s 再用程序化 click）失败——音频已播完自然 `paused`，`isActive` 仍为 true；
v2（不操作指针、直接派发 `taskdock-fw-preview-request`）失败——`FilePane` 的监听器要求目标已在
`selectedPaths` 里（`FilePane.tsx:1184-1186`），事件被丢弃。两条都记录在 `probe/` 对应 report 里。

### 18.4 结论与仍未验证

- 结论：**R14.2.2（音频 `play()` 三档错误分类 + 证据指纹 + 文档口径统一）Dev 原生验收 19/19 通过
  （以 E 为准）**；`typecheck` exit 0（A 的独立 `typecheck.log`）；前端单测 47 文件 / 521 通过
  （见 `docs/testing/files-workspace.md §19`）。
- 仍未验证（不得据此标 `PASS`）：
  - **系统策略真实拒绝**未复现（见 §18.3 的环境事实）；现有证据是注入式端到端 + 单测构造 `DOMException`。
  - 视频侧仍用单一「播放失败」文案（`fw.preview.playbackFailed`），本轮未做三档分类。
  - 窄窗格浮层是否要「点击外部关闭」尚未决策（现状已取证，见 §18.2），本轮未改交互。
  - 150%/200% DPI、多显示器跨屏、真实滚动帧率未走查。
  - 未构建候选包或正式 `buildId`（用户明确本轮不提交、不推送、不出 Release）；现有候选包不含本节代码。

### 18.5 移除检查器浮层（2026-11-28，Dev）

- 范围：`FW-PREVIEW-002` 的检查器展示模式；用户要求「预览面板不要浮层」。
- 修改：删除 `FilePreviewPane.overlay` / `.fw-preview-pane.is-overlay` / `previewPaneOverlay` 与
  900px 阈值；始终渲染内联右列和 8px 拖拽条，`.fw-pane-body` 不再为浮层保留 `position:relative`。
- 验证：`npm run typecheck` exit 0；预览相关 4 个测试文件 **40 passed**（删除旧「抽屉不渲染拖拽条」用例）；
  原生 viewport 1222×827、双窗格 558px、检查器 280px 内联，工具栏同步修正，见
  `docs/testing/files-workspace.md §21.5` 与 `tmp/acceptance/files-workspace/inline-preview-20261128/`。
- 结论：Dev 功能证据；没有 Release `buildId`。§18.2 的窄窗浮层记录保留为历史，不再是当前行为。

### 18.6 文件底栏计数与摘要合并（2026-11-28，Dev）

- 范围：`FW-INFO-001` 常驻摘要的底栏布局；用户要求把摘要移到「107 项」右侧以节省纵向空间。
- 修改：`FilePane` 新增 `.fw-pane-footer`，计数在左、`DetailsSummary` 紧随右侧；两条旧边框合并为一条，
  底栏由约 46px 降到 **26px**。
- 验证：CDP viewport 1018×827 / DPR 1.25；空态摘要起点 x=138（计数起点 x=96），选中态摘要区 806px，
  5 文件 **44 passed**、`typecheck` exit 0。证据见 `docs/testing/files-workspace.md §21.6`。

### 18.7 顶栏垃圾桶拖放回收站（2026-11-28，Dev）

- 范围：文件工作区内部拖拽的新落点：把文件拖到顶栏垃圾桶，移入 Windows 回收站；不新增永久删除。
- 修改：`FwDropZone` 增加 `trash`；`.fw-trash-drop` 作为顶栏 30×30 落点，拖拽时高亮，
  ghost 文案「移入回收站 N 项」；松手走 `fsDeleteJobStart(paths,false,…)`，刷新父目录并显示
  「已移入回收站」。同时移除固定工具栏的「保存为布局模板」与撤销/重做组，入口保留在更多菜单与布局抽屉；
  「打开文件夹」「布局」在 `≤1240px` 只留图标，页名在 `≤760px` 视觉收起但保留读屏文本，工具栏压回单行。
- 验证：最终版全量 `src/components/files` **52 文件 / 539 passed**（19:30，`vitest-files-all-final3.log`）；
  本任务范围 `tsc -p tmp/tsconfig-trash.json` 最终 exit 0（`typecheck-trash-final3.log`）；全量 typecheck 被
  并行 inbox 文件 `CaptureAttachmentStrip.tsx` 的 2 条错误阻断，本任务文件无报错。
  原生 CDP 1200×760 / DPR 1.25：工具栏高 **48.8px**（原两行 84.8px，省 36px），动作组 **298.4px**，
  垃圾桶 30×30 位于 `x=814.4,y=65.8`、未溢出；拖动 `drag-me-2.txt` 时 class `is-armed is-over`，
  ghost「移入回收站 1 项」；松手后列表 2→1、Toast 成功。单行布局后再用 `drag-me-3.txt` 复测通过，
  文件夹只剩 `keep-me.txt`。三份 fixture 均出现在 Windows 回收站（`permanent=false`）。
- 结论：Dev 功能通过（垃圾桶拖放/回收站语义/工具栏单行压缩）；**不是 Release 验收**，
  `FW-DRAG-001` 的正式状态仍受 Release `buildId` 约束。证据见 `docs/testing/files-workspace.md §21.7`。

## 19. Phase 1A：12 个已实现 P0 的原生验收（Dev，2026-11-27）

### 19.1 范围与依据

- 范围：台账里 12 个 P0·`TESTING` 项——`FW-LAYOUT-001`、`FW-SELECT-001/002`、`FW-DRAG-001`、
  `FW-FILE-001/002/003/004`、`FW-NAV-002`、`FW-OPS-003`、`FW-SEARCH-002`、`FW-PREVIEW-002`。
- 方式：只做原生验收，**不改产品代码**；唯一代码改动是修正既有红测试
  `src/lib/filesWorkspace/columnWidths.test.ts`（方向写反，见 §19.3）。
- 脚本：`scripts/acceptance-files-phase1a.mjs`（新建，复用 R14.2.2 的 CDP/隔离/指纹基础设施，
  增加 1k/5k/25k 数据集夹具与 11 个原生用例）。证据目录
  `tmp/acceptance/files-workspace/phase1a/`，每轮 `run-<stamp>/` 含 `summary.md`、`provenance.json`、
  `screenshots/`、`git-status.txt`、`acceptance.log`。
- 结论口径：Dev 原生通过不等于 `PASS`——本轮无含当前代码的 Release `buildId`，矩阵状态不升 `PASS`。

### 19.2 命令与真实结果（退出码取自进程）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npx vitest run src/components/files src/lib/filesWorkspace src/store/useFilesWorkspaceStore*.ts --maxWorkers=2` | 0 | 73 文件 / 866 用例通过（首跑 865/1，修复方向写反的用例后转绿；日志 `phase1-baseline/vitest-files-baseline-2.log`） |
| `npx vitest run src/lib/filesWorkspace/columnWidths.test.ts` | 0 | 11/11 通过（`vitest-columnWidths-fixed.log`） |
| `$env:FW_ROUND="phase1a"; $env:FW_VITE_PORT="1420"; $env:FW_TYPECHECK="1"; node scripts/acceptance-files-phase1a.mjs` | 0（用例）/ typecheck 2 | **PASS 11 / FAIL 0**；原生 WebView2，视口 1200×760，DPR 1.25；证据 `phase1a/run-20261127-211803/` |
| 同脚本第 10 轮（未开 typecheck） | 0 | PASS 11 / FAIL 0（`run-20261127-211617/`，用于比对稳定性） |

来源指纹（`run-20261127-211803/provenance.json`）：

- Git HEAD `2f2c36a7af86a5aa4ff30edc86879dbdfa906820`，运行期间 HEAD 未变化；工作区 dirty 65 项。
- HEAD↔工作区差异 SHA256 `7DAEFD326D64D094C1EE426A61538E39373A6DC4A75A9324AB148ABFC062E2FC`，未跟踪 512。
- 二进制 `src-tauri/target/debug/task-dock.exe`，SHA256 `D6DC540436CA85674F3643B872409078E69E6830E5842A996B0A87C4AD11AA6C`，
  构建提交 `8ef9419`（应用页脚）；已用 `git diff 8ef9419 -- src-tauri/src/file_workspace commands/file_workspace.rs`
  核对为**无差异**，本项后端行为与工作区一致。

`typecheck` exit 2 的唯一报错来自并行任务的 `src/workbench/creative/game/GameContentDialog.test.tsx`
（`GameBuild.itemExists` 可选性），不在文件工作区范围；本轮未改他人代码，故不计入 Phase 1A 结论，但作为
仓库级红灯保留（`run-20261127-211803/typecheck.log`）。

### 19.3 用例与 Feature 映射

| 用例 | Feature | 关键断言（真实 DOM / 磁盘） |
|---|---|---|
| 20 两窗格布局 + 重启恢复 | `FW-LAYOUT-001` | 种子 2 窗格；reload 后两窗格仍在、活动窗格与 crumb 一致 |
| 21 导航：进入/后退/前进/上一级 | `FW-NAV-002` | 进入 many-1000、后退回 fixtures、前进回 many-1000、上一级回 fixtures |
| 22 选择：单选/Ctrl/Shift/全选 | `FW-SELECT-001` | 1 → 2 → 3 → 9，状态栏「已选 9 项」 |
| 23 框选 | `FW-SELECT-002` | 拖拽中 `.fw-marquee` 存在，松开选中 9 项 |
| 24 25k 目录首屏/虚拟化/分页提示 | 大数据基线（无 Feature ID） | 首屏 < 10s（实测 0.5s 级）、DOM 行 < 800（实测 24–27）、`.fw-status-loadMore` 存在、滚到底 `top>0` |
| 25 复制/剪切粘贴 | `FW-FILE-001/002/003` | 复制后目标真实存在；Ctrl+X 行 `is-cut`；剪切粘贴后源消失、目标存在 |
| 26 应用内拖拽跨窗格 | `FW-DRAG-001` | 拖拽中 `.fw-drop-center` 出现；松开后源消失、目标存在（同卷 move） |
| 27 搜索条件 | `FW-SEARCH-002` | 文本搜索 10 行；类型筛选空态「没有匹配的文件」；恢复「全部」并清空后 ≥20 行 |
| 28 内嵌检查器 | `FW-PREVIEW-002` | `#fw-preview-pane` 可见、正文含「第 1 行」、含「详细信息」；Alt+P 再按后不存在 |
| 29 操作预演 | `FW-OPS-003` | 批量复制弹出预演（1000 项），取消后弹窗关闭且目标目录未新增 |
| 30 剪贴板状态 | `FW-FILE-004` | `.fw-cut-banner` 文案含「已剪切」、行 `is-cut`；点「取消剪切」后横幅消失、剩余剪切行 0 |

### 19.4 运行中发现的现状（只记录，未改码）

1. **空目录左键不激活窗格**：空目录只渲染 `.fw-body-empty`（仅有 `onContextMenu`，`FilePane.tsx:2240`），
   空白左键不会 `setActivePane`；用户点空目录再 `Ctrl+V` 会粘贴到上一个活动窗格（脚本第 6–9 轮实测）。
   验收侧改用「空白右键 + Escape」激活，产品侧是否修需另立任务（P2 候选）。
2. **纯文本没有筛选入口**：后端 `category_of` 把 `txt/md/log/rst` 归为 `text`，但筛选 chip 列表无 `text`
   （`FilePane.tsx:2059`），选「文档」为 0 行；搜索条件无法只筛纯文本（P2 候选）。
3. **`Ctrl+A` 全选整个目录缓存**：many-1000 里状态栏与操作预演都按 1000 项计，而当前页只渲染 24 行；
   行为一致但与“全选可见项”的直觉不同，需产品确认口径（记录，不判缺陷）。
4. **脚本侧修正（非产品缺陷）**：`fs_stat` 入参是 `paths: string[]` 且返回数组；Vite 首启需预热否则
   reload 卡 30s；夹具会被拖拽/剪切真实搬走，条目数不足必须重建；空目录激活走右键。

### 19.5 结论与仍未验证

- 结论：**Phase 1A Dev 原生验收通过（11/11）**，12 个 P0·`TESTING` 均有可复核的原生证据；
  矩阵状态保持 `TESTING`，不产生 `PASS`、不推进 Release 状态机。
- 仍未验证：25k 未逐页点到 25000 项（手动「加载更多」，只验首屏/虚拟化/提示）；OLE 系统拖入与系统剪贴板
  互通；DPI 150%/200%、多显示器、真实滚动帧率；Release `buildId`、安装包、升级/卸载、签名。
- 未决：上述 §19.4 第 1/2/3 条是否立项；`workspace_folders` 与 `project_folders` 分表（Phase 1B 前置）。

## 20. Phase 1B：W1 先行片段原生验收（Dev，2026-11-28）

### 20.1 范围与命令

脚本 `scripts/acceptance-files-phase1b.mjs`，真实 WebView2 + CDP，隔离数据目录与 WebView2 缓存；
覆盖 W1 的 A（搜索输入即搜）、C（常驻摘要/属性）、D（目录注册表）以及项目目录最小 API 冒烟。

| 命令 | 退出码 | 真实输出摘要 | 证据 |
|---|---|---|---|
| `node scripts/acceptance-files-phase1b.mjs`（首次） | 2 | `ENVIRONMENT BLOCKED：已有 task-dock 实例`，未进入用例 | `phase1b/run-20261127-233755/` |
| 关闭实例后同命令 | 0 | **PASS 12 / FAIL 0**；HEAD `f2afe74`；二进制 SHA `D8404BD6…`；视口 1200×760，DPR 1.25；typecheck exit 0 | `phase1b/run-20261128-081907/` |

### 20.2 用例与 Feature 映射

| 用例 | Feature | 真实断言 |
|---|---|---|
| 1 工作区就绪 | 基础 | 等 `.fw-row` 渲染后目录行 9 条，含验收夹具 |
| 2-3 单选摘要 + 属性 | `FW-INFO-001` | `.fw-details-summary` 含名称/类型/大小；属性对话框含完整路径与 Windows 属性 |
| 4-5 多选摘要 | `FW-INFO-001` | Ctrl 点击两项后摘要「已选择 2 项 / 总计 25 B」；多选对话框 2 文件 / 0 文件夹 |
| 6-7 目录预填/登记/打开 | `FW-WORKSPACE-001` | 预填路径完全相等；登记后原生命令列表 1 条、徽标「可用」；打开后弹窗关闭 |
| 8 移除登记 | `FW-WORKSPACE-001` | 列表回到 0 条；夹具目录仍存在（不删磁盘） |
| 9 项目目录命令 | `FW-PROJECT-001` 最小切片 | `project_folders_list` 返回 `[]`，命令已注册 |
| 10 输入即搜 | `FW-SEARCH-003` | `alpha` → 80ms 后改 `gamma`，最终结果仅 `gamma-report.txt` |
| 11-12 运行期/typecheck | 全局 | pageerror/console.error 0；`npx tsc --noEmit` exit 0 |

### 20.3 脚本侧修正（非产品缺陷）

- 用例 1 首跑在列表异步渲染前取行数为 0；改为先等 `.fw-row` 出现。
- 用例 4 Shift+点击在真实 WebView2 未形成范围选择；改用 Ctrl+点击，成功得到 2 项。两者都是脚本交互方式问题，
  不改业务代码。

### 20.4 结论与仍未验证

- 结论：**Phase 1B W1 先行片段 Dev 原生验收通过（12/12）**。`FW-INFO-001` 的常驻摘要/属性入口、
  `FW-WORKSPACE-001` 的注册表首版、`FW-SEARCH-003` 的输入即搜已有原生证据。
- 矩阵状态仍保持 `PARTIAL` / `TESTING` 现状，不升 `PASS`：无含当前代码的 Release `buildId`；
  且 `FW-WORKSPACE-001` 的重命名/角色修改 UI、项目目录 UI，`FW-INFO-001` 的 Explorer 对照，
  `FW-OPS-002` 的字节进度 UI 仍未覆盖。
- 未覆盖：字节进度压力式复制、项目目录管理 UI、真实 Windows 属性页/系统打开弹窗、DPI 150%/200%、
  多显示器；Dev 结论不推进 Release 状态机。

### 20.5 W2 复跑（2026-11-28）

- `run-20261128-101031`：并行 Agent 的 `target-w5b-isolated` 实例占用前台，脚本报告
  `ENVIRONMENT BLOCKED：已有 task-dock 实例`，未进入用例。
- `run-20261128-103006`：实例退出后复跑，业务用例 1–11 全部通过；第 11 项滚动持久化在
  reload 前后均为 `scrollTop=420`、首行 `scroll-0003.txt`；运行期 `pageerror/console.error` 为 0。
  全量 `tsc` 因并行任务的 `development.test.tsx`、`GitRiskPanel.tsx`、`ProjectWorkspacePanel.tsx`
  报错，脚本整体 `PASS 12 / FAIL 1`。
- `run-20261128-105953`：最终复跑 **PASS 15 / FAIL 0**，typecheck exit 0；HEAD `e7e9001`，
  调试二进制 SHA256 `0735A0F972C49BC9AF5A105A2D81F34D893056165BE707420326D8C34F2CA631`，
  视口 1200×760 DPR 1.25。500 个 1 MiB 文件复制任务暂停在 `done=1`，700ms 后仍 `paused/1`，
  继续后 `completed`；含不存在路径的复制任务得到 `partial` 与失败项报告，重试生成新 `jobId`
  的新任务，旧任务保持终态；滚动 reload 前后 `scrollTop=420` 且首行一致。
- 此前 `run-20261128-104539` / `run-20261128-105053` 的业务 1–13 也全通过，但全量 `tsc` 在运行窗口
  命中并行任务 `BuildTracePanel.tsx` / `AgentsPanel.tsx` 未使用变量，曾出现 `FAIL 1`；并行编辑停止后
  单独 `npx tsc --noEmit` 与最终 105953 均 exit 0。
- 本批调试二进制包含 `fs_job_retry`，但无 Release `buildId`；105953 当时不覆盖字节速度/ETA
  视觉细节与 Windows 系统动作，系统动作由 120743 与 160742 单独取证。
- `run-20261128-120743` 是系统动作首次原生取证：用例 14 属性页 `invoke ok`、
  `hwnd=922542` 并完成截图/关闭；用例 16/17 资源管理器定位与 Windows Terminal
  通过；用例 15 打开方式未取得窗口，另有全量 `tsc` 失败，整体 `PASS 16 / FAIL 3`。
- `run-20261128-124259` 曾达到 **PASS 19 / FAIL 0**，但该结论早于打开方式最终改造；后续复跑出现
  属性页截图与打开方式窗口交替失败，不能作为最新代码的稳定结论。
- **证据更正（2026-11-28）**：`run-20261128-140252`、`run-20261128-140502` 的
  `PASS 19 / FAIL 0` 对「打开方式」无效。其 `15-open-with-native.png` 只有 1447 字节、
  159×27，是离屏 `Open With Dummy Window Class For Interim Dialog` 的「选取应用」标题条；
  真实选择器当时并未显示。`win32-window-probe.ps1 list` 只收录标题非空或 class 恰为
  `Open With` 的窗口，而真实对话框标题为空、且本机 `EnumWindows` 有时枚举不到它，导致
  验收把 dummy 当成了通过证据。这两次的属性页/资源管理器/终端结论仍有效，打开方式条目作废。
- 最终实现改为官方 `SHOpenWithDialog`：`OPENASINFO` 使用 UTF-16 路径，
  flags `OAIF_ALLOW_REGISTRATION | OAIF_EXEC`；命令先返回 IPC，约 800ms 后投递主线程，
  owner 优先取当前进程前台窗口，系统模态循环阻塞到对话框关闭。探针同步修正：显式补入
  前台 `class="Open With"` 窗口，验收按 class + 尺寸（≥300×300）+ 截图判定。
  在二进制 SHA256 `EA591D748116F8172894FCCDDC82A50EB9AB5ED7667F9439EC52EFFDED5ABC4E`
  （HEAD `7b81e9a`）上，`run-20261128-160742` **PASS 19 / FAIL 0**，typecheck exit 0：
  属性页 `#32770`、打开方式真实 `class="Open With"`、无标题、448×624（`hwnd=9111480`，
  截图 149212 字节，非 dummy）、资源管理器 `CabinetWClass` 且选中目标项、
  Windows Terminal `CASCADIA_HOSTING_WINDOW_CLASS`；四项均 `closeSent=true/gone=true`。
  这是当前代码唯一有效的打开方式原生证据；仍无 Release `buildId`，不推进 Release 状态机。

### 20.6 网格三档 / 视图下拉 / 表头排序 Dev 验收（2026-11-28）

- 结论：**Dev 功能验收部分通过**；无 Release `buildId`，不调用 snapshot/build/accept，不推进正式状态机。
- 范围：文件工作区列表/网格视图、视图模式下拉、列表表头点击排序；数据目录
  `tmp/debug/viewgrid2`，Vite 1421，CDP 9334，debug 二进制构建于 `6ddb57d`（工作区未提交）。
- 通过项：
  - 视图下拉四项可见且带说明；选「网格·小/中/大」后卡片实测 104×116 / 144×160 / 208×232，
    行槽同高；1200×760、DPR 1.25、检查器内联 280px 下，317px 网格列数为 2/2/1，无横向溢出。
  - 列表表头 4 个排序按钮；名称列默认 `aria-pressed=true` 且高亮；点「修改日期」首行为最新
    19:48 `viewgrid-list-default.png`，箭头向下；再点同列切升序，首行为 18:50 `trash-after-drop.png`。
  - 列表模式不再显示工具栏独立排序 chevron；网格模式保留。表头已移出 `role=listbox`。
  - 定向 6 文件 121 passed；文件工作区全集 81 文件 880 passed；`npx tsc --noEmit` exit 0。
- 未验证/风险：只测一个 1200×760 窗口；320/400px 未跑；跨 `gridSize` 重启滚动锚点未做像素级验证；
  三档缩略图内存峰值未测；无 Release 安装包/升级/签名验收。
- 证据：`final-1200-view-menu.png`、`final-1200-grid-small.png`、`final-1200-grid-medium.png`、
  `final-1200-grid-large.png`、`final-1200-sort-modified.png`、`final-1200-sort-modified-asc.png`、
  `viewgrid-final-metrics.txt`、`vitest-viewgrid-targeted-final.log`、`vitest-files-viewgrid-full-final2.log`、
  `typecheck-viewgrid-final2.log`，均在 `tmp/acceptance/files-workspace/inline-preview-20261128/`。

## 21. 文件工作区 P0 功能正确性整改验收（Dev，2026-11-28）

- 结论：**Dev 功能验收未执行，ENVIRONMENT BLOCKED**；无 Release `buildId`，未调用 snapshot/build/accept，
  不推进正式状态机，也不以 jsdom/浏览器结果冒充 Win32 原生证据。
- 阻塞事实：共享工作树已有一个其他 Agent 启动的 `task-dock.exe`（PID 101952，启动 20:28:33），
  数据目录 `tmp/debug/novel-delete-safety`，WebView2 CDP 9241，Vite 1421。该进程属于其他任务；
  `tauri-plugin-single-instance` 按应用 identifier 建立同名 mutex，本轮无法在不终止他人进程的前提下启动
  独立的 Dev 实例。按项目规则不终止、不复用、不操作他人数据目录，因此原生真实文件系统用例未执行。
- 已在组件/单元层取得证据（详见测试文档 §22）：
  - 文件工作区前端全集 **82 文件 / 890 passed**；
  - Panel 删除/Ctrl+A/预演门禁 **33 passed**；FilePane 删除 **3 passed**；
  - Rust `fsops` **67 passed**、`file_workspace` **115 passed / 1 ignored**。
- 未验证/不得宣称通过：
  - Windows 原生真实文件系统的回收站删除、永久删除、拖入垃圾桶取消与部分完成；
  - `C:\`、UNC 与大目录多页 Ctrl+A 的真实 IPC 路径；
  - 320/400/527/620/900/1200 及左右双窗格的原生窗口布局、检查器底部高度与 DPI/多显示器；
  - 原生任务暂停/继续/取消的真实后端竞争与 IPC 异常展示。
- 解除阻塞条件：其他 Agent 的 Dev 实例退出后，使用独立数据目录
  `tmp/debug/files-p0/` 与独立 CDP 端口启动本轮 debug 二进制，再按测试文档 §22.2 逐项补原生截图与日志。
- 本轮证据目录：`tmp/acceptance/files-workspace/p0-fix-20261128/`；现场进程信息与工作树状态只记录元数据，
  不复制他人数据或日志。

## 22. 文件工作区 UI 精修原生验收（Dev，2026-11-29）

### 22.1 结论与边界

- 已覆盖范围：**Dev 功能验收通过**。P0 操作条/排序箭头/网格分型/直接切换，P1 检查器头部/空态/
  响应式/搜索框，P2 状态栏/状态视觉/明暗主题均取得真实 Windows 截图与几何证据。
- 任务总体建议：**CONDITIONAL PASS**。没有发现阻塞文件工作区的布局或功能回归；条件项是本轮未做
  React Profiler 基线、未执行真实落盘拖放、320/400/527/620 的窗口低于 960 最小宽度（只作 CDP 边界探针）。
  并发任务曾在 11:53 使全量 typecheck 非 0，收尾 12:13 复跑已 exit 0；最终测试与证据见 22.8。
- 无 Release `buildId` 验收，未调用 snapshot/build/accept，不推进 Release 状态机。

### 22.2 环境、版本与 Git

- Dev：`src-tauri/target-files-ui/debug/task-dock.exe`（88,450,560 B），前台进程 PID 96304（11:58:59 启动），
  CDP `127.0.0.1:9335`；数据目录 `tmp/debug/files-ui-refine`，WebView2 缓存 `webview2-footer`；
  buildId **`4b07bc5`**（构建时未提交，debug，11-29 11:50）。
- `FilePane` 的视口/焦点改动与最终 `<=380px` footer CSS 由 Vite HMR 送达；`4b07bc5` 只标识启动二进制，
  截图 UI 可能包含比二进制构建时间更新的 HMR 模块。
- 基准 viewport 1500×966，DPR 1.25；夹具 17 项 = 14 文件 + 3 文件夹；`manual.pdf` 为 677B 有效单页。
- 构建前/收尾预检：D 盘剩余 **9.63 GB**，仍低于 12 GB 硬阈值，只运行 Dev/HMR，未执行 Release/打包构建。
- 共享工作树 HEAD 在验收期间由其他任务从 `743fde6` 连续推进到 `4b07bc5`（期间经历 `ba80f1f` 等提交）；
  本任务早前改动已由外部集成提交 `2bce687` 纳入，非本 Agent 提交。本任务没有 add/commit/push，
  最新 **6 个代码/测试/文案文件和 4 个文档共 10 项**保持未提交：
  `FilePane.tsx`、`FilePane.selection.test.tsx`、`FileList.layout.test.tsx`、`files.css`、
  `locales/en-US/index.ts`、`locales/zh-CN/index.ts`，以及四份 files-workspace 文档。

### 22.3 场景矩阵

| 场景 | 实测/结论 | 证据（`tmp/acceptance/files-workspace/ui-refine-20261128/`） |
|---|---|---|
| 列表 + 检查器关 | 17 项、只有名称升序箭头；无残留焦点/选中框 | `final-list-off.png` |
| 列表 + 检查器空态 | 目录概览：fixture、17 项、14 文件/3 文件夹、列表视图 | `final-list-inspector-empty.png` |
| 列表单选 + 检查器开 | README Markdown 预览；操作条只留数量/更多/取消 | `final-list-inspector-selected.png` |
| 列表单选 + 检查器关 | 操作条打开/预览/定位/复制路径/加入暂存架/更多 | `final-list-selected-actions.png`、`final-grid-drag-target.png` |
| 列表多选 | 3 项；操作条复制/剪切/删除/批量重命名/暂存架；footer 不重复“已选 3 项” | `final-list-multi.png` |
| 网格 medium 关 | 1500 视口、pane 1274 时 8 列；普通文档小图标；图片/视频真实缩略图；视频播放标识 | `final-grid-off-medium.png` |
| 网格 Markdown | small 密度下 17 项全部可见；选中 README + 真实 Markdown 预览 | `final-grid-markdown-small.png`、`final-grid-markdown.png` |
| 网格图片 | `photo-grid.png` 真实缩略图 + 图片预览 | `final-grid-image.png` |
| 网格 PDF | `manual.pdf` 真实单页渲染，文本可见 | `final-grid-pdf.png` |
| 网格多选 | 3 项；操作条与检查器多选摘要同时可用 | `final-grid-multi.png` |
| 网格三档 | 1500 视口、检查器开且内容宽 905 时：small 8 列、large 4 列；检查器关、内容宽 1273 时 medium 8 列 | `final-grid-small.png`、`final-grid-off-medium.png`、`final-grid-large.png` |
| 网格框选 | 从空白拖过三行，17 项全部选中；操作条不遮挡内容 | `final-grid-marquee-after.png` |
| 网格拖拽目标 | README 拖到“项目资料”显示虚线目标与“移动 1 项 → 项目资料”；移出后取消，夹具未变 | `final-grid-drag-target.png` |
| 双窗格 1500 | 两 pane 各 633（右侧上下文面板隐藏时的实测）；两窗格均打开夹具/可用 | `final-dual-1500-list.png` |
| 双窗格多选 | 左 pane 选中 2 项；操作条 `复制/剪切/移动到/删除/批量重命名/加入暂存架/更多`，移动仅在双窗格目标存在时出现 | `final-dual-multi-actions.png` |
| 双窗格 880 | 两 pane 各 323；搜索整行、路径/footer 不溢出；右侧检查器底部内嵌 322×248 | `final-dual-880-narrow-list.png`、`final-dual-880-narrow-inspector.png` |
| 明暗主题 | 亮色列表、暗色列表 + Markdown 检查器；无独立紫色/灰色状态板 | `final-light-1500-list.png`、`final-dark-1500-list-selected.png`、`theme-menu-02.png` |

### 22.4 响应式与几何

| 目标档位 | 窗口宽 | pane 宽 | 检查器 | 结果 |
|---|---:|---:|---|---|
| 320 | 418 | 321 | 底部内嵌 226px（选中态 214px） | 列表两列、搜索整行、工具栏不横向溢出；选中最后一项时操作条可见 |
| 400 | 498 | 401 | 底部内嵌 239px | 列表/路径/概览/footer 可用；`overflowX=false` |
| 527 | 754 | 528 | 底部内嵌 250px | 列表与网格 3 列均可用；`overflowX=false` |
| 620 | 846 | 621 | 底部内嵌 259px | 列表全列可见；网格 3 列（内边距后 4 张 144px 卡片放不下） |
| 900 | 1126 | 900 | 并排 360px | 列表内容约 540，类型列按容器查询隐藏；网格 3 列 |
| 1200 | 1426 | 1200 | 并排 360px | 列表全列；网格 5 列 |
| 1440 | 1666 | 1440 | 并排 360px | 列表全列；网格 6 列（7 张 144px 卡片加间距后超出 1080px 检查器外内容宽） |

- 900/1200/1440 本轮特意把窗口补偿到 pane **900/1200/1440**（右侧上下文面板隐藏时窗口比 pane 多约 226px）；
  早期 1434/1734/1974 窗口记录对应 pane 901/1201/1441，保留为历史数据。
- 全部档位 `body.scrollWidth == clientWidth`、`document.documentElement` 无横向溢出；检查器开关都不与
  footer/操作条重叠。320 选中最后一项的几何：body 底 866.8、操作条 866.8–896.8、footer 896.8–922.8，
  三段连续且无覆盖。
- 900 检查器开启时隐藏类型列是有意的空间取舍；检查器关闭时网格五列齐全。320/400/527/620 的窗口分别
  418/498/754/846，均低于 Task Dock 960 最小宽度，只能作为 CDP CSS 边界探针；900/1200/1440 才是正常窗口。
- 证据：`final-resp-320-list-off.png`、`final-resp-320-list-inspector.png`、`final-resp-320-grid-inspector.png`、
  `final-resp-320-selected-off.png`、`final-resp-320-selected-inspector.png`、
  `final-resp-400-list-inspector.png`、`final-resp-527-list-inspector.png`、`final-resp-527-grid-inspector.png`、
  `final-resp-620-list-inspector.png`、`final-resp-620-grid-inspector.png`、
  `final-resp-900-list-inspector.png`、`final-resp-900-grid-inspector.png`、
  `final-resp-1200-list-inspector.png`、`final-resp-1200-grid-inspector.png`、
  `final-resp-1440-list-inspector.png`、`final-resp-1440-grid-inspector.png`。

### 22.5 交互探针

- 排序：名称升序时只有名称列有 `aria-pressed=true` 与 `data-direction=asc`；修改日期/大小/类型只有 hint。
  hover 修改日期 hint `opacity=0.4`，其余非当前列 `0`；点击修改日期/大小可切换 desc/asc，名称可恢复升序，
  行序方向与箭头一致。证据 `final-list-sort-hover.png`、`verify-sort-resize.log`、`verify-size-sort-restore.log`。
- 列宽：1500 视口、pane 1274 时拖动修改日期左边界后名称 939→903、时间 118→154，排序仍为名称升序且首行不变；
  已拖回 939/118。900 级窄窗的早期 631/118 → 595/154 记录保留为历史会话数据。
  证据 `final-list-column-resize.png`、`verify-sort-resize-02.log`。
- 操作条：单选 + 检查器开/关、多选、0 选择、320 选中最后一项、双窗格均按状态分层；操作条是 flex 布局行，
  不是覆盖层；320 下图标化并可横向收纳。
- 空态：无选择仅做 `visibleEntries`/`dirState.loadedCount` 统计，不递归扫描、不新增 IPC。
- 网格几何：三档卡片、行高、列数、滚动总高、框选和拖拽命中都读 `GRID_METRICS`；框选 17 项与拖拽目标
  截图证明视觉尺寸和命中几何一致。

### 22.6 本轮原生发现并修复

- `FilePane` 新 hook 曾写在 `selectedPaths` 声明之前，触发运行时 `ReferenceError` 和错误边界；移到声明后，
  并修正为只对单选/框选外条件滚动。
- 选中行曾被新操作条挤出视口；改为单选 `scrollIntoView({block:"nearest"})`，框选跳过、网格列跨档/内嵌
  检查器开合下一帧再滚动。
- 选择清空后残留焦点轮廓；选择数 1→0、Escape、取消选择按钮同步清 roving focus。
- `manual.pdf` 夹具缺 `/Length` 导致检查器空白；重写为 677B 有效单页 PDF，预览恢复。
- 主题菜单项实际 role 为 `menuitemradio`，修正验收脚本后暗色截图成功。

### 22.7 改造前后视觉对照

- 基线（`tmp/acceptance/files-workspace/inline-preview-20261128/`）：`final-1200-list.png` 显示检查器空态
  占据大量宽度、列表被压窄，非当前列永久向上箭头；`final-1200-grid-medium.png` 显示普通 Markdown 使用
  大缩略图容器、图标很小、约两列且下方大量空白。
- 改造后：`final-list-inspector-empty.png` 的检查器空态改为紧凑目录概览；`final-grid-markdown-small.png`
  的普通文档图标容器明显缩小、同屏可见全部 17 项；列表非当前列只在 hover 出现淡提示；操作条成为真实布局行。
- 结论：文件内容区占比提高，普通文档密度提高，图片/视频仍保留真实缩略图面积；工具栏从“视图模式”下拉收为
  列表/网格分段按钮 + 网格密度独立菜单。

### 22.8 未验证与风险

- 未运行 React Profiler，无改造前后 commit 级渲染耗时对比；现有 25k 列表/6000 行文本回归通过，
  不能替代 profiler 结论。
- 收尾复跑（12:13）`npm run typecheck` **exit 0**；11:53 曾出现的外部 `src/store/useCaptureStore.ts` 5 个
  类型错误已被其所属任务修正。文件工作区定向 112 例、全集 952 例均全部通过（12:13–12:15）。
- 未执行真实落盘拖放（会改变夹具）；只验证了拖拽源、目标提示、取消路径和组件层拖拽生命周期测试。
- 未在 400/527 逐一跑网格+检查器关闭/打开全组合；未做 Release 安装包、升级/卸载、签名验收。
- 上述均为非阻塞验证缺口；若要求 Release 验收，需另起正式 `buildId` 流程，不在本轮结论内。

---

## 23. §15 阶段 A：文件域 UI/交互专项（Dev，2026-11-29）

- 范围：features §15.2–15.6（工具栏去重/滚动连续性/网格卡片/底部留白/垃圾桶/空态）+ 验收补充
  （网格左右对称内边距）；不含 FW-FILE-005 双剪贴板（阶段 B，另行登记）。
- 通道：A 通道（定向单元/组件）+ 静态门禁；**原生（C 通道）ENVIRONMENT BLOCKED，见下**。

### 23.1 已执行（A 通道，全部通过）

| 检查 | 命令 | 工作目录 | 退出码 | 结果 |
|---|---|---|---|---|
| 定向单测/组件 | `npx vitest run src/components/files src/lib/filesWorkspace src/store/useFilesWorkspaceStore.test.ts --maxWorkers=2` | `D:\Develop\task_dock` | 0 | 84 文件 / 969 用例全通过（2026-11-29 14:26） |
| 类型检查 | `npm run typecheck` | 同上 | 0 | 通过 |
| 样式棘轮 | `npm run styles:guard -- --files src/components/files/files.css`（文件级）+ 全量（暂存区 vs HEAD，提交前执行） | 同上 | 0 | 无新增字面量 |
| 文档链接 | `npm run docs:check` | 同上 | 0 | OK（仅历史归档 warn，不阻断） |

用例明细与变更说明见 [testing §24.4](../testing/files-workspace.md)。

### 23.2 ENVIRONMENT BLOCKED（§24.3 原生项，全部未执行）

- 现象约束：开工时本机已有其他任务的 `task-dock.exe` 实例（PID 94004，tasklist 2026-11-29 记录）。
  按规范只避让不终止；共享工作树内启动第二 dev 实例需独立 worktree/端口/数据目录
  （§5.4.3），当前不满足；CF_HDROP 互通、真实拖放到垃圾桶与暗色主题截图需操作资源管理器等
  第三方程序。
- 受阻项：①CF_HDROP 互通粘贴；②粘贴到指定文件夹；③工具栏层叠 `getComputedStyle`
  宽/窄两档；④滚动连续性截图；⑤网格三档亮暗截图与真实拖放删除；⑥取消拖拽不删除。
- 处置：全部标注未执行；jsdom 侧只完成了渲染分支/类名/几何换算验证，不冒充原生结论。
  待共享实例释放后可在隔离数据目录（`tmp/debug/fw-clipboard-20261129/`）补跑。

### 23.3 风险与遗留

- 层叠修复的最终显示结果（宽窗格 `display:none` / 窄窗格 `inline-flex`）只有源码契约级验证，
  需原生 `getComputedStyle` 复核（§24.3-3）。
- 网格对称内边距的 ±1px 断言基于内联样式与算术换算（jsdom 无排版）；真实渲染像素以原生复核为准。
- 持久化锚点偏移口径改为「不含表头」：旧版本 1 持久化数据的列表锚点首次恢复存在至多一个表头
  高度（26px）的口径差，字段与版本号未变（viewMode 只写不比对），属可接受的一次性偏移。

### 23.4 验收补充批次（2026-11-29 fix：顶部留白 / 队列配色与展开位置 / 悬停删除）

- 范围：①列表/网格顶部 12px 起始留白（与 BOTTOM_PAD 成对计入虚拟化）；②任务队列条按结果
  语义配色（--color-success/--color-error/--color-warning，移除整行染红）；③队列「另有 N 个
  任务」切换按钮移到顶部第一真实布局行；④列表行（28px 右预留带）与网格卡片悬停删除按钮，
  走既有删除确认链路（fsDeleteJobStart(paths,false)）。
- 已执行（A 通道）：`npx vitest run src/components/files src/lib/filesWorkspace
  src/store/useFilesWorkspaceStore.test.ts --maxWorkers=2` → 84 文件 / 979 用例全通过（exit 0，
  2026-11-29 14:56）；`npm run typecheck` exit 0；`npm run styles:guard` exit 0（新增间距全部
  落 Token：--space-7/--space-2）；`npm run docs:check` exit 0。
- 原生项 ENVIRONMENT BLOCKED（同 §23.2 原因）：hover 真实显示层叠、顶部留白真实像素、
  暗色主题配色可读性、悬停删除到回收站的真实删除未执行；jsdom 已覆盖类名/结构/CSS 源码契约
  与删除链路（确认框 → fsDeleteJobStart(false)）断言，不冒充原生结论。

### 23.5 批次 3：行尾空白带 / 面包屑自适应 / FW-FILE-005 双剪贴板（Dev，2026-11-29）

- 范围：①列表行尾空白带（28px 右预留带）pointer 语义等同目录空白（右键=目录空白菜单、
  按下不选行、点击清空、按钮独立分区、框选命中右缘收缩）；②面包屑按容器实测宽度自适应
  （宽窗格完整路径、窄窗格折叠中段不变、data-tip/路径输入不变）；③FW-FILE-005 双剪贴板
  互通（两只读薄壳命令 + resolvePasteSource 最近写入决策 + Ctrl+V 目标解析 + 文件夹右键
  粘贴到此文件夹），FW-FILE-005 PLANNED→TESTING。
- 已执行（A 通道）：定向 vitest 84 文件 / **1007 用例全通过**（exit 0，2026-11-29 15:38）；
  `npm run cargo -- test --lib clipboard::platform` **44/44**（exit 0）；styles:guard exit 0；
  docs:check exit 0；typecheck 唯一残留错误来自并行任务已暂存的 diagnostics 文件（非本批，
  本批文件 0 类型错误）。
- 原生项 ENVIRONMENT BLOCKED（同 §23.2）：CF_HDROP 真实互通与粘贴落点、真实右键空白带落点、
  面包屑真实测量宽度、暗色主题可读性未执行；已知竞态（复制瞬间序列号）与全部 jsdom 覆盖
  边界如实登记于 testing §24.4。

## 24. 文件工作区整改第二轮验收记录（2026-11-30，Dev）

- 范围：工作篮/剪贴板页签边界；工作台上下文栏真实状态；常用目录浏览/编辑/统一确认；
  检查器搜索框优先级；快速预览面板作用域；新建文件夹证据补强。
  （缺陷根因与规范见 `docs/files-workspace/experience-remediation/01`、`02`）
- Git 现场：`main` / HEAD `29d2433` / ahead 26 / 36 项未提交修改 + 31 项未跟踪；0 冲突。
  本轮只写本任务文件，未触碰其他 Agent 的小说工作区、导航、响应式布局改动。

### 24.1 自动化（A 通道）

| 项 | 结果 |
|---|---|
| 目标 Vitest（6 文件） | **83/83 通过**（逐文件单跑） |
| `npm run typecheck` | exit 0 |
| `npm run styles:guard` | exit 0 |
| `npm run arch:guard` | exit 0（报告模式） |
| `npm run docs:check` | exit 0（report 模式；1 个既存错误） |
| 全量 `npm test` | 18 文件失败 / 522 通过（540）；失败均在其他任务在途文件或并发超时，详见 testing §25.3 |

### 24.2 Feature 口径

- 台账实际 **52 项 / 23 P0 / 19 P1 / 10 P2 / 24 TESTING / 17 PARTIAL / 11 PLANNED**；
- 本矩阵补齐 `FW-FILE-005` 行后为 **52 行**，统计 **12 PARTIAL / 29 NOT EXECUTED / 11 NOT IMPLEMENTED**；
- 本轮不新增 Feature ID，不把自动化通过升级为 `PASS`。

### 24.3 原生（B 通道）

- 状态：**已执行；PASS 12 项、PARTIAL 3 项、未验证 6 项**（明细见 `experience-remediation/04 §3`）。
- 环境：Windows 本机会话锁屏，隔离 Dev 实例（`tmp/debug/files-remediation-2`），2400×1020、
  125% 缩放；UIAutomation + `PrintWindow`，截图 29 张归档
  `docs/screenshots/files-workspace-remediation-20261130/`。
- PASS：A1、A3、C1、C2（含重启持久化）、C3、D1–D4、E2、F1、F2。
- PARTIAL：N-E1（图片/PDF/音频/视频均渲染且 Escape 关闭，但焦点归还在锁屏下未验证，
  由单测覆盖）；G1 明暗主题未逐页复查全部子态；G2 窄窗未覆盖工作篮/目录对话框。
- 未验证（`ENVIRONMENT BLOCKED`）：A2/A4（锁屏会话剪贴板监听无条目）；B1 加载态、B2 feed 失败、
  B3 任务失效、B4 snapshot=null（未做故障注入，不能伪造）。
- 残留风险（第二轮记录，已在第三轮 §25 修复）：D1/D2 搜索输入实测约 21/28 CSS px，当时可用性差；
  **不得**用 jsdom 结果替代原生，也不得把 PARTIAL/未验证计入 PASS。

## 25. 第三轮验收后定向整改记录（2026-11-30 起）

- 复验结论：**CONDITIONAL PASS**；不重复开发已修复内容。审计基线 `main @ da6d98e`，
  原生取证时工作树 `58dd49b`、重连后他人推进到 `e114ad1`（未触碰本任务文件）；
  代码提交 `a456948`；原生隔离实例 buildId `676fec`（Vite HMR 当时工作树）。
- 范围：上下文实时性、检查器搜索框真实可用宽度、快速预览尺寸策略、上下文交互、
  工作篮空间、常用目录收尾。
- 原验收调整：N-D1 / N-D2 由 PASS 改为 **FAIL**（搜索输入实测约 21/28 CSS px）；
  修复后重新原生取证，现经真实拖动复测为 PASS。
- 自动化：目标 7 文件 **157/157**，exit 0；历史两文件联合 **43/43**；文件域 651/652，
  唯一失败属其他 Agent 在途 `Popover.tsx` 改动与旧源码断言失配（未改、未代交）。
- 全量 546 文件运行超过 30 分钟未收敛，已主动停止；`WorkbenchShell` 部分 5s 契约用例受
  并发负载超时。未改超时/断言，该次全量不用于本轮 PASS。

### 25.1 检查器原生复测（窗口 1639×922 CSS，dpr1.25，上下文关闭 body1412）

| 编号 | 真实宽度 | 搜索输入 | 工具栏 | 正文高度 | 实际搜索/跳转 | 判定 |
|---|---|---|---|---|---|---|
| N-D1 | 280×643.6（真实拖动） | **198** CSS px | 2 flex 行（搜索内部输入行+控制行） | 474.5 | `NEEDLE` 3 处，第1/3 → 下一个第2/3 | **PASS**（原 FAIL） |
| N-D2 | 360×643.6（真实拖动） | **196** CSS px | 2 flex 行 | 502.5 | 同组件 fixture；输入/跳转由 D1 实机验证 | **PASS**（原 FAIL） |
| N-D3 | 520×643.6（真实拖动） | **160.8** CSS px | **1 行** | 524.55 | 合排无第三行 | **PASS** |
| N-D4 | 720×643.6（DOM 强制） | **360.8** CSS px | **1 行** | 524.55 | 列表余宽 684 | **PASS（布局）**；原生拖动 `BLOCKED`（45% 上限） |

截图：`N-R3-D1-280.png`、`N-R3-D2-360.png`、`N-R3-D3-520.png`、`N-R3-D4-720.png`、
`N-R3-D1-280-search-next.png`。

### 25.2 其余原生场景

| 场景 | 实测 | 判定 |
|---|---|---|
| 快速预览阅读型 Markdown | 980×651.4；article 484.4；`N-R3-E1-reading.png` | PASS |
| 同面板切源码 | 980×636.5，y 135.5→142.95，不跳宽；内容 928.8；`N-R3-E1-source.png` | PASS |
| 工作型 JSON | 1360×424.7，内容 1332.8；`N-R3-E2-work-json.png` | PASS |
| 媒体型图片 | 1240×890.4，图片 1011.9×674.6；`N-R3-E3-media-image.png` | PASS |
| 紧凑不支持格式 | 560×414.2；`N-R3-E4-compact.png` | PASS |
| 上下文首页 | 四作用域、未设置任务入口、Agent 空快照、查看更多；`N-R3-B-context-home.png` | PASS（静态/入口） |
| 上下文实时/加载/失效/错误/旧快照 | 隔离实例无事件、无故障注入，不能伪造 | `BLOCKED`（组件测试覆盖） |
| 工作篮固定列 320 | footer 一行收敛、主发送保留；`N-R3-A-workbasket-tray.png` | PASS |
| 工作篮窄窗抽屉 608×720 | 修复后 y56/h652/bottom708，footer 完整；`N-R3-A-workbasket-drawer-narrow.png` | PASS（修复前 bottom776 被裁 56px） |
| 剪贴板文案/入口 | “仅显示最近 120 条…完整历史请打开完整剪贴板”；`N-R3-A-clipboard-tab.png` | PASS |
| 剪贴板真实选择加入工作篮 | 锁屏会话无剪贴板条目 | `BLOCKED` |
| 常用目录常规 1200 | 720×224；“目录路径/登记目录”；`N-R3-C-folders.png` | PASS |
| 常用目录窄窗 608 | 568×281；`scrollWidth=clientWidth=566`；`N-R3-C-folders-narrow.png` | PASS |
| 明暗主题 | 深色 `N-R3-B-context-home.png`；浅色真实切换 `N-R3-G-light-theme.png` | PASS（上下文/首页） |
| 焦点归还 | 锁屏 + CDP 键盘焦点被窗口按钮抢占，未完成真实 Tab/Escape 闭环 | `BLOCKED`（不沿用旧 PARTIAL） |

环境不支持项均写 `BLOCKED`；所有原生截图来自 Windows WebView2 隔离 debug 实例
（buildId `676fec` + Vite HMR 当前工作树），不是静态 HTML 预览。

## 26. 第四轮：跨窗口一致性最终验收（2026-11-30 起）

> 审计起点 `main @ b9c878d`；开工时他人推进到 `8a725dd`。第三轮已通过项不重做。
> 状态需在真实执行后回填，未执行不预填 PASS。

### 26.1 前置结论

- 根因：工作台独立 WebView 的 Zustand Store 与主窗口不共享；仅靠
  `lastLoadedAt` 无法跨窗口；ack/unack 无跨窗口失效广播。
- 修复目标：窗口级订阅 Agent/Reminder/Notification/行动失效事件；工作台本地刷新；
  ack/unack 成功且实际变更后广播 `actions-data-invalidated`。
- P1 实时刷新真正通过前，文件工作区整体结论不得为 PASS。

### 26.2 原生验收矩阵（Windows 会话）

| 编号 | 场景 | 实际状态 | 证据 |
|---|---|---|---|
| N-R4-01 | 主窗口 Agent 事件 → 工作台 Agent 快照更新 | **PASS** | `N-R4-B0-initial.png`、`N-R4-B1-ack.png`：Agent 等待 1，上下文显示“等待授权（推断）· 第四轮跨窗口验收” |
| N-R4-02 | 主窗口新增行动事项 → 工作台上下文自动更新 | **PASS** | `N-R4-B0-initial.png`：上下文待处理条目出现，Agent 导航徽标 1 |
| N-R4-03 | 主窗口 ack → 工作台条目消失 | **PASS** | `N-R4-B1-ack.png`：主窗口 raw IPC ack 返回 1，工作台变“暂无待处理事件” |
| N-R4-04 | 主窗口 unack → 工作台条目恢复 | **PASS** | `N-R4-B2-unack.png`、`N-R4-C3-unack.png` |
| N-R4-05 | Reminder/Notification → 工作台刷新 | **PASS** | `N-R4-B3-reminder-notification.png`：行动徽标 1→2→3，intervention 未混入通知 |
| N-R4-06 | 工作台隐藏→重新显示补刷 | **PASS** | `N-R4-C2-hide-show.png/json`：隐藏 `snapshotRequests 5` 不变、`skippedHidden 0→5`、徽标 4 不变；恢复请求 5→6、徽标 4→5 |
| N-R4-07 | 连续事件下无重复请求风暴 | **PASS** | `N-R4-C1-burst.png/json`：30 个 agent-changed，`coalesced 49→78`（+29），请求 4→5，不线性增长 |
| N-R4-08 | 剪贴板真实选择并加入工作篮 | **PASS（解锁后补测）** | `N-R4-H2-clipboard-added.png`、`N-R4-H2-clipboard-pass.json`：真实系统剪贴板写入后 `observed_events=1`、`captured=1`、`recorded=1`；剪贴板页勾选 1 条并点击“加入工作篮”，toast 显示“已加入工作篮 1 项”，工作篮“待处理 2”且出现该文本条目 |
| N-R4-09 | 快速预览 Escape / Tab / 焦点归还 | **PASS** | `N-R4-E1-quick-preview.png`、`N-R4-E1-tab-escape.json`：Escape 关闭；18 Tab 在 12 个可聚焦元素内循环不逃逸；关闭后 activeElement=BODY（打开前入口亦为 BODY，文件行 `tabIndex=-1`） |
| N-R4-10 | 明暗主题下检查器/预览/工作篮/常用目录 | **PASS** | `N-R4-F1..F8`：浅色检查器 394px、预览、工作篮、常用目录；深色对应场景 |
| N-R4-11 | 720px 真实拖动边界与 DOM 强制布局分开判定 | **PASS（口径）** | `N-R4-D-max.json`：body 1412、窗格 876.8、真实拖动 394px、aria max 394；`N-R4-D2-dom-720.png` 仅 DOM 强制布局契约，未合并 PASS |

> N-R4-08 的 `N-R4-H1-clipboard-blocked.json` 保留为锁屏期间的原始 BLOCKED 现场，不删除也不篡改；解锁后以 `N-R4-H2` 补测结果覆盖当前状态，两者时间与结论分开记录。

### 26.3 自动化与回归

| 项 | 状态 |
|---|---|
| 第四轮新增事件/跨窗口/初始次数测试 | **PASS**：`actionDataEvents 2`、`workbenchLiveSync 7`、`WorkbenchContextPane.events 4`、`crossWindowActions 2` 等 |
| 目标 Vitest | **PASS**：核心 9 文件 123/123，组件/第三轮 6 文件 138/138，dragSort 47/47；exit 0 |
| `typecheck / styles:guard / arch:guard / docs:check` | `typecheck` exit 0（首跑 155.1s、最终复跑 40s）；`styles:guard` exit 0（1.1s，3 文件无新增字面值）；`arch:guard` exit 0（4.8s，仅既存 warning）；`docs:check` exit 0（2s，report 模式；2 个其他目录既存 evidence 断链） |
| 文件域 Vitest | **1 failed / 84 passed 文件；1049/1050 tests**（298.1s）；唯一失败为 `FilePane.visual.test.tsx` 对他人未提交 `Popover.tsx` 源码契约，归 Owner |
| 全量 Vitest | **未通过**：553 文件 / 7658 用例，537 通过、16 失败，41 failed / 7617 passed；1876s 收敛但非 PASS。失败文件隔离复跑 3 文件转绿、12 文件仍失败；均属其他模块/共享样式/脚本/动态加载问题，非本轮 P1 代码。详见 `docs/testing/files-workspace.md §27.5` |

**纪律**：组件测试不能替代原生证据；每项原生只能 `PASS / FAIL / BLOCKED`；
失败保留日志与现场，不改超时、不删断言、不伪造完整通过。

### 26.4 最终结论

- **P1 跨窗口实时刷新：PASS**。主窗口与工作台双 WebView、双 Store 的 Agent / 行动 /
  Reminder / Notification / ack / unack / 隐藏恢复均已原生验证，事件只作失效信号，
  各窗口本地查询。
- **文件工作区整体：仍不标完整 PASS**。P1 与剪贴板真实加入已 PASS；文件域回归仍存在
  1 个他人 `Popover.tsx` 契约失败；全量 Vitest 已收敛但 41 例失败，失败归因于其他模块/
  共享样式/脚本与 selectGuard 动态加载，非本轮 P1 代码。
- 720px：绝对上限 720；本机 1412 body / 876.8 窗格真实上限 **394px**，DOM 强制 720
  仅布局契约，二者分开记录。

### 26.5 锁屏解除后的剪贴板补测（2026-12-01 08:26）

- 前置：Windows 会话已解锁，`LogonUI` 不存在；重新启动隔离 debug 实例，仍使用
  `TASK_DOCK_DATA_DIR=C:\Users\ASUS\AppData\Local\Temp\r4\native-data`、
  `WEBVIEW2_USER_DATA_FOLDER=C:\Users\ASUS\AppData\Local\Temp\r4\webview2`、CDP `19332`。
- 真实写入：PowerShell `Set-Clipboard` 写入唯一文本 `TaskDock R4 clipboard probe 20261201-082649`；
  剪贴板状态 `monitoring=true`、`paused=false`、`consent=granted`，`observed_events=1`、
  `captured=1`、`recorded=1`、`max_capture_latency_ms=10`，页面出现真实条目。
- 真实选择：工作台剪贴板页 `.clip-check` 指针点击选中该条；真实点击“加入工作篮”后
  toast 显示“已加入工作篮 1 项”，工作篮页签从“待处理 1”变为“待处理 2”，并出现该文本条目。
- 证据：`N-R4-H2-clipboard-added.png`、`N-R4-H2-clipboard-pass.json`；该结果将 N-R4-08
  从锁屏时 `BLOCKED` 更新为当前 `PASS`，不改变其他 P1 结论。

## 27. 面板 → 独立预览窗口入口（Dev 自动化，2026-12-01）

- 通道：Dev 功能验收（jsdom 组件测试）；**未执行** Windows 原生窗口走查与正式构建。
- 契约：见 [architecture/files-workspace §14.14](../architecture/files-workspace.md)。
- 实现：`FilePreviewPane` 头部新增「在独立窗口中打开」；`FilesWorkspacePanel` 复用
  `PreviewRequest` / `QuickPreviewDialog`；弹窗 footer 提供「返回面板预览」。

| # | 场景 | 结论 | 证据 |
|---|---|---|---|
| 1 | 面板有目标时显示放大入口 | Dev 通过 | `FilesWorkspacePanel.previewPane.test.tsx` |
| 2 | 点击后弹窗打开、面板挂起（内容卸载） | Dev 通过 | 同上：`fw.inspector.suspended` + 仅一份 `.fw-preview-text` |
| 3 | 「返回面板预览」关闭弹窗并恢复同一文件 | Dev 通过 | 同上：再次出现 `.fw-preview-code`，`previewPaneOpen=true` |
| 4 | 多选/无目标不渲染入口 | Dev 通过 | 同上 |
| 5 | 面板打开期间关闭弹窗（非返回）保持面板状态 | 未验证 | 与场景 3 同一状态路径，未单独断言 |
| 6 | 原生窗口、窄面板与 Tooltip 视觉 | 未执行 | 需 Windows 桌面运行态证据 |
| 7 | 文件被删除/不可读时从面板打开 | 未验证 | 复用既有弹窗错误态；本轮未新增原生用例 |

- 自动化命令：`npx vitest run src/components/files/FilesWorkspacePanel.previewPane.test.tsx`
- 结论：**Dev 自动化通过；原生部分未执行**，不标记整体 `PASS`。

## 27. 文件工作区专项修复验收（2026-12-01）

> 修复记录：[`docs/files-workspace/remediation-2026-12-01/README.md`](../files-workspace/remediation-2026-12-01/README.md)。
> 本节只登记本次专项的验收状态；不继承历史结论，不把自动化结果当作原生验证。

### 27.1 验收项与状态

| # | 场景 | 通道 | 状态 | 证据 |
|---|---|---|---|---|
| 1 | 目录缓存并发竞态（请求期间状态） | Vitest | 已测试（通过） | `dirCache.test.ts` 新增 7 例 |
| 2 | 空态分页与搜索完整性 | Vitest | 已测试（通过） | `FilePane.pagingEmpty.test.tsx` 6 例 + `paneSearch.test.ts` 7 例 |
| 3 | 缩略图版本更新与队列满 | Vitest | 已测试（通过） | `thumbnails.test.ts` 7 例 |
| 4 | 任务去重与单一报告 | Vitest | 已测试（通过） | `OperationQueueBar.test.tsx` 新增 2 例 |
| 5 | 40,000 条目目录浏览 | 原生 Windows | 未执行 | — |
| 6 | 100,000 条目安全上限提示 | 原生 Windows | 未执行 | — |
| 7 | 搜索后续分页中的目标文件 | 原生 Windows | 未执行 | — |
| 8 | 外部程序覆盖图片后缩略图更新 | 原生 Windows | 未执行 | — |
| 9 | 多标签目录缓存复用 | 原生 Windows | 未执行 | — |
| 10 | 连续刷新竞态 | 原生 Windows | 未执行 | — |
| 11 | 同时执行两个文件任务 | 原生 Windows | 未执行 | — |
| 12 | 批量复制/移动/删除 | 原生 Windows | 未执行 | — |
| 13 | 列表/网格切换、360/440/560/720px | 原生 Windows | 未执行 | — |
| 14 | 明暗主题、预览检查器与工作篮 | 原生 Windows | 未执行 | — |

### 27.2 结论

- 自动化：4 项已测试通过（用例与命令见
  [`docs/testing/files-workspace.md §28`](../testing/files-workspace.md#28-文件工作区专项修复测试2026-12-01)）。
- Rust：`file_workspace` 115 passed / 0 failed；`fsops` 67 passed / 0 failed；
  100k 分页基线 `pages=13 total=1760ms slowest_page=231ms`。
- 原生：10 项未执行，不标记整体 `PASS`。
- 已知非本专项失败：`FilePane.visual.test.tsx` 的 Popover 源码正则断言（基线失败）。

---

## 28. Windows 系统能力并入验收登记（2026-12-03，未执行）

> 本节只登记新增 10 项能力的验收状态，不继承历史结论，不把文档并入当成实现或通过。
> 下表为当前状态；2026-12-03 Phase 1 的实现变化与未验收结论见 §28.3。
> 设计依据：[`docs/files-workspace/windows-integration/`](../files-workspace/windows-integration/README.md)；
> 测试计划：[`docs/testing/files-workspace.md §29`](../testing/files-workspace.md)。

### 28.1 验收项与状态

| # | Feature | 通道 | 状态 | 证据 |
|---|---|---|---|---|
| 1 | FW-WIN-001 Known Folders | 自动化 + 原生 | 已实现；不可用禁用态与原因通过 Dev 原生验证；Rust 单测待执行；Release 未执行 | `tmp/acceptance/files-workspace/20261203-phase1/phase1-fix-unavailable-known-folder.png` |
| 2 | FW-WIN-002 Volume Catalog | Rust 单测 + 原生 | 已实现；`fs_places` 卷字段 Dev IPC 验证；Rust 单测待执行；Release 未执行 | `tmp/acceptance/files-workspace/20261203-phase1/ipc-fix.log` |
| 3 | FW-WIN-003 卷详情 UI | 组件 + 原生 | 卷标/文件系统/类型/状态/缓存态/容量通过组件与 Dev 原生验证；Release 未执行 | `tmp/acceptance/files-workspace/20261203-phase1/phase1-fix-open-folder-dialog.png` |
| 4 | FW-WIN-004 属性修改 | Rust 单测 + 原生 | 未实现/未执行 | — |
| 5 | FW-WIN-005 文件夹大小 | Rust 单测 + 原生 | 未实现/未执行 | — |
| 6 | FW-VIEW-001 分组与列 | 组件 + 25k 原生 | 未实现/未执行 | — |
| 7 | FW-CLIP-002 系统剪贴板导出 | Rust 单测 + Explorer 互通 | 未实现/未执行 | — |
| 8 | FW-NET-001 网络驱动器 | Rust 单测 + 原生 | 未实现/未执行 | — |
| 9 | FW-DEV-001 安全弹出 | Rust 单测 + 原生 | 未实现/未执行 | — |
| 10 | FW-SHELL-001 可选 Shell 菜单 | Spike | 未立项/未执行 | — |

### 28.2 结论

- 并入时（2026-12-03）只做文档并入与台账校准，**未执行任何测试、原生验收或 Release 构建**。
- 并入时 10 项全部 `NOT IMPLEMENTED`，没有 `test_executed`、`runtime_verified` 或 `buildId` 证据；Phase 1 更新见 §28.3。
- 既有 `FW-SYS-001` 保持 `PARTIAL`，不因历史 Dev `run-20261128-160742` 升级；
  `FW-SYS-002` 的过时缺口描述已校准，但状态不变。
- 后续任何状态变化必须先更新唯一台账，再在本矩阵追加带日期的证据记录，不覆盖本节。

### 28.3 Phase 1 实现更新（2026-12-03）

- `FW-WIN-001`：已实现 `SHGetKnownFolderPath` 解析与 `fs_known_folders_list`；Rust 定向单测已编写并覆盖目录、普通文件、缺失路径，但最终 `cargo test --lib` 被并行任务的 3 个编译错误阻断，未进入测试执行；重定向/OneDrive/中文路径原生场景未执行。
- `FW-WIN-002`：已实现 `VolumeCatalog`、`fs_volume_catalog_get/refresh`，`resource_cleanup` 通过适配器复用同一卷事实源；Rust 定向单测已编写并覆盖盘符/挂载点、状态映射、排序、路径归属、无假 0，但最终 `cargo test --lib` 被同一组编译错误阻断，未进入测试执行；网络卷/无盘符卷/光驱无介质原生场景未执行。
- `FW-WIN-003`：打开文件夹对话框已展示系统目录与卷容量/在线状态；前端 `placeDetail` 5 用例与主面板 8 个测试文件 98 用例通过；卷标/文件系统/类型/独立详情未实现。
- 三项均未执行正式构建、Windows 原生验收或 Release `buildId` 验证，因此矩阵保持 `NOT EXECUTED`，不产生 `PASS`。

### 28.4 Phase 1 修复复核（2026-12-04）

- `FW-WIN-001`：打开文件夹对话框消费 `fs_known_folders_list`；不可用目录以禁用行显示「不可用 · 原因」。隔离 Dev 实例临时重命名 `Saved Games`（已恢复），原始 IPC 返回 `available=false` + `FS_KNOWN_FOLDER_API_FAILED`，对话框按钮 `disabled=true`。证据：`phase1-fix-unavailable-known-folder.png`、`ipc-unavailable-fix.log`。
- `FW-WIN-003`：`Place`/`FsPlace` 增加 `volumeLabel`/`volumeFileSystem`/`volumeStale`；卷行显示卷标、文件系统、类型、状态、缓存态与容量，窄宽度换行。真实对话框显示 `OS · NTFS · 固定盘 · 正常 · 6.9 GB 可用 / 共 476 GB`。证据：`phase1-fix-open-folder-dialog.png`、`ipc-fix.log`。
- P3 占位符：运行时 `placeholder` 为 `例如 D:\Projects\MyGame`，组件测试直接断言 zh-CN/en-US locale 值。
- 回归：真实桌面 Known Folder 打开 91 项（`phase1-fix-open-desktop.png`）。
- 构建：隔离 debug 实例 SHA256 `E28BEA129387C972FB131678E64C99D3923E739B61D5436FFBEE2D7E9741BCF3`；主工作树未生成 Release，Rust 定向单测仍未执行，故矩阵不转 `PASS`。
- 详细报告：`tmp/acceptance/files-workspace/20261203-phase1/fix-report.md`。

### 28.5 Phase 1 第二轮验收（2026-12-04）

- **实现**与 **Feature 台账状态**是不同维度。当前台账、统计以[唯一功能台账](../features/files-workspace.md)为准；本轮不因增补自动化或 Dev 证据而将三项改为 Release `PASS`。
- **Windows Dev 原生**：当前隔离 Debug + 实际 WebView2/Vite，复跑退出 0、24 条通过；覆盖系统目录缓存与 OneDrive、中文路径、两个卷 IPC 与旧入口、所属卷、未挂载卷、刷新、收藏/取消和导航、760 px 布局。真实网络/设备失败本机没有触发，不用自动化故障注入替代实测。
- **本轮自动化**、原生构建来源、命令与退出码见[第二轮专项报告](../files-workspace/windows-integration/03-Phase1第二轮收口与验收报告-20261204.md)；§28.3、§28.4 的历史结果不作为本轮证据。
- **Release**：未执行。在线/离线映射网络盘、USB、空光驱与目录挂载卷须按实际环境逐项记录，不能用模拟故障或“没有盘符”替代相应设备实测。

## 29. Phase 1 最终收口验收（2026-12-05，Dev，HEAD b74d908）

本轮是**当前 HEAD 的独立复验**，不继承 2026-12-04 的 24 条断言（那份证据绑定 `76a432c`）。
证据目录：[`evidence/final-20261205/`](../files-workspace/windows-integration/evidence/final-20261205/)；
完整叙述见 [04 最终收口报告](../files-workspace/windows-integration/05-Phase1最终独立验收-20261205.md)。

### 29.1 结论

**CONDITIONAL PASS（Dev）**。Dev 通道全部执行项通过；不予 `PASS` 的三项边界：
`docs:check:strict` 真实 FAIL（历史 18 条，基线同集合）、Release 未运行、文件页原生走查（含窄窗口）
因 `workbenchOnly` 宿主不在本通道覆盖范围，记 `NOT_RUN`。

### 29.2 来源指纹

| 项 | 值 |
| --- | --- |
| 分支 / HEAD | `main` / `b74d908701821bbe6ffc23c6c23f6192e5d711a7`（ahead 14） |
| 源码范围指纹 | `DC42091A6149D30615A19BAFF4A6AF2BBA45E7B56003C96CE2F421147E1CE0D4`（140 文件） |
| 构建命令 | `cd src-tauri && cargo build --bin task-dock`（debug / `cfg(dev)` → 加载 Vite 1420） |
| 实际启动 EXE | `src-tauri/target/debug/task-dock.exe` |
| EXE SHA-256 | `34A79CC3793A6F070DDCA6A4FB7924A02B70060DC51929BCF3AE9CB8A789FF91` |
| WebView2 | 隔离 `WEBVIEW2_USER_DATA_FOLDER`；页面 URL `http://localhost:1420/`；IPC 注入 `invoke` + `metadata` 均为真 |
| 数据目录 | `TASK_DOCK_DATA_DIR=…/final-20261205/run-*/data`（不接触用户真实数据） |

### 29.3 原生断言（真实 WebView2 + CDP，脚本 `scripts/acceptance-files-phase1-final.mjs`）

`PASS 12 / FAIL 0 / NOT_RUN 2`（运行 `run-20261205-104235`）。

| # | 断言 | 结果 | 观测 |
| --- | --- | --- | --- |
| 01 | IPC 真实注入 | PASS | `invoke=true`、`metadata=true`、`http://localhost:1420/` |
| 02 | 加载当前 Vite 1420 | PASS | 复用已在监听的 1420（本脚本未自启、未关闭他人进程） |
| 03 | Known Folders | PASS | 8 项、`windows_known_folder`、8 项可用，首项 OneDrive 桌面 |
| 04 | `fs_places` 统一卷目录 | PASS | 10 条位置（2 个卷），无 `catalogPartial` |
| 05 | `fs_volume_catalog_get` 契约 | PASS | 5 卷全 ready、`canEject=null`、容量 >0、`capturedAt` 有效 |
| 06 | TTL 命中 | PASS | 二次 `get(false)` 的 `capturedAt` 与首次一致 |
| 07 | `fs_volume_catalog_refresh` | PASS | `capturedAt` 前进、5 卷有效 |
| 08 | 同批并发 12 路 | PASS | 12/12 成功，8 ms，收敛为 3 个采样代（无逐调用枚举、无失败） |
| 09 | `resource_snapshot` 统一卷目录 | PASS | disks=`D:,C:`、`diskCatalogStatus=ready`、盘符集合 ⊆ 卷目录、16 ms |
| 10 | 打开系统目录 | PASS | 对可用 Known Folder 真实列目录 93 项 |
| 11 | 收藏 / 取消收藏 | PASS | add → list 命中 → remove → 消失 |
| 12 | 文件工作区可打开 | **NOT_RUN** | `files` 入口 `workbenchOnly`：主窗口 `FullView` 不渲染，需统一工作台宿主 |
| 13 | 窄窗口布局 | **NOT_RUN** | 依赖 12；由 vitest 布局用例（`FileList.layout` / `FilePane.visual`）覆盖，非原生 |
| 14 | 控制台 | PASS | `pageerror=0`、`console.error=0` |

### 29.4 自动化（当前 HEAD）

详见 [`docs/testing/files-workspace.md` §30](../testing/files-workspace.md#30-phase-1-最终收口测试记录2026-12-05head-b74d908)：
前端定向 17 + 48 用例、`src/components/files` 59 文件 / 697 用例、Rust `file_workspace::` 73 passed、
`resource_cleanup::volumes` 5 passed、`typecheck` 0、`cargo check --lib` 0。
`docs:check` 报告 18 条历史错误、`docs:check:strict` 退出 1（基线同集合）、`arch:guard` 报告模式 161 条有效诊断、
`styles:guard` 通过。

### 29.5 设备矩阵（保留，未因本轮变化）

| 设备/形态 | 状态 |
| --- | --- |
| 固定盘（内置 NVMe/SSD） | 通过（本轮实测 5 卷，含 2 个可见盘符） |
| 无盘符目录挂载卷 | NOT_RUN |
| USB 可移动盘 | NOT_RUN |
| 网络映射盘（在线/离线） | NOT_RUN |
| 光驱（有/无媒体） | NOT_RUN |
| 内存盘（RAM disk） | NOT_RUN |
| 多显示器 / 非 100% DPI | NOT_RUN |
| Release / 安装包 | NOT_RUN |

## 30. Windows 原生操作 A1/A2 验收（Dev，2026-12-05）

- **范围**：地址栏命令入口（`cmd` / `powershell` / `pwsh` / `wt`、Ctrl+L 全选、建议层、非法输入拒绝）、
  目录空白处「在此文件夹中打开终端」。**不含** F5/F6 迁移、复制动作扩展、系统剪贴板导出、分组。
- **来源**：HEAD `61c5aa1` + 本轮未提交改动；Dev EXE `B99AA78F7EB058110184136EE659938D5C5C3B2EFE155F01DB26924FE79E15BC`
  （`cargo build --bin task-dock`，隔离数据目录 + 隔离 WebView2，Vite 1420 实际加载）。
- **结果**：`PASS 12 / FAIL 0 / NOT_RUN 2`（[native-ops-summary.md](../files-workspace/windows-native-operations/evidence/native-ops-20261205/native-ops-summary.md)）。

| 断言 | 结果 | 观测 |
| --- | --- | --- |
| 未知终端类型 | PASS | IPC 拒绝：`expected one of cmd/powershell/pwsh/wt`，无子进程 |
| CMD / WT / 默认入口 | PASS | IPC 成功；默认终端宿主承接，未观测到独立进程 |
| PowerShell / pwsh | PASS | 真实子进程已观测（`powershell.exe#76788`、`pwsh.exe#157304`） |
| 受保护目录 / 不存在路径 | PASS | 拒绝且无进程 |
| 文件目标 | PASS | 启动成功（父目录映射由单测覆盖） |
| 工作台文件页 | PASS | `workspace.html` 可打开 |
| 控制台 | PASS | `pageerror=0`、`console.error=0` |
| 终端窗口与 cwd 原生证据 | **NOT_RUN** | 默认终端交接给既有宿主，无独立窗口标题；cwd 由 Rust 单测覆盖 |
| 地址栏 UI-01..05 | **NOT_RUN** | 工作台文件页无已打开目录（需系统文件夹对话框）；由 13 条组件用例覆盖 |

- **自动化**：纯函数 18、组件 13、文件域 1096、Rust 终端 5，全部本轮执行通过（见
  [测试 §31](../testing/files-workspace.md#31-windows-原生操作-a1a2-测试记录2026-12-05)）。
- **不升级 Feature 状态**：`FW-NAV-001` / `FW-SYS-001` / `FW-SYS-002` 仍为 `PARTIAL`——A1/A2 只是其中的
  入口与命令分流部分，F5/F6、复制动作与菜单分组尚未实施。
- **R2 校正（2026-12-05）**：本节 `PASS 12` 不是完整 `DEV VERIFIED`。表内两条 `NOT_RUN`
  （终端窗口与 cwd、地址栏 UI-01..05）恰好是 A1/A2 的核心用户可见行为，历史记录未覆盖；
  在 R2 原生证据补齐前，A1/A2 只能记「IPC 契约通过、核心原生行为未验证」。R2 复验见 §32。
- **Release**：未执行。

## 32. Windows 原生操作 R2 验收（Dev，2026-12-05）

- **范围**：地址栏导航事务（P0）、分类器边界（P1）、终端启动可靠性（P1）、B1 菜单收口、
  B2 系统剪贴板独立验收。不新增 Feature ID，不改功能台账状态枚举。
- **来源与构建**：隔离 Dev 实例，Vite 1420 + 当前源码构建的 `task-dock.exe`；构建与二进制的
  SHA256、启动时间、隔离数据目录、源码范围指纹记录在
  [`evidence/native-ops-r2-20261205/README.md`](../files-workspace/windows-native-operations/evidence/native-ops-r2-20261205/README.md)。
- **判定原则**：终端工作目录必须由真实终端窗口内的 CWD 读数证明；地址栏必须由真实输入框
  交互证明；IPC 成功、进程名存在、组件模拟与 Rust 参数单测均不能替代。未取得证据的项目
  记 `NOT_RUN` / `BLOCKED`，不继承历史 `PASS`。
- **结果**：见证据目录的 `summary.md`（本轮执行后回填 PASS / FAIL / NOT_RUN 明细与截图索引）。
- **状态口径**：`FW-NAV-001` / `FW-SYS-001` / `FW-SYS-002` 保持 `PARTIAL`，`FW-CLIP-002` 保持
  `TESTING`；本轮不因 Dev 证据升级到 `PASS`，Release 仍未执行。

### 32.1 B2 系统剪贴板导出收口（Dev，2026-12-05）

- **范围**：单任务执行槽、调用方截止 `6s`、`busy` / `timeout` / `unsupported` / `writeFailed`
  分档、非 Windows 隐藏入口、地址栏盘符边界（`C:\`、`C:/` 允许；`C:`、`C:item` 拒绝）。
- **来源**：HEAD `7aac124`（工作树含他人未提交改动），Dev 构建 SHA-256
  `36225838289641C21F2107229851FD97D150B4A8DC3CE3CDDF0935D69F82D022`；运行前把 exe 复制到
  本轮目录，避免共享 `target` 被其他构建替换。
- **结果**：`scripts/acceptance-files-b2-final.mjs` → `PASS 10 / FAIL 0 / NOT_RUN 3`。
  - 通过：单文件 / 多文件（顺序+去重）/ 文件夹的真实 IPC + CF_HDROP；Explorer 真实 Ctrl+V
    落盘 2 个文件且名称/大小一致；失效路径与受保护目录拒绝且序列号不变；序列号变化 →
    `changed`；调用方 6015ms 超时 → `timeout`，紧接着再请求 → `busy`；UNC 探测返回后
    执行槽释放（轮询得到 `empty`）；控制台 0 错误。
  - `NOT_RUN`：并发占用 → `writeFailed`（Win11 剪贴板服务允许并发 `OpenClipboard`，外部
    “占用”不可作为确定性开关；前一轮并发改写曾实际返回 `writeFailed`，不重复即不记 PASS）；
    部分成功 `copied < requested`（校验与写入同任务，外部删除无法稳定落窗）；非 Windows
    隐藏入口（Windows 宿主无法原样重放）。
- **剪贴板影响**：首轮快照存在 PowerShell 输出编码缺陷，用户原有剪贴板文本被覆盖且无法完整
  恢复；脚本已改为 UTF-8 落盘/恢复，最终一轮 `restore code=0`。详见证据 README §5。
- **证据**：[`evidence/b2-r2-20261205/README.md`](../files-workspace/windows-native-operations/evidence/b2-r2-20261205/README.md)。
- **状态**：`FW-CLIP-002` 保持 `TESTING`；Release 未执行。


### 32.2 A1/A2 地址栏与终端（R2 原生，2026-12-05）

- **范围**：P0 地址栏提交事务、P1 分类器边界、P1 终端受信启动与控制台。
- **来源与构建**：HEAD `155ea46e370998c0451773aa6d13b1f8d00e0c52`；共享工作树存在他人在途的
  `favicon.rs` 未闭合与未跟踪 `novel_sources/`，直接编译失败，故在隔离源码副本中恢复这两处到
  HEAD，叠加本轮 Rust 改动后编译。运行二进制 `task-dock-r2b.exe`，SHA-256
  `A7B019A867DCBF53DC9AAF31FF8CFCB26C7BD08C5548B19AF8F4AFD8538C4273`；页面来自 Vite 1420
  当前源码。正式 `task-dock.exe` 未被替换。
- **结果**：`scripts/acceptance-files-native-ops-r2.mjs` →
  `PASS 17 / FAIL 2 / NOT_RUN 1`（run `run-20261205-190055`）。
  - 通过：真实输入路径打开目录；Ctrl+L 全选；不存在路径不污染目录/历史且保留输入；合法特殊字符
    路径导航；非法命令参数拒绝；cmd、powershell、pwsh 真实 PEB CWD；第二标签、返回第一标签、
    向右分割、第二窗格、第一窗格各自 CWD；亮/暗主题截图；运行期 0 错误。
  - `BLOCKED`：`wt` 显式启动在本机无新 shell 进程（`wt.exe` 返回 0、无窗口）；空白处默认入口
    因默认 WT 优先同样无 CWD。宿主 Windows Terminal 运行环境异常，不以 IPC/进程存在记通过。
  - `NOT_RUN`：窄窗格/高 DPI 原生截图，未改系统缩放与原生窗口尺寸。
- **B1/B2 原生**：B2 采用既有独立证据 [`b2-r2-20261205`](../files-workspace/windows-native-operations/evidence/b2-r2-20261205/README.md)
  的 `PASS 10 / FAIL 0 / NOT_RUN 3`；B1 本轮未覆盖真实系统剪贴板文本复制（当前系统剪贴板被
  非文本内容占用，未获准覆盖），记 `BLOCKED`，不以组件测试替代。
- **状态**：`FW-NAV-001` / `FW-SYS-001` / `FW-SYS-002` 保持 `PARTIAL`；`FW-CLIP-002` 保持
  `TESTING`。A1/A2 不因 WT 环境阻塞升级为完整 `DEV VERIFIED`。

## 31. Windows 原生操作 B1 验收记录（2026-12-05）

[本轮 B1 证据](../files-workspace/windows-native-operations/evidence/b1-20261205/README.md) 与上节 A1/A2 历史证据分开。仅新增路径文本动作与菜单分组，Dev 原生和 Release 未执行。功能状态以 [唯一台账](../features/files-workspace.md) 为准，本轮不升级 `FW-NAV-001`、`FW-SYS-001`、`FW-SYS-002` 或 Windows Phase 1 Feature。

## 快速预览双层导航收尾（2026-12-05）

- 结论：**CONDITIONAL PASS**；A 通道定向自动化 + B 通道真实组件/模拟 IPC 运行态，不能外推为 Dev 原生或 Release 通过。
- 审计未发现 P0。已补齐 P1：PDF 页内滚动边界与 IME；面板返回丢完整快照；定位失败诊断与绝对路径；来源/目标有效性与旧异步交接；交接等待期间锁定当前目标；箭头目标名 aria、固定序号与局部响应式布局。
- 自动化 **16 文件 / 275 用例通过**；明确文件范围的 styles guard 通过。最终全局 typecheck 被无关 `GitRiskPanel.tsx` 两处、`threadIpc.test.ts` 一处在途错误阻断；arch guard 为报告模式，已有违规未清零。
- 所需 14 类截图及 15 组宽度/缩放仿真已执行。PDF 缩放/翻页和混合连续切换的外壳/导航几何稳定；媒体并存数不超过 1。截图为 B 通道，缩放为 CSS 视口/DPR 仿真；**无真实 WebView2、原生窗口或系统 DPI 证据**。
- 完整缺口、文件/方法、五条调用链、精确命令和截图索引：`tmp/acceptance/quick-preview-finish-20261205/report.md`；测试范围见[测试记录 §36](../testing/files-workspace.md#36-快速预览双层导航与交接收尾2026-12-05)。不变更 FW-PREVIEW 整体原生/Release 状态。

## 本地文件菜单第一批（2026-12-05）

本轮在 `main@439f941` 的共享工作树实施公共级联菜单与本地文件动作。按[第一批清单](../files-workspace/windows-native-operations/07-本地文件菜单测试与验收清单.md)判定为 **CONDITIONAL PASS**。唯一台账的 `FW-SYS-002` 继续保留部分完成状态。

- 文件域与公共 UI 回归通过 114 个测试文件、1434 项用例。浏览器验证四角定位、慢速斜向移动、极窄返回，以及深浅主题配合 125%、150%、200% 模拟 DPR。
- Windows Dev WebView2 在系统 125% 缩放的隔离目录验证三种新建、取消、冲突重试、单项及批量重命名。双窗格复制、移动、目标导航失效、单窗格选择器取消与选定，均核对任务数或实际文件。普通删除后从回收站恢复原路径及内容。
- 完整路径实际粘贴至编辑框。系统导出的文件对象由测试 Explorer 窗口执行粘贴，并比对源与目标 SHA256。第二次测试后还原剪贴板报错，后续只读复查已无测试数据，未能核实用户原内容恢复。
- 12 月 6 日，独立桌面使用修复路径转义后的 Debug 构建（SHA256 前缀 `3595F887750B`），再次验证三种创建、跨窗格传输及内部剪切粘贴。CMD、Windows PowerShell 与 PowerShell 7 的实际进程工作目录均符合所选来源，覆盖含空格的中文文件夹。默认终端和显式 Windows Terminal 的工作目录仍未证实。Rust 文件域 95/95 项、Cargo 命名集成 2/2 项通过。
- 内部详情与 Windows 原生属性分别核对了同一夹具的位置，真实 WebView2 文件列表四角的根菜单和子菜单均在视口内。原生多显示器、系统 150%/200%、中文输入法候选窗和 Release 未验。
- 通过 Windows 独占文件锁验证了部分失败。两项复制和两项永久删除均为一项成功、一项失败；菜单提示、队列、逐项报告、磁盘内容与失败项保留选中相符。普通删除确认取消后新增任务数为零。另一次按夹具原路径筛选后从回收站恢复了 23 字节，SHA256 与原文件一致。交付轮全仓 TypeScript 检查退出 2，8 处诊断均在本轮改动之外。

12 月 6 日在 `main@174a737` 继续验收。使用上述同一 Debug 二进制及当前前端，验收实例的 PID 和调试端口已核对。

- 新建文本文件时，`NUL.txt` 和 Windows 目录写入权限不足均在原对话框显示错误，保留输入，磁盘零写入。恢复测试目录的原始权限后，再次确认只生成一个零字节文件。
- 仅对测试进程隐藏 Windows Terminal 别名，显式入口提示缺失并取消。默认入口启动系统 CMD，实际进程工作目录与所选中文含空格目录完全一致。已安装 Windows Terminal 时的显式启动和默认启动仍缺工作目录证据。
- 原生窗口读数为 120 DPI（125%）。文件列表四角均能展开子菜单；将同一窗口缩至 400 × 520 CSS 像素后，菜单在视口内退为单层子页。实际中文输入法候选、系统 150%/200%、跨显示器及 Explorer 物理 Ctrl+V 仍受环境限制。前次 Explorer 文件夹粘贴操作和哈希证据保留。此次未访问剪贴板。
- 本次定向 Vitest 7 个文件、78 项通过，全仓 TypeScript 检查通过。现有 Release 快照缺少第一批新增菜单源码，正式包验收未执行。

以 `051943e` 为基准重建独立前端候选时，文件窗格沿用 HEAD 的内联 `FreeMenu` 传递返回焦点。提取的 `FilePaneMenu` 和系统文件导出服务属于并行工作。Explorer 粘贴证据对应含 B2 的共享 Dev 实例，系统文件导出入口随 B2 集成。内部文件剪切、复制和路径文本复制均可独立运行。

12 月 6 日下午复用现有开发端口 1420 和上述 Debug 后端。在独立测试桌面用微软签名的便携版 Windows Terminal 1.25.3131.0 验证显式文件夹、默认文件夹、选中文件和目录空白处四种入口。各自新建 shell 的实际工作目录均符合目标。主机商店版别名的激活仍未验证。查看菜单的三档网格宽度实测为 104、144、208 CSS 像素。真实隐藏文件、四种排序字段、大小升降序均核对了列表，重载后视图、网格大小、隐藏开关、排序字段与方向五项与隔离 SQLite 记录一致。本次使用已编译的后端，正式包验收留待发布。

Rust 防覆盖和终端转义已独立提交至 `578bd04`。候选前端有 23 个定向测试文件、264 项用例通过。生产构建在类型检查阶段遇到基准工作台已有的 `registerDetailSuppressed` 属性声明缺失，未执行 Vite 打包。完整提交归属、本轮命令和补验记录在 `tmp/acceptance/local-menu-batch1-20261205/submit-recheck/`。

逐方法范围、分项日志、截图、构建哈希、门禁结果及可逆补丁在 `tmp/acceptance/local-menu-batch1-20261205/report.md`。后续批次登记在[专项索引](../files-workspace/windows-native-operations/README.md)。
