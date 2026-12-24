/**
 * @vitest-environment jsdom
 */
//! 应用中心行为测试：入口渲染、搜索/筛选、运行中真实数据源、添加、收藏、
//! 启动成功刷新最近使用、失败不刷新、删除确认、全部应用（不截断）、分区。
//! 后端命令全部 mock，store 用真实实例（共享状态语义）。

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { useNavigationStore } from "../../store/useNavigationStore";
import { useUiStore } from "../../store/useUiStore";
import { APP_ADD_KEY, APP_GRID_ORDER_KEY, clearAppGridOrder } from "../../lib/appGridOrder";
import {
  WorkbenchPageActiveContext,
  __resetWindowHostForTests,
  setWindowHostRole,
} from "../../lib/windowHost";
import AppsPanel from "./AppsPanel";
import {
  navCloseTargetWindows,
  navDeleteTarget,
  navKillTargetProcesses,
  navListTargets,
  navNavigate,
  navQuitTargetProcesses,
  navSaveTarget,
  navTargetRunningStates,
  navUpdateTarget,
  type NavTarget,
} from "../../lib/navigation";

vi.mock("../../lib/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/navigation")>();
  return {
    ...actual,
    navListTargets: vi.fn(async () => []),
    navBrowserGroupsList: vi.fn(async () => []),
    navTargetRunningStates: vi.fn(async () => ({})),
    navUpdateTarget: vi.fn(async () => {}),
    navNavigate: vi.fn(),
    navDeleteTarget: vi.fn(async () => {}),
    navCloseTargetWindows: vi.fn(async () => ({ requested: 0, closed: 0, stillOpen: [] })),
    navKillTargetProcesses: vi.fn(async () => ({ matched: 0, killed: 0, failedPids: [] })),
    navQuitTargetProcesses: vi.fn(async () => ({ processTotal: 0, processExited: 0, postedThreads: 0 })),
    navScanApps: vi.fn(async () => ({ apps: [], scanned_at: "", duration_ms: 0, counts: {} })),
    navSaveTarget: vi.fn(async () => null as never),
    navAllTaskLinks: vi.fn(async () => []),
    navAppIcon: vi.fn(async () => null),
  };
});

// 选择器有独立测试；这里只验证「添加应用」能打开独立配置模式。
vi.mock("../navigation/AppPicker", () => ({
  default: ({ standalone }: { standalone?: boolean }) => (
    <div role="dialog" aria-label={standalone ? "添加应用与快捷方式" : "选择关联目标"} />
  ),
}));

// 卡片复用实际网址看板；图标的获取与缓存有独立测试。
vi.mock("../ui/WebsiteFavicon", () => ({
  default: () => null,
  refreshWebsiteFavicon: vi.fn(async () => undefined),
}));

function targetFix(extra: Partial<NavTarget> = {}): NavTarget {
  return {
    id: "target-obs",
    display_name: "Obsidian",
    target_type: "application",
    app_key: "obsidian",
    exe_path: "C:\\Program Files\\Obsidian\\Obsidian.exe",
    launch_args: "",
    working_dir: "",
    app_user_model_id: "",
    url: "",
    path: "",
    agent_source_id: "",
    agent_session_id: "",
    window_title_hint: "",
    icon: "",
    category: "dev",
    favorite: false,
    hidden: false,
    last_used_at: null,
    use_count: 0,
    created_at: "2026-11-04T00:00:00Z",
    updated_at: "2026-11-04T00:00:00Z",
    ...extra,
  };
}

