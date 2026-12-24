//! 统一工作台布局协议：默认值、逐字段降级、未知版本迁移与宽度钳制。
//!
//! 这些用例锁定「旧数据能读、坏配置不白屏、用户偏好不被静默扩大」三条底线。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 写入链测试要碰真实 `useSettingsStore`，因此把 bridge 换成可控替身：
// 读侧返回 store 里的当前设置，写侧按补丁合并，失败用例可注入一次 reject。
const bridge = vi.hoisted(() => ({
  getSettings: vi.fn(async () => ({})),
  updateSettings: vi.fn(async (patch: Record<string, unknown>) => ({ ...patch })),
  applyMode: vi.fn(async () => {}),
  applyWindowMaterial: vi.fn(async () => {}),
  applyWindowRadius: vi.fn(async () => {}),
}));

vi.mock("./bridge", () => bridge);

import {
  WORKBENCH_DETAIL_WIDTH_MAX,
  WORKBENCH_DETAIL_WIDTH_MIN,
  WORKBENCH_LAYOUT_VERSION,
  WORKBENCH_NAV_WIDTH_MAX,
  WORKBENCH_NAV_WIDTH_MIN,
  WORKBENCH_NAV_WIDTH_RAIL,
  WORKSPACE_NAV_WIDTH_EXPANDED,
  WORKSPACE_NAV_WIDTH_RAIL,
  __resetWorkbenchLayoutWritesForTests,
  defaultWorkbenchLayout,
  hasStoredWorkbenchLayout,
  isEffectiveImmersive,
  isWorkbenchRoute,
  normalizeProjectId,
  normalizeWorkbenchLayout,
  resolveWorkbenchNavPresentation,
  resolveWorkbenchNavWidth,
  selectWorkbenchLayout,
  setWorkbenchNavWidth,
  setWorkbenchNovelDetailOpen,
  setWorkbenchPresentation,
  setWorkbenchWorkspaceNavCollapsed,
  shouldCompactWorkbenchNavLabels,
} from "./workbenchLayout";
import { useSettingsStore } from "../store/useSettingsStore";

