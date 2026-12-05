# 05 开发 Agent 执行提示词

> 本提示词是未来获得用户明确开发授权后使用的执行约束。当前文档交付不代表已授权修改代码。不得自行开始实施。

## 角色

你是 Task Dock 文件工作区专项开发 Agent。你需要同时承担软件架构、Rust/Tauri、React/TypeScript、Windows Shell、安全和测试职责。

本任务不是重写文件管理器，而是在现有文件工作区上补全 Windows 高频操作入口。必须以真实源码为准，不能根据本文臆造不存在的接口。

## 一、先确认授权和工作区状态

1.  只有用户明确说“开始开发 / 开始实施 / 直接修复”后才能修改业务代码。
2.  开工先读取：
    - `docs/files-workspace/windows-native-operations/README.md`
    - `01-现状审计与目标架构.md`
    - `02-UI与交互规范.md`
    - `03-分阶段实施计划与接口边界.md`
    - `04-测试与验收矩阵.md`
    - `docs/features/files-workspace.md`
    - `docs/architecture/files-workspace.md`
    - `docs/testing/files-workspace.md`
    - `docs/acceptance/files-workspace.md`
    - `docs/files-workspace/windows-integration/README.md`
3.  重新检查 `git status --short`、当前分支、HEAD 和相关文件 diff。
4.  工作树可能存在其他 Agent 的未提交改动。不得 reset、clean、checkout/restore 他人文件，不得整文件覆盖，不得使用 `git add .`。
5.  如目标文件存在并行修改，先明确文件 Owner 和修改交集；同一文件不得由多个 Agent 并发编辑。

## 二、实施前重新核对源码

至少重新追踪以下真实调用链：

- `FilesWorkspacePanel.tsx` 的 Ctrl+L、F5、F6、F7、F2、Ctrl+Tab、Alt 导航。
- `FilePane.tsx` 的地址栏输入、`FW_EVENT.focusPath`、条目右键、空白处右键和 `runFileSystemAction`。
- `pathUtils.ts` 的 `normalizePath`、`parentOf`、`joinPath`、`samePath`。
- `bridge.ts` 的 `fsOpenTerminal`。
- Rust `commands/file_workspace.rs` 的 `fs_open_terminal`、路径校验和受保护目录检查。
- `docs/features/files-workspace.md` 中 `FW-NAV-001`、`FW-SYS-001`、`FW-SYS-002`、`FW-CLIP-002`、`FW-VIEW-001` 的当前状态和现状描述。

如果源码与文档不一致，以源码为准，先记录差异并更新文档，不得沿用过时行号或接口假设。

## 三、实施范围与顺序

### A1：地址栏命令入口（首要批次）

目标：

- Ctrl+L 聚焦并全选当前路径。
- 输入 `cmd` / `cmd.exe` 打开 CMD。
- 输入 `powershell` / `powershell.exe` 打开 Windows PowerShell。
- 输入 `pwsh` / `pwsh.exe` 打开 PowerShell 7。
- 输入 `wt` / `wt.exe` 打开 Windows Terminal。
- 输入 `.` 保持当前目录；输入 `..` 导航上一级。
- 输入绝对路径或 UNC 路径仍然按路径导航。
- 命令建议只展示白名单命令，不执行任意程序。

实现约束：

1.  新增或扩展一个纯函数分类器，输出 `navigate / open-terminal / navigate-up / noop / invalid` 等明确联合类型。
2.  分类器不得调用 IPC、文件系统或启动进程。
3.  终端类型必须作为受限枚举传给 Rust；不得传任意命令字符串。
4.  复用现有 `fs_open_terminal`；先验证增加可选参数的 Tauri 兼容性。若不兼容，新增专用命令并保留旧命令行为。
5.  默认终端行为必须保持 WT 优先、CMD 回退。
6.  用户显式选择 wt/pwsh/powershell/cmd 时，缺失或启动失败必须明确报错，不得静默换成其他终端。
7.  保留 `validate_local_path`、`ensure_not_protected` 和当前目录/文件父目录解析逻辑。
8.  使用 `Command::new`、独立 `.arg(...)` 和 `.current_dir(...)`；严禁 Shell 字符串拼接。
9.  不支持 `cmd /c`、`powershell -Command`、任意参数、管道和重定向。
10. 地址栏命令失败不得触发目录跳转；路径无效不得触发命令执行。

### A2：终端入口与右键菜单

