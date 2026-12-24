/**
 * @vitest-environment jsdom
 */
//! 胶囊应用面板的反馈生命周期与错误区分（P2-02 / P2-03）。
//!
//! 覆盖：
//! - 连续反馈只保留一个计时器：新提示覆盖旧提示并取消旧计时器，自然结束后归零；
//! - 卸载时取消未结束的计时器；
//! - 启动异常按稳定错误码区分权限 / 不存在 / 超时，不显示原始堆栈；
//! - 启动成功后的列表刷新失败不把已成功的启动说成失败。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { appStylesCss as stylesCss } from "../../test/stylesCssSource";

// 局部开启 React 的 act 环境，避免 jsdom 下每次交互都打印非致命告警。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const navNavigate = vi.fn();
const navListTargets = vi.fn();
const navBrowserGroupsList = vi.fn();
const navBrowserGroupCreate = vi.fn();
const navBrowserGroupRename = vi.fn();
const navBrowserGroupUpdateAppearance = vi.fn();
const navBrowserGroupDelete = vi.fn();
const navBrowserGroupsReorder = vi.fn();
const navSaveTarget = vi.fn();
const navUpdateTarget = vi.fn();
const navTargetRunningStates = vi.fn();
const navCloseTargetWindows = vi.fn();
const navQuitTargetProcesses = vi.fn();
const navKillTargetProcesses = vi.fn();
/** 网址条目的站点 favicon：默认失败（离线/取不到），由 WebsiteFavicon 回退首字母头像。 */
const navWebsiteFavicon = vi.fn();
// 形态收敛（2026-11-14）：「添加应用/管理应用」直达唯一工作台，不再下发主窗
// appsAddRequest 一次性意图（主窗应用页已退化为摘要交接页，意图无处消费）。
const openAppsAdd = vi.fn(async () => ({ status: "succeeded" }));
const openAppsManager = vi.fn(async () => ({ status: "succeeded" }));

vi.mock("../../lib/bridge", () => ({
  applyMode: async () => undefined,
  getUserPreferences: async () => ({
    version: 1,
    locale: null,
    widgets: null,
    app_grid_order: null,
    warnings: [],
    apply_restore: false,
    restore_id: null,
  }),
  setUserPreferences: async () => ({
    version: 1,
    locale: null,
    widgets: null,
    app_grid_order: null,
    warnings: [],
    apply_restore: false,
    restore_id: null,
  }),
}));

vi.mock("./actions", () => ({
  openAppsAdd: () => openAppsAdd(),
  openAppsManager: () => openAppsManager(),
  // 添加/管理直达工作台后统一经 withWorkbenchToast 反馈（P0-2）。
  withWorkbenchToast: (p: unknown) => Promise.resolve(p),
}));

// 只替换真实 IPC 调用，结果解释与图标工具使用真实实现，避免测试复制产品文案。
vi.mock("../../lib/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/navigation")>();
  return {
    ...actual,
    navNavigate: (...a: unknown[]) => navNavigate(...a),
    navListTargets: (...a: unknown[]) => navListTargets(...a),
    navBrowserGroupsList: (...a: unknown[]) => navBrowserGroupsList(...a),
    navBrowserGroupCreate: (...a: unknown[]) => navBrowserGroupCreate(...a),
    navBrowserGroupRename: (...a: unknown[]) => navBrowserGroupRename(...a),
    navBrowserGroupUpdateAppearance: (...a: unknown[]) => navBrowserGroupUpdateAppearance(...a),
    navBrowserGroupDelete: (...a: unknown[]) => navBrowserGroupDelete(...a),
    navBrowserGroupsReorder: (...a: unknown[]) => navBrowserGroupsReorder(...a),
    navSaveTarget: (...a: unknown[]) => navSaveTarget(...a),
    navUpdateTarget: (...a: unknown[]) => navUpdateTarget(...a),
    navTargetRunningStates: (...a: unknown[]) => navTargetRunningStates(...a),
    navCloseTargetWindows: (...a: unknown[]) => navCloseTargetWindows(...a),
    navQuitTargetProcesses: (...a: unknown[]) => navQuitTargetProcesses(...a),
    navKillTargetProcesses: (...a: unknown[]) => navKillTargetProcesses(...a),
    navWebsiteFavicon: (...a: unknown[]) => navWebsiteFavicon(...a),
    navAppIcon: async () => null,
  };
});

import AppsLite from "./AppsLite";
import { useNavigationStore } from "../../store/useNavigationStore";
import { useUiStore } from "../../store/useUiStore";
import { clearAppGridOrder, writeAppGridOrder } from "../../lib/appGridOrder";
import { resetFaviconCacheForTests } from "../ui/websiteFaviconCache";

function target(id: string, name: string) {
  return {
    id,
    display_name: name,
    target_type: "application" as const,
    app_key: name.toLowerCase(),
    exe_path: "",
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
    created_at: "2026-11-05T00:00:00.000Z",
    updated_at: "2026-11-05T00:00:00.000Z",
  };
}

const launched = (id: string, extra = {}) => ({
  success: true,
  requested_action: "launch",
  actual_action: "focus_window",
  fallback_used: false,
  target_id: id,
  verification_level: "window-confirmed",
  ...extra,
});

beforeEach(() => {
  navNavigate.mockReset();
  navUpdateTarget.mockReset();
  navUpdateTarget.mockResolvedValue(undefined);
  navListTargets.mockReset();
  navTargetRunningStates.mockReset();
  navTargetRunningStates.mockResolvedValue({});
  navCloseTargetWindows.mockReset();
  navCloseTargetWindows.mockResolvedValue({ requested: 1, closed: 1, stillOpen: [] });
  navQuitTargetProcesses.mockReset();
  navQuitTargetProcesses.mockResolvedValue({
    processTotal: 1,
    processExited: 1,
    postedThreads: 2,
  });
  navKillTargetProcesses.mockReset();
  navKillTargetProcesses.mockResolvedValue({ matched: 1, killed: 1, failedPids: [] });
  // 站点 favicon 默认「取不到」：不联网的用例不应因为图标请求而改变断言。
  navWebsiteFavicon.mockReset();
  navWebsiteFavicon.mockRejectedValue(new Error("offline"));
  // favicon 缓存是模块级单例（含 30s 失败冷却），用例之间必须隔离。
  resetFaviconCacheForTests();
  openAppsAdd.mockReset();
  openAppsManager.mockReset();
  // 网址分区（browser_groups）：默认无分区 → 网址退回扁平网格；分区用例单独 seed。
  navBrowserGroupsList.mockReset();
  navBrowserGroupsList.mockResolvedValue([]);
  navBrowserGroupCreate.mockReset();
  navBrowserGroupRename.mockReset();
  navBrowserGroupRename.mockResolvedValue(undefined);
  navBrowserGroupUpdateAppearance.mockReset();
  navBrowserGroupUpdateAppearance.mockResolvedValue(undefined);
  navBrowserGroupDelete.mockReset();
  navBrowserGroupDelete.mockResolvedValue(undefined);
  navBrowserGroupsReorder.mockReset();
  navBrowserGroupsReorder.mockResolvedValue(undefined);
  navSaveTarget.mockReset();
  navSaveTarget.mockResolvedValue(undefined);
  // 网址分区折叠偏好存 localStorage（与完整网址页共用 browser 命名空间）：用例间隔离。
  localStorage.removeItem("task-dock:group-collapse:v1:browser");
  useNavigationStore.setState({
    targets: [target("a", "Obsidian")],
    targetsLoaded: true,
    targetsError: null,
    browserGroups: [],
    browserGroupsLoaded: false,
    browserGroupsError: null,
    // 本机扫描状态：用例间隔离（扫描只在显式点击「扫描本机应用」时触发）
    scan: null,
    scanning: false,
    scanError: null,
    scanCancelled: false,
    scanPartial: false,
    scanProgress: null,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  // 手动网格顺序是 localStorage 级状态：用例之间必须隔离
  clearAppGridOrder();
});

describe("AppsLite 反馈计时器", () => {
  it("连续反馈覆盖旧提示：计时器不累积，自然结束后归零", async () => {
    vi.useFakeTimers();
    navNavigate.mockRejectedValueOnce({ code: "NOT_FOUND", message: "missing" });
    navNavigate.mockResolvedValueOnce(launched("a"));
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    render(<AppsLite />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "启动 Obsidian" }));
    });
    expect(screen.getByText("Obsidian：应用或窗口不存在")).toBeTruthy();
    const timersAfterFirst = vi.getTimerCount();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "启动 Obsidian" }));
    });
    expect(screen.getByText("「Obsidian」已确认窗口")).toBeTruthy();
    // 新反馈覆盖旧反馈：旧计时器被取消，而不是继续堆在列表里。
    // 成功的启动会额外排 2 个运行态补查（2.5s/6s，scheduleStateRecheck），
    // 失败的启动没有；因此此刻 = 1 个反馈计时器 + 2 个补查计时器。
    expect(vi.getTimerCount()).toBe(timersAfterFirst + 2);

    act(() => {
      vi.advanceTimersByTime(2600);
    });
    expect(screen.queryByText("「Obsidian」已确认窗口")).toBeNull();
    act(() => {
      // 走到 6s：反馈与补查计时器都已触发并清理；面板展开期间只剩
      // 常驻的 10s 运行态刷新（单一定时器，卸载即清）
      vi.advanceTimersByTime(3400);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(vi.getTimerCount()).toBe(1);
  });

  it("卸载时取消未结束的计时器", async () => {
    vi.useFakeTimers();
    navNavigate.mockRejectedValueOnce({ code: "TIMEOUT", message: "timed out" });
    const { unmount } = render(<AppsLite />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "启动 Obsidian" }));
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("AppsLite 启动错误区分", () => {
  it("启动请求在途：图标区域显示 spinner，格子保持禁用直到结果落地", async () => {
    let resolveLaunch!: (value: unknown) => void;
    navNavigate.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLaunch = resolve;
      }),
    );
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    render(<AppsLite />);

    const btn = screen.getByRole("button", { name: "启动 Obsidian" }) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(btn.getAttribute("aria-busy")).toBe("true");
    expect(btn.disabled).toBe(true);
    expect(btn.querySelector(".cap-app-spinner")).toBeTruthy();

    await act(async () => {
      resolveLaunch(launched("a"));
    });
    expect(btn.getAttribute("aria-busy")).toBe("false");
    expect(btn.disabled).toBe(false);
    expect(btn.querySelector(".cap-app-spinner")).toBeNull();
  });

  it.each([
    [{ code: "PERMISSION_DENIED", message: "access denied" }, "没有权限启动该应用"],
    [{ code: "NOT_FOUND", message: "target missing" }, "应用或窗口不存在"],
    [{ code: "TIMEOUT", message: "timed out" }, "启动超时，请稍后重试"],
  ])("错误码 %j → 可读原因「%s」", async (payload, expected) => {
    navNavigate.mockRejectedValueOnce(payload);
    render(<AppsLite />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "启动 Obsidian" }));
    });
    expect(screen.getByText(`Obsidian：${expected}`)).toBeTruthy();
  });

  it("后端成功但列表刷新失败：保留成功提示，不判定为启动失败", async () => {
    navNavigate.mockResolvedValueOnce(launched("a"));
    navListTargets.mockRejectedValueOnce(new Error("ipc broken"));
    render(<AppsLite />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "启动 Obsidian" }));
    });
    expect(screen.getByText("「Obsidian」已确认窗口")).toBeTruthy();
    expect(screen.queryByText(/跳转失败/)).toBeNull();
    // 刷新失败由共享 store 记录，面板保持旧清单
    expect(useNavigationStore.getState().targetsError).toBeTruthy();
    expect(screen.getByText("刷新失败，显示的是上次结果")).toBeTruthy();
  });
});

