//! 面板功能一致性契约测试（2026-11-13 专项沉淀）。
//!
//! 目的：把「工具面板（胶囊）与完整面板共享同一业务事实源」从一次性修复变成
//! **可执行契约**——未来重构若把某个能力退回「各面板各写一套」，这里立即失败。
//!
//! 与行为测试的分工：
//! - 行为正确性由各组件测试覆盖（ShelfWorkspace.drop.test / AppsPanel.test /
//!   PlanningWorkspace.focus.test / ClipboardLite.test / CapsulePanels.test 等）；
//! - 本文件只锁**接线关系**：谁引用哪个共享模块/命令，谁不允许重复实现。
//!
//! 新增跨面板能力时：
//! 1. 在 `feature-matrix.md`（tmp/acceptance/panel-consistency-20261113/）登记两面板状态；
//! 2. 若两侧共享 store/bridge/算法，在此追加一条接线断言；
//! 3. 若刻意只在一侧实现，在此写清豁免理由（注释），避免被当作遗漏「修齐」。

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/** 读源码原文：接线契约只关心符号引用，不执行组件。 */
function src(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

const APPS_PANEL = src("../apps/AppsPanel.tsx");
const APPS_LITE = src("./AppsLite.tsx");
const APPS_KERNEL_HOOK = src("../../hooks/useAppsKernel.ts");
const APPS_KERNEL_LIB = src("../../lib/appsKernel.ts");
const BROWSER_MODEL = src("../apps/browser/browserModel.ts");
const BROWSER_GROUPS_KERNEL = src("../../hooks/useBrowserGroupsKernel.ts");
const BROWSER_WORKSPACE = src("../apps/browser/BrowserWorkspace.tsx");
const APPS_LITE_GROUPS_MANAGER = src("./AppsLite.GroupsManager.tsx");
const APPS_PICKER = src("../navigation/AppPicker.tsx");
const APPS_LITE_SEARCH_SCAN = src("./AppsLite.SearchScan.tsx");
const APPS_PANEL_SEARCH_SCAN = src("../apps/AppsPanel.SearchScan.tsx");
const APPS_DISCOVERY_SCAN_HOOK = src("../../hooks/useAppDiscoveryScan.ts");
const APP_DISCOVERY = src("../../lib/appDiscovery.ts");
const APP_GRID_ORDER = src("../../lib/appGridOrder.ts");
const SHELF_WORKSPACE = src("../shelf/ShelfWorkspace.tsx");
const SHELF_DELIVER = src("../shelf/shelfDeliver.ts");
const INBOX_DROP_PANE = src("./InboxDropPane.tsx");
const DROP_TARGETS_STORE = src("../../store/useDropTargetsStore.ts");
const CLIPBOARD_LITE = src("./ClipboardLite.tsx");
const CLIPBOARD_STORE = src("../../store/useClipboardStore.ts");
const PLANNING_LITE = src("./PlanningLite.tsx");
const PLANNING_LITE_CARD = src("./PlanningLite.FeatureCard.tsx");
const ROADMAP_FEATURE_LIST = src("../roadmap/FeatureListView.tsx");
const ROADMAP_FEATURE_CARD = src("../roadmap/PlanningFeatureCard.tsx");
const ROADMAP_PROJECTS = src("../roadmap/ProjectsView.tsx");
const CAPSULE_ACTIONS = src("./actions.ts");
const MOBILE_LITE = src("./MobileLite.tsx");
const MOBILE_PANEL = src("./MobileLite.useMobilePanel.ts");
const MOBILE_COMPUTE = src("./MobileLite.compute.ts");
const MOBILE_LITE_PAIRING = src("./MobileLite.pairing.tsx");
const MOBILE_SYNC_SECTION = src("../settings/MobileSyncSection.tsx");
const MOBILE_SYNC_CORE = src("../mobile/useMobileSyncCore.ts");
const MOBILE_PAIRING_DIALOG = src("../mobile/MobilePairingDialog.tsx");
const MOBILE_PAIRING_CORE = src("../mobile/useMobilePairingCore.ts");
const MOBILE_CAST_SECTION = src("../mobile/MobileCastSection.tsx");
const MOBILE_CAST_CORE = src("../mobile/useMobileCastCore.ts");
const MOBILE_PRESENCE = src("../../lib/mobilePresence.ts");

describe("契约：应用手动排序跨面板同源（P0-2）", () => {
  it("两个面板都从 lib/appGridOrder 读取手动顺序，不各自维护排序算法", () => {
    expect(APPS_LITE).toContain("lib/appGridOrder");
    expect(APPS_PANEL).toContain("lib/appGridOrder");
    // 手动顺序的持久化键只有 appGridOrder.ts 一处（localStorage 单事实源）
    expect(APP_GRID_ORDER).toContain("taskdock.apps.grid.order.v1");
    expect(APPS_LITE).not.toContain("taskdock.apps.grid.order.v1");
    expect(APPS_PANEL).not.toContain("taskdock.apps.grid.order.v1");
  });

  it("完整面板写入后走同一镜像通道（preferences 备份兼容）", () => {
    expect(APPS_PANEL).toContain("writeAppGridOrder");
    expect(APPS_PANEL).toContain("schedulePreferencesMirror");
  });

  it("收藏/隐藏等目标字段两面板共用 nav_update_target 命令（经共享动作内核，不再各写一份）", () => {
    // 命令签名唯一来源在 bridge；组件层只允许经 bridge 导出函数调用。
    // 2026-12-16 起两个面板不再各自调用：动作统一在 hooks/useAppsKernel 里落一次。
    expect(APPS_KERNEL_HOOK).toContain("navUpdateTarget");
    expect(APPS_LITE).toContain("useAppsKernel");
    expect(APPS_PANEL).toContain("useAppsKernel");
    expect(APPS_PANEL).not.toContain('invoke("nav_update_target"');
    expect(APPS_LITE).not.toContain('invoke("nav_update_target"');
  });
});

describe("契约：胶囊应用面板与完整应用中心共用动作内核（2026-12-16 内核抽象）", () => {
  it("运行态/启动/关窗/退出/强杀/删除只允许出现在 useAppsKernel，面板不得直接调用", () => {
    for (const call of [
      "navNavigate(",
      "navCloseTargetWindows(",
      "navQuitTargetProcesses(",
      "navKillTargetProcesses(",
      "navTargetRunningStates(",
      "navDeleteTarget(",
    ]) {
      expect(APPS_KERNEL_HOOK).toContain(call);
      expect(APPS_LITE).not.toContain(call);
      expect(APPS_PANEL).not.toContain(call);
    }
    // 胶囊不再直接 import 导航桥接的写命令（只保留展示辅助）
    expect(APPS_LITE).not.toContain("navUpdateTarget");
    expect(APPS_LITE).not.toContain("navTargetRunningStates");
  });

  it("同名网址展示消歧只在 lib/appsKernel 实现一次：胶囊 chip 与网址卡片共用", () => {
    expect(APPS_KERNEL_LIB).toContain("export function targetDisplayLabels");
    expect(APPS_KERNEL_LIB).toContain("export function urlPathHint");
    expect(APPS_LITE).toContain("targetDisplayLabels");
    expect(BROWSER_MODEL).toContain("targetDisplayLabels");
    // 后缀模板只在内核里拼一次，不再由任一面板各自拼「名称 · 提示」
    expect(APPS_KERNEL_LIB).toContain("· ${hint}");
    expect(APPS_LITE).not.toContain("disambiguateUrlHints");
    expect(BROWSER_MODEL).not.toContain("disambiguateUrlHints");
  });

  it("网址分区展示复用 browserModel + navigation store 的 browserGroups（胶囊与完整「网址」页同一份分组/排序）", () => {
    expect(BROWSER_MODEL).toContain("export function buildBrowserGroupSections");
    expect(BROWSER_MODEL).toContain("export function browserGroupCounts");
    for (const symbol of ["buildBrowserGroupSections", "browserGroupCounts", "browserItems"]) {
      expect(APPS_LITE).toContain(symbol);
    }
    expect(APPS_LITE).toContain("loadBrowserGroups");
    expect(APPS_LITE).toContain('from "../apps/browser/browserModel"');
    // 完整面板的「网址」页仍由 BrowserWorkspace 承载，两处不各写一套分区分桶
    expect(APPS_PANEL).toContain("BrowserWorkspace");
  });

  it("网址分区写操作收敛到 useBrowserGroupsKernel：胶囊分区管理与完整网址页共用一份", () => {
    for (const call of [
      "navBrowserGroupCreate(",
      "navBrowserGroupRename(",
      "navBrowserGroupDelete(",
      "navBrowserGroupUpdateAppearance(",
      "navBrowserGroupsReorder(",
    ]) {
      expect(BROWSER_GROUPS_KERNEL).toContain(call);
      expect(BROWSER_WORKSPACE).not.toContain(call);
      expect(APPS_LITE_GROUPS_MANAGER).not.toContain(call);
    }
    expect(BROWSER_WORKSPACE).toContain("useBrowserGroupsKernel");
    expect(APPS_LITE_GROUPS_MANAGER).toContain("useBrowserGroupsKernel");
    // 分区折叠与完整网址页共用 browser 命名空间（同一份 localStorage 偏好）
    expect(APPS_LITE).toContain('useGroupCollapseState("browser"');
    expect(BROWSER_WORKSPACE).toContain('useGroupCollapseState("browser"');
  });

  it("本机扫描结果映射/搜索口径共用 lib/appDiscovery：添加页与胶囊/完整面板搜索扫描同一份内核", () => {
    expect(APP_DISCOVERY).toContain("export function discoveredToInput");
    expect(APP_DISCOVERY).toContain("export function searchDiscoveredApps");
    expect(APP_DISCOVERY).toContain("export function isAdvancedDiscoveredApp");
    expect(APP_DISCOVERY).toContain("export function scanDiscoveryIssueText");
    expect(APPS_PICKER).toContain("appDiscovery");
    expect(APPS_PICKER).toContain("searchDiscoveredApps");
    expect(APPS_PICKER).toContain("discoveredToInput");
    expect(APPS_PICKER).not.toContain("function discoveredToInput");
    expect(APPS_LITE_SEARCH_SCAN).toContain("useAppDiscoveryScan");
    expect(APPS_PANEL_SEARCH_SCAN).toContain("useAppDiscoveryScan");
    // 扫描命令唯一入口在导航 store 的 loadApps（navScanApps 只在 store 里调），面板只消费 store
    expect(APPS_PICKER).not.toContain("navScanApps");
    expect(APPS_LITE_SEARCH_SCAN).not.toContain("navScanApps");
    expect(APPS_PANEL_SEARCH_SCAN).not.toContain("navScanApps");
    expect(APPS_LITE_SEARCH_SCAN).not.toContain("loadApps");
    expect(APPS_LITE_SEARCH_SCAN).not.toContain("attachScanViewer");
    // 两个面板的扫描兜底视图只做样式与文案：状态派生 / 扫描动作 / 添加与恢复只在共享 hook 里
    for (const view of [APPS_LITE_SEARCH_SCAN, APPS_PANEL_SEARCH_SCAN]) {
      expect(view).not.toContain("navSaveTarget");
      expect(view).not.toContain("navUpdateTarget");
      expect(view).not.toContain("cancelScan");
      expect(view).not.toContain("deriveScanState");
      expect(view).not.toContain("searchDiscoveredApps");
      expect(view).not.toContain("discoveredToInput");
    }
    expect(APPS_DISCOVERY_SCAN_HOOK).toContain("searchDiscoveredApps");
    expect(APPS_DISCOVERY_SCAN_HOOK).toContain("discoveredToInput");
    expect(APPS_DISCOVERY_SCAN_HOOK).toContain("navSaveTarget");
    expect(APPS_DISCOVERY_SCAN_HOOK).toContain("navUpdateTarget");
    expect(APPS_DISCOVERY_SCAN_HOOK).toContain("attachScanViewer");
    expect(APPS_DISCOVERY_SCAN_HOOK).toContain("cancelScan");
    expect(APPS_DISCOVERY_SCAN_HOOK).toContain("deriveScanState");
  });
});

describe("契约：文件投递到目录与暂存分离（P0-1）", () => {
  it("投递引擎唯一：shelf_drop_to_directory 只允许出现在 store/bridge 层", () => {
    expect(DROP_TARGETS_STORE).toContain("shelfDropToDirectory");
    // 组件不得绕过 store 直接 invoke 投递命令（防第二套引擎）
    for (const component of [SHELF_WORKSPACE, SHELF_DELIVER, INBOX_DROP_PANE]) {
      expect(component).not.toContain('invoke("shelf_drop_to_directory"');
      expect(component).not.toContain("shelfDropToDirectory");
    }
    // 两侧真实投递都经共享 store
    expect(SHELF_DELIVER).toContain("useDropTargetsStore");
    expect(INBOX_DROP_PANE).toContain("useDropTargetsStore");
  });

  it("完整面板投递区按坐标命中目标卡片，未命中才走暂存（两动作互斥）", () => {
    expect(SHELF_WORKSPACE).toContain("dropTargetAt");
    expect(SHELF_WORKSPACE).toContain("addPaths");
    // 一次原生拖放的会话兜底（防同一次拖放被投递与暂存各消费一次）
    expect(SHELF_WORKSPACE).toMatch(/dropSession/);
  });

  it("投递结果条共用 store 报告（计数/逐项原因/重试/诊断）", () => {
    expect(SHELF_DELIVER).toContain("deliverToTarget");
    // 重试 = entries[].source 原路重投，不新建批量接口
    expect(SHELF_WORKSPACE + src("../shelf/DropTargetManager.tsx")).toMatch(/report|entries/);
  });
});

describe("契约：剪贴板分类查询由后端过滤（P1-1）", () => {
  it("lite 查询把 kind/search 交给 clipboard_view，不再先截断再本地过滤", () => {
    expect(CLIPBOARD_STORE).toMatch(/kind/);
    expect(CLIPBOARD_STORE).toContain("clipboardView");
    // 面板通过 loadLite 带筛选参数，不直接拿固定条数自己过滤
    expect(CLIPBOARD_LITE).toMatch(/loadLite\(/);
    expect(CLIPBOARD_LITE).not.toMatch(/clipboardView\(\{\s*limit:\s*20/);
  });

  it("暂停/恢复监听与完整面板同一业务命令（lifecycle setPaused），不本地伪造暂停", () => {
    expect(CLIPBOARD_LITE).toContain("setPaused");
    expect(CLIPBOARD_LITE).toContain('"clipboard"');
  });
});

describe("契约：规划中心直达工作台（形态收敛 2026-11-14，取代旧 P1-2 主窗意图接线）", () => {
  it("工具面板经 openRoadmapFocus/openWorkbenchPage 直达唯一工作台规划中心", () => {
    expect(PLANNING_LITE).toContain("openRoadmapFocus");
    // actions.ts 的两个规划入口都必须经工作台导航事务：
    // 项目根、计划、功能各自保留身份；旧计划不得用自己的 ID 冒充项目根。
    expect(PLANNING_LITE).toContain("activePlan?.workspace_project_id");
    expect(PLANNING_LITE).toContain("planId: activePlan.id");
    expect(PLANNING_LITE).not.toContain('openWorkbenchPage("roadmap", activePlanId');
    expect(CAPSULE_ACTIONS).toContain("sub: `plan:${target.planId}`");
    expect(CAPSULE_ACTIONS).toMatch(/openWorkbench\(\{\s*tab:\s*"roadmap"/);
    // 旧的主窗一次性定位意图（requestRoadmapFocus）消费者面板已不在主窗渲染，
    // 胶囊动作层不得再下发（下发即悬空）。
    expect(CAPSULE_ACTIONS).not.toContain("requestRoadmapFocus");
  });
});

describe("契约：规划中心双来源共用功能卡内核（2026-12-16）", () => {
  it("我的计划 / 内置路线图 共用同一张功能卡壳，不再各自实现一遍", () => {
    expect(PLANNING_LITE).toContain("./PlanningLite.FeatureCard");
    // 卡片壳（cap-card cap-plan-feature + 展开 aria + 详情容器）只允许在内核文件里出现：
    // 任一来源再抄一遍，这里立即失败。
    expect(PLANNING_LITE).not.toContain("cap-plan-feature");
    expect(PLANNING_LITE).not.toContain("rowAriaOpen");
    expect(PLANNING_LITE).not.toContain("cap-detail-actions");
    expect(PLANNING_LITE_CARD).toContain("cap-card cap-plan-feature");
    expect(PLANNING_LITE_CARD).toContain("aria-controls");
    expect(PLANNING_LITE_CARD).toContain("rowAriaOpen");
  });
});

describe("契约：胶囊规划面板与完整规划中心同口径（2026-12-16）", () => {
  it("查找字段、验收标准按行拆分、计划状态文案都与完整面板同源", () => {
    // 查找口径：两边都把 标题 / 描述 / 验收标准 / 步骤标题 拼成同一段文本再匹配。
    expect(ROADMAP_FEATURE_LIST).toContain("acceptance_criteria");
    expect(PLANNING_LITE).toContain("acceptance_criteria");
    expect(PLANNING_LITE).toContain("steps.map((s) => s.title)");
    // 验收标准按行拆分（多行清单），不在胶囊里把换行挤成一段。
    expect(ROADMAP_FEATURE_CARD).toContain('split("\\n")');
    expect(PLANNING_LITE).toContain('split("\\n")');
    // 计划执行状态文案不另写一份：胶囊计划卡与完整面板计划卡都读 bridge 的同一份常量。
    expect(ROADMAP_PROJECTS).toContain("PLANNING_PROJECT_STATUS_LABELS");
    expect(PLANNING_LITE).toContain("PLANNING_PROJECT_STATUS_LABELS");
  });
});

describe("契约：单消费者与订阅纪律", () => {
  it("原生拖入统一经 lib/fileDrop 仲裁，组件不重复订阅 onDragDropEvent", () => {
    for (const component of [SHELF_WORKSPACE, INBOX_DROP_PANE]) {
      expect(component).toContain("registerFileDropConsumer");
      // 只禁「调用」：注释里说明「不用 onDragDropEvent 直接订阅」是允许的。
      expect(component).not.toMatch(/onDragDropEvent\s*\(/);
    }
  });

  it("剪贴板实时事件只有 store 内一处监听（引用计数），面板不自行 listen", () => {
    expect(CLIPBOARD_STORE).toContain("onClipboardChanged");
    expect(CLIPBOARD_LITE).not.toContain("onClipboardChanged");
  });
});

describe("契约：手机互传共用同一份内核（2026-12-16 内核抽象）", () => {
  it("完整页与胶囊都消费 useMobileSyncCore，面板自身不直接调 mobile 域读写命令", () => {
    expect(MOBILE_SYNC_SECTION).toContain("useMobileSyncCore");
    expect(MOBILE_PANEL).toContain("useMobileSyncCore");
    // 读写命令只允许出现在共享内核里：任一面板再直接 import 就是第二套实现
    for (const call of [
      "mobileSyncStatus(",
      "mobileFileList(",
      "mobileFileOffer(",
      "mobileFileImportShelf(",
      "mobileSyncRevokeDevice(",
      "mobileFileDelete(",
    ]) {
      expect(MOBILE_SYNC_CORE).toContain(call);
      expect(MOBILE_SYNC_SECTION).not.toContain(call);
      expect(MOBILE_PANEL).not.toContain(call);
    }
    // 状态分档/文件状态/平台/指纹标签等口径只在 mobileSyncCore.ts 定义
    expect(MOBILE_SYNC_SECTION).toContain("mobile/mobileSyncCore");
    expect(MOBILE_COMPUTE).toContain("mobile/mobileSyncCore");
    expect(MOBILE_SYNC_SECTION).not.toMatch(/function statusTone\b/);
    expect(MOBILE_COMPUTE).not.toMatch(/function statusTone\b/);
  });

  it("配对只有一份会话实现：全局弹层与胶囊内嵌配对视图都消费 useMobilePairingCore", () => {
    expect(MOBILE_PAIRING_DIALOG).toContain("useMobilePairingCore");
    expect(MOBILE_LITE_PAIRING).toContain("useMobilePairingCore");
    // 胶囊主面板只挂载内嵌配对视图，不自己调开始/取消配对或编码二维码
    expect(MOBILE_LITE).toContain("./MobileLite.pairing");
    expect(MOBILE_LITE).not.toContain("mobileSyncStartPairing");
    expect(MOBILE_LITE).not.toContain("encodeQr");
    // 开始配对/取消配对/二维码编码只允许出现在配对内核
    for (const call of ["mobileSyncStartPairing", "mobileSyncCancelPairing", "encodeQr"]) {
      expect(MOBILE_PAIRING_CORE).toContain(call);
      expect(MOBILE_PAIRING_DIALOG).not.toContain(call);
      expect(MOBILE_LITE_PAIRING).not.toContain(call);
    }
  });

  it("投屏只有一份状态实现：投屏页与胶囊会话行都消费 useMobileCastCore", () => {
    expect(MOBILE_CAST_SECTION).toContain("useMobileCastCore");
    expect(MOBILE_PANEL).toContain("useMobileCastCore");
    expect(MOBILE_CAST_CORE).toContain("mobileCastStatus");
    expect(MOBILE_CAST_CORE).toContain("mobileCastStop");
    expect(MOBILE_CAST_SECTION).not.toContain("mobileCastStatus");
    expect(MOBILE_CAST_SECTION).not.toContain("mobileCastStop");
    expect(MOBILE_PANEL).not.toContain("mobileCastStatus");
  });

  it("「在线」口径只在 lib/mobilePresence 定义一次，两侧都引用而不是各写阈值", () => {
    expect(MOBILE_PRESENCE).toContain("DEVICE_ONLINE_WINDOW_MS = 120_000");
    expect(MOBILE_SYNC_SECTION).toContain("lib/mobilePresence");
    expect(MOBILE_COMPUTE).toContain("lib/mobilePresence");
    // 组件层不得再各自定义 2 分钟窗口
    expect(MOBILE_SYNC_SECTION).not.toMatch(/DEVICE_ONLINE_WINDOW_MS\s*=/);
    expect(MOBILE_COMPUTE).not.toMatch(/DEVICE_ONLINE_WINDOW_MS\s*=/);
  });
});