function seed(targets: NavTarget[]) {
  vi.mocked(navListTargets).mockResolvedValue(targets);
  useNavigationStore.setState({
    targets,
    targetsLoaded: true,
    targetsError: null,
    browserGroups: [],
    browserGroupsLoaded: true,
    browserGroupsError: null,
    scan: null,
    scanning: false,
    scanError: null,
    loadTaskLinks: vi.fn(async () => "ok" as const),
  });
  useUiStore.setState({ toast: null, toasts: [], tab: "apps", appsAddRequest: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  clearAppGridOrder();
});

afterEach(() => {
  cleanup();
  clearAppGridOrder();
  __resetWindowHostForTests();
});

describe("AppsPanel 应用与网址工作台", () => {
  it("默认同屏显示应用和网址，切换范围和搜索都复用同一个页面", () => {
    seed([
      targetFix(),
      targetFix({ id: "docs", target_type: "url", display_name: "团队文档", url: "https://example.com/docs" }),
    ]);
    render(<AppsPanel />);
    expect(screen.getByRole("heading", { name: "应用与网址" })).toBeTruthy();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开 团队文档" })).toBeTruthy();

    const search = screen.getByLabelText("搜索应用或网址");
    expect(search.closest(".apps-body")).toBeNull();
    expect(search.closest(".apps-launcher-search")?.querySelector(".apps-launcher-refresh"))
      .toHaveProperty("tagName", "BUTTON");
    expect(search.closest(".apps-launcher-search-row")?.nextElementSibling?.classList.contains("apps-body")).toBe(true);
    fireEvent.change(search, { target: { value: "example.com/docs" } });
    expect(screen.queryByRole("button", { name: "启动 Obsidian" })).toBeNull();
    expect(screen.queryByRole("button", { name: "打开 团队文档" })).toBeNull();
    fireEvent.change(search, { target: { value: "团队文档" } });
    expect(screen.getByRole("button", { name: "打开 团队文档" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "全部网址" }));
    expect(screen.getByLabelText("搜索应用或网址")).toBe(search);
    expect(screen.getByRole("button", { name: "打开 团队文档" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    fireEvent.click(screen.getByRole("button", { name: "全部应用" }));
    expect(screen.queryByRole("button", { name: "打开 团队文档" })).toBeNull();
    expect(screen.getByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
  });

  it("顶部标题/副标题与添加入口；点击添加打开独立配置选择器", async () => {
    seed([targetFix()]);
    render(<AppsPanel />);
    expect(screen.getByRole("heading", { name: "应用与网址" })).toBeTruthy();
    expect(screen.getByText("1 个应用 · 0 个网址")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "添加应用" })[0]);
    expect(await screen.findByRole("dialog", { name: "添加应用与快捷方式" })).toBeTruthy();
  });

  it("胶囊添加意图只消费一次：打开添加页并清除，取消/重新挂载不会自动重开", async () => {
    seed([targetFix()]);
    useUiStore.setState({ appsAddRequest: { token: 1 } });
    render(<AppsPanel />);
    expect(await screen.findByRole("dialog", { name: "添加应用与快捷方式" })).toBeTruthy();
    expect(useUiStore.getState().appsAddRequest).toBeNull();

    // 取消/返回后重新挂载：没有新意图就不再自动打开。
    cleanup();
    render(<AppsPanel />);
    expect(screen.queryByRole("dialog", { name: "添加应用与快捷方式" })).toBeNull();
  });

  it("正在查看网址时也能消费工作台的添加应用请求", async () => {
    seed([targetFix()]);
    render(<AppsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "全部网址" }));
    expect(screen.queryByRole("button", { name: "启动 Obsidian" })).toBeNull();

    act(() => useUiStore.setState({ appsAddRequest: { token: 2 } }));
    expect(await screen.findByRole("dialog", { name: "添加应用与快捷方式" })).toBeTruthy();
    expect(useUiStore.getState().appsAddRequest).toBeNull();
  });

  it("展示全部已配置应用（不受胶囊 6–7 个容量限制），添加入口只在顶部保留一处", () => {
    seed(
      Array.from({ length: 9 }, (_, i) =>
        targetFix({ id: `t-${i}`, app_key: `app-${i}`, display_name: `应用 ${i}` }),
      ),
    );
    render(<AppsPanel />);
    expect(document.querySelectorAll(".apps-tile")).toHaveLength(9);
    // 网格末尾不再有重复的添加卡片，只保留顶部主操作
    expect(document.querySelector(".apps-tile-add")).toBeNull();
    expect(screen.getAllByRole("button", { name: "添加应用" })).toHaveLength(1);
  });

  it("无任何应用时保留空态添加引导，不渲染空网格", async () => {
    seed([]);
    render(<AppsPanel />);
    expect(document.querySelector(".apps-grid")).toBeNull();
    expect(screen.getByText(/还没有配置应用/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "添加应用" })).toHaveLength(2);

    fireEvent.click(screen.getByText(/还没有配置应用/).parentElement!.querySelector("button")!);
    expect(await screen.findByRole("dialog", { name: "添加应用与快捷方式" })).toBeTruthy();
  });

  it("应用卡片保留搜索相关性排序，不被收藏置顶覆盖", () => {
    seed([
      targetFix({ id: "file", display_name: "文件工具", exe_path: "C:\\Tools\\decode.exe", favorite: true }),
      targetFix({ id: "alias", display_name: "编辑器", exe_path: "C:\\Tools\\Code.exe" }),
      targetFix({ id: "display", display_name: "工具 Code", exe_path: "C:\\Tools\\cc.exe" }),
    ]);
    render(<AppsPanel />);
    fireEvent.change(screen.getByLabelText("搜索应用或网址"), { target: { value: "code" } });
    expect(screen.getAllByRole("button", { name: /^启动 / }).map((button) => button.getAttribute("aria-label")))
      .toEqual(["启动 工具 Code", "启动 编辑器", "启动 文件工具"]);
  });

  it("搜索按名称即时过滤、可清除；无已配置匹配时自动进入本机扫描兜底", async () => {
    seed([
      targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian" }),
      targetFix({ id: "b", app_key: "code", display_name: "VS Code", favorite: true }),
    ]);
    const originalLoadApps = useNavigationStore.getState().loadApps;
    const loadApps = vi.fn(async () => {
      useNavigationStore.setState({ scanning: true, scanError: null, scanCancelled: false });
      return "stale" as const;
    });
    useNavigationStore.setState({ loadApps });
    try {
      render(<AppsPanel />);
      fireEvent.change(screen.getByLabelText("搜索应用或网址"), { target: { value: "code" } });
      expect(screen.queryByText("Obsidian")).toBeNull();
      expect(screen.getByText("VS Code")).toBeTruthy();

      fireEvent.change(screen.getByLabelText("搜索应用或网址"), { target: { value: "zzz" } });
      // 无已配置匹配：空态换成扫描兜底区并自动发起首扫（不要求点击）
      expect(await screen.findByRole("region", { name: "本机应用扫描" })).toBeTruthy();
      await waitFor(() => expect(loadApps).toHaveBeenCalledTimes(1));
      expect(await screen.findByText("正在扫描本机应用…")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
      expect(screen.getByText("Obsidian")).toBeTruthy();
    } finally {
      useNavigationStore.setState({ loadApps: originalLoadApps, scanning: false, scanError: null });
    }
  });

  it("分类筛选作用于全部视图，且可与收藏筛选叠加", () => {
    seed([
      targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian", category: "dev" }),
      targetFix({ id: "b", app_key: "chrome", display_name: "Chrome", category: "browser", favorite: true }),
      targetFix({
        id: "c",
        app_key: "code",
        display_name: "VS Code",
        category: "dev",
        favorite: true,
        exe_path: "C:////Apps////Code.exe",
      }),
    ]);
    render(<AppsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "分类：开发" }));
    // 后端保存的原始 key 仍用于筛选，但界面不能直接露出英文 key。
    expect(screen.getByRole("button", { name: "分类：开发" }).textContent).toContain("开发");
    const categoryIcon = screen.getByRole("button", { name: "分类：开发" }).querySelector("svg");
    expect(categoryIcon?.getAttribute("aria-hidden")).toBe("true");
    expect(document.querySelector(".apps-result-title > svg")?.getAttribute("class")).toBe(categoryIcon?.getAttribute("class"));
    expect(screen.queryByRole("button", { name: "分类：dev" })).toBeNull();
    expect(screen.getByText("Obsidian")).toBeTruthy();
    expect(screen.getByText("VS Code")).toBeTruthy();
    expect(screen.queryByText("Chrome")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "收藏" }));
    expect(screen.getByText("Chrome")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "分类：开发" }));
    expect(screen.queryByText("Obsidian")).toBeNull();
    expect(screen.queryByText("Chrome")).toBeNull();
    expect(screen.getByText("VS Code")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "分类：开发" }));
    expect(screen.getByRole("button", { name: "全部应用" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Obsidian")).toBeTruthy();
    expect(screen.getByText("Chrome")).toBeTruthy();

    // 分类与搜索叠加：分类内的搜索只保留命中项
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    fireEvent.click(screen.getByRole("button", { name: "分类：开发" }));
    fireEvent.change(screen.getByLabelText("搜索应用或网址"), { target: { value: "Obs" } });
    expect(screen.getByText("Obsidian")).toBeTruthy();
    expect(screen.queryByText("VS Code")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    expect(screen.getByText("Obsidian")).toBeTruthy();
    expect(screen.getByText("Chrome")).toBeTruthy();
  });

  it("收藏筛选只显示收藏项；收藏操作调用后端并刷新共享清单", async () => {
    seed([
      targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian" }),
      targetFix({ id: "b", app_key: "code", display_name: "VS Code", favorite: true }),
    ]);
    render(<AppsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "收藏 Obsidian" }));
    await waitFor(() =>
      expect(navUpdateTarget).toHaveBeenCalledWith("a", { favorite: true }),
    );

    fireEvent.click(screen.getByRole("button", { name: "收藏" }));
    expect(screen.queryByText("Obsidian")).toBeNull();
    expect(screen.getByText("VS Code")).toBeTruthy();
    await waitFor(() => expect(navListTargets).toHaveBeenCalledWith(true));
  });

  it("默认视图按收藏 → 运行中 → 其余置顶，与胶囊应用面板一致", async () => {
    seed([
      targetFix({ id: "a", app_key: "zeta", display_name: "Zeta 运行" }),
      targetFix({ id: "b", app_key: "alpha", display_name: "Alpha 普通" }),
      targetFix({ id: "c", app_key: "beta", display_name: "Beta 收藏", favorite: true }),
      targetFix({ id: "d", app_key: "gamma", display_name: "Gamma 托盘" }),
    ]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({
      a: "has_window",
      d: "process_only",
      b: "not_running",
      c: "not_running",
    });
    render(<AppsPanel />);

    await waitFor(() => {
      const names = Array.from(document.querySelectorAll(".apps-tile-name")).map((el) => el.textContent);
      expect(names).toEqual(["Beta 收藏", "Gamma 托盘", "Zeta 运行", "Alpha 普通"]);
    });
  });

  it("「运行中」使用后端真实状态快照，不靠使用次数推断", async () => {
    const a = targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian" });
    const b = targetFix({ id: "b", app_key: "code", display_name: "VS Code", use_count: 9 });
    seed([a, b]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({ a: "has_window", b: "not_running" });
    render(<AppsPanel />);

    await waitFor(() =>
      expect(navTargetRunningStates).toHaveBeenCalledWith(["a", "b"]),
    );
    fireEvent.click(screen.getByRole("button", { name: "运行中" }));
    expect(screen.getByText("Obsidian")).toBeTruthy();
    expect(screen.queryByText("VS Code")).toBeNull();
  });

  it("启动成功才刷新最近使用；失败显示真实原因且不刷新", async () => {
    const t = targetFix();
    seed([t]);
    vi.mocked(navNavigate).mockResolvedValueOnce({
      success: false,
      requested_action: "focus",
      actual_action: null,
      fallback_used: false,
      target_id: t.id,
      reason: "程序路径不存在",
      verification_level: "none",
    });
    render(<AppsPanel />);
    fireEvent.click(screen.getAllByRole("button", { name: "启动 Obsidian" })[0]);
    await waitFor(() => expect(navNavigate).toHaveBeenCalledWith("target-obs"));
    await waitFor(() =>
      expect(useUiStore.getState().toast?.message ?? "").toContain("程序路径不存在"),
    );
    // 失败不得刷新「最近使用」
    expect(navListTargets).not.toHaveBeenCalledWith(true);

    vi.mocked(navNavigate).mockResolvedValueOnce({
      success: true,
      requested_action: "focus",
      actual_action: "focus_window",
      fallback_used: false,
      target_id: t.id,
      verification_level: "window-confirmed",
    });
    fireEvent.click(screen.getAllByRole("button", { name: "启动 Obsidian" })[0]);
    await waitFor(() => expect(navListTargets).toHaveBeenCalledWith(true));
  });

  it("网址只出现在网址看板，文件快捷方式保留，Agent 会话不进入此页", () => {
    seed([
      targetFix({ id: "app", app_key: "obsidian", display_name: "Obsidian" }),
      targetFix({
        id: "url",
        target_type: "url",
        app_key: "url-key",
        display_name: "团队文档",
        url: "https://example.com",
      }),
      targetFix({
        id: "folder",
        target_type: "directory",
        app_key: "folder-key",
        display_name: "项目目录",
        path: "D:\\Projects",
      }),
      targetFix({
        id: "agent",
        target_type: "agent_session",
        app_key: "agent-key",
        display_name: "会话 A",
      }),
    ]);
    render(<AppsPanel />);
    const shortcuts = screen.getByRole("region", { name: "文件快捷方式" });
    expect(within(shortcuts).getByText("项目目录")).toBeTruthy();
    expect(within(shortcuts).queryByText("团队文档")).toBeNull();
    expect(screen.getAllByText("团队文档")).toHaveLength(1);
    expect(screen.queryByText("会话 A")).toBeNull();
  });

  it("收藏和最近打开跨类型，应用运行中视图只列应用", async () => {
    const opened = "2026-12-01T00:00:00Z";
    seed([
      targetFix({ favorite: true, last_used_at: opened }),
      targetFix({ id: "docs", target_type: "url", display_name: "团队文档", url: "https://example.com/docs", favorite: true }),
      targetFix({ id: "guide", target_type: "url", display_name: "使用指南", url: "https://example.com/guide", last_used_at: opened }),
    ]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({ "target-obs": "has_window" });
    render(<AppsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "收藏" }));
    expect(screen.getByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开 团队文档" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "打开 使用指南" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "最近打开" }));
    expect(screen.getByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开 使用指南" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "打开 团队文档" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "运行中" }));
    expect(await screen.findByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "打开 使用指南" })).toBeNull();
  });

  it("编辑配置在页内展开（无弹窗），保存后刷新共享清单", async () => {
    seed([targetFix()]);
    render(<AppsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /编辑配置/ }));

    const form = await screen.findByRole("region", { name: "编辑应用配置" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(form.textContent).toContain(targetFix().exe_path);

    fireEvent.change(screen.getByLabelText("显示名称"), { target: { value: "Obsidian 笔记" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(navUpdateTarget).toHaveBeenCalledWith(
        "target-obs",
        expect.objectContaining({ display_name: "Obsidian 笔记" }),
      ),
    );
    await waitFor(() => expect(navListTargets).toHaveBeenCalledWith(true));
    expect(screen.queryByRole("region", { name: "编辑应用配置" })).toBeNull();
  });

  it.each(["Beta", "Obsidian"])("旧 Obsidian 保存回包不关闭当前 %s 编辑草稿", async (destination) => {
    seed([targetFix(), targetFix({ id: "target-beta", display_name: "Beta", app_key: "beta", exe_path: "C:/Beta.exe" })]);
    let complete!: () => void;
    vi.mocked(navUpdateTarget).mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve; }));
    render(<AppsPanel />);
    async function edit(name: string) {
      fireEvent.click(screen.getByRole("button", { name: `更多操作：${name}` }));
      fireEvent.click(await screen.findByRole("menuitem", { name: /编辑配置/ }));
    }

    await edit("Obsidian");
    fireEvent.change(screen.getByLabelText("显示名称"), { target: { value: "Obsidian 待保存" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(navUpdateTarget).toHaveBeenCalledExactlyOnceWith(
      "target-obs", expect.objectContaining({ display_name: "Obsidian 待保存" }),
    );

    await edit("Beta");
    const discard = await screen.findByRole("dialog", { name: /放弃未保存的更改/ });
    fireEvent.click(within(discard).getByRole("button", { name: "放弃更改" }));
    await screen.findByRole("heading", { name: "编辑「Beta」" });
    if (destination === "Obsidian") await edit("Obsidian");
    await screen.findByRole("heading", { name: `编辑「${destination}」` });
    fireEvent.change(screen.getByLabelText("显示名称"), { target: { value: "新会话草稿" } });
    const readsBeforeSaveReply = vi.mocked(navListTargets).mock.calls.length;

    await act(async () => complete());

    expect(vi.mocked(navListTargets).mock.calls.length).toBeGreaterThan(readsBeforeSaveReply);
    expect((screen.getByLabelText("显示名称") as HTMLInputElement).value).toBe("新会话草稿");
    expect(navUpdateTarget).toHaveBeenCalledTimes(1);
  });

  it("有未保存更改时点「添加应用」先确认，不静默丢弃输入", async () => {
    seed([targetFix()]);
    render(<AppsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /编辑配置/ }));
    fireEvent.change(screen.getByLabelText("显示名称"), { target: { value: "改名后" } });

    fireEvent.click(screen.getAllByRole("button", { name: "添加应用" })[0]);
    const dialog = await screen.findByRole("dialog", { name: /放弃未保存的更改/ });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect((screen.getByLabelText("显示名称") as HTMLInputElement).value).toBe("改名后");
  });

  it("隐藏目标不出现在应用中心；删除需确认并同步共享清单", async () => {
    seed([
      targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian" }),
      targetFix({ id: "h", app_key: "hidden", display_name: "已隐藏应用", hidden: true }),
    ]);
    render(<AppsPanel />);
    expect(screen.queryByText("已隐藏应用")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /从快捷列表删除/ }));
    expect(navDeleteTarget).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("dialog", { name: /删除「Obsidian」/ });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(navDeleteTarget).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(navListTargets).toHaveBeenCalledWith(true));
  });

  it("直接 X 删除是启动的并列按钮：不启动、需确认、取消不调用后端", async () => {
    seed([targetFix()]);
    render(<AppsPanel />);

    const del = screen.getByRole("button", { name: "从快捷列表删除 Obsidian" });
    // 删除按钮与启动主区域同级，内部不再嵌套按钮
    expect(del.closest(".apps-tile")?.querySelector(".apps-tile-main")).toBeTruthy();
    expect(del.querySelector("button")).toBeNull();
    // 不占布局宽度：直接挂在卡片根节点上，而不是收藏/更多所在的布局流里，
    // 因此名称可用宽度与没有删除按钮时一致
    expect(del.parentElement?.className).toContain("apps-tile");
    expect(del.closest(".apps-tile-actions")).toBeNull();
    expect(
      document.querySelector(".apps-tile-actions")?.querySelectorAll("button"),
    ).toHaveLength(2);

    fireEvent.click(del);
    expect(navNavigate).not.toHaveBeenCalled();
    expect(navDeleteTarget).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("dialog", { name: /删除「Obsidian」/ });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(navDeleteTarget).not.toHaveBeenCalled();
    expect(screen.getByText("Obsidian")).toBeTruthy();
  });

  it("直接 X 删除失败保留条目并给出原因", async () => {
    seed([targetFix()]);
    vi.mocked(navDeleteTarget).mockRejectedValueOnce(new Error("database is locked"));
    render(<AppsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "从快捷列表删除 Obsidian" }));
    const dialog = await screen.findByRole("dialog", { name: /删除「Obsidian」/ });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() => expect(navDeleteTarget).toHaveBeenCalledWith("target-obs"));
    await waitFor(() =>
      expect(useUiStore.getState().toast?.message ?? "").toContain("删除失败"),
    );
    expect(screen.getByText("Obsidian")).toBeTruthy();
  });

  it.each([
    { outcome: "success", editorName: "Obsidian", shouldClose: true },
    { outcome: "missing", editorName: "Obsidian", shouldClose: true },
    { outcome: "error", editorName: "Obsidian", shouldClose: false },
    { outcome: "cancel", editorName: "Obsidian", shouldClose: false },
    { outcome: "success", editorName: "Beta", shouldClose: false },
  ])("删除 Obsidian（$outcome）仅关闭已不存在的对象编辑器（$editorName）", async (
    { outcome, editorName, shouldClose },
  ) => {
    seed([targetFix(), targetFix({ id: "target-beta", display_name: "Beta", app_key: "beta", exe_path: "C:/Beta.exe" })]);
    render(<AppsPanel />);

    fireEvent.click(screen.getByRole("button", { name: `更多操作：${editorName}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /编辑配置/ }));
    fireEvent.change(screen.getByLabelText("显示名称"), { target: { value: "保留的草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "从快捷列表删除 Obsidian" }));
    const dialog = await screen.findByRole("dialog", { name: /删除「Obsidian」/ });

    const draftWarning = /该目标未保存的编辑也会丢失/;
    if (editorName === "Obsidian") expect(dialog.textContent).toMatch(draftWarning);
    else expect(dialog.textContent).not.toMatch(draftWarning);
    if (outcome === "missing") {
      vi.mocked(navDeleteTarget).mockRejectedValueOnce({ code: "NOT_FOUND", message: "快捷目标不存在" });
    } else if (outcome === "error") {
      vi.mocked(navDeleteTarget).mockRejectedValueOnce(new Error("database is locked"));
    }
    if (outcome === "success" || outcome === "missing") {
      vi.mocked(navListTargets).mockRejectedValueOnce(new Error("ipc broken"));
    }
    fireEvent.click(within(dialog).getByRole("button", { name: outcome === "cancel" ? "取消" : "删除" }));

    if (outcome === "cancel") {
      expect(navDeleteTarget).not.toHaveBeenCalled();
    } else if (outcome === "error") {
      await waitFor(() => expect(useUiStore.getState().toast?.message).toContain("删除失败"));
      expect(screen.getByRole("dialog", { name: /删除「Obsidian」/ })).toBeTruthy();
    } else {
      await waitFor(() => expect(useUiStore.getState().toast?.message).toContain("刷新失败"));
      expect(screen.queryByRole("button", { name: "从快捷列表删除 Obsidian" })).toBeNull();
    }
    if (shouldClose) {
      expect(screen.queryByRole("region", { name: "编辑应用配置" })).toBeNull();
    } else {
      expect((screen.getByLabelText("显示名称") as HTMLInputElement).value).toBe("保留的草稿");
    }
  });

  it("删除成功但刷新失败：提示部分成功，不误报删除失败", async () => {
    seed([targetFix()]);
    vi.mocked(navDeleteTarget).mockResolvedValueOnce(undefined);
    vi.mocked(navListTargets).mockRejectedValueOnce(new Error("ipc broken"));
    render(<AppsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "从快捷列表删除 Obsidian" }));
    const dialog = await screen.findByRole("dialog", { name: /删除「Obsidian」/ });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() =>
      expect(useUiStore.getState().toast?.message ?? "").toContain("目标已删除，但关联列表刷新失败"),
    );
    expect(useUiStore.getState().toast?.kind).toBe("warning");
    expect(useUiStore.getState().toast?.message ?? "").not.toContain("删除失败");
    // 删除已成功：本地隐藏，不因刷新失败把条目显示回来
    expect(screen.queryByText("Obsidian")).toBeNull();
  });

  it("单行卡片：真实图标、收藏与更多并列，均不触发启动；菜单保留三项操作", async () => {
    seed([targetFix()]);
    render(<AppsPanel />);

    const main = screen.getByRole("button", { name: "启动 Obsidian" });
    expect(screen.getAllByRole("button", { name: "启动 Obsidian" })).toHaveLength(1);
    expect(main.querySelector(".app-icon")).toBeTruthy();
    // 卡片内并列四个按钮：启动主区域 / 收藏 / 更多 / 直接删除（不嵌套）
    expect(document.querySelector(".apps-tile")?.querySelectorAll("button")).toHaveLength(4);
    expect(document.querySelector(".apps-tile-main")?.querySelector("button")).toBeNull();
    expect(screen.queryByLabelText("启动 / 聚焦窗口")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "收藏 Obsidian" }));
    expect(navNavigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    expect(await screen.findByRole("menuitem", { name: /编辑配置/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /隐藏/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /从快捷列表删除/ })).toBeTruthy();
    expect(navNavigate).not.toHaveBeenCalled();
  });

  it("菜单展开时卡片保持 menu-open 状态，关闭后恢复", async () => {
    seed([targetFix()]);
    render(<AppsPanel />);
    const more = screen.getByRole("button", { name: "更多操作：Obsidian" });
    fireEvent.click(more);
    await waitFor(() => expect(more.getAttribute("aria-expanded")).toBe("true"));
    expect(document.querySelector(".apps-tile.is-menu-open")).toBeTruthy();

    // 选中菜单项后菜单关闭，卡片状态复位（不触发启动）
    fireEvent.click(await screen.findByRole("menuitem", { name: /编辑配置/ }));
    await waitFor(() => expect(document.querySelector(".apps-tile.is-menu-open")).toBeNull());
    expect(navNavigate).not.toHaveBeenCalled();
  });

  it("启动进行中主按钮禁用，重复点击不会重复提交", async () => {
    const t = targetFix();
    seed([t]);
    let resolveNavigate!: (value: {
      success: boolean;
      requested_action: string;
      actual_action: string | null;
      fallback_used: boolean;
      target_id: string;
      verification_level: string;
    }) => void;
    vi.mocked(navNavigate).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveNavigate = resolve;
      }) as ReturnType<typeof navNavigate>,
    );
    render(<AppsPanel />);

    const main = screen.getByRole("button", { name: "启动 Obsidian" }) as HTMLButtonElement;
    fireEvent.click(main);
    await waitFor(() => expect(main.disabled).toBe(true));
    fireEvent.click(main);
    expect(navNavigate).toHaveBeenCalledTimes(1);
    expect(navNavigate).toHaveBeenCalledWith(t.id);

    resolveNavigate({
      success: true,
      requested_action: "focus",
      actual_action: "focus_window",
      fallback_used: false,
      target_id: t.id,
      verification_level: "window-confirmed",
    });
    await waitFor(() => expect(main.disabled).toBe(false));
    expect(navNavigate).toHaveBeenCalledTimes(1);
  });

  it("超长名称保留在同一张单行卡片内，不破坏结构", () => {
    const longName = "这是一个非常非常非常长的应用名称用于验证省略与不换行";
    seed([targetFix({ display_name: longName })]);
    render(<AppsPanel />);
    const tile = document.querySelector(".apps-tile") as HTMLElement;
    expect(tile.querySelector(".apps-tile-name")?.textContent).toBe(longName);
    expect(tile.querySelectorAll("button")).toHaveLength(4);
  });

  it("hover 未截断的名称不挂 data-tip，不会把 exe 路径弹成浮层", () => {
    seed([targetFix()]);
    render(<AppsPanel />);
    const main = screen.getByRole("button", { name: "启动 Obsidian" });
    expect(main.dataset.tip).toBeUndefined();

    fireEvent.mouseEnter(main);
    // 名称完整可见时完全不弹提示；即使弹出也绝不能是 exe 路径
    expect(main.dataset.tip).toBeUndefined();
    expect(main.getAttribute("data-tip") ?? "").not.toContain(".exe");

    fireEvent.mouseLeave(main);
    expect(main.dataset.tip).toBeUndefined();
  });

  it("名称被省略号截断时，hover/focus 只提示应用名而不是 exe 路径", () => {
    seed([targetFix({ display_name: "超长应用名称用于验证省略" })]);
    render(<AppsPanel />);
    const main = screen.getByRole("button", { name: "启动 超长应用名称用于验证省略" });
    const name = main.querySelector(".apps-tile-name") as HTMLElement;
    // jsdom 不做真实排版，直接注入「已截断」的滚动宽/可见宽
    Object.defineProperty(name, "scrollWidth", { configurable: true, value: 220 });
    Object.defineProperty(name, "clientWidth", { configurable: true, value: 80 });

    fireEvent.mouseEnter(main);
    expect(main.dataset.tip).toBe("超长应用名称用于验证省略");
    expect(main.dataset.tip).not.toContain("Obsidian.exe");

    fireEvent.mouseLeave(main);
    expect(main.dataset.tip).toBeUndefined();

    main.focus();
    expect(main.dataset.tip).toBe("超长应用名称用于验证省略");
    main.blur();
    expect(main.dataset.tip).toBeUndefined();
  });

  it("清单加载失败显示错误与重试，不伪装成空列表", async () => {
    useNavigationStore.setState({
      targets: [],
      targetsLoaded: true,
      targetsError: "IPC 读取失败",
      scan: null,
      scanning: false,
      scanError: null,
    });
    render(<AppsPanel />);
    expect(screen.getByRole("alert").textContent).toContain("应用清单加载失败：IPC 读取失败");
    expect(screen.queryByText(/还没有配置应用/)).toBeNull();
  });

  it("窗口已打开时卡片直接提供关闭按钮（高频直连），菜单不再重复该项", async () => {
    seed([targetFix()]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({ "target-obs": "has_window" });
    vi.mocked(navCloseTargetWindows).mockResolvedValue({
      requested: 1,
      closed: 1,
      stillOpen: [],
    });
    render(<AppsPanel />);
    // 徽标刷新拿到 has_window 后卡片操作区才出现关闭按钮
    await waitFor(() =>
      expect(screen.getByText("窗口已打开")).toBeTruthy(),
    );

    const closeBtn = screen.getByRole("button", { name: "关闭 Obsidian 的窗口" });
    expect(closeBtn.closest(".apps-tile-actions")).toBeTruthy();
    // 与启动主区域并列的独立按钮，不嵌套、不冒泡触发启动
    expect(closeBtn.querySelector("button")).toBeNull();

    fireEvent.click(closeBtn);
    expect(navNavigate).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(navCloseTargetWindows).toHaveBeenCalledWith("target-obs"),
    );
    await waitFor(() =>
      expect(useUiStore.getState().toast?.message ?? "").toContain("已关闭「Obsidian」的 1 个窗口"),
    );
    expect(useUiStore.getState().toast?.kind).toBe("success");
    // 关闭后刷新运行态快照，徽标随之更新
    await waitFor(() => expect(navTargetRunningStates).toHaveBeenCalled());

    // 菜单里不再有关闭窗口（已上卡片），但保留破坏性的结束进程入口
    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    expect(await screen.findByRole("menuitem", { name: /编辑配置/ })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /关闭窗口/ })).toBeNull();
    expect(screen.getByRole("menuitem", { name: /结束进程/ })).toBeTruthy();
  });

  it("后台进程（process_only）没有窗口可关：卡片无关闭按钮，菜单提供结束进程", async () => {
    seed([targetFix()]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({ "target-obs": "process_only" });
    render(<AppsPanel />);
    await waitFor(() => expect(screen.getByText("后台运行")).toBeTruthy());

    expect(screen.queryByRole("button", { name: "关闭 Obsidian 的窗口" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    expect(await screen.findByRole("menuitem", { name: /编辑配置/ })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /关闭窗口/ })).toBeNull();
    expect(screen.getByRole("menuitem", { name: /结束进程/ })).toBeTruthy();
    expect(navNavigate).not.toHaveBeenCalled();
  });

  it("应用仍在等待确认（stillOpen）时如实提示 warning，不虚报全部关闭", async () => {
    seed([targetFix()]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({ "target-obs": "has_window" });
    vi.mocked(navCloseTargetWindows).mockResolvedValue({
      requested: 2,
      closed: 1,
      stillOpen: ["未保存 - 记事本"],
    });
    render(<AppsPanel />);
    await waitFor(() => expect(screen.getByText("窗口已打开")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "关闭 Obsidian 的窗口" }));

    await waitFor(() =>
      expect(useUiStore.getState().toast?.kind).toBe("warning"),
    );
    expect(useUiStore.getState().toast?.message ?? "").toContain("还有 1 个窗口未关闭");
  });

  it("结束进程是破坏性动作：菜单选择后需确认，取消不调用后端", async () => {
    seed([targetFix()]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({ "target-obs": "has_window" });
    render(<AppsPanel />);
    await waitFor(() => expect(screen.getByText("窗口已打开")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /结束进程/ }));

    expect(navKillTargetProcesses).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: /强制结束「Obsidian」的进程/ });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(navKillTargetProcesses).not.toHaveBeenCalled();
  });

  it("确认结束进程后调用后端并按结果提示，部分失败如实 warning", async () => {
    seed([targetFix()]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({ "target-obs": "process_only" });
    vi.mocked(navKillTargetProcesses).mockResolvedValue({
      matched: 3,
      killed: 2,
      failedPids: [4321],
    });
    render(<AppsPanel />);
    await waitFor(() => expect(screen.getByText("后台运行")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /结束进程/ }));
    const dialog = await screen.findByRole("dialog", { name: /强制结束「Obsidian」的进程/ });
    fireEvent.click(within(dialog).getByRole("button", { name: "结束进程" }));

    await waitFor(() =>
      expect(navKillTargetProcesses).toHaveBeenCalledWith("target-obs"),
    );
    await waitFor(() =>
      expect(useUiStore.getState().toast?.kind).toBe("warning"),
    );
    expect(useUiStore.getState().toast?.message ?? "").toContain("1 个进程结束失败");
    // 结束后刷新运行态快照
    await waitFor(() => expect(navTargetRunningStates).toHaveBeenCalled());
  });

  it("菜单提供「退出应用」（WM_QUIT 优雅档，无需确认），未完全退出如实提示", async () => {
    seed([targetFix()]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({ "target-obs": "process_only" });
    vi.mocked(navQuitTargetProcesses).mockResolvedValue({
      processTotal: 2,
      processExited: 1,
      postedThreads: 3,
    });
    render(<AppsPanel />);
    await waitFor(() => expect(screen.getByText("后台运行")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    // 退出应用排在结束进程之前（优雅档优先），且不弹确认
    const quitItem = await screen.findByRole("menuitem", { name: /退出应用/ });
    expect(
      screen.getByRole("menuitem", { name: /结束进程/ }).compareDocumentPosition(quitItem) &
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    fireEvent.click(quitItem);

    await waitFor(() =>
      expect(navQuitTargetProcesses).toHaveBeenCalledWith("target-obs"),
    );
    await waitFor(() => expect(useUiStore.getState().toast?.kind).toBe("warning"));
    expect(useUiStore.getState().toast?.message ?? "").toContain("未完全退出（1/2）");
    expect(navKillTargetProcesses).not.toHaveBeenCalled();
    // 退出后刷新运行态快照
    await waitFor(() => expect(navTargetRunningStates).toHaveBeenCalled());
  });

  it("启动成功后安排两次有界补查：慢启动应用窗口晚于返回出现也能跟上状态", async () => {
    vi.useFakeTimers();
    try {
      const t = targetFix();
      seed([t]);
      vi.mocked(navNavigate).mockResolvedValueOnce({
        success: true,
        requested_action: "launch",
        actual_action: "launch",
        fallback_used: false,
        target_id: t.id,
        verification_level: "window-confirmed",
      });
      render(<AppsPanel />);
      await act(async () => {
        fireEvent.click(screen.getAllByRole("button", { name: "启动 Obsidian" })[0]);
      });
      // 启动流程内的首次运行态查询已完成
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const before = vi.mocked(navTargetRunningStates).mock.calls.length;
      expect(before).toBeGreaterThanOrEqual(1);

      // +2.5s 第一次补查
      await act(async () => {
        vi.advanceTimersByTime(2500);
        await Promise.resolve();
        await Promise.resolve();
      });
      const afterFirst = vi.mocked(navTargetRunningStates).mock.calls.length;
      expect(afterFirst).toBeGreaterThan(before);

      // 累计 +6s 第二次补查
      await act(async () => {
        vi.advanceTimersByTime(3500);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(vi.mocked(navTargetRunningStates).mock.calls.length).toBeGreaterThan(afterFirst);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ── 应用网格手动排序（与胶囊 AppsLite 同一 lib/appGridOrder 数据源）──

function savedOrderInStorage(): string[] | null {
  const raw = localStorage.getItem(APP_GRID_ORDER_KEY);
  if (!raw) return null;
  const parsed = JSON.parse(raw) as { version: number; order: string[] };
  return parsed.order;
}

function writeSavedOrder(order: string[]) {
  localStorage.setItem(APP_GRID_ORDER_KEY, JSON.stringify({ version: 1, order }));
}

/** 三应用固定 id/名：a=Obsidian、b=VS Code、c=Zed，避免依赖自然排序细节。 */
function seedThreeApps() {
  seed([
    targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian" }),
    targetFix({ id: "b", app_key: "code", display_name: "VS Code" }),
    targetFix({ id: "c", app_key: "zed", display_name: "Zed" }),
  ]);
}

function tileNames(): string[] {
  return Array.from(document.querySelectorAll(".apps-tile-name")).map((el) => el.textContent);
}

function mainButtonOf(name: string): HTMLButtonElement {
  return screen.getByRole("button", { name: `启动 ${name}` }) as HTMLButtonElement;
}

function tileOf(name: string): HTMLElement {
  return mainButtonOf(name).closest(".apps-tile") as HTMLElement;
}

describe("AppsPanel 应用网格手动排序", () => {

  // 前置 describe 的 mockResolvedValue 实现会跨用例残留（vi.clearAllMocks 不清除实现），
  // 这里显式复位为「无运行态」，保证排序断言不依赖执行顺序。
  beforeEach(() => {
    setWindowHostRole("workbench");
    vi.mocked(navTargetRunningStates).mockReset();
    vi.mocked(navTargetRunningStates).mockResolvedValue({});
  });

  it("读序：默认「全部」视图按手动序显示；未排序时保持自然规则", async () => {
    seedThreeApps();
    writeSavedOrder(["c", "a", "b"]);
    render(<AppsPanel />);
    await waitFor(() =>
      expect(tileNames()).toEqual(["Zed", "Obsidian", "VS Code"]),
    );
  });

  it("置顶只作展示层叠加：收藏/运行置顶，其余保持手动序；启动不改写手动序", async () => {
    seedThreeApps();
    writeSavedOrder(["c", "a", "b"]);
    vi.mocked(navTargetRunningStates).mockResolvedValue({ a: "has_window" });
    render(<AppsPanel />);
    // 运行中的 Obsidian 置顶，其余保持手动序（Zed 在 VS Code 前）
    await waitFor(() =>
      expect(tileNames()).toEqual(["Obsidian", "Zed", "VS Code"]),
    );

    // 启动成功并刷新清单后，localStorage 手动序不被改写
    vi.mocked(navNavigate).mockResolvedValueOnce({
      success: true,
      requested_action: "launch",
      actual_action: "launch",
      fallback_used: false,
      target_id: "c",
      verification_level: "window-confirmed",
    });
    fireEvent.click(mainButtonOf("Zed"));
    await waitFor(() => expect(navListTargets).toHaveBeenCalledWith(true));
    expect(savedOrderInStorage()).toEqual(["c", "a", "b"]);
  });

  function pointer(el: Element, type: string, clientX: number) {
    fireEvent(el, Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      clientX, clientY: 20, pointerId: 1, isPrimary: true, button: 0,
    }));
  }

  function withAppDropTarget<T>(target: Element, action: () => T): T {
    const original = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
    try {
      return action();
    } finally {
      if (original) Object.defineProperty(document, "elementFromPoint", original);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  }

  it("拖拽写序：落点中线判定，写回 localStorage + 提示已保存，且不触发启动", async () => {
    seedThreeApps();
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    expect(screen.queryByText(/手动排序已开启/)).toBeNull();

    const source = mainButtonOf("Obsidian");
    const target = tileOf("VS Code");
    const capture = vi.fn();
    Object.defineProperty(source, "setPointerCapture", { value: capture });
    withAppDropTarget(target, () => {
      pointer(source, "pointerdown", 0);
      pointer(source, "pointermove", 4);
      expect(capture).not.toHaveBeenCalled();
      expect(target.className).not.toContain("is-drop-after");
      pointer(source, "pointermove", 999);
      expect(capture).toHaveBeenCalledWith(1);
      expect(target.className).toContain("is-drop-after");
      expect(savedOrderInStorage()).toBeNull();
      pointer(source, "pointerup", 999);
    });
    await waitFor(() =>
      expect(savedOrderInStorage()).toEqual(["b", "a", "c", APP_ADD_KEY]),
    );
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((t) => t.message === "顺序已保存")).toBe(true),
    );
    expect(tileNames()).toEqual(["VS Code", "Obsidian", "Zed"]);
    // 拖拽绝不触发启动
    expect(navNavigate).not.toHaveBeenCalled();
    // 手动序生效后显示排序提示
    expect(screen.getByText(/手动排序已开启/)).toBeTruthy();
  });

  it("拖拽结束的补发 click 不启动应用；真实 pointerdown 后恢复点击", async () => {
    seedThreeApps();
    render(<AppsPanel />);
    await screen.findByText("Obsidian");

    const source = mainButtonOf("Obsidian");
    withAppDropTarget(tileOf("VS Code"), () => {
      pointer(source, "pointerdown", 0);
      pointer(source, "pointermove", 999);
      pointer(source, "pointerup", 999);
    });
    await waitFor(() => expect(savedOrderInStorage()).toBeTruthy());

    // 浏览器补发的指针 click（没有新一次 pointerdown）被忽略
    fireEvent.click(mainButtonOf("Obsidian"), { detail: 1 });
    expect(navNavigate).not.toHaveBeenCalled();

    // 真实点击（先 pointerdown）恢复启动
    fireEvent.pointerDown(mainButtonOf("Zed"));
    fireEvent.click(mainButtonOf("Zed"), { detail: 1 });
    await waitFor(() => expect(navNavigate).toHaveBeenCalledWith("c"));
  });

  it("Escape cancels app reorder without persisting or launching", async () => {
    seedThreeApps();
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    const source = mainButtonOf("Obsidian");
    const target = tileOf("VS Code");
    withAppDropTarget(target, () => {
      pointer(source, "pointerdown", 0);
      pointer(source, "pointermove", 999);
      expect(target.className).toContain("is-drop-after");
      fireEvent.keyDown(window, { key: "Escape" });
      pointer(source, "pointerup", 999);
      fireEvent.click(source, { detail: 1 });
    });
    expect(target.className).not.toContain("is-drop-after");
    expect(savedOrderInStorage()).toBeNull();
    expect(navNavigate).not.toHaveBeenCalled();
  });

  it("取消拖拽后不吞掉无指针按下的语义激活", async () => {
    seedThreeApps();
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    const source = mainButtonOf("Obsidian");
    withAppDropTarget(tileOf("VS Code"), () => {
      pointer(source, "pointerdown", 0);
      pointer(source, "pointermove", 999);
      pointer(source, "pointercancel", 999);
    });

    fireEvent.click(source, { detail: 0 });
    await waitFor(() => expect(navNavigate).toHaveBeenCalledWith("a"));
    expect(savedOrderInStorage()).toBeNull();
  });

  it("收藏筛选不接受指针或快捷键改写手动顺序", async () => {
    seed([targetFix({ id: "a", favorite: true }), targetFix({ id: "b", display_name: "VS Code", favorite: true })]);
    render(<AppsPanel />);
    fireEvent.click(screen.getByRole("button", { name: /^收藏/ }));
    await screen.findByText("Obsidian");
    const source = mainButtonOf("Obsidian");
    const target = tileOf("VS Code");
    withAppDropTarget(target, () => {
      pointer(source, "pointerdown", 0);
      pointer(source, "pointermove", 999);
      pointer(source, "pointerup", 999);
    });
    fireEvent.keyDown(source, { key: "ArrowRight", altKey: true });
    expect(target.className).not.toContain("is-drop-after");
    expect(savedOrderInStorage()).toBeNull();
  });

  it("键盘 Alt+←/→ 逐格移动并写回", async () => {
    seedThreeApps();
    writeSavedOrder(["c", "a", "b"]);
    render(<AppsPanel />);
    await screen.findByText("Zed");

    // 本页没有加号磁贴，但顺序数组保留胶囊加号占位（跨面板顺序不漂移）
    fireEvent.keyDown(mainButtonOf("Zed"), { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(savedOrderInStorage()).toEqual(["a", "c", "b", APP_ADD_KEY]));

    fireEvent.keyDown(mainButtonOf("Zed"), { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(savedOrderInStorage()).toEqual(["c", "a", "b", APP_ADD_KEY]));

    // 不带 Alt 的方向键不参与排序
    fireEvent.keyDown(mainButtonOf("Zed"), { key: "ArrowRight" });
    expect(savedOrderInStorage()).toEqual(["c", "a", "b", APP_ADD_KEY]);
    expect(navNavigate).not.toHaveBeenCalled();
  });

  it("顺序容错：已删除/隐藏应用自动跳过，新增应用追加在末尾", async () => {
    seedThreeApps();
    writeSavedOrder(["c", "ghost", "a", "b"]);
    render(<AppsPanel />);
    // ghost 不在任何清单里：被 buildAppGrid 跳过，顺序不中断
    await waitFor(() => expect(tileNames()).toEqual(["Zed", "Obsidian", "VS Code"]));

    // 新增应用 d（不在手动序中）追加在末尾
    useNavigationStore.setState((s) => ({
      targets: [
        ...s.targets,
        targetFix({ id: "d", app_key: "delta", display_name: "Delta" }),
      ],
    }));
    await waitFor(() =>
      expect(tileNames()).toEqual(["Zed", "Obsidian", "VS Code", "Delta"]),
    );
  });

  it("保活重读：回到工作台应用页后显示期间保存的新顺序", async () => {
    seedThreeApps();
    writeSavedOrder(["c", "a", "b"]);
    setWindowHostRole("workbench");
    const page = (active: boolean) => (
      <WorkbenchPageActiveContext.Provider value={active}>
        <AppsPanel />
      </WorkbenchPageActiveContext.Provider>
    );
    const { rerender } = render(page(true));
    await waitFor(() => expect(tileNames()).toEqual(["Zed", "Obsidian", "VS Code"]));

    rerender(page(false));
    writeSavedOrder(["b", "a", "c"]);
    expect(tileNames()).toEqual(["Zed", "Obsidian", "VS Code"]);
    rerender(page(true));
    await waitFor(() => expect(tileNames()).toEqual(["VS Code", "Obsidian", "Zed"]));
  });

  it("收藏/最近/运行筛选不使用手动序（保持各自排序规则）", async () => {
    seed([
      targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian" }),
      targetFix({ id: "b", app_key: "code", display_name: "VS Code", favorite: true }),
    ]);
    writeSavedOrder(["a", "b"]);
    render(<AppsPanel />);
    fireEvent.click(screen.getByRole("button", { name: "收藏" }));
    // 收藏筛选按名称排序（favorite=false 传给 sortTargetsForDisplay），
    // 不按手动序，也不受置顶叠加影响
    await waitFor(() => expect(tileNames()).toEqual(["VS Code"]));
  });
});

describe("拖到左栏分类归类（应用）", () => {
  beforeEach(() => {
    setWindowHostRole("workbench");
    vi.mocked(navTargetRunningStates).mockReset();
    vi.mocked(navTargetRunningStates).mockResolvedValue({});
    vi.mocked(navUpdateTarget).mockReset();
    vi.mocked(navUpdateTarget).mockResolvedValue(undefined);
  });

  /** 与排序用例同一套指针手势：window 监听 + elementFromPoint 指向落点。 */
  function dragPointer(el: Element, type: string, clientX: number) {
    fireEvent(el, Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      clientX, clientY: 20, pointerId: 7, isPrimary: true, button: 0,
    }));
  }

  function pointingAt<T>(target: Element, action: () => T): T {
    const original = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => target });
    try {
      return action();
    } finally {
      if (original) Object.defineProperty(document, "elementFromPoint", original);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  }

  function seedTwoCategories() {
    seed([
      targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian", category: "dev" }),
      targetFix({ id: "b", app_key: "wechat", display_name: "微信", category: "im" }),
    ]);
  }

  function dragTo(source: Element, railItem: Element, clientX = 400) {
    pointingAt(railItem, () => {
      dragPointer(source, "pointerdown", 0);
      dragPointer(source, "pointermove", clientX);
      dragPointer(source, "pointerup", clientX);
    });
  }

  it("拖到另一个分类即写 category，命中项高亮，且不触发启动", async () => {
    seedTwoCategories();
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    const source = mainButtonOf("Obsidian");
    Object.defineProperty(source, "setPointerCapture", { value: vi.fn() });
    const dev = screen.getByRole("button", { name: "分类：开发" });
    const im = screen.getByRole("button", { name: "分类：通讯" });

    pointingAt(im, () => {
      dragPointer(source, "pointerdown", 0);
      dragPointer(source, "pointermove", 400);
      // 可放置 = 虚线；命中 = 实心。同一时刻只亮一个分类。
      expect(im.className).toContain("is-drop-available");
      expect(im.className).toContain("is-drop-target");
      expect(dev.className).toContain("is-drop-available");
      expect(dev.className).not.toContain("is-drop-target");
      dragPointer(source, "pointerup", 400);
    });

    await waitFor(() => expect(navUpdateTarget).toHaveBeenCalledWith("a", { category: "im" }));
    expect(navNavigate).not.toHaveBeenCalled();
    await waitFor(() => expect(useUiStore.getState().toast?.message ?? "").toContain("已归入「通讯」"));
    // 落点高亮随松手清空，不留在常态里。
    expect(im.className).not.toContain("is-drop-target");
  });

  it("拖到「全部应用」「运行中」这类视图条目既不写库也不启动", async () => {
    seedTwoCategories();
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    const source = mainButtonOf("Obsidian");
    Object.defineProperty(source, "setPointerCapture", { value: vi.fn() });

    for (const name of [/全部应用/, /运行中/]) {
      const railItem = screen.getByRole("button", { name });
      expect(railItem.hasAttribute("data-rail-drop")).toBe(false);
      dragTo(source, railItem);
      expect(railItem.className).not.toContain("is-drop-target");
    }
    expect(navUpdateTarget).not.toHaveBeenCalled();
    expect(navNavigate).not.toHaveBeenCalled();
  });

  it("拖到当前分类只提示不重复写库", async () => {
    seedTwoCategories();
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    const source = mainButtonOf("Obsidian");
    Object.defineProperty(source, "setPointerCapture", { value: vi.fn() });

    dragTo(source, screen.getByRole("button", { name: "分类：开发" }));

    await waitFor(() => expect(useUiStore.getState().toast?.message ?? "").toContain("已在「开发」分类"));
    expect(navUpdateTarget).not.toHaveBeenCalled();
  });

  it("写入失败如实报错，磁贴仍在原位", async () => {
    vi.mocked(navUpdateTarget).mockRejectedValueOnce(new Error("写入被拒"));
    seedTwoCategories();
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    const source = mainButtonOf("Obsidian");
    Object.defineProperty(source, "setPointerCapture", { value: vi.fn() });

    dragTo(source, screen.getByRole("button", { name: "分类：通讯" }));

    await waitFor(() => expect(useUiStore.getState().toast?.message ?? "").toContain("调整分类失败"));
    expect(useUiStore.getState().toast?.message ?? "").toContain("写入被拒");
    expect(useUiStore.getState().toast?.kind).toBe("error");
    expect(mainButtonOf("Obsidian")).toBeTruthy();
  });

  it("菜单提供等价入口：当前分类禁用，可移动到其他分类", async () => {
    seedTwoCategories();
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));

    const current = await screen.findByRole("menuitem", { name: "移动到分类「开发」" });
    expect((current as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "移动到分类「通讯」" }));

    await waitFor(() => expect(navUpdateTarget).toHaveBeenCalledWith("a", { category: "im" }));
  });

  it("没有任何分类时菜单不出现分类入口", async () => {
    seed([targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian", category: "" })]);
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "更多操作：Obsidian" }));
    await screen.findByRole("menuitem", { name: "编辑配置" });
    expect(screen.queryByRole("menuitem", { name: /移动到分类/ })).toBeNull();
  });

  it("应用拖到网址分区上既不写库也不亮落点（两类落点互不串味）", async () => {
    seed([
      targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian", category: "dev" }),
      targetFix({
        id: "u1",
        target_type: "url",
        app_key: "",
        exe_path: "",
        url: "https://github.com/Sanwenly/task_dock",
        display_name: "TaskDock 仓库",
        category: "",
      }),
    ]);
    render(<AppsPanel />);
    await screen.findByText("Obsidian");
    const source = mainButtonOf("Obsidian");
    Object.defineProperty(source, "setPointerCapture", { value: vi.fn() });
    const ungrouped = document.querySelector<HTMLElement>(
      '[data-rail-drop="website-group"][data-rail-key="none"]',
    )!;
    expect(ungrouped).toBeTruthy();
    expect(ungrouped.getAttribute("data-rail-drop")).toBe("website-group");

    dragTo(source, ungrouped);

    expect(ungrouped.className).not.toContain("is-drop-target");
    expect(navUpdateTarget).not.toHaveBeenCalled();
    expect(navNavigate).not.toHaveBeenCalled();
  });

  it("网址卡片拖到应用分类上不写库（反向同样隔离）", async () => {
    seed([
      targetFix({ id: "a", app_key: "obsidian", display_name: "Obsidian", category: "dev" }),
      targetFix({
        id: "u1",
        target_type: "url",
        app_key: "",
        exe_path: "",
        url: "https://github.com/Sanwenly/task_dock",
        display_name: "TaskDock 仓库",
        category: "",
      }),
    ]);
    render(<AppsPanel />);
    const open = await screen.findByRole("button", { name: "打开 TaskDock 仓库" });
    const dev = screen.getByRole("button", { name: "分类：开发" });

    pointingAt(dev, () => {
      dragPointer(open, "pointerdown", 0);
      dragPointer(open, "pointermove", 400);
      expect(dev.className).not.toContain("is-drop-target");
      dragPointer(open, "pointerup", 400);
    });

    expect(dev.className).not.toContain("is-drop-target");
    expect(navUpdateTarget).not.toHaveBeenCalled();
  });
});

describe("AppsPanel 搜索无已配置匹配 → 扫描本机并直接添加", () => {
  const loadAppsMock = vi.fn();
  const cancelScanMock = vi.fn();
  const originalLoadApps = useNavigationStore.getState().loadApps;
  const originalCancelScan = useNavigationStore.getState().cancelScan;

  function discovered(over: Record<string, unknown> = {}) {
    return {
      app_key: "C:\\Apps\\Blender.exe",
      display_name: "Blender",
      category: "design",
      exe_path: "C:\\Program Files\\Blender\\blender.exe",
      launch_args: "",
      working_dir: "",
      app_user_model_id: "",
      window_title_hint: "",
      source: "startmenu",
      tier: "normal",
      ...over,
    };
  }
  function scanResult(apps: unknown[]) {
    return {
      apps,
      scanned_at: "2026-12-17T08:00:00.000Z",
      duration_ms: 12,
      counts: {},
      diagnostics: {},
    };
  }
  function setStore(patch: Record<string, unknown>) {
    act(() => {
      useNavigationStore.setState(patch as never);
    });
  }
  function search(value: string) {
    fireEvent.change(screen.getByLabelText("搜索应用或网址"), { target: { value } });
  }

  beforeEach(() => {
    loadAppsMock.mockReset();
    cancelScanMock.mockReset();
    cancelScanMock.mockResolvedValue("finished");
    vi.mocked(navSaveTarget).mockReset();
    // 覆盖 store 的扫描动作：测试只验证调用与状态驱动，不真正走 Tauri 事件监听。
    useNavigationStore.setState({
      loadApps: loadAppsMock as never,
      cancelScan: cancelScanMock as never,
      scanCancelled: false,
      scanPartial: false,
      scanProgress: null,
    });
  });

  afterAll(() => {
    useNavigationStore.setState({
      loadApps: originalLoadApps,
      cancelScan: originalCancelScan,
    });
  });

  it("搜索无已配置匹配时自动扫描（无需点击）：显示真实进度并可取消", async () => {
    seed([targetFix()]);
    loadAppsMock.mockImplementation(async () => {
      setStore({
        scanning: true,
        scanError: null,
        scanCancelled: false,
        scanProgress: { discovered: 0, sourcesDone: 0, sourcesTotal: 0, batches: 0 },
      });
      return "stale";
    });
    render(<AppsPanel />);
    search("blender");
    // 自动扫描：兜底区一出现就发起首扫 loadApps()（缓存快路径），不用先点「扫描本机应用」
    await waitFor(() => expect(loadAppsMock).toHaveBeenCalledTimes(1));
    expect(loadAppsMock.mock.calls[0]).toEqual([]);
    expect(await screen.findByText("正在扫描本机应用…")).toBeTruthy();
    expect(screen.queryByText("当前筛选下没有应用")).toBeNull();
    expect(screen.queryByRole("button", { name: "扫描本机应用" })).toBeNull();
    setStore({ scanProgress: { discovered: 5, sourcesDone: 2, sourcesTotal: 4, batches: 2 } });
    expect(await screen.findByText("已发现 5 个 · 已扫描来源 2/4")).toBeTruthy();

    cancelScanMock.mockResolvedValueOnce("accepted");
    fireEvent.click(screen.getByRole("button", { name: "取消扫描" }));
    await waitFor(() => expect(cancelScanMock).toHaveBeenCalledTimes(1));
  });

  it("扫描完成按搜索词过滤并可直接添加：保存 discoveredToInput 后 Toast 提示、搜索命中新磁贴、扫描区让位", async () => {
    seed([targetFix()]);
    const other = discovered({
      app_key: "C:\\Apps\\Other.exe",
      display_name: "Other",
      exe_path: "C:\\Apps\\Other.exe",
    });
    loadAppsMock.mockImplementation(async () => {
      setStore({
        scanning: false,
        scan: scanResult([other, discovered()]),
        scanError: null,
        scanCancelled: false,
        scanPartial: false,
        scanProgress: null,
      });
      return "ok";
    });
    const savedBlender = targetFix({
      id: "target-blender",
      display_name: "Blender",
      app_key: "C:\\Apps\\Blender.exe",
      exe_path: "C:\\Program Files\\Blender\\blender.exe",
    });
    vi.mocked(navSaveTarget).mockResolvedValue(savedBlender);
    vi.mocked(navListTargets).mockResolvedValue([targetFix(), savedBlender]);

    render(<AppsPanel />);
    search("blender");
    // 兜底区挂载即自动扫描，无需点击「扫描本机应用」
    expect(await screen.findByText("本机发现 1 个匹配的应用")).toBeTruthy();
    expect(screen.queryByText("Other")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "添加 Blender" }));
    await waitFor(() =>
      expect(navSaveTarget).toHaveBeenCalledWith(
        expect.objectContaining({
          target_type: "application",
          display_name: "Blender",
          exe_path: "C:\\Program Files\\Blender\\blender.exe",
          overwrite_name: false,
        }),
      ),
    );
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("已添加「Blender」"));
    expect(useUiStore.getState().toast?.kind).toBe("success");
    // 配置刷新后搜索命中已添加应用：扫描结果区消失，应用磁贴出现
    expect(await screen.findByRole("button", { name: "启动 Blender" })).toBeTruthy();
    expect(screen.queryByText("本机发现 1 个匹配的应用")).toBeNull();
  });

  it("已隐藏的同 app_key 应用显示「恢复显示」：只取消隐藏，不新建目标", async () => {
    const hiddenSaved = targetFix({
      id: "hidden-blender",
      display_name: "Blender",
      app_key: "C:\\Apps\\Blender.exe",
      exe_path: "C:\\Program Files\\Blender\\blender.exe",
      hidden: true,
    });
    seed([targetFix(), hiddenSaved]);
    loadAppsMock.mockImplementation(async () => {
      setStore({
        scanning: false,
        scan: scanResult([discovered()]),
        scanError: null,
        scanCancelled: false,
        scanPartial: false,
        scanProgress: null,
      });
      return "ok";
    });
    vi.mocked(navUpdateTarget).mockResolvedValue(undefined as never);
    vi.mocked(navListTargets).mockResolvedValue([targetFix(), { ...hiddenSaved, hidden: false }]);

    render(<AppsPanel />);
    search("blender");
    const restore = await screen.findByRole("button", { name: "恢复显示 Blender" });
    expect(screen.queryByRole("button", { name: "添加 Blender" })).toBeNull();

    fireEvent.click(restore);
    await waitFor(() => expect(navUpdateTarget).toHaveBeenCalledWith("hidden-blender", { hidden: false }));
    expect(navSaveTarget).not.toHaveBeenCalled();
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("已恢复显示「Blender」"));
    expect(await screen.findByRole("button", { name: "启动 Blender" })).toBeTruthy();
  });

  it("无匹配时自动补扫一次，失败显示真实原因与重试；「清空搜索」回到已配置视图；网址命中不出现扫描兜底", async () => {
    seed([
      targetFix(),
      targetFix({ id: "docs", target_type: "url", display_name: "团队文档", url: "https://example.com/docs" }),
    ]);
    render(<AppsPanel />);

    // 搜索命中已配置网址：不是「没有匹配」，不出现扫描兜底（也不触发扫描）
    search("团队文档");
    expect(await screen.findByRole("button", { name: "打开 团队文档" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "扫描本机应用" })).toBeNull();
    expect(screen.queryByRole("region", { name: "本机应用扫描" })).toBeNull();
    expect(loadAppsMock).not.toHaveBeenCalled();

    loadAppsMock
      .mockImplementationOnce(async () => {
        setStore({
          scanning: false,
          scan: scanResult([
            discovered({
              app_key: "C:\\Apps\\Other.exe",
              display_name: "Other",
              exe_path: "C:\\Apps\\Other.exe",
            }),
          ]),
          scanError: null,
          scanCancelled: false,
          scanPartial: false,
          scanProgress: null,
        });
        return "ok";
      })
      .mockImplementationOnce(async () => {
        setStore({ scanning: false, scan: null, scanError: "扫描服务暂不可用", scanProgress: null });
        return "error";
      });
    search("blender");
    expect(await screen.findByText("本机扫描完成，未找到匹配「blender」的应用")).toBeTruthy();
    expect(loadAppsMock).toHaveBeenCalledTimes(1);
    // 已有结果仍无匹配：防抖后自动强制补扫一次 loadApps(true)，失败则展示真实原因与重试
    await waitFor(() => expect(loadAppsMock).toHaveBeenCalledTimes(2), { timeout: 2500 });
    expect(loadAppsMock.mock.calls[1]).toEqual([true]);
    expect(await screen.findByText("应用扫描失败：扫描服务暂不可用")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试扫描" })).toBeTruthy();

    // 清空搜索：回到已配置的普通视图（扫描区消失、已配置磁贴仍在）
    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    expect((screen.getByLabelText("搜索应用或网址") as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("region", { name: "本机应用扫描" })).toBeNull();
    expect(screen.getByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
  });

  it("高级项默认折叠可一键展开；部分来源失败时提示当前结果可能不完整", async () => {
    seed([targetFix()]);
    const advanced = discovered({
      app_key: "C:\\Apps\\BlenderUpdater.exe",
      display_name: "Blender Updater",
      exe_path: "C:\\Apps\\BlenderUpdater.exe",
      tier: "advanced",
    });
    loadAppsMock.mockImplementation(async () => {
      setStore({
        scanning: false,
        scan: { ...scanResult([discovered(), advanced]), diagnostics: { startmenu_truncated: 1 } },
        scanError: null,
        scanCancelled: false,
        scanPartial: true,
        scanProgress: null,
      });
      return "ok";
    });
    render(<AppsPanel />);
    search("blender");
    expect(await screen.findByText("本机发现 2 个匹配的应用")).toBeTruthy();
    expect(screen.queryByText("Blender Updater")).toBeNull();
    expect(screen.getByText("开始菜单快捷方式超出本次扫描上限")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "显示高级项（1）" }));
    expect(await screen.findByText("Blender Updater")).toBeTruthy();
    expect(screen.getByRole("button", { name: "隐藏高级项" })).toBeTruthy();
  });
});
