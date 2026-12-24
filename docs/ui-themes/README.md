# UI 主题与设计规范目录索引

本目录保存 Task Dock 的视觉设计、主题架构、窗口合成、交互与组件规范，以及历史版本的验收记录。设计事实以当前 Design System Token、组件实现和本目录中的当前规范为准；带版本号的历史报告只用于追溯，不代表当前版本已通过。

**冲突处理**：文档与源码不一致时，以源码与 17–22 为准。01/08/09 是 v0.6 的设计意图与历史 API，14 是 Token 命名与设计原则（取值以 18 为准），15 是导航专项；它们保留原始结论，不再作为当前实现的事实表。

## 总览（先读）

- [16 全局 UI 架构总览](16-style-and-component-inventory.md)：样式体系与组件体系的关系、CSS Layer 与加载顺序、组件库层次、Overlay 基础设施依赖、窗口样式入口契约、17–21 阅读顺序与权威边界。

## 当前工程实现规范（17–24）

- [17 全局样式架构](17-css-layer-and-style-architecture.md)：CSS Layer 层序、文件职责与实测体量、组件共置 CSS、加载顺序、页面 CSS 与动态 chunk 边界。
- [18 主题、Token 与多 WebView 契约](18-theme-token-and-webview-contract.md)：Token 三层、主题四维模型、别名覆盖与未定义引用、窗口加载矩阵。
- [19 公共组件库](19-ui-component-library.md)：组件分层、导出契约、真实 Props（含 WorkspaceState / SplitButton / EmptyState）、使用热度与测试清单。
- [20 弹层与交互基础设施](20-overlay-and-interaction-infrastructure.md)：定位引擎、overlay stack、焦点、Escape 与键盘。
- [21 样式与组件工程治理](21-style-component-governance.md)：新增页面/组件/CSS/Token/WebView 流程、禁止项、守卫、多 Agent 约束与待处置项。
- [22 可排序导航拖拽视觉与状态规范](22-navigation-drag-visual-spec.md)：全局侧边栏的拖拽几何契约（手柄轨道 / 独立指示器 / 槽位吸附预览）、层级、状态表、测试与验收标准，以及其它可排序列表现状。
- [24 加载状态规范](24-loading-states.md)：inline / section / overlay 三档语义、尺寸与间距 Token、reduced-motion 降级、ARIA 契约、加载中按钮约束、旧写法迁移映射表与遗留清点口径。
- [25 胶囊工具面板 UI 规范](25-capsule-panel-ui-spec.md)：四档字号 / 四级表面 / 三档控件高度 / 4px 节奏、行解剖、组件清单、焦点单一实现与例外，配 `capsuleUiSpec.test.ts` 守卫。
- [26 视觉方案选型决策（2026-12-18）](26-visual-variant-decisions-20261218.md)：18 组组件/样式/交互的选定方案、默认态与场景分配、实施批次与落地前置条件。
- [27 组件库风格库](27-style-library.md)：组件库内三套视觉风格（铅印纸感 / 极光玻璃 / 终端蓝图）的对比预览、规则与 Token 依据。

## 设计意图与辅助规范（非当前实现事实）

- [01 视觉设计规范（v0.6）](01-design-spec.md)：基础视觉语言、布局与组件外观的设计意图。
- [08 交互规范（v0.6）](08-interaction-spec.md)：交互状态、反馈与键盘行为的设计意图；弹层优先级已过期，以 20 为准。
- [09 组件 API（v0.6）](09-component-api.md)：历史组件接口；Props 以 19 与源码为准。
- [14 企业级 Design System v1.0](14-enterprise-design-system.md)：三层 Token 的命名与设计原则；真实取值以 18 与 `styles-tokens.css` 为准。
- [15 全局页面级导航规范](15-section-navigation.md)：SectionTabs 与页面级导航专项。

## 支撑设计文档

- [02 主题系统与状态管理](02-theme-architecture.md)
- [03 Windows 窗口合成](03-window-composition.md)
- [04 动效、玻璃效果与性能控制](04-performance.md)
- [05 测试矩阵与验收标准](05-test-plan.md)

## 历史版本记录

- [06 v0.6 实施报告](06-implementation-report.md)
- [07 v0.6 视觉验收](07-visual-acceptance.md)
- [10 剪贴板导航迁移说明](10-clipboard-navigation.md)
- [11 v0.6 测试结果](11-test-results.md)
- [12 v0.6 窗口圆角专项整改报告](12-v06-window-corners.md)
- [13 分类胶囊（v0.7）设计与实现](13-capsule-redesign.md)

历史记录中的截图、测试结果和通过结论只绑定当时的构建或运行环境；当前版本是否通过必须重新验证。