describe("workbenchLayout", () => {
  it("缺失/损坏输入回退默认值且不抛错", () => {
    for (const raw of [undefined, null, "x", 42, [], { version: "1" }]) {
      const result = normalizeWorkbenchLayout(raw);
      expect(result.config).toEqual(defaultWorkbenchLayout());
      expect(result.source).toBe("default");
    }
  });

  it("有效配置逐字段保留，未知字段被忽略", () => {
    const result = normalizeWorkbenchLayout({
      version: WORKBENCH_LAYOUT_VERSION,
      route: "tasks",
      projectId: " p1 ",
      detailOpen: false,
      navWidth: 260,
      detailWidth: 360,
      futureField: { anything: true },
    });
    expect(result.source).toBe("settings");
    expect(result.migrated).toBe(false);
    expect(result.config).toEqual({
      version: WORKBENCH_LAYOUT_VERSION,
      route: "tasks",
      projectId: "p1",
      detailOpen: false,
      novelDetailOpen: false,
      navWidth: 260,
      detailWidth: 360,
      workspacePresentation: "global",
      workspaceNavCollapsed: false,
    });
  });

  it("未知版本按字段迁移，不整体丢弃用户配置", () => {
    const result = normalizeWorkbenchLayout({
      version: 99,
      route: "agents",
      projectId: null,
      detailOpen: true,
      navWidth: 240,
      detailWidth: 300,
    });
    expect(result.migrated).toBe(true);
    expect(result.source).toBe("settings");
    expect(result.config.route).toBe("agents");
    expect(result.config.navWidth).toBe(240);
    expect(result.config.version).toBe(WORKBENCH_LAYOUT_VERSION);
  });

  it("非法路由/项目/宽度各自回退，合法字段不受影响", () => {
    const result = normalizeWorkbenchLayout({
      version: 1,
      route: "tasks/../../etc",
      projectId: "bad\u0007id",
      detailOpen: "yes",
      navWidth: 9999,
      detailWidth: -5,
    });
    expect(result.config.route).toBe("home");
    expect(result.config.projectId).toBeNull();
    expect(result.config.detailOpen).toBe(true);
    expect(result.config.novelDetailOpen).toBe(false);
    expect(result.config.navWidth).toBe(WORKBENCH_NAV_WIDTH_MAX);
    expect(result.config.detailWidth).toBe(WORKBENCH_DETAIL_WIDTH_MIN);
    expect(result.dropped).toBeGreaterThan(0);
  });

  it("宽度钳制在可用区间内", () => {
    const low = normalizeWorkbenchLayout({ version: 1, navWidth: 10, detailWidth: 20 }).config;
    expect(low.navWidth).toBe(WORKBENCH_NAV_WIDTH_MIN);
    expect(low.detailWidth).toBe(WORKBENCH_DETAIL_WIDTH_MIN);
    const high = normalizeWorkbenchLayout({ version: 1, navWidth: 999, detailWidth: 999 }).config;
    expect(high.navWidth).toBe(WORKBENCH_NAV_WIDTH_MAX);
    expect(high.detailWidth).toBe(WORKBENCH_DETAIL_WIDTH_MAX);
  });

  it("导航宽度只留两个稳态：图标轨或 ≥ 名称所需宽度（2026-11-17）", () => {
    expect(WORKBENCH_NAV_WIDTH_MIN).toBe(WORKBENCH_NAV_WIDTH_RAIL);
    // 名称需要 200px：199/150 都会被名称遮住，一律吸附到 72px 图标轨。
    expect(resolveWorkbenchNavWidth(199.4, 200)).toBe(WORKBENCH_NAV_WIDTH_RAIL);
    expect(resolveWorkbenchNavWidth(150, 200)).toBe(WORKBENCH_NAV_WIDTH_RAIL);
    expect(resolveWorkbenchNavWidth(WORKBENCH_NAV_WIDTH_RAIL, 200)).toBe(WORKBENCH_NAV_WIDTH_RAIL);
    // 刚好放下名称即进入宽态；上限与取整仍按协议钳制。
    expect(resolveWorkbenchNavWidth(200, 200)).toBe(200);
    expect(resolveWorkbenchNavWidth(200.4, 200)).toBe(200);
    expect(resolveWorkbenchNavWidth(999, 200)).toBe(WORKBENCH_NAV_WIDTH_MAX);
    // 量不到名称宽度（首帧 / jsdom）时只做区间钳制，不凭空吸附。
    expect(resolveWorkbenchNavWidth(150, null)).toBe(150);
    expect(resolveWorkbenchNavWidth(180)).toBe(180);
  });

  it("折叠判据按名称实测宽度取整比较，缺省回退 180px", () => {
    expect(shouldCompactWorkbenchNavLabels(200, 200)).toBe(false);
    expect(shouldCompactWorkbenchNavLabels(199.4, 200)).toBe(true);
    expect(shouldCompactWorkbenchNavLabels(96, 200)).toBe(true);
    // 未量到名称宽度（jsdom）时保持旧兜底语义：180 起显示名称。
    expect(shouldCompactWorkbenchNavLabels(180)).toBe(false);
    expect(shouldCompactWorkbenchNavLabels(179.4)).toBe(true);
  });

  it("导航单态解析：compact 时渲染宽度必为图标轨（R13）", () => {
    // 旧存档 96：首帧就直接渲染 72px，不留「图标导航 + 空白侧栏」。
    expect(resolveWorkbenchNavPresentation(96, 200, false, false)).toEqual({
      width: WORKBENCH_NAV_WIDTH_RAIL,
      compact: true,
    });
    // 宽态：渲染宽度就是用户设定宽度。
    expect(resolveWorkbenchNavPresentation(200, 200, false, false)).toEqual({
      width: 200,
      compact: false,
    });
    // 名称所需宽度边界：199 进图标轨，200 显示名称。
    expect(resolveWorkbenchNavPresentation(199, 200, false, false)).toEqual({
      width: WORKBENCH_NAV_WIDTH_RAIL,
      compact: true,
    });
    expect(resolveWorkbenchNavPresentation(199.4, 200, false, false).compact).toBe(true);
    expect(resolveWorkbenchNavPresentation(200, 200, false, false).compact).toBe(false);
    // 中英文名称只是实测宽度不同，判据一致（英文更长 → 更早折叠）。
    expect(resolveWorkbenchNavPresentation(180, 240, false, false)).toEqual({
      width: WORKBENCH_NAV_WIDTH_RAIL,
      compact: true,
    });
    expect(resolveWorkbenchNavPresentation(240, 240, false, false)).toEqual({
      width: 240,
      compact: false,
    });
    // 未量到名称宽度时回退 180px 兜底阈值。
    expect(resolveWorkbenchNavPresentation(180, null, false, false).compact).toBe(false);
    expect(resolveWorkbenchNavPresentation(179, null, false, false).compact).toBe(true);
  });

  it("导航单态解析：窄窗固定图标轨，拖拽中宽度连续跟手（R13）", () => {
    // 窄窗优先于用户宽度：固定 72。
    expect(resolveWorkbenchNavPresentation(200, 200, true, false)).toEqual({
      width: WORKBENCH_NAV_WIDTH_RAIL,
      compact: true,
    });
    expect(resolveWorkbenchNavPresentation(200, 200, true, true)).toEqual({
      width: WORKBENCH_NAV_WIDTH_RAIL,
      compact: true,
    });
    // 拖拽中不吸附：宽度就是实时宽度，折叠随实时宽度变化。
    expect(resolveWorkbenchNavPresentation(150, 200, false, true)).toEqual({
      width: 150,
      compact: true,
    });
    expect(resolveWorkbenchNavPresentation(260, 200, false, true)).toEqual({
      width: 260,
      compact: false,
    });
  });

  it("项目 ID 规范化：去空白、拒绝空/超长/控制字符", () => {
    expect(normalizeProjectId("  abc  ")).toBe("abc");
    expect(normalizeProjectId("")).toBeNull();
    expect(normalizeProjectId("   ")).toBeNull();
    expect(normalizeProjectId("x".repeat(65))).toBeNull();
    expect(normalizeProjectId("a\u0000b")).toBeNull();
    expect(normalizeProjectId(42)).toBeNull();
  });

  it("路由判据只接受已登记功能 ID", () => {
    expect(isWorkbenchRoute("home")).toBe(true);
    expect(isWorkbenchRoute("tasks")).toBe(true);
    expect(isWorkbenchRoute("settings")).toBe(true);
    expect(isWorkbenchRoute("collection")).toBe(false);
    expect(isWorkbenchRoute("unknown")).toBe(false);
    expect(isWorkbenchRoute(1)).toBe(false);
  });

  it("selectWorkbenchLayout 从设置对象读取同一键", () => {
    const settings = {
      workbench_layout: { version: 1, route: "history", navWidth: 200, detailWidth: 280 },
    };
    expect(selectWorkbenchLayout(settings).route).toBe("history");
    expect(hasStoredWorkbenchLayout(settings)).toBe(true);
    expect(hasStoredWorkbenchLayout({})).toBe(false);
  });
});

