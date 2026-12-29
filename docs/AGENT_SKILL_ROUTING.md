# Task Dock 可选 Skill 索引

## 1. 用途

本页列出开发和验收时可用的工具。项目没有必选 Skill，也不要求先查清单、组合调用、安装缺失项或说明未使用的理由。

项目 Skill 随仓库保存在 `.agents/skills/`。个人安装的 Skill 可能因设备而异。

按目标选择。直接改文案等简单任务可直接完成。体验评价关注用户旅程，UI 验收核对指定标准，功能验收跟踪业务结果。同版本、条件与范围相符的本轮证据可复用。只生成提示词与实施修改分开处理。
产品能力规划可单独参考[能力分析](../.agents/skills/taskdock-audit-repair/references/capabilities.md)。维护指令时可用[回归案例](../.agents/tests/cases.md)复查。

## 2. 任务示例

| 开发任务 | 可选 Skill 与用途 |
|---|---|
| 打磨工作空间 UI、审查产品体验、优化跨页流程或资源可视化 | [taskdock-ux-review](../.agents/skills/taskdock-ux-review/SKILL.md)，从用户任务检查入口、操作结果与视觉层级 |
| 新增页面、重新设计 UI | `frontend-design`、`ui-ux-pro-max`、`impeccable` |
| 现有页面视觉精修 | 可参考[已有页面样式精修流程](../.agents/skills/taskdock-ux-review/SKILL.md#精修已有页面的样式)选择改动并对照前后图，也可参考 `impeccable` 或适合该页面的 `design-taste-frontend` |
| 排版、间距、颜色、视觉层级 | `ui-ux-pro-max`、`design-taste-frontend`、`impeccable` 的 typeset / layout |
| Tooltip、Popover、右键菜单、悬浮层 | `impeccable`、`emil-design-eng`、`animate` |
| 加载、切换、展开收起、过渡动画 | `animate`；审查现有动效用 `review-animations`，性能问题用 `animation-performance` |
| Agent 过程态、完成态、状态转换 UI | `impeccable`、`emil-design-eng` |
| React 组件开发、重构、性能优化 | `vercel-react-best-practices`，只应用当前 React/Vite/Tauri 栈适用条目 |
| Web 交互、无障碍和界面规范检查 | `web-design-guidelines` |
| 全模块架构审计与分批修复 | [taskdock-audit-repair](../.agents/skills/taskdock-audit-repair/SKILL.md)，协调文件责任、跨入口契约、缺陷台账和独立回归 |
| 审查设计 Spec、架构方案或实施计划 | [spec-one-round-review](../.agents/skills/spec-one-round-review/SKILL.md)，用于分析前提、风险和备选方案 |
| 验收、性能审计、整改提示词 | `taskdock-ui-acceptance`（视觉/原生窗口专项）、`taskdock-acceptance`（功能链路与回归）、`taskdock-performance-audit`（常驻资源）、`taskdock-remediation-prompt`（仅生成提示词） |
| 浏览器操作、网页任务 | `ego-browser` 可用于外部网页任务。Task Dock 的 UI 验收通道见[验收路由](ACCEPTANCE_ROUTING.md) |
| 移动端新增页面/视觉/动效 | `frontend-design` / `ui-ux-pro-max` / `impeccable` / `animate`，只取适用于 Flat、touch-first 的原则 |
| 移动端 Expo/RN 能力 | `expo-native-ui`、`expo-design-system`、`expo-project-structure` 等 `expo-*` Skill，只读当前栈适用条目 |

## 3. 使用边界

- **项目规范优先于 Skill。** 视觉与交互先遵循 [前端架构 §5](architecture/FRONTEND_ARCHITECTURE.md#5-ui-与样式约束)
  与 [docs/ui-themes/](ui-themes/)（设计规格、交互规范、组件 API、胶囊重设计）；
  窗口宽度与 DPI 验收口径按 [响应式规范 §7](ui-responsive-layout.md#7-验证方式)，960 以下仅作相关改动的可选抽查。
- **精修不改契约。** 视觉精修不得无故修改业务逻辑、状态语义、测试选择器或 API；贴边吸附、
  拖拽、DPI、多显示器、系统剪贴板等原生窗口行为按 [docs/ACCEPTANCE_ROUTING.md](ACCEPTANCE_ROUTING.md)
  验收，Skill 指导与浏览器预览截图不能替代原生证据。

## 4. 前端指南查询示例（modern-web-guidance / chrome-extensions）

下表列出本地安装 `modern-web-guidance` 或 `chrome-extensions` 后可查阅的主题。

| 主题 | `search` 查询示例 | 典型 guide id |
|---|---|---|
| dialog / modal / popover / tooltip / 抽屉、轻关闭、Esc 或点击遮罩关闭、焦点陷阱、滚动穿透、`inert` | `light dismiss dialog` | `dialog`、`light-dismiss-a-dialog` |
| 容器查询、`subgrid`、anchor positioning、320/400 窄窗、流式字号、`text-wrap` 平衡、安全区 | `container query card` | `css-layout`、`responsive-design` |
| view transitions、scroll-driven animation、入场/退场、视差、scroll snap、`prefers-reduced-motion` | `animate dialog top layer` | `motion`、`animate-to-from-top-layer` |
| 校验时机、`:user-invalid`、autofill、自定义 `<select>`、switch、range、自动伸缩输入框、IME 回车提交 | `validation after interaction` | `validate-input-after-interaction` |
| 深/浅主题、`light-dark()`、`color-mix()`、`oklch`、滚动条配色、`prefers-contrast`、强制色彩 | `dark mode scrollbar` | `dark-mode`、`color` |
| LCP / INP / CLS、`content-visibility`、`fetchpriority`、`scheduler.yield`、长任务拆分、预取预渲染 | `identify inp causes` | `identify-inp-causes` |
| aria 状态、屏幕阅读器、`focus-visible`、键盘可达、生成内容替代文本、OS 文字缩放 | `accessible error announcement` | `accessibility`、`accessible-error-announcement` |
| Trusted Types、HTML 消毒、SRI、passkey、客户端加密、Permissions Policy、本地网络访问 | `sanitize untrusted html` | `trusted-types`、`sanitize-untrusted-html` |
| Temporal、时区、DST、`Intl.DurationFormat`、非公历 | `timezone dst event` | `js`、`coordinate-global-events` |
| 自定义元素、Shadow DOM、声明式 Shadow DOM、表单关联元素、跨 shadow 样式 | `shadow dom slots` | `web-components`、`shadow-dom` |
| 浏览器内置 AI（Translator / Summarizer / LanguageModel / LanguageDetector） | `on device summarizer` | `summarizer`、`prompt-api` |
| Manifest V3、扩展 service worker、content script、消息传递、side panel、declarativeNetRequest、omnibox、userScripts、商店上架 | 无需 `search` | `chrome-extensions` 技能的 `references/extensions/*.md`、`references/webstore/*.md` |

`modern-web-guidance` 提供本地 CLI，可用 `node <技能目录>\modern-web.mjs search "<query>"` 查询，用 `retrieve "<id>"` 阅读内容。`chrome-extensions` 的参考资料位于技能目录下的 `references/`。