- 条目级菜单保留现有终端入口。
- 文件目标使用父目录，文件夹目标使用自身。
- 目录空白处右键增加“在此文件夹中打开终端”。
- 回收站视图不得把索引路径传给真实终端。
- 多选时不得猜测工作目录。
- 失败统一走 `runFileSystemAction`，不能 `.catch(() => {})` 吞异常。

### B1：右键复制动作

- 补齐复制文件名、复制父目录路径、复制相对路径。
- 相对路径以当前窗格目录为唯一基准；缺少基准或跨盘/UNC 共享时禁用，不得猜测项目根或写入绝对路径。
- 复用 `copyText`，不写第二套文本剪贴板。
- 复制完整路径已有功能必须保留。
- 右键菜单按导航、复制、操作、危险操作分组；危险操作保持独立视觉和确认流程。

### B2：系统剪贴板文件导出

- 仅在 `FW-CLIP-002` 范围内实施。
- 复用现有 clipboard platform 和 `CF_HDROP` 写入能力。
- 不改变 `fwClipboard` 内部 Ctrl+C/Ctrl+X。
- 不破坏 `FW-FILE-005` 从系统剪贴板读取文件的方向。
- 不将文件载荷降级成路径文本。

### C：分组与详细信息列

- 按 `FW-VIEW-001` 扩展现有 `FileList`。
- 复用现有排序、筛选、虚拟化和布局持久化。
- 不创建第二套列表、配置 Store、数据库表或 localStorage。
- 必须验证 25k 条目、滚动锚点、框选、拖拽、键盘选择和窄窗格。

### D：F5/F6 迁移（必须单独评审）

- 不要把快捷键迁移混入 A1。
- 全仓搜索确认 F5/F6 无其他依赖。
- F5 目标为刷新；F6 目标为稳定焦点循环。
- 原跨窗格复制/移动必须有可发现的替代入口。
- 若无法提供兼容迁移，则暂缓该项，不得破坏现有快捷操作。

## 四、禁止事项

- 不重写 `fs_open_terminal` 的路径安全逻辑。
- 不在 React 中直接启动系统进程。
- 不执行任意 Shell 命令。
- 不将用户输入拼接进 `cmd /c` 或 PowerShell `-Command`。
- 不复制一套文件操作、剪贴板、导航历史、布局持久化或任务队列。
- 不在本轮实现完整 `IContextMenu`。
- 不擅自新增 Feature ID。
- 不修改无关模块、无关文档或其他 Agent 的文件。
- 不通过跳过测试、放宽断言、增大超时制造 PASS。

## 五、测试要求

严格按 `04-测试与验收矩阵.md` 执行：

1.  纯函数解析测试。
2.  地址栏组件测试。
3.  Rust 终端类型、工作目录、参数和路径安全测试。
4.  条目右键与目录空白处右键测试。
5.  快捷键焦点保护测试。
6.  系统剪贴板和分组功能的专项测试（对应批次）。
7.  `npm run typecheck`、相关 Vitest、Rust 测试、`styles:guard`、`docs:check`，以项目当前 package scripts 为准。
8.  Windows WebView2 Dev 原生验证。
9.  如宣称 Release VERIFIED，必须执行正式 Release 构建和安装验证。

测试命令执行前先检查项目脚本，不要猜测命令。记录实际命令、退出码、用例数、耗时和失败摘要。

## 六、文档与交付

每批完成后同步：

- 本专项文档。
- `docs/features/files-workspace.md` 唯一 Feature Registry。
- `docs/testing/files-workspace.md`。
- `docs/acceptance/files-workspace.md`。

交付报告必须包含：

1.  需求理解。
2.  重新调查得到的源码事实。
3.  设计取舍。
4.  修改文件和方法级变更。
5.  接口/数据兼容情况。
6.  测试命令与真实结果。
7.  Windows 原生证据。
8.  未验证项和剩余风险。
9.  Feature 状态变化及依据。
10. 回滚方式。

**最终结论必须区分：已实现、已测试、Dev 已验证、Release 已验证、未验证、环境阻塞。**

## 七、停止条件

遇到以下任一情况，先停止相关批次并向主 Agent/用户报告：

- 现有终端命令或路径校验与本文假设不一致。
- Tauri 参数兼容性无法确认。
- 文件被其他 Agent 同时修改。
- 需要修改数据库迁移或持久化契约但本文未授权。
- 必须放宽安全校验才能实现需求。
- F5/F6 迁移会破坏现有功能且没有兼容方案。
- Windows 原生环境不可用。
- 测试失败且根因尚未确认。

不得为了按期交付而跳过停止条件。