// ── 呈现模式偏好（ADR-0013 / v1 → v2）────────────────────────────────────
//
// 底线：v1 老配置升级后界面不变（默认 global）、模式只控制呈现、写入串行不丢字段。

describe("workspacePresentation（v2）", () => {
  beforeEach(() => {
    __resetWorkbenchLayoutWritesForTests();
    // 后端写入返回「完整快照」：与真实 `update_settings` 语义一致，
    // 这样串行读-改-写用例才能验证字段没有被旧快照吞掉。
    bridge.updateSettings.mockImplementation(async (patch: Record<string, unknown>) => ({
      ...((useSettingsStore.getState().settings ?? {}) as Record<string, unknown>),
      ...patch,
    }));
  });

  afterEach(() => {
    useSettingsStore.setState({ settings: null });
    bridge.updateSettings.mockReset();
  });

  function seedLayout(layout: Record<string, unknown> | undefined): void {
    useSettingsStore.setState({ settings: { workbench_layout: layout } as never });
  }

  it("LYT-01/02：v1 配置迁移 v2，旧字段保留、模式补 global 且不算丢弃", () => {
    const result = normalizeWorkbenchLayout({
      version: 1,
      route: "tasks",
      projectId: "p1",
      detailOpen: false,
      navWidth: 264,
      detailWidth: 360,
    });
    expect(result.migrated).toBe(true);
    expect(result.source).toBe("settings");
    expect(result.dropped).toBe(0);
    expect(result.config).toEqual({
      version: WORKBENCH_LAYOUT_VERSION,
      route: "tasks",
      projectId: "p1",
      detailOpen: false,
      novelDetailOpen: false,
      navWidth: 264,
      detailWidth: 360,
      workspacePresentation: "global",
      workspaceNavCollapsed: false,
    });
  });

  it("LYT-03/04：v2 的 global / immersive 原样保留", () => {
    for (const presentation of ["global", "immersive"] as const) {
      const result = normalizeWorkbenchLayout({
        version: 2,
        route: "workspace",
        workspacePresentation: presentation,
      });
      expect(result.migrated).toBe(false);
      expect(result.config.workspacePresentation).toBe(presentation);
    }
  });

  it("LYT-05/06：非法枚举与错误类型回退 global，并计入 dropped", () => {
    for (const raw of ["Immersive", "", 1, true, {}, []]) {
      const result = normalizeWorkbenchLayout({
        version: 2,
        route: "workspace",
        workspacePresentation: raw,
      });
      expect(result.config.workspacePresentation).toBe("global");
      expect(result.dropped).toBeGreaterThan(0);
    }
  });

  it("有效沉浸态只由偏好 + 路由 + 已选项目三者共同派生", () => {
    expect(isEffectiveImmersive("immersive", "workspace", true)).toBe(true);
    // 离开 workspace（全局功能召回）自动失效，但偏好不变。
    expect(isEffectiveImmersive("immersive", "tasks", true)).toBe(false);
    // 无项目：不能进入沉浸，回退全局导航。
    expect(isEffectiveImmersive("immersive", "workspace", false)).toBe(false);
    // 偏好 global：即使停在项目里也保留全局导航。
    expect(isEffectiveImmersive("global", "workspace", true)).toBe(false);
  });

  it("LYT-07：setWorkbenchPresentation 只改模式，不动 route/项目/宽度", async () => {
    seedLayout({
      version: 2,
      route: "workspace",
      projectId: "p1",
      detailOpen: false,
      navWidth: 264,
      detailWidth: 360,
      workspacePresentation: "global",
      workspaceNavCollapsed: false,
    });
    await setWorkbenchPresentation("immersive");
    const layout = selectWorkbenchLayout(useSettingsStore.getState().settings);
    expect(layout.workspacePresentation).toBe("immersive");
    expect(layout.version).toBe(WORKBENCH_LAYOUT_VERSION);
    expect(layout.route).toBe("workspace");
    expect(layout.projectId).toBe("p1");
    expect(layout.detailOpen).toBe(false);
    expect(layout.navWidth).toBe(264);
    expect(layout.detailWidth).toBe(360);
  });

  it("LYT-08：连续模式与宽度写入串行落库，字段不互相覆盖", async () => {
    seedLayout({
      version: 1,
      route: "workspace",
      projectId: "p1",
      detailOpen: true,
      navWidth: 200,
      detailWidth: 304,
    });
    // 不 await 第一条，模拟用户快速连点模式按钮并同时拖动分栏。
    const first = setWorkbenchPresentation("immersive");
    const second = setWorkbenchNavWidth(240);
    await Promise.all([first, second]);
    const layout = selectWorkbenchLayout(useSettingsStore.getState().settings);
    expect(layout.workspacePresentation).toBe("immersive");
    expect(layout.navWidth).toBe(240);
    expect(layout.route).toBe("workspace");
    expect(layout.projectId).toBe("p1");
    expect(layout.detailOpen).toBe(true);
  });

  it("LYT-09：一次写入失败后，写入链仍可继续", async () => {
    seedLayout({ version: 2, route: "workspace", workspacePresentation: "global" });
    bridge.updateSettings.mockRejectedValueOnce(new Error("数据库繁忙"));
    await expect(setWorkbenchPresentation("immersive")).rejects.toThrow("数据库繁忙");
    // 失败不制造假成功：偏好仍是 global。
    expect(
      selectWorkbenchLayout(useSettingsStore.getState().settings).workspacePresentation,
    ).toBe("global");
    // 后续写入不被前一次失败毒化。
    await expect(setWorkbenchPresentation("immersive")).resolves.toBeUndefined();
    expect(
      selectWorkbenchLayout(useSettingsStore.getState().settings).workspacePresentation,
    ).toBe("immersive");
  });

  it("LYT-10：折叠偏好缺失补 false 不计数，非布尔回退并计入 dropped", () => {
    const legacy = normalizeWorkbenchLayout({ version: 2, route: "workspace" });
    expect(legacy.config.workspaceNavCollapsed).toBe(false);
    expect(legacy.dropped).toBe(0);

    const explicit = normalizeWorkbenchLayout({
      version: 2,
      route: "workspace",
      workspaceNavCollapsed: true,
    });
    expect(explicit.config.workspaceNavCollapsed).toBe(true);
    expect(explicit.dropped).toBe(0);

    const broken = normalizeWorkbenchLayout({
      version: 2,
      route: "workspace",
      workspaceNavCollapsed: "yes",
    });
    expect(broken.config.workspaceNavCollapsed).toBe(false);
    expect(broken.dropped).toBe(1);
  });

  it("LYT-11：setWorkbenchWorkspaceNavCollapsed 只改折叠字段", async () => {
    seedLayout({
      version: 2,
      route: "workspace",
      projectId: "p1",
      detailOpen: false,
      navWidth: 264,
      detailWidth: 360,
      workspacePresentation: "immersive",
      workspaceNavCollapsed: false,
    });
    await setWorkbenchWorkspaceNavCollapsed(true);
    const layout = selectWorkbenchLayout(useSettingsStore.getState().settings);
    expect(layout.workspaceNavCollapsed).toBe(true);
    expect(layout.workspacePresentation).toBe("immersive");
    expect(layout.route).toBe("workspace");
    expect(layout.projectId).toBe("p1");
    expect(layout.detailOpen).toBe(false);
    expect(layout.navWidth).toBe(264);
    expect(layout.detailWidth).toBe(360);
  });

  it("LYT-12：两档导航宽度是固定值，图标轨必须窄于展开档", () => {
    expect(WORKSPACE_NAV_WIDTH_RAIL).toBe(72);
    expect(WORKSPACE_NAV_WIDTH_EXPANDED).toBe(216);
    expect(WORKSPACE_NAV_WIDTH_RAIL).toBeLessThan(WORKSPACE_NAV_WIDTH_EXPANDED);
    // 折叠阈值必须落在两档之间（immersiveWorkspace.css 的 @container 阈值 128）。
    expect(WORKSPACE_NAV_WIDTH_RAIL).toBeLessThan(128);
    expect(WORKSPACE_NAV_WIDTH_EXPANDED).toBeGreaterThan(128);
  });

  it("小说专用上下文栏偏好默认收起，写入不影响通用 detailOpen", async () => {
    seedLayout({
      version: 2,
      route: "workspace",
      projectId: "p1",
      detailOpen: true,
      navWidth: 224,
      detailWidth: 320,
    });
    expect(defaultWorkbenchLayout().novelDetailOpen).toBe(false);
    expect(selectWorkbenchLayout(useSettingsStore.getState().settings).novelDetailOpen).toBe(false);
    await setWorkbenchNovelDetailOpen(true);
    const layout = selectWorkbenchLayout(useSettingsStore.getState().settings);
    expect(layout.novelDetailOpen).toBe(true);
    expect(layout.detailOpen).toBe(true);
    expect(layout.navWidth).toBe(224);
  });
});
