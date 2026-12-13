# 横向导航第二轮专项验收 · 2026-12-07

**当前判定：FAIL（强制门禁未通过）**。源码审计、定向回归和隔离浏览器计算样式通过；全仓 TypeScript 失败，桌面矩阵没有全覆盖。没有发起构建、安装或发布。

## 源码及 Git 边界

- 开工 `main@6d1e2a673b762d7615a4fb6b06e7b60e8307a655`；期间并行任务提交小说变更 `faf931457ca0a77d7fe425c6b486e13c4307d175`。针对导航公共样式、两种公共组件、文件工具栏、Git 工作区及本专项测试/规范，比较两个 HEAD 没有提交内变动。实际针对共享工作树运行，不将它称作干净快照。
- [规范 §9.4](../../15-section-navigation.md) 登记 49 个生产/演示命中文件，另登记两处纯分段例外；共有 54 行，重复入口与多轨道按表说明。跳过的是非使用点（组件定义、CSS、键盘选择器）或非当前入口镜像，不跳过页面。
- 新增静态 CSS 契约：透明选中面、与选中互不替代的内收焦点环、两种 ARIA 状态共享线条、全宽静态底线、分段首帧及动画态均无页面底线。保留现有全仓 CSS 覆盖守卫与动态标签/尺寸观察器测试。未改公共组件、导航样式、业务页面和两类文件页控件。
- 类型检查首轮发现组件库一处 `getByRole` 误传不支持的 `exact` 字段；删除该字段保留字符串名称精确匹配。其余诊断涉及在途文件，不擅自替其他会话改写。组件库测试和第二次全仓类型检查未执行：桌面复验时另一个 rustc 已在运行且只余约 506 MiB；已记录首次失败，不把一处点修写成 typecheck 通过。未暂存、提交或推送。

## 自动化检查

| 检查 | 结果 | 原始输出 |
|---|---|---|
| 五个指定 Vitest 文件，单 worker | 5 文件，44/44；退出 0 | [vitest-core.log](vitest-core.log) |
| Transfer / Settings / Mobile / Planning / Files Preview / Clipboard / Skill 列表及详情 / 研发管理 | 9 文件，126/126；退出 0 | [vitest-pages.log](vitest-pages.log) |
| `npm run typecheck` 首轮 | 退出 2，6 个诊断，见下文 | [typecheck.log](typecheck.log) |
| Edge 计算样式（非 WebView2） | 8 组通过，退出 0 | [browser-computed.log](browser-computed.log)；[复现脚本](computed-contract.mjs) |
| Windows WebView2 预检 | 1420 不匹配现有 Debug 二进制内置的 1421，退出 1；1421 实际启动并读到当前 CSS | [1420 日志](native-webview2.log)、[1421 首轮日志](native-webview2-port1421.log) |

首轮 TS 失败：组件库测试错误选项（已定点修正）；组件库适配器缺 `FileMenuActions.undoDelete`；`FilesWorkspacePanel.tsx` 的 `Ctrl+Z` 引用了另一块作用域的 `active`（应读取当前窗格 ID，非导航绘制问题）；`LifecycleViews.tsx` 把 `trace_artifact` 联合类型传给不接纳它的筛选类型；`LifecycleVisualViews.test.tsx` 两处不支持的 `exact`。后五项均落在并行会话修改的文件中，未覆盖。Git 工作区的 `tablist` 子项仍缺真实 tab 语义，也是验收缺口，不改其视觉。

## 视觉证据

- Edge 使用实际 Token、主题与导航 CSS 的固定标记样本。两套在用预设（梦幻渐变、磨砂）× 明暗 × 390/1040px 共 8 组：透明选中、2 CSS px 品牌线、焦点环、浅色分段不画底线、长标签单行且只使轨道滚动。样本不挂载 React 或 Tauri；实际动态几何由定向组件测试覆盖。
- 390px 截图：[梦幻浅色](css-fixture-dream-gradient-light.png) / [梦幻深色](css-fixture-dream-gradient-dark.png) / [磨砂浅色](css-fixture-frosted-light.png) / [磨砂深色](css-fixture-frosted-dark.png)。
- Windows 真实 Dev 用独立桌面、独立数据/WebView2 目录，现成 Debug EXE，Vite 提供当前工作树，实测 CSS 内容与盘上相等。EXE 和 CSS SHA-256 见日志。1421 首轮：能力中心、文件、剪贴板、手机互传已进入，但严格相等的断言未考虑 125% DPI 取整，样式回读为 1.6 CSS px 而非 2，不能记作 PASS；设置窄窗进入后脚本未匹配 `aria-current="true"`；开发工作台和未初始化保险箱没有命中可见轨道。首轮未生成这七页的通过截图。复验脚本按 DPR 处理像素取整并匹配设置真实状态，但复验预检可用内存只有 517,772 KiB（约 506 MiB），未再启动应用：[复验预检日志](native-webview2-dpi-recheck.log)。复现脚本：[native-nav.mjs](native-nav.mjs)。
- 真机带数据项目、解锁后的保险箱、主题/预设/宽度与长标签完整交叉矩阵及 Release 不因浏览器样本通过而计为已验收。