describe("AppsLite 空状态区分（数据不丢失）", () => {
  // 测试目标的 target_type 含 url/agent_session 变体；store 以 never 宽松接收，
  // 避免把 application 字面量锁死为唯一合法类型。
  function seed(items: unknown[], loaded = true) {
    useNavigationStore.setState({
      targets: items as never[],
      targetsLoaded: loaded,
      targetsError: null,
    });
    navListTargets.mockResolvedValue(items as never[]);
  }

  function hiddenTarget(id: string, name: string) {
    return { ...target(id, name), hidden: true };
  }

  function urlTarget(id: string, name: string) {
    return { ...target(id, name), target_type: "url" as const, url: "https://example.com" };
  }

  it("从未配置：显示「尚未配置」，网格仅有加号", async () => {
    seed([]);
    render(<AppsLite />);
    expect(await screen.findByText("尚未配置快捷应用")).toBeTruthy();
    expect(screen.getByRole("button", { name: "添加应用" })).toBeTruthy();
    expect(screen.queryByText(/隐藏/)).toBeNull();
  });

  it("全部隐藏：不误报未配置，给出可恢复入口且不自动取消隐藏", async () => {
    const hidden = hiddenTarget("h1", "隐藏应用");
    seed([hidden]);
    render(<AppsLite />);
    expect(await screen.findByText("已添加的应用均处于隐藏状态")).toBeTruthy();
    expect(screen.queryByText("尚未配置快捷应用")).toBeNull();
    const restore = screen.getByRole("button", { name: "恢复显示 隐藏应用" });
    expect(navUpdateTarget).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(restore);
    });
    expect(navUpdateTarget).toHaveBeenCalledWith("h1", { hidden: false });
    // 恢复后刷新：mock 返回可见版本
    await act(async () => {});
    expect(navListTargets).toHaveBeenCalled();
  });

  it("部分隐藏：只显示可见应用，不出现空态", async () => {
    seed([target("a", "Obsidian"), hiddenTarget("h1", "隐藏应用")]);
    render(<AppsLite />);
    expect(screen.getByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
    expect(screen.queryByText("尚未配置快捷应用")).toBeNull();
    expect(screen.queryByText(/均处于隐藏/)).toBeNull();
  });

  it("读取中：显示加载反馈，不提前宣布未配置", async () => {
    useNavigationStore.setState({ targets: [], targetsLoaded: false, targetsError: null });
    navListTargets.mockImplementation(
      () => new Promise<never>(() => {}),
    );
    render(<AppsLite />);
    expect(await screen.findByText("正在读取快捷应用…")).toBeTruthy();
    expect(screen.queryByText("尚未配置快捷应用")).toBeNull();
  });

  it("只有网址：显示网址分区，不误报未配置", async () => {
    seed([urlTarget("u1", "示例站点")]);
    render(<AppsLite />);
    // 网址走 extras 分区（按类型分区后标题就是「网址」），不进入应用网格；空态不得出现
    await screen.findByText("网址");
    expect(screen.queryByText("尚未配置快捷应用")).toBeNull();
  });

  it("同名网址在展示层区分：Chatgpt · 首页 / Chatgpt · /g/g-p-6af4…（内核与完整面板共用）", async () => {
    const deep = {
      ...target("deep", "Chatgpt"),
      target_type: "url" as const,
      url: "https://chatgpt.com/g/g-p-6af47479ec088191907a7b4729409e80-task-dock/c/6b0e9d44-9fb4-83ee-97fa-7b28250b2457",
    };
    const home = {
      ...target("home", "Chatgpt"),
      target_type: "url" as const,
      url: "https://chatgpt.com/",
    };
    seed([deep, home]);
    render(<AppsLite />);
    const homeChip = await screen.findByRole("button", { name: "打开 Chatgpt · 首页" });
    const deepChip = screen.getByRole("button", { name: "打开 Chatgpt · /g/g-p-6af4…" });
    // 可见名称本身带区分后缀，不只存在于 aria-label
    expect(homeChip.textContent).toContain("Chatgpt · 首页");
    expect(deepChip.textContent).toContain("Chatgpt · /g/g-p-6af4…");
    // 名称未冲突的条目保持原名（不加后缀）
    expect(screen.queryByText(/Chatgpt · 首页 ·/)).toBeNull();
  });

  it("未冲突的网址不追加后缀", async () => {
    seed([urlTarget("u1", "deepseek")]);
    render(<AppsLite />);
    const chip = await screen.findByRole("button", { name: "打开 deepseek" });
    expect(chip.querySelector(".cap-recent-name")?.textContent).toBe("deepseek");
    expect(chip.textContent).not.toContain("·");
  });

  it("网址条目显示站点真实 favicon（与「网址」页、全局搜索同一条链路）", async () => {
    seed([urlTarget("u1", "示例站点")]);
    navWebsiteFavicon.mockResolvedValue({
      data_url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
      mime: "image/png",
      source_url: "https://example.com/favicon.ico",
      fetched_at: new Date().toISOString(),
      cached: false,
    });
    render(<AppsLite />);
    const chip = await screen.findByRole("button", { name: "打开 示例站点" });
    await waitFor(() => {
      expect(chip.querySelector("img.website-favicon.is-ready")).toBeTruthy();
    });
    // 走的是同一条后端命令（force=false），不另建一套抓取
    expect(navWebsiteFavicon).toHaveBeenCalledWith("https://example.com", false);
    // 真实图标不垫色相底衬：favicon 直接对在卡面上
    expect(chip.querySelector(".cap-aux-icon.is-site")).toBeTruthy();
  });

  it("favicon 取不到时回退首字母头像，条目本身仍可点击", async () => {
    seed([urlTarget("u1", "示例站点")]);
    render(<AppsLite />);
    const chip = await screen.findByRole("button", { name: "打开 示例站点" });
    await waitFor(() => {
      expect(chip.querySelector(".website-favicon.is-fallback")).toBeTruthy();
    });
    expect(chip.querySelector(".website-favicon-letter")?.textContent).toBe("示");
    expect((chip as HTMLButtonElement).disabled).toBe(false);
  });

  it("文件夹/文件条目仍用语义图形，不请求站点 favicon", async () => {
    const dir = {
      ...target("d1", "项目目录"),
      target_type: "directory" as const,
      path: "D:\\Projects\\task_dock",
    };
    seed([dir]);
    render(<AppsLite />);
    const chip = await screen.findByRole("button", { name: "打开 项目目录" });
    await act(async () => {});
    expect(navWebsiteFavicon).not.toHaveBeenCalled();
    expect(chip.querySelector(".cap-aux-icon.is-site")).toBeNull();
    expect(chip.querySelector(".cap-aux-icon svg")).toBeTruthy();
  });

  it("仅 Agent 会话：不误报未配置，提示在 Agent 面板管理", async () => {
    const agent = { ...target("s1", "会话一"), target_type: "agent_session" as const };
    seed([agent]);
    render(<AppsLite />);
    expect(await screen.findByText("Agent 会话在 Agent 面板中管理")).toBeTruthy();
    expect(screen.queryByText("尚未配置快捷应用")).toBeNull();
  });

  it("按需加载：已加载且健康不重复请求；未加载/失败才请求", async () => {
    seed([target("a", "Obsidian")]);
    render(<AppsLite />);
    await act(async () => {});
    expect(navListTargets).not.toHaveBeenCalled();
  });

  it("未加载时挂载加载一次", async () => {
    useNavigationStore.setState({ targets: [], targetsLoaded: false, targetsError: null });
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    const { unmount } = render(<AppsLite />);
    await act(async () => {});
    expect(navListTargets).toHaveBeenCalledTimes(1);
    expect(navListTargets).toHaveBeenCalledWith(true);
    unmount();
  });

  it("CSS：应用网格可排序项 grab、拖动 grabbing；空态紧凑不挤网格", () => {
    expect(stylesCss).toMatch(/\.cap-app\s*\{[^}]*cursor:\s*grab;/);
    expect(stylesCss).toMatch(/\.cap-app-slot\.is-dragging\s+\.cap-app[^}]*cursor:\s*grabbing/);
    expect(stylesCss).toMatch(/\.cap-app-add\.is-dragging[^}]*cursor:\s*grabbing/);
    expect(stylesCss).toMatch(/\.cap-list--apps\s*>\s*\.cap-empty\s*\{[^}]*flex:\s*0 0 auto/);
    // 全局空态不被改动，其他面板继续 flex 占满
    expect(stylesCss).toMatch(/\.cap-empty\s*\{[^}]*flex:\s*1 1 auto/);
  });

  it("CSS：磁贴 hover/active 用半透明底 + inset 内描边，不新增 border、不改尺寸", () => {
    // 过渡落在 120–160ms 区间
    expect(stylesCss).toMatch(/\.cap-app\s*\{[^}]*transition:\s*background-color 0\.14s/);
    // 旧策略（hover/active 一律透明）必须已被替换
    expect(stylesCss).not.toMatch(/\.cap-app:hover,\s*\n\.cap-app:active\s*\{\s*background:\s*transparent/);

    const hoverBlock = stylesCss.match(
      /\.cap-app-slot:hover \.cap-app,\s*\n\.cap-app-add:hover \{([\s\S]*?)\}/,
    );
    expect(hoverBlock).toBeTruthy();
    // 内描边走 inset box-shadow：不参与盒模型，网格不会因新增 border 抖动
    expect(hoverBlock![1]).toMatch(/box-shadow:\s*inset 0 0 0 1px/);
    expect(hoverBlock![1]).toMatch(/background:\s*color-mix\(in srgb, var\(--cap-text-1\) 6%/);
    expect(hoverBlock![1]).not.toMatch(/\bborder:/);
    expect(hoverBlock![1]).not.toMatch(/transform/);
    // 删除按钮悬停时父级磁贴同样高亮（slot 承担 hover，而非只按钮自身）
    expect(stylesCss).toMatch(/\.cap-app-slot:hover \.cap-app/);
    expect(stylesCss).toMatch(/\.cap-app:active:not\(:disabled\)/);
    // 拖动中不叠 hover 底色；启动中不出现可点击态
    expect(stylesCss).toMatch(/\.cap-app-slot\.is-dragging \.cap-app:hover/);
    expect(stylesCss).toMatch(/\.cap-app-slot:hover \.cap-app:disabled\s*\{[^}]*background:\s*transparent/);
    // 键盘焦点仍是独立的 2px outline，而不是靠 hover 底色
    expect(stylesCss).toMatch(/\.cap-app:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
  });

  it("CSS：图标与名称居中，收藏角标与运行点分处左上/右下且都不占布局", () => {
    const tileBlock = stylesCss.match(/(?:^|\n)\.cap-app\s*\{([\s\S]*?)\}/);
    expect(tileBlock).toBeTruthy();
    expect(tileBlock![1]).toMatch(/align-items:\s*center/);
    expect(tileBlock![1]).not.toMatch(/align-items:\s*flex-start/);
    // 名称居中（左对齐方案 2026-11-09 已按用户要求回退）
    const nameBlock = stylesCss.match(/(?:^|\n)\.cap-app-name\s*\{([\s\S]*?)\}/);
    expect(nameBlock).toBeTruthy();
    expect(nameBlock![1]).toMatch(/text-align:\s*center/);
    expect(nameBlock![1]).not.toMatch(/text-align:\s*left/);
    // 收藏角标在图标片左上角，语义色沿用完整面板的收藏星（--accent）
    const favBlock = stylesCss.match(/\.cap-app-fav\s*\{([\s\S]*?)\}/);
    expect(favBlock).toBeTruthy();
    expect(favBlock![1]).toMatch(/position:\s*absolute/);
    expect(favBlock![1]).toMatch(/left:\s*-3px/);
    expect(favBlock![1]).toMatch(/top:\s*-3px/);
    expect(favBlock![1]).toMatch(/color:\s*var\(--accent\)/);
    // 运行点仍在右下角，两者不重叠
    expect(stylesCss).toMatch(/\.cap-app-dot\s*\{[^}]*right:\s*-2px/);
    expect(stylesCss).toMatch(/\.cap-app-dot\s*\{[^}]*bottom:\s*-2px/);
    // 运行中磁贴动作条：绝对定位在名称区（左下/右下 3px），默认隐藏，
    // 悬停/键盘聚焦淡入，与名称交叉淡出；未运行磁贴不渲染动作条
    const actionsBlock = stylesCss.match(/(?:^|\n)\.cap-app-actions\s*\{([\s\S]*?)\}/);
    expect(actionsBlock).toBeTruthy();
    expect(actionsBlock![1]).toMatch(/position:\s*absolute/);
    expect(actionsBlock![1]).toMatch(/left:\s*3px/);
    expect(actionsBlock![1]).toMatch(/right:\s*3px/);
    expect(actionsBlock![1]).toMatch(/bottom:\s*3px/);
    expect(actionsBlock![1]).toMatch(/opacity:\s*0/);
    expect(stylesCss).toMatch(/\.cap-app-slot:hover \.cap-app-actions/);
    expect(stylesCss).toMatch(/\.cap-app-slot:focus-within \.cap-app-actions/);
    // 名称只在带动作条（运行中）的磁贴上让位（交叉淡变）
    expect(stylesCss).toMatch(/\.cap-app-slot\.has-actions:hover \.cap-app-name/);
    expect(stylesCss).toMatch(/\.cap-app-slot\.has-actions:focus-within \.cap-app-name/);
    // 删除仍在磁贴右上角（18px 热区），位置不随运行态变化
    const delBlock = stylesCss.match(/(?:^|\n)\.cap-app-del\s*\{([\s\S]*?)\}/);
    expect(delBlock).toBeTruthy();
    expect(delBlock![1]).toMatch(/top:\s*0/);
    expect(delBlock![1]).toMatch(/right:\s*0/);
    expect(delBlock![1]).toMatch(/width:\s*18px/);
    expect(delBlock![1]).toMatch(/height:\s*18px/);
  });

  it("CSS：标题同行布局是局部变体，默认纵向结构保持不变", () => {
    expect(stylesCss).toMatch(/\.cap-head-text\s*\{[^}]*flex-direction:\s*column/);
    expect(stylesCss).toMatch(/\.cap-head-text--inline\s*\{[^}]*flex-direction:\s*row/);
    expect(stylesCss).toMatch(/\.cap-head-text--inline \.cap-sub\s*\{[^}]*min-width:\s*0/);
  });
});

describe("AppsLite 网址分区（与应用中心「网址」页共用 browserGroups）", () => {
  function urlTarget(id: string, name: string, extra: Record<string, unknown> = {}) {
    return {
      ...target(id, name),
      target_type: "url" as const,
      url: `https://example.com/${id}`,
      ...extra,
    };
  }
  function group(id: string, name: string, sort_order: number, extra: Record<string, unknown> = {}) {
    return {
      id,
      name,
      sort_order,
      icon_key: "folder",
      color_token: "neutral",
      item_count: 0,
      ...extra,
    };
  }
  function seedTargets(items: unknown[]) {
    useNavigationStore.setState({
      targets: items as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    navListTargets.mockResolvedValue(items as never);
  }

  it("有分区时按 sort_order 分组、未分组固定最后；空分区不占位", async () => {
    const groups = [
      group("g-github", "Github", 6, { icon_key: "globe", color_token: "blue" }),
      group("g-ai", "AI", 1, { icon_key: "wrench", color_token: "accent" }),
      group("g-empty", "空分区", 2),
    ];
    const items = [
      urlTarget("u-home", "Chatgpt", { url: "https://chatgpt.com/" }),
      urlTarget("u-deep", "Chatgpt", {
        url: "https://chatgpt.com/g/g-p-6af47479ec088191907a7b4729409e80-task-dock/c/6b0e9d44-9fb4-83ee-97fa-7b28250b2457",
        browser_group_id: "g-ai",
        browser_sort_order: 2,
      }),
      urlTarget("u-deepseek", "deepseek", { browser_group_id: "g-ai", browser_sort_order: 1 }),
      urlTarget("u-github", "Github", { browser_group_id: "g-github" }),
      urlTarget("u-task", "Task_Dock", { browser_group_id: "g-github" }),
      urlTarget("u-tolink", "ToLink"),
    ];
    seedTargets(items);
    navBrowserGroupsList.mockResolvedValue(groups);
    useNavigationStore.setState({ browserGroups: groups as never[] });
    render(<AppsLite />);

    // 分区按 sort_order：AI(1) → Github(6) → 未分组（最后）；空分区不出现
    const ai = await screen.findByRole("group", { name: "AI，2 个网址" });
    const github = screen.getByRole("group", { name: "Github，2 个网址" });
    const ungrouped = screen.getByRole("group", { name: "未分组，2 个网址" });
    const order = [...document.querySelectorAll(".cap-aux-group")].map((el) =>
      el.getAttribute("data-browser-group"),
    );
    expect(order).toEqual(["g-ai", "g-github", "none"]);
    expect(screen.queryByText("空分区")).toBeNull();

    // 分区内按手动位次排序（deepseek 1 → Chatgpt 2），同名网址仍消歧
    const aiNames = [...ai.querySelectorAll(".cap-recent-name")].map((el) => el.textContent);
    expect(aiNames).toEqual(["deepseek", "Chatgpt · /g/g-p-6af4…"]);
    // 未分组的同名网址消歧不依赖同分区（基于完整 extras 计算）
    expect(within(ungrouped).getByRole("button", { name: "打开 Chatgpt · 首页" })).toBeTruthy();
    expect(within(github).getByRole("button", { name: "打开 Task_Dock" })).toBeTruthy();

    // 分区图标走共享语义色映射（color_token → is-*）
    expect(ai.querySelector(".cap-aux-group-icon.is-accent")).toBeTruthy();
    expect(github.querySelector(".cap-aux-group-icon.is-blue")).toBeTruthy();
    // 外层「网址」类型分区与总数保持不变
    const urlSection = document.querySelector('[data-aux-group="url"]');
    expect(urlSection?.querySelector(".cap-aux-count")?.textContent).toBe("6");
  });

  it("搜索时只保留命中的分区：命中 0 的分区与未分组不占位", async () => {
    const groups = [group("g-ai", "AI", 1), group("g-github", "Github", 2)];
    seedTargets([
      urlTarget("u-deepseek", "deepseek", { browser_group_id: "g-ai" }),
      urlTarget("u-github", "Github", { browser_group_id: "g-github" }),
    ]);
    navBrowserGroupsList.mockResolvedValue(groups);
    useNavigationStore.setState({ browserGroups: groups as never[] });
    render(<AppsLite />);
    await screen.findByRole("group", { name: "Github，1 个网址" });

    fireEvent.change(screen.getByLabelText("搜索快捷应用"), { target: { value: "deep" } });
    await waitFor(() => expect(screen.getAllByRole("group")).toHaveLength(1));
    expect(screen.getByRole("group", { name: "AI，1 个网址" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: /Github/ })).toBeNull();
    expect(screen.queryByRole("group", { name: /未分组/ })).toBeNull();
  });

  it("没有分区时保持扁平网格：不出现分区子标题，且每次展开都会重读分区", async () => {
    seedTargets([urlTarget("u1", "deepseek"), urlTarget("u2", "Github")]);
    render(<AppsLite />);
    expect(await screen.findByRole("button", { name: "打开 deepseek" })).toBeTruthy();
    expect(document.querySelector(".cap-aux-group")).toBeNull();
    expect(screen.queryByText("未分组")).toBeNull();
    await waitFor(() => expect(navBrowserGroupsList).toHaveBeenCalledTimes(1));
  });

  it("每次展开重读分区：工作台新建分区后重开胶囊即可看到", async () => {
    seedTargets([urlTarget("u1", "deepseek", { browser_group_id: "g-ai" })]);
    const first = render(<AppsLite />);
    expect(await screen.findByRole("button", { name: "打开 deepseek" })).toBeTruthy();
    expect(document.querySelector(".cap-aux-group")).toBeNull();
    first.unmount();

    const created = [group("g-ai", "AI", 1)];
    navBrowserGroupsList.mockResolvedValue(created);
    render(<AppsLite />);
    expect(await screen.findByRole("group", { name: "AI，1 个网址" })).toBeTruthy();
    expect(navBrowserGroupsList).toHaveBeenCalledTimes(2);
  });

  it("分区读取失败不阻塞网址：退回扁平网格", async () => {
    navBrowserGroupsList.mockRejectedValueOnce(new Error("boom"));
    seedTargets([urlTarget("u1", "deepseek")]);
    render(<AppsLite />);
    expect(await screen.findByRole("button", { name: "打开 deepseek" })).toBeTruthy();
    await act(async () => {});
    expect(document.querySelector(".cap-aux-group")).toBeNull();
  });

  it("CSS：分区子标题带语义色图标且不新增卡面层级", () => {
    expect(stylesCss).toMatch(/\.cap-aux-group-head\s*\{[^}]*display:\s*flex/);
    expect(stylesCss).toMatch(/\.cap-aux-group-icon\s*\{[^}]*color:\s*var\(--icon-violet\)/);
    expect(stylesCss).toMatch(/\.cap-aux-group-icon\.is-green\s*\{\s*color:\s*var\(--color-success\)/);
    expect(stylesCss).toMatch(/\.cap-aux-group-icon\.is-blue\s*\{\s*color:\s*var\(--color-info\)/);
    // 分区子分组不套卡面（卡面只由 .cap-card 提供）
    const groupBlock = stylesCss.match(/(?:^|\n)\.cap-aux-groups\s*\{([\s\S]*?)\}/);
    expect(groupBlock).toBeTruthy();
    expect(groupBlock![1]).not.toMatch(/background/);
  });
});

describe("AppsLite 网址分区折叠与管理", () => {
  const COLLAPSE_KEY = "task-dock:group-collapse:v1:browser";
  function urlTarget(id: string, name: string, extra: Record<string, unknown> = {}) {
    return {
      ...target(id, name),
      target_type: "url" as const,
      url: `https://example.com/${id}`,
      ...extra,
    };
  }
  function group(id: string, name: string, sort_order: number, extra: Record<string, unknown> = {}) {
    return {
      id,
      name,
      sort_order,
      icon_key: "folder",
      color_token: "neutral",
      item_count: 0,
      ...extra,
    };
  }
  function seedTargets(items: unknown[]) {
    useNavigationStore.setState({
      targets: items as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    navListTargets.mockResolvedValue(items as never);
  }
  function seedGroups(groups: unknown[]) {
    navBrowserGroupsList.mockResolvedValue(groups);
    useNavigationStore.setState({ browserGroups: groups as never[] });
  }

  it("分区标题可折叠：aria-expanded / 内容 hidden / 状态按 browser 命名空间持久化并与完整页共用", async () => {
    const groups = [group("g-ai", "AI", 1)];
    seedTargets([
      urlTarget("u1", "deepseek", { browser_group_id: "g-ai" }),
      urlTarget("u2", "Github", { browser_group_id: "g-ai" }),
    ]);
    seedGroups(groups);
    const first = render(<AppsLite />);
    const ai = await screen.findByRole("group", { name: "AI，2 个网址" });
    const toggle = within(ai).getByRole("button", { name: "AI" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const contentId = toggle.getAttribute("aria-controls")!;
    const content = document.getElementById(contentId)!;
    expect(content.hidden).toBe(false);
    expect(within(ai).getByRole("button", { name: "打开 deepseek" })).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(content.hidden).toBe(true);
    expect(within(ai).queryByRole("button", { name: "打开 deepseek" })).toBeNull();
    // 折叠后标题行仍保留名称与计数
    expect(ai.querySelector(".cap-aux-group-name")?.textContent).toBe("AI");
    expect(ai.querySelector(".cap-aux-group-count")?.textContent).toBe("2");
    // 折叠状态落在与完整「网址」页共用的 browser 命名空间里（分区 id 为键）
    expect(JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? "[]")).toEqual(["g-ai"]);

    // 重开面板仍保持折叠（同一份 localStorage）
    first.unmount();
    render(<AppsLite />);
    const reopened = await screen.findByRole("group", { name: "AI，2 个网址" });
    expect(within(reopened).getByRole("button", { name: "AI" }).getAttribute("aria-expanded")).toBe("false");
    expect(within(reopened).queryByRole("button", { name: "打开 deepseek" })).toBeNull();

    // 再点一次展开并清掉折叠偏好
    fireEvent.click(within(reopened).getByRole("button", { name: "AI" }));
    expect(within(reopened).getByRole("button", { name: "打开 deepseek" })).toBeTruthy();
    expect(localStorage.getItem(COLLAPSE_KEY)).toBeNull();
  });

  it("网址区头「管理网址分区」进入内联管理页，返回回到应用列表", async () => {
    const groups = [group("g-ai", "AI", 1), group("g-github", "Github", 2)];
    seedTargets([urlTarget("u1", "deepseek", { browser_group_id: "g-ai" })]);
    seedGroups(groups);
    render(<AppsLite />);
    await screen.findByRole("group", { name: "AI，1 个网址" });
    fireEvent.click(screen.getByRole("button", { name: "管理网址分区" }));
    const region = await screen.findByRole("region", { name: "网址分区" });
    expect(within(region).getByRole("textbox", { name: "新分区名称" })).toBeTruthy();
    // 管理页列出全部真实分区（含空分区），按 sort_order 排序
    const rows = region.querySelectorAll(".cap-gm-row");
    expect([...rows].map((el) => el.getAttribute("data-browser-group"))).toEqual(["g-ai", "g-github"]);
    // 二级页替换正文：搜索框与一级列表不渲染
    expect(screen.queryByLabelText("搜索快捷应用")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "返回应用列表" }));
    expect(await screen.findByLabelText("搜索快捷应用")).toBeTruthy();
    expect(await screen.findByRole("group", { name: "AI，1 个网址" })).toBeTruthy();
  });

  it("新建分区：调用 navBrowserGroupCreate 并展示新分区；失败保留输入并提示", async () => {
    seedTargets([urlTarget("u1", "deepseek")]);
    seedGroups([]);
    const created = group("g-new", "工作", 1);
    navBrowserGroupCreate.mockResolvedValueOnce(created);
    render(<AppsLite />);
    await screen.findByRole("button", { name: "打开 deepseek" });
    fireEvent.click(screen.getByRole("button", { name: "管理网址分区" }));
    const input = (await screen.findByRole("textbox", { name: "新分区名称" })) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  工作  " } });
    navBrowserGroupsList.mockResolvedValue([created]);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(navBrowserGroupCreate).toHaveBeenCalledWith("工作"));
    expect(await screen.findByText("已新建分区「工作」")).toBeTruthy();
    expect(screen.getByText("工作")).toBeTruthy();
    expect(input.value).toBe("");

    // 失败：保留输入并给出真实原因
    navBrowserGroupCreate.mockRejectedValueOnce(new Error("名称已存在"));
    fireEvent.change(input, { target: { value: "重复" } });
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByText(/新建分区失败：.*名称已存在/)).toBeTruthy());
    expect(input.value).toBe("重复");
  });

  it("编辑分区：名称 + 颜色 + 图标一起保存，分别调用重命名与外观命令", async () => {
    const g = group("g-ai", "AI", 1);
    seedTargets([urlTarget("u1", "deepseek", { browser_group_id: "g-ai" })]);
    seedGroups([g]);
    render(<AppsLite />);
    await screen.findByRole("button", { name: "打开 deepseek" });
    fireEvent.click(screen.getByRole("button", { name: "管理网址分区" }));
    const region = await screen.findByRole("region", { name: "网址分区" });
    fireEvent.click(within(region).getByRole("button", { name: "编辑分区 AI" }));
    const nameInput = within(region).getByRole("textbox", { name: "分区名称" }) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "人工智能" } });
    fireEvent.click(within(region).getByRole("button", { name: "选择颜色 amber" }));
    fireEvent.click(within(region).getByRole("button", { name: "选择图标 star" }));
    navBrowserGroupsList.mockResolvedValue([
      { ...g, name: "人工智能", icon_key: "star", color_token: "amber" },
    ]);
    fireEvent.click(within(region).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(navBrowserGroupRename).toHaveBeenCalledWith("g-ai", "人工智能"));
    expect(navBrowserGroupUpdateAppearance).toHaveBeenCalledWith("g-ai", "star", "amber");
    expect(await screen.findByText("已保存分区「人工智能」")).toBeTruthy();
    // 保存成功收起编辑区
    expect(within(region).queryByRole("textbox", { name: "分区名称" })).toBeNull();
  });

  it("空名称不提交重命名；外观保存失败保留编辑区并显示错误", async () => {
    const g = group("g-ai", "AI", 1);
    seedTargets([urlTarget("u1", "deepseek", { browser_group_id: "g-ai" })]);
    seedGroups([g]);
    navBrowserGroupUpdateAppearance.mockRejectedValueOnce(new Error("外观暂时无法保存"));
    render(<AppsLite />);
    await screen.findByRole("button", { name: "打开 deepseek" });
    fireEvent.click(screen.getByRole("button", { name: "管理网址分区" }));
    const region = await screen.findByRole("region", { name: "网址分区" });
    fireEvent.click(within(region).getByRole("button", { name: "编辑分区 AI" }));
    const nameInput = within(region).getByRole("textbox", { name: "分区名称" });
    fireEvent.change(nameInput, { target: { value: "   " } });
    fireEvent.click(within(region).getByRole("button", { name: "保存" }));
    expect(await within(region).findByText("请输入分区名称")).toBeTruthy();
    expect(navBrowserGroupRename).not.toHaveBeenCalled();

    fireEvent.change(nameInput, { target: { value: "AI" } });
    fireEvent.click(within(region).getByRole("button", { name: "选择颜色 red" }));
    fireEvent.click(within(region).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(within(region).getByText(/保存分区失败：.*外观暂时无法保存/)).toBeTruthy(),
    );
    expect(within(region).getByRole("textbox", { name: "分区名称" })).toBeTruthy();
  });

  it("调整分区顺序：上移/下移调用 navBrowserGroupsReorder，边界按钮禁用", async () => {
    const groups = [group("g-ai", "AI", 1), group("g-github", "Github", 2), group("g-work", "工作", 3)];
    seedTargets([urlTarget("u1", "deepseek")]);
    seedGroups(groups);
    render(<AppsLite />);
    await screen.findByRole("button", { name: "打开 deepseek" });
    fireEvent.click(screen.getByRole("button", { name: "管理网址分区" }));
    const region = await screen.findByRole("region", { name: "网址分区" });
    expect(within(region).getByRole("button", { name: "上移分区 AI" }).hasAttribute("disabled")).toBe(true);
    expect(within(region).getByRole("button", { name: "下移分区 工作" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(within(region).getByRole("button", { name: "下移分区 AI" }));
    await waitFor(() => expect(navBrowserGroupsReorder).toHaveBeenCalledWith(["g-github", "g-ai", "g-work"]));
    expect(await screen.findByText("分区顺序已保存")).toBeTruthy();
  });

  it("删除分区：确认条写明网址数量与不删除网址；确认后才调用删除并刷新目标", async () => {
    const g = group("g-ai", "AI", 1);
    seedTargets([
      urlTarget("u1", "deepseek", { browser_group_id: "g-ai" }),
      urlTarget("u2", "隐藏网址", { browser_group_id: "g-ai", hidden: true }),
    ]);
    seedGroups([g]);
    render(<AppsLite />);
    await screen.findByRole("button", { name: "打开 deepseek" });
    fireEvent.click(screen.getByRole("button", { name: "管理网址分区" }));
    const region = await screen.findByRole("region", { name: "网址分区" });
    fireEvent.click(within(region).getByRole("button", { name: "删除分区 AI" }));
    const dialog = screen.getByRole("alertdialog", { name: "确认删除分区" });
    expect(dialog.textContent).toContain("删除分区「AI」？");
    expect(dialog.textContent).toContain("分区内 2 个网址将移到未分组，不会删除网址。");
    expect(navBrowserGroupDelete).not.toHaveBeenCalled();

    // 取消不发请求
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(navBrowserGroupDelete).not.toHaveBeenCalled();

    fireEvent.click(within(region).getByRole("button", { name: "删除分区 AI" }));
    navBrowserGroupsList.mockResolvedValue([]);
    navListTargets.mockResolvedValue([
      urlTarget("u1", "deepseek"),
      urlTarget("u2", "隐藏网址", { hidden: true }),
    ]);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "删除分区" }));
    await waitFor(() => expect(navBrowserGroupDelete).toHaveBeenCalledWith("g-ai"));
    expect(await screen.findByText("分区已删除，网址已移到未分组")).toBeTruthy();
    await waitFor(() => expect(navListTargets).toHaveBeenCalledWith(true));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("写入成功但刷新失败：提示「但列表刷新失败」，不谎报完全成功", async () => {
    seedTargets([urlTarget("u1", "deepseek")]);
    seedGroups([]);
    navBrowserGroupCreate.mockResolvedValueOnce(group("g-new", "工作", 1));
    render(<AppsLite />);
    await screen.findByRole("button", { name: "打开 deepseek" });
    fireEvent.click(screen.getByRole("button", { name: "管理网址分区" }));
    const input = await screen.findByRole("textbox", { name: "新分区名称" });
    fireEvent.change(input, { target: { value: "工作" } });
    // 写成功后的重读失败（loadBrowserGroups 捕获并返回 error）
    navBrowserGroupsList.mockRejectedValueOnce(new Error("boom"));
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(navBrowserGroupCreate).toHaveBeenCalledWith("工作"));
    expect(await screen.findByText("已新建分区「工作」，但列表刷新失败")).toBeTruthy();
  });
});

describe("AppsLite 搜索无匹配 → 扫描本机并直接添加", () => {
  const loadAppsMock = vi.fn();
  const cancelScanMock = vi.fn();

  function discovered(over: Record<string, unknown> = {}) {
    return {
      app_key: "C:\\Apps\\Obsidian.exe",
      display_name: "Obsidian",
      category: "dev",
      exe_path: "C:\\Apps\\Obsidian.exe",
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

  beforeEach(() => {
    loadAppsMock.mockReset();
    cancelScanMock.mockReset();
    cancelScanMock.mockResolvedValue("finished");
    // 覆盖 store 的扫描动作：测试只验证调用与状态驱动，不真正走 Tauri 事件监听。
    useNavigationStore.setState({
      loadApps: loadAppsMock as never,
      cancelScan: cancelScanMock as never,
      targets: [target("z", "Zed")] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
  });

  it("搜索无已配置匹配时自动扫描（无需点击）：进入兜底即调用 loadApps()，扫描中显示真实进度并可取消", async () => {
    loadAppsMock.mockImplementation(async () => {
      setStore({
        scanning: true,
        scanError: null,
        scanCancelled: false,
        scanProgress: { discovered: 0, sourcesDone: 0, sourcesTotal: 0, batches: 0 },
      });
      return "stale";
    });
    render(<AppsLite />);
    fireEvent.change(screen.getByLabelText("搜索快捷应用"), { target: { value: "obsidian" } });
    // 自动扫描：不用点按钮，兜底区一出现就发起；首扫走缓存快路径 loadApps()
    await waitFor(() => expect(loadAppsMock).toHaveBeenCalledTimes(1));
    expect(loadAppsMock.mock.calls[0]).toEqual([]);
    expect(await screen.findByText("正在扫描本机应用…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "扫描本机应用" })).toBeNull();
    setStore({ scanProgress: { discovered: 5, sourcesDone: 2, sourcesTotal: 4, batches: 2 } });
    expect(await screen.findByText("已发现 5 个 · 已扫描来源 2/4")).toBeTruthy();

    cancelScanMock.mockResolvedValueOnce("accepted");
    fireEvent.click(screen.getByRole("button", { name: "取消扫描" }));
    await waitFor(() => expect(cancelScanMock).toHaveBeenCalledTimes(1));
  });

  it("扫描完成按搜索词过滤并可直接添加：保存 discoveredToInput 后刷新配置、扫描区让位给已配置应用", async () => {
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
    navSaveTarget.mockResolvedValue({
      ...target("obs", "Obsidian"),
      app_key: "C:\\Apps\\Obsidian.exe",
      exe_path: "C:\\Apps\\Obsidian.exe",
    });
    navListTargets.mockResolvedValue([
      { ...target("obs", "Obsidian"), app_key: "C:\\Apps\\Obsidian.exe", exe_path: "C:\\Apps\\Obsidian.exe" },
    ]);
    render(<AppsLite />);
    fireEvent.change(screen.getByLabelText("搜索快捷应用"), { target: { value: "obsidian" } });
    // 兜底区挂载即自动扫描，无需点击「扫描本机应用」
    expect(await screen.findByText("本机发现 1 个匹配的应用")).toBeTruthy();
    expect(screen.queryByText("Other")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "添加 Obsidian" }));
    await waitFor(() =>
      expect(navSaveTarget).toHaveBeenCalledWith(
        expect.objectContaining({
          target_type: "application",
          display_name: "Obsidian",
          exe_path: "C:\\Apps\\Obsidian.exe",
          overwrite_name: false,
        }),
      ),
    );
    expect(await screen.findByText("已添加「Obsidian」")).toBeTruthy();
    // 配置刷新后搜索命中已添加应用：扫描结果区消失，应用磁贴出现
    expect(await screen.findByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
    expect(screen.queryByText("本机发现 1 个匹配的应用")).toBeNull();
  });

  it("扫描完成无匹配给出明确文案并自动补扫一次；失败后不自动重试，点「重试扫描」可恢复", async () => {
    loadAppsMock
      .mockImplementationOnce(async () => {
        setStore({
          scanning: false,
          scan: scanResult([
            discovered({
              app_key: "x",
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
      })
      .mockImplementationOnce(async () => {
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
    render(<AppsLite />);
    fireEvent.change(screen.getByLabelText("搜索快捷应用"), { target: { value: "obsidian" } });
    expect(await screen.findByText("本机扫描完成，未找到匹配「obsidian」的应用")).toBeTruthy();
    expect(loadAppsMock).toHaveBeenCalledTimes(1);
    // 已有扫描结果但当前搜索词没有匹配：防抖后自动强制补扫一次 loadApps(true)
    await waitFor(() => expect(loadAppsMock).toHaveBeenCalledTimes(2), { timeout: 2500 });
    expect(loadAppsMock.mock.calls[1]).toEqual([true]);
    expect(await screen.findByText("应用扫描失败：扫描服务暂不可用")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试扫描" })).toBeTruthy();
    // 失败后不自动重试：只有用户点「重试扫描」才再次 loadApps(true)，随后恢复正常结果
    fireEvent.click(screen.getByRole("button", { name: "重试扫描" }));
    await waitFor(() => expect(loadAppsMock).toHaveBeenCalledTimes(3));
    expect(loadAppsMock.mock.calls[2]).toEqual([true]);
    expect(await screen.findByText("本机发现 1 个匹配的应用")).toBeTruthy();
  });

  it("已隐藏的同名已配置应用在扫描结果里是「恢复显示」：只取消隐藏，不新建目标", async () => {
    const hiddenSaved = { ...target("h1", "Obsidian"), app_key: "C:\\Apps\\Obsidian.exe", hidden: true };
    setStore({ targets: [hiddenSaved] as never[] });
    loadAppsMock.mockImplementation(async () => {
      setStore({ scanning: false, scan: scanResult([discovered()]), scanProgress: null });
      return "ok";
    });
    navUpdateTarget.mockResolvedValue(undefined);
    navListTargets.mockResolvedValue([
      { ...target("h1", "Obsidian"), app_key: "C:\\Apps\\Obsidian.exe" },
    ]);
    render(<AppsLite />);
    fireEvent.change(screen.getByLabelText("搜索快捷应用"), { target: { value: "obsidian" } });
    const restore = await screen.findByRole("button", { name: "恢复显示 Obsidian" });
    expect(screen.queryByRole("button", { name: "添加 Obsidian" })).toBeNull();
    fireEvent.click(restore);
    await waitFor(() => expect(navUpdateTarget).toHaveBeenCalledWith("h1", { hidden: false }));
    expect(navSaveTarget).not.toHaveBeenCalled();
    expect(await screen.findByText("已恢复显示「Obsidian」")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "启动 Obsidian" })).toBeTruthy();
  });

  it("高级项默认折叠：只列常用结果、可一键展开；部分来源失败时提示结果可能不完整", async () => {
    const normal = discovered();
    const advanced = discovered({
      app_key: "C:\\Apps\\ObsidianUpdater.exe",
      display_name: "Obsidian Updater",
      exe_path: "C:\\Apps\\ObsidianUpdater.exe",
      tier: "advanced",
    });
    loadAppsMock.mockImplementation(async () => {
      setStore({
        scanning: false,
        scan: { ...scanResult([normal, advanced]), diagnostics: { startmenu_truncated: 1 } },
        scanPartial: true,
        scanError: null,
        scanProgress: null,
      });
      return "ok";
    });
    render(<AppsLite />);
    fireEvent.change(screen.getByLabelText("搜索快捷应用"), { target: { value: "obsidian" } });
    expect(await screen.findByText("本机发现 2 个匹配的应用")).toBeTruthy();
    expect(screen.queryByText("Obsidian Updater")).toBeNull();
    expect(screen.getByText("开始菜单快捷方式超出本次扫描上限")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "显示高级项（1）" }));
    expect(await screen.findByText("Obsidian Updater")).toBeTruthy();
    expect(screen.getByRole("button", { name: "隐藏高级项" })).toBeTruthy();
  });
});

describe("AppsLite 启动状态按目标隔离", () => {
  function seedTwo() {
    useNavigationStore.setState({
      targets: [target("a", "Alpha"), target("b", "Bravo")] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    navListTargets.mockResolvedValue([target("a", "Alpha"), target("b", "Bravo")]);
  }

  it("A 启动中 B 仍可点击：各自独立忙碌态，完成态不会互相覆盖", async () => {
    seedTwo();
    const resolvers: Record<string, (value: unknown) => void> = {};
    navNavigate.mockImplementation(
      (id: string) => new Promise((resolve) => { resolvers[id] = resolve; }),
    );
    render(<AppsLite />);

    const a = screen.getByRole("button", { name: "启动 Alpha" }) as HTMLButtonElement;
    const b = screen.getByRole("button", { name: "启动 Bravo" }) as HTMLButtonElement;

    await act(async () => { fireEvent.click(a); });
    expect(a.disabled).toBe(true);
    expect(a.getAttribute("aria-busy")).toBe("true");
    // 旧实现用单个 busyId：A 启动中 B 会被一起锁住，点了没有任何反应
    expect(b.disabled).toBe(false);

    await act(async () => { fireEvent.click(b); });
    expect(navNavigate.mock.calls.map((c) => c[0])).toEqual(["a", "b"]);
    expect(b.disabled).toBe(true);

    await act(async () => { resolvers.a(launched("a")); });
    expect(a.disabled).toBe(false);
    expect(b.disabled).toBe(true);

    await act(async () => { resolvers.b(launched("b")); });
    expect(b.disabled).toBe(false);
  });

  it("同一应用请求在途：连点只发一次，不重复启动", () => {
    seedTwo();
    navNavigate.mockImplementation(() => new Promise(() => {}));
    render(<AppsLite />);
    const a = screen.getByRole("button", { name: "启动 Alpha" });
    // 两次点击落在同一批渲染之内：禁用态尚未生效，交给同步 ref 兜住
    fireEvent.click(a);
    fireEvent.click(a);
    expect(navNavigate).toHaveBeenCalledTimes(1);
  });

  it("启动失败后状态恢复，可以再次点击重试", async () => {
    seedTwo();
    navNavigate.mockRejectedValueOnce({ code: "TIMEOUT", message: "timed out" });
    render(<AppsLite />);
    const a = screen.getByRole("button", { name: "启动 Alpha" }) as HTMLButtonElement;

    await act(async () => { fireEvent.click(a); });
    expect(a.disabled).toBe(false);
    expect(a.getAttribute("aria-busy")).toBe("false");

    navNavigate.mockResolvedValueOnce(launched("a"));
    await act(async () => { fireEvent.click(a); });
    expect(navNavigate).toHaveBeenCalledTimes(2);
  });
});

describe("AppsLite 拖拽结束后的点击判定", () => {
  function seedTwo() {
    useNavigationStore.setState({
      targets: [target("a", "Alpha"), target("b", "Bravo")] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    navListTargets.mockResolvedValue([target("a", "Alpha"), target("b", "Bravo")]);
    useUiStore.setState({ appConfig: null, appsAddRequest: null, tab: "tasks" });
  }

  const dragData = () => ({ setData: vi.fn(), effectAllowed: "", dropEffect: "" });

  function dropAOnB() {
    const a = screen.getByRole("button", { name: "启动 Alpha" });
    const b = screen.getByRole("button", { name: "启动 Bravo" });
    const dt = dragData();
    fireEvent.dragStart(a, { dataTransfer: dt });
    fireEvent.dragOver(b, { dataTransfer: dt, clientX: 999 });
    fireEvent.drop(b, { dataTransfer: dt, clientX: 999 });
    fireEvent.dragEnd(a, { dataTransfer: dt });
    return { a, b };
  }

  it("拖放后浏览器补发的 click 被忽略；真实按下后点击可正常启动", async () => {
    seedTwo();
    navNavigate.mockResolvedValue(launched("a"));
    render(<AppsLite />);
    const { a } = dropAOnB();

    // 补发的 click 没有新的 pointerdown：不得启动应用
    fireEvent.click(a);
    expect(navNavigate).not.toHaveBeenCalled();

    // 真实点击一定先有 pointerdown：正常启动，不需要先移动鼠标
    fireEvent.pointerDown(a);
    await act(async () => { fireEvent.click(a); });
    expect(navNavigate).toHaveBeenCalledWith("a");
  });

  it("拖完立刻点击其他应用不被拦截", async () => {
    seedTwo();
    navNavigate.mockResolvedValue(launched("b"));
    render(<AppsLite />);
    const { b } = dropAOnB();

    fireEvent.pointerDown(b);
    await act(async () => { fireEvent.click(b); });
    expect(navNavigate).toHaveBeenCalledWith("b");
  });

  it("拖完立刻点加号：补发 click 被忽略，真实点击仍能直达工作台添加应用", async () => {
    seedTwo();
    render(<AppsLite />);
    dropAOnB();
    const add = screen.getByRole("button", { name: "添加应用" });

    // 补发 click（无 pointerdown）不触发添加入口
    fireEvent.click(add);
    expect(openAppsAdd).not.toHaveBeenCalled();

    fireEvent.pointerDown(add);
    await act(async () => { fireEvent.click(add); });
    // 形态收敛：添加应用直达唯一工作台应用页（不再写主窗 appsAddRequest 意图）
    expect(openAppsAdd).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().appsAddRequest).toBeNull();
  });

  it("拖拽取消（Esc）后状态清理：不残留拖动标记，真实点击不受影响", async () => {
    seedTwo();
    navNavigate.mockResolvedValue(launched("a"));
    render(<AppsLite />);
    const a = screen.getByRole("button", { name: "启动 Alpha" });
    const b = screen.getByRole("button", { name: "启动 Bravo" });
    const dt = dragData();

    fireEvent.dragStart(a, { dataTransfer: dt });
    // 未 drop 直接结束（用户按 Esc 取消）
    fireEvent.dragEnd(a, { dataTransfer: dt });
    expect(document.querySelector(".cap-app-slot.is-dragging")).toBeNull();
    expect(document.querySelector(".is-drop-before, .is-drop-after")).toBeNull();

    fireEvent.pointerDown(b);
    await act(async () => { fireEvent.click(b); });
    expect(navNavigate).toHaveBeenCalledWith("b");
  });
});

describe("AppsLite 名称提示（仅在截断时出现）", () => {
  it("名称完整显示不挂提示；被两行截断时才提示完整名称", () => {
    useNavigationStore.setState({
      targets: [target("a", "Obsidian")],
      targetsLoaded: true,
      targetsError: null,
    });
    render(<AppsLite />);
    const btn = screen.getByRole("button", { name: "启动 Obsidian" });
    const name = btn.querySelector(".cap-app-name") as HTMLElement;

    // 未截断：不重复弹同名提示
    expect(btn.dataset.tip).toBeUndefined();
    fireEvent.mouseEnter(btn);
    expect(btn.dataset.tip).toBeUndefined();

    // jsdom 不做真实排版：注入「已截断」的滚动高/可见高（两行 clamp）
    Object.defineProperty(name, "scrollHeight", { configurable: true, value: 42 });
    Object.defineProperty(name, "clientHeight", { configurable: true, value: 25 });

    fireEvent.mouseEnter(btn);
    expect(btn.dataset.tip).toBe("Obsidian");
    fireEvent.mouseLeave(btn);
    expect(btn.dataset.tip).toBeUndefined();

    // 键盘 Focus 长名称时仍可获得完整信息
    btn.focus();
    expect(btn.dataset.tip).toBe("Obsidian");
    btn.blur();
    expect(btn.dataset.tip).toBeUndefined();
  });

  it("网址/文件夹胶囊不再把路径当名称提示；截断时才提示名称", () => {
    const url = {
      ...target("u1", "示例站点"),
      target_type: "url" as const,
      url: "https://example.com/very/long/path",
    };
    useNavigationStore.setState({
      targets: [url] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    render(<AppsLite />);
    const chip = screen.getByRole("button", { name: "打开 示例站点" });
    expect(chip.dataset.tip).toBeUndefined();
    expect(chip.getAttribute("data-tip") ?? "").not.toContain("example.com");

    const name = chip.querySelector(".cap-recent-name") as HTMLElement;
    Object.defineProperty(name, "scrollWidth", { configurable: true, value: 200 });
    Object.defineProperty(name, "clientWidth", { configurable: true, value: 80 });
    fireEvent.mouseEnter(chip);
    expect(chip.dataset.tip).toBe("示例站点");
  });
});

describe("AppsLite 全部隐藏时的文案与入口", () => {
  function seed(items: unknown[]) {
    useNavigationStore.setState({
      targets: items as never[],
      targetsLoaded: true,
      targetsError: null,
    });
  }
  const hiddenApp = { ...target("h1", "隐藏应用"), hidden: true };
  const hiddenUrl = {
    ...target("h2", "隐藏站点"),
    target_type: "url" as const,
    url: "https://example.com",
    hidden: true,
  };

  it("只有应用隐藏：文案指向应用，并保留恢复与添加入口", async () => {
    seed([hiddenApp]);
    render(<AppsLite />);
    expect(await screen.findByText("已添加的应用均处于隐藏状态")).toBeTruthy();
    expect(screen.getByRole("button", { name: "恢复显示 隐藏应用" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "添加应用" })).toBeTruthy();
  });

  it("只有网址隐藏：不得误报「应用均处于隐藏状态」，添加入口仍在", async () => {
    seed([hiddenUrl]);
    render(<AppsLite />);
    expect(await screen.findByText("已添加的网址 / 文件夹 / 文件均处于隐藏状态")).toBeTruthy();
    expect(screen.queryByText("已添加的应用均处于隐藏状态")).toBeNull();
    expect(screen.getByRole("button", { name: "添加应用" })).toBeTruthy();
  });

  it("应用与网址都隐藏：使用中性文案，不为隐藏项自动取消隐藏", async () => {
    seed([hiddenApp, hiddenUrl]);
    render(<AppsLite />);
    expect(await screen.findByText("已添加的快捷目标均处于隐藏状态")).toBeTruthy();
    expect(navUpdateTarget).not.toHaveBeenCalled();
    // 两个恢复入口都在，且只有一个添加入口（网格已收起）
    expect(screen.getAllByRole("button", { name: /^恢复显示 / })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "添加应用" })).toHaveLength(1);
  });

  it("运行中的应用显示状态点与「运行中」快捷区，可一键关闭窗口", async () => {
    seed([target("a", "Obsidian")]);
    navTargetRunningStates.mockResolvedValue({ a: "has_window" });
    render(<AppsLite />);
    expect(await screen.findByTestId("running-list")).toBeTruthy();
    expect(screen.getByText("运行中（1）")).toBeTruthy();
    // 磁贴状态点由 CSS 渲染，这里确认结构位存在
    expect(document.querySelector(".cap-app-dot")).toBeTruthy();

    // 「运行中」区与运行中磁贴都有同一动作：这里点运行中区的关闭按钮
    fireEvent.click(
      within(screen.getByTestId("running-list")).getByRole("button", { name: "关闭 Obsidian 的窗口" }),
    );
    await waitFor(() => expect(navCloseTargetWindows).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(screen.getByText("已关闭「Obsidian」的 1 个窗口")).toBeTruthy());
  });

  it("仅后台进程（托盘驻留）也显示运行状态点，不止有窗口的应用", async () => {
    seed([target("a", "Clash Verge")]);
    navTargetRunningStates.mockResolvedValue({ a: "process_only" });
    render(<AppsLite />);
    expect(await screen.findByTestId("running-list")).toBeTruthy();
    // 绿点 = 运行中（有窗口或仅后台进程），与「运行中」快捷区同一口径
    expect(document.querySelector(".cap-app-dot")).toBeTruthy();
  });

  it("运行中磁贴内提供关闭窗口/退出应用按钮，非运行应用只有角落删除", async () => {
    useNavigationStore.setState({
      targets: [target("a", "Alpha"), target("b", "Bravo"), target("c", "Charlie")] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    navTargetRunningStates.mockResolvedValue({ a: "has_window", b: "process_only" });
    render(<AppsLite />);
    // 只有运行中磁贴渲染动作条
    await waitFor(() => expect(document.querySelectorAll(".cap-app-actions")).toHaveLength(2));
    const slotOf = (name: string) =>
      screen.getByRole("button", { name }).closest(".cap-app-slot") as HTMLElement;
    const alpha = within(slotOf("启动 Alpha"));
    const bravo = within(slotOf("启动 Bravo"));
    const charlie = within(slotOf("启动 Charlie"));
    // 有窗口：关闭窗口 + 退出应用在动作条里
    expect(alpha.getByRole("button", { name: "关闭 Alpha 的窗口" })).toBeTruthy();
    expect(alpha.getByRole("button", { name: "退出 Alpha" })).toBeTruthy();
    // 仅后台进程：没有窗口可关，只有退出
    expect(bravo.queryByRole("button", { name: "关闭 Bravo 的窗口" })).toBeNull();
    expect(bravo.getByRole("button", { name: "退出 Bravo" })).toBeTruthy();
    // 未运行：没有动作条，删除仍在角落
    expect(charlie.queryByRole("button", { name: "关闭 Charlie 的窗口" })).toBeNull();
    expect(charlie.queryByRole("button", { name: "退出 Charlie" })).toBeNull();
    // 删除对所有磁贴都在右上角
    for (const box of [alpha, bravo, charlie]) {
      expect(box.getByRole("button", { name: /^从快捷列表删除 / })).toBeTruthy();
    }

    fireEvent.click(alpha.getByRole("button", { name: "关闭 Alpha 的窗口" }));
    await waitFor(() => expect(navCloseTargetWindows).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(screen.getByText("已关闭「Alpha」的 1 个窗口")).toBeTruthy());
  });

  it("关闭窗口后应用仍在后台运行：如实提示，不把托盘驻留说成完全关闭", async () => {
    seed([target("a", "Clash Verge")]);
    // 挂载时窗口在；关闭后（托盘驻留）只剩后台进程
    navTargetRunningStates
      .mockResolvedValueOnce({ a: "has_window" })
      .mockResolvedValue({ a: "process_only" });
    render(<AppsLite />);
    expect(await screen.findByTestId("running-list")).toBeTruthy();
    fireEvent.click(
      within(screen.getByTestId("running-list")).getByRole("button", { name: "关闭 Clash Verge 的窗口" }),
    );
    await waitFor(() =>
      expect(screen.getByText("已关闭「Clash Verge」的窗口（应用仍在后台运行）")).toBeTruthy(),
    );
  });

  it("退出应用走 WM_QUIT 优雅档，未完全退出如实提示", async () => {
    seed([target("a", "Obsidian")]);
    navTargetRunningStates.mockResolvedValue({ a: "process_only" });
    navQuitTargetProcesses.mockResolvedValue({
      processTotal: 2,
      processExited: 1,
      postedThreads: 3,
    });
    render(<AppsLite />);
    expect(await screen.findByTestId("running-list")).toBeTruthy();
    // 仅后台进程没有窗口可关：不出现关闭按钮，退出按钮仍在
    expect(screen.queryByRole("button", { name: "关闭 Obsidian 的窗口" })).toBeNull();
    fireEvent.click(
      within(screen.getByTestId("running-list")).getByRole("button", { name: "退出 Obsidian" }),
    );
    await waitFor(() => expect(navQuitTargetProcesses).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(screen.getByText(/未完全退出（1\/2）/)).toBeTruthy());
    // 未完全退出：给出强制结束确认入口，但未经确认不得结束进程
    expect(screen.getByRole("alertdialog", { name: "确认强制结束应用进程" })).toBeTruthy();
    expect(navKillTargetProcesses).not.toHaveBeenCalled();
  });

  it("强制结束只在确认条确认后执行，并在结果里如实报数量", async () => {
    seed([target("a", "Clash Verge")]);
    navTargetRunningStates.mockResolvedValue({ a: "process_only" });
    navQuitTargetProcesses.mockResolvedValue({
      processTotal: 2,
      processExited: 0,
      postedThreads: 4,
    });
    navKillTargetProcesses.mockResolvedValue({ matched: 2, killed: 2, failedPids: [] });
    render(<AppsLite />);
    expect(await screen.findByTestId("running-list")).toBeTruthy();
    fireEvent.click(
      within(screen.getByTestId("running-list")).getByRole("button", { name: "退出 Clash Verge" }),
    );
    expect(await screen.findByRole("alertdialog", { name: "确认强制结束应用进程" })).toBeTruthy();
    expect(navKillTargetProcesses).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "强制结束" }));
    await waitFor(() => expect(navKillTargetProcesses).toHaveBeenCalledWith("a"));
    await waitFor(() =>
      expect(screen.getByText("已强制结束「Clash Verge」的 2 个进程")).toBeTruthy(),
    );
    expect(screen.queryByRole("alertdialog", { name: "确认强制结束应用进程" })).toBeNull();
  });

  it("取消强制结束只关确认条，不结束进程，也不丢失运行中状态", async () => {
    seed([target("a", "Clash Verge")]);
    navTargetRunningStates.mockResolvedValue({ a: "process_only" });
    navQuitTargetProcesses.mockResolvedValue({
      processTotal: 1,
      processExited: 0,
      postedThreads: 2,
    });
    render(<AppsLite />);
    expect(await screen.findByTestId("running-list")).toBeTruthy();
    const quitBtn = within(screen.getByTestId("running-list")).getByRole("button", {
      name: "退出 Clash Verge",
    });
    fireEvent.click(quitBtn);
    expect(await screen.findByRole("alertdialog", { name: "确认强制结束应用进程" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog", { name: "确认强制结束应用进程" })).toBeNull();
    expect(navKillTargetProcesses).not.toHaveBeenCalled();
    // 焦点还给触发退出的按钮
    await waitFor(() => expect(document.activeElement).toBe(quitBtn));
    expect(screen.getByTestId("running-list")).toBeTruthy();
  });

  it("收藏的应用在图标左上角渲染收藏角标，未收藏不渲染", async () => {
    useNavigationStore.setState({
      targets: [
        { ...target("a", "Alpha"), favorite: true },
        target("b", "Bravo"),
      ] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    render(<AppsLite />);
    const alpha = await screen.findByRole("button", { name: "启动 Alpha" });
    const bravo = screen.getByRole("button", { name: "启动 Bravo" });
    expect(alpha.querySelector(".cap-app-fav")).toBeTruthy();
    expect(bravo.querySelector(".cap-app-fav")).toBeNull();
    // 角标与运行点分开：收藏但未运行时（快照为空）不出现状态点
    expect(alpha.querySelector(".cap-app-dot")).toBeNull();
  });

  it("收藏应用固定最前，运行中应用其次，其余保持原顺序", async () => {
    useNavigationStore.setState({
      targets: [
        { ...target("a", "Alpha"), favorite: true },
        target("b", "Bravo"),
        target("c", "Charlie"),
      ] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    // Alpha 收藏但未运行、Bravo 有窗口、Charlie 未运行：
    // 收藏优先于运行中（旧实现会把 Bravo 冒到 Alpha 前面）
    navTargetRunningStates.mockResolvedValue({ b: "has_window" });
    render(<AppsLite />);
    await waitFor(() =>
      expect(
        [...document.querySelectorAll(".cap-app-slot .cap-app")].map((el) =>
          el.getAttribute("aria-label"),
        ),
      ).toEqual(["启动 Alpha", "启动 Bravo", "启动 Charlie"]),
    );
  });

  it("仅后台进程（托盘驻留）同样算运行中、排在未运行应用之前", async () => {
    useNavigationStore.setState({
      targets: [target("a", "Alpha"), target("b", "Bravo"), target("c", "Charlie")] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    navTargetRunningStates.mockResolvedValue({ c: "process_only" });
    render(<AppsLite />);
    await waitFor(() =>
      expect(
        [...document.querySelectorAll(".cap-app-slot .cap-app")].map((el) =>
          el.getAttribute("aria-label"),
        ),
      ).toEqual(["启动 Charlie", "启动 Alpha", "启动 Bravo"]),
    );
  });

  it("手动排序后运行中仍置顶，组内沿用手动顺序", async () => {
    writeAppGridOrder(["c", "b", "a"]);
    useNavigationStore.setState({
      targets: [target("a", "Alpha"), target("b", "Bravo"), target("c", "Charlie")] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    navTargetRunningStates.mockResolvedValue({ b: "has_window" });
    render(<AppsLite />);
    await waitFor(() =>
      expect(
        [...document.querySelectorAll(".cap-app-slot .cap-app")].map((el) =>
          el.getAttribute("aria-label"),
        ),
      ).toEqual(["启动 Bravo", "启动 Charlie", "启动 Alpha"]),
    );
  });

  it("手动排序时收藏仍固定最前，组内沿用手动顺序", async () => {
    writeAppGridOrder(["c", "b", "a"]);
    useNavigationStore.setState({
      targets: [
        target("a", "Alpha"),
        target("b", "Bravo"),
        { ...target("c", "Charlie"), favorite: true },
      ] as never[],
      targetsLoaded: true,
      targetsError: null,
    });
    navTargetRunningStates.mockResolvedValue({ b: "has_window" });
    render(<AppsLite />);
    await waitFor(() =>
      expect(
        [...document.querySelectorAll(".cap-app-slot .cap-app")].map((el) =>
          el.getAttribute("aria-label"),
        ),
      ).toEqual(["启动 Charlie", "启动 Bravo", "启动 Alpha"]),
    );
  });

  it("没有运行中的应用时不渲染运行中快捷区", async () => {
    seed([target("a", "Obsidian")]);
    navTargetRunningStates.mockResolvedValue({ a: "not_running" });
    render(<AppsLite />);
    expect(await screen.findByText("Obsidian")).toBeTruthy();
    expect(screen.queryByTestId("running-list")).toBeNull();
    expect(document.querySelector(".cap-app-dot")).toBeNull();
  });

  it("面板展开期间每 10s 刷新运行态，外部开关应用 ≤10s 反映到面板", async () => {
    vi.useFakeTimers();
    try {
      seed([target("a", "Obsidian")]);
      render(<AppsLite />);
      // 挂载时的首次查询
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const before = navTargetRunningStates.mock.calls.length;
      expect(before).toBeGreaterThanOrEqual(1);

      await act(async () => {
        vi.advanceTimersByTime(10_000);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(navTargetRunningStates.mock.calls.length).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AppsLite 一键收藏（W4）", () => {
  it("点击收藏：乐观更新立即生效，nav_update_target 带 favorite，权威刷新后接管", async () => {
    // 权威刷新结果：a 已收藏（loadTargets(true) 会用 navListTargets 覆盖 store）
    navListTargets.mockResolvedValue([
      { ...target("a", "Obsidian"), favorite: true, use_count: 0 },
      target("b", "Zed"),
    ]);
    useNavigationStore.setState({
      targets: [target("a", "Obsidian"), target("b", "Zed")],
      targetsLoaded: true,
      targetsError: null,
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");

    // 未收藏 → 点击后乐观置为收藏（aria 立即翻转，不等 IPC）
    fireEvent.click(screen.getByRole("button", { name: "收藏 Obsidian" }));
    expect(
      screen.getByRole("button", { name: "取消收藏 Obsidian" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(navUpdateTarget).toHaveBeenCalledWith("a", { favorite: true }),
    );
    // 写库成功后拉权威列表（loadTargets(true)）接管本地覆盖
    await waitFor(() => expect(navListTargets).toHaveBeenCalled());
    // 收藏项置顶规则不变：收藏的 Obsidian 排在 Zed 之前（收藏优先语义未被破坏）
    await waitFor(() => {
      const order = screen
        .getAllByRole("button", { name: /^启动 / })
        .map((el) => el.getAttribute("aria-label") ?? "");
      expect(order.indexOf("启动 Obsidian")).toBeGreaterThanOrEqual(0);
      expect(order.indexOf("启动 Zed")).toBeGreaterThanOrEqual(0);
      expect(order.indexOf("启动 Obsidian")).toBeLessThan(order.indexOf("启动 Zed"));
    });
  });

  it("取消收藏：favorite=false 写库", async () => {
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    useNavigationStore.setState({
      targets: [{ ...target("a", "Obsidian"), favorite: true }],
      targetsLoaded: true,
      targetsError: null,
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");
    fireEvent.click(screen.getByRole("button", { name: "取消收藏 Obsidian" }));
    await waitFor(() =>
      expect(navUpdateTarget).toHaveBeenCalledWith("a", { favorite: false }),
    );
  });

  it("收藏失败：回滚到旧值并给出错误反馈，不伪装成功", async () => {
    navUpdateTarget.mockRejectedValueOnce({ message: "db locked" });
    navListTargets.mockResolvedValue([target("a", "Obsidian")]);
    useNavigationStore.setState({
      targets: [target("a", "Obsidian")],
      targetsLoaded: true,
      targetsError: null,
    });
    render(<AppsLite />);
    await screen.findByText("Obsidian");

    fireEvent.click(screen.getByRole("button", { name: "收藏 Obsidian" }));
    await waitFor(() => expect(navUpdateTarget).toHaveBeenCalled());
    // 失败回滚：aria 回到「收藏」
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "收藏 Obsidian" })).toBeTruthy(),
    );
    // 底栏错误反馈（不是成功文案）
    await waitFor(() =>
      expect(screen.getByText(/收藏「Obsidian」失败/)).toBeTruthy(),
    );
  });
});
