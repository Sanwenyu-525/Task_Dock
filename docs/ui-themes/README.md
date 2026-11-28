# UI 主题与设计规范目录索引

本目录保存 Task Dock 的视觉设计、主题架构、窗口合成、交互与组件规范，以及历史版本的验收记录。设计事实以当前 Design System Token、组件实现和本目录中的当前规范为准；带版本号的历史报告只用于追溯，不代表当前版本已通过。

## 当前规范入口

- [01 视觉设计规范（v0.6）](01-design-spec.md)：基础视觉语言、布局与组件外观。
- [08 交互规范（v0.6）](08-interaction-spec.md)：交互状态、反馈与键盘行为。
- [09 组件 API（v0.6）](09-component-api.md)：组件接口与复用边界。
- [14 企业级 Design System v1.0](14-enterprise-design-system.md)：三层 Token、语义 Token 与设计系统约束。
- [15 全局页面级导航规范](15-section-navigation.md)：SectionTabs 与页面级导航。
- [17 全局样式架构](17-css-layer-and-style-architecture.md)：CSS Layer 层序、文件职责、加载顺序、页面 CSS 与动态 chunk 边界。
- [18 主题、Token 与多 WebView 契约](18-theme-token-and-webview-contract.md)：Token 三层、主题四维模型、别名覆盖与六窗口加载矩阵。
- [19 公共组件库](19-ui-component-library.md)：组件分层、导出契约、真实 Props、使用热度与重复实现。
- [20 弹层与交互基础设施](20-overlay-and-interaction-infrastructure.md)：定位引擎、overlay stack、焦点、Escape 与键盘。
- [21 样式与组件工程治理](21-style-component-governance.md)：新增页面/组件/CSS/Token/WebView 流程、禁止项、守卫与多 Agent 约束。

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
