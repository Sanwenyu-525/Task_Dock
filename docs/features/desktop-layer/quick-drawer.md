# 桌面层快速抽屉（默认态分区胶囊 + 暂存托盘只读预览）

2026-12-20 增量，对应 `output/desktop-layer-v2-AD方案.md` §1 / §2.1 / §2.4 与 [ADR 0048](../../adr/0048-desktop-layer-workerw-attachment.md)。默认态左侧四分区胶囊（开发项目 / 文档资料 / 常用应用 / 待整理）与暂存托盘胶囊在悬停 170ms 后弹出只读预览抽屉，移出立即收起；点击胶囊打开桌面舱并定位分区或直达暂存托盘面板。抽屉、桌面舱与暂存托盘均为普通窗口，桌面层窗口本身不放文本输入。

## 窗口与权限

| 部件 | 位置 | 说明 |
| --- | --- | --- |
| 独立抽屉窗口 | `src-tauri/src/desktop_layer/drawer.rs`、`drawer-main.tsx`、`desktop-layer-drawer.html`、`desktop-layer-drawer.css` | 独立普通窗口 `desktop-layer-drawer`（340×380 DIP，透明无边框、置顶、跳过任务栏、不可聚焦且点击穿透）；启用桌面层时随桌面舱一起创建，创建失败回滚；挂载失败、禁用、Fatal、退出与隐身时收起或销毁；开舱前先收起抽屉 |
| 几何放置 | `src-tauri/src/desktop_layer/geometry.rs` | 主屏工作区左侧偏移 176 DIP、顶部 72 DIP，并按工作区夹取；随 DPI 缩放，多屏/小工作区测试覆盖 |
| 命令与事件 | `src-tauri/src/desktop_layer/commands/desktop_drawer.rs`、`src-tauri/src/lib.rs` | `desktop_layer_drawer_show(zone)` / `desktop_layer_drawer_hide()` 仅允许 `LAYER_WINDOWS` 调用；`desktop_layer_drawer_state` 仅允许 `desktop-layer-drawer`；事件 `desktop-layer://drawer` 同步开关与目标分区，抽屉挂载时以 state 命令补齐 |
| 前端桥接 | `src/lib/bridge/desktopLayerDrawer.ts` | `desktopLayerDrawerShow(zone)`、`desktopLayerDrawerHide()`、`desktopLayerDrawerState()`、`onDesktopLayerDrawer(cb)`、`desktopLayerOpenCabinAt(zone, focusSearch?)`（暂存映射 `{ zone: null, panel: "shelf" }`） |
| 悬停模型 | `src/desktop-layer/drawer/drawerModel.ts`、`useZoneCapsuleHover.ts` | 悬停延迟 170ms；跨胶囊先收起旧抽屉再重新计时；离开或开舱/点击前 `cancel()` 清除计时；隐身处、离桌、开舱、专注场景与接管图标时禁用 |
| 抽屉页面 | `src/desktop-layer/DesktopLayerDrawer.tsx` | 只读预览：标题、路径、数量与真实图标网格（分区取前 12 项）；暂存取最近 4 项；底部提示还有多少项，点击胶囊打开桌面舱；含加载、空态与错误态 |
| 舱内定位 | `src/desktop-layer/DesktopLayer.tsx`、`DesktopLayerCabin.tsx`、`cabin/useCabinRuntime.ts`、`src/lib/bridge/desktopLayer.ts` | `panel` 扩展为 `"note" | "shelf" | null`；`useCabinRuntime` 收到 `panel: "shelf"` 打开事件递增 `shelfNonce`；桌面舱只消费新的 shelf 事件自动展开暂存托盘，普通重开不自动展开；点击分区胶囊传 `zone`，点击暂存胶囊传 `panel: "shelf"` |
| 入口与文案 | `vite.config.ts`、`src-tauri/capabilities/desktop-layer.json`、`src/locales/{zh-CN,en-US}/desktop-layer.ts` | 新增 `desktop-layer-drawer` 构建入口与 capability 窗口（权限仍只 `core:default` + `core:event:default`）；中英文新增 `desktopLayer.drawer.*` 键 |

## 交互边界

- 抽屉只读，不接受点击/输入；点击胶囊才打开桌面舱并定位。
- 悬停延迟期间移出立即取消，不弹抽屉；从分区胶囊移到暂存胶囊会先收起旧抽屉再重新计时。
- 打开桌面舱、点击胶囊、切换隐身处、专注场景、接管图标与离桌时均不显示抽屉。
- 桌面舱手动重开不会自动展开暂存托盘；只有新的 `panel: "shelf"` 打开事件才会展开。

## 验证与验收

- Vitest：抽屉模型 / 悬停 hook / 抽屉页面 3 文件 10 用例；`DesktopLayer.test.tsx` 15 用例（含悬停 170ms、提前离开取消、移出收起、跨胶囊、点击开舱定位、专注/接管禁用）；`DesktopLayerCabin.test.tsx` 7 用例（含 `panel=shelf` 自动展开与普通重开不展开）；桌面层全量 21 文件 160 用例通过。
- 真实 Chromium（Edge 通道）页面验收：`tmp/acceptance/desktop-layer-p2/20261220/drawer/verify-ui.mjs` 3 PASS / 0 FAIL，截图见同目录 `shots/`；覆盖文档分区 12 项网格（总数 14）、暂存最近 4 项（总数 6）、左侧胶囊悬停 170ms 弹出/移出收起/点击按 `zone` 与 `panel=shelf` 开舱。
- 未完成项与限制见[验收报告 §12](../../acceptance/desktop-layer-p2-20261220/report.md#12-增量默认态分区胶囊暂存托盘胶囊与快速抽屉2026-12-20)：Rust 全仓 `cargo check --no-default-features` 与前端 `npx tsc --noEmit` 均已通过（exit 0）；Rust 定向单测因无关并行文件 `agent_access/cli/project_update_tests.rs` 未闭合而未执行；独立桌面原生验收未执行（现有旧二进制不含抽屉命令，且独立桌面无 Progman）。

共享的 `docs/features/desktop-layer/README.md` 当时被并行任务的暂存/未暂存改动占用，本文件先作为该模块独立说明；待共享文档收敛后再在 README 中补充入口链接。