# 工作台「透视」按钮 · 实现与验收证据（2026-12-15）

需求：完整工作台窗口置顶后整片挡住 IDE / 浏览器，需要一个按钮让窗口变透，
**同时**满足两件事——看清被遮挡的界面、看清本窗口内容。状态要记住，重开窗口仍是上次的档位。

## 三次演进（结论在第三版）

1. **整窗 `opacity`（80/55/30）**：文字跟着一起淡，背景与内容都看不清 —— 否决。
2. **只降「面」的 alpha（34/88、20/76、10/62）**：内容竖住了，但后面应用的**文字**
   原样透上来，压在顶栏与卡片上（2026-12-15 真机截图：后台对话正文从卡片里穿出来）—— 不够。
3. **现在：原生磨砂 + 面做实**。CSS 的 `backdrop-filter` 只能糊网页内部像素，
   糊不到 WebView2 窗口**外面**的应用；只有 DWM 的 Acrylic 能做到「背景在、字不在」。

## 现方案

### 背景：DWM Acrylic

- 新命令 `apply_see_through_backdrop(enabled, theme)`（`src-tauri/src/commands/system.rs`）：
  给**当前工作台窗口**挂 / 摘 Acrylic，浅色 `(250,250,252,140)`、深色 `(20,24,34,150)`。
- **只在最大化时挂**：DWM 按整个窗口矩形绘制背景，`SetWindowRgn` 裁不到（本仓
  「胶囊停靠态」小节有真机证据），非最大化会在圆角外露出方形模糊块。
- 非最大化 / 系统不支持 / 调用失败 → `data-see-through-blur="false"`，CSS 自动切到
  「面更实」的兜底档，不会出现半成品观感。

### 面：只降 alpha，字永远不动

| 层 | 令牌 | 作用 |
| --- | --- | --- |
| 窗口底 | `--surface-base` / `--color-bg-app` | 半透，透过它看到磨砂后的背景 |
| 卡片 / 顶栏 / 导航 | `--color-bg-surface` / `--surface-raised` / `--card-face` … | 更实，压住后台文字、保证对比度 |
| 工作区薄底 | `.wb-workarea` | 窗口底 +14pp，给页头一个干净落点 |
| 文字光晕 | `--wb-see-through-halo` | 浅色白晕 / 深色黑晕 |
| 菜单 / 对话框 | portal 到 `body` | 保持不透明：正在操作的对象必须清楚 |

两套 alpha（CSS 是唯一视觉真源，TS 档位表只做菜单色点，由样式守卫对齐）：

| 档位 | 磨砂生效（最大化）app / card | 兜底（无磨砂）app / card |
| --- | --- | --- |
| 轻度 soft | 40% / 93% | 50% / 96% |
| 中度 medium（默认） | 28% / 89% | 42% / 94% |
| 深度 deep | 16% / 84% | 30% / 90% |

深浅主题各一套 tint（浅色白玻璃 `255 255 255`、深色冷调 `18 26 42`），
「梦幻渐变」再各保留一点紫调。窗口本身早在 `project_workspace_window/workbench.rs`
就是 `transparent(true)`，四角由 Win32 区域裁剪；本轮**没有改窗口创建**。

## 交互

- 位置：工作台顶栏功能工具组（明暗 / 视觉主题 / 置顶之后），窄窗（<900 DIP）收进「更多工具」。
- 主段单击 = 开 / 关（用上次档位）；右段小箭头 = 档位菜单（色点即该档面实心度）。
- 选档立即生效并自动开启；状态写 `application_settings`，重开自动恢复；
  首帧用 localStorage 提示先打属性（先按「无磨砂」渲染，拿到原生结果再升级，避免裸文字先透上来）。

## 改动清单

| 层 | 文件 | 说明 |
| --- | --- | --- |
| 原生 | `src-tauri/src/commands/system.rs` + `lib.rs` | 新增 `apply_see_through_backdrop` 命令并注册 |
| 后端设置 | `src-tauri/src/db/settings.rs`、`settings_defaults.rs`、`commands/settings.rs` | 两个设置键、默认值、白名单与枚举校验 |
| 前端契约 | `src/lib/contracts/models/settings.ts` | 两个可选字段 |
| 桥接 | `src/lib/bridge/system.ts` | `applySeeThroughBackdrop`（失败一律 false） |
| 状态 | `src/workbench/useWorkbenchSeeThrough.ts` | 档位表、DOM 属性、最大化门控、原生调用、首帧提示 |
| 菜单与按钮 | `workbenchTitlebarItems.tsx`、`WorkbenchSeeThroughButton.tsx`、`WorkbenchToolbarMore.tsx`、`WorkbenchShell.tsx` | 内联按钮 + 更多菜单共用一份逻辑 |
| 样式 | `src/workbench/workbench.css` | 面 alpha（档位 × 是否有磨砂）、工作区薄底、文字光晕；**禁止 `opacity` / 禁止 `backdrop-filter`** |
| 首帧 | `src/workspace/workspaceEntry.tsx` | 启动早期按 localStorage 提示打属性 |
| 主窗 | `src/App.tsx` | `settings-changed` 跳过这两个键 |
| 文案 | `src/locales/{zh-CN,en-US}/workbench.ts` | 双语成对 8 个键 |

## 验证

前端 57 项全绿：

- `useWorkbenchSeeThrough.test.ts`（16）：档位单调性、DOM 属性写入/清除、**原生磨砂调用契约**
  （仅最大化时挂、失败/非最大化不挂、深色传 dark、关闭清理）、首帧提示、写库入参、失败 Toast。
- `WorkbenchSeeThroughButton.test.tsx`（5）、`WorkbenchToolbarMore.test.tsx`（8）：开关语义、
  激活态、三档菜单、更多菜单顺序与写库。
- `seeThrough.styles.test.ts`（7）：禁止 `opacity` / `backdrop-filter`、只改「面」令牌、
  兜底档比磨砂档更实、**CSS 数值与 TS 档位表一致**、光晕与薄底存在、深色 tint。
- `i18n.test.ts`（21）：中英键集合一致。

类型检查：本次改动文件无报错（仓库其余既有错误未处理）。

Rust：`cargo check --lib` 通过（含新命令）；设置相关 20 项单测此前已全绿。

## 预览

- `glass-harness.html`：生产 CSS + 真实类名；`?level=soft|medium|deep&theme=light|dark&blur=0`。
  磨砂在页面里用等价的 `backdrop-filter` 模拟（真实运行时是 DWM Acrylic）。
- `preview-glass.png`：关闭 / 轻 / 中 / 深 四格。

如实标注：内容是示意数据，下层编辑器是 CSS 画的；图里的磨砂是模拟，真实像素以 Acrylic 为准。

## 已知边界

- 非最大化时不挂 Acrylic（圆角外会露方形模糊），自动退到更实的兜底档。
- 若某些页面仍有写死颜色的面（不吃 `--color-bg-*` / `--card-face`），会比周围实——按页补 token。
- 极端情况下 Acrylic 在部分驱动上可能不生效：前端会立即退兜底档，不会留灰块。