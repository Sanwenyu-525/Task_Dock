// @vitest-environment jsdom
//! 浏览器工作页：列表/搜索/打开/新增/收藏/删除的真实业务行为。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavTarget } from "../../../lib/navigation";
import browserCss from "./browser-page.css?raw";
import BrowserWorkspace from "./BrowserWorkspace";

const navMock = vi.hoisted(() => ({
  navNavigate: vi.fn(),
  navUpdateTarget: vi.fn(),
  navDeleteTarget: vi.fn(),
  navSaveTarget: vi.fn(),
  navTargetRunningStates: vi.fn(),
  resultMessage: (result: { success: boolean }, name: string) =>
    result.success ? `「${name}」已打开` : `「${name}」跳转失败`,
}));
const storeMock = vi.hoisted(() => ({
  state: {
    targets: [] as NavTarget[],
    targetsLoaded: true,
    targetsError: null as string | null,
    loadTargets: vi.fn(async () => "ok"),
  },
}));
const uiMock = vi.hoisted(() => ({ showToast: vi.fn() }));
const clipboardMock = vi.hoisted(() => ({ copyText: vi.fn(async () => true) }));

vi.mock("../../../lib/navigation", () => navMock);
vi.mock("../../../store/useNavigationStore", () => ({
  useNavigationStore: () => storeMock.state,
}));
vi.mock("../../../store/useUiStore", () => ({
  useUiStore: (selector: (state: typeof uiMock) => unknown) => selector(uiMock),
}));
vi.mock("../../../lib/clipboard", () => clipboardMock);
vi.mock("./WebsiteFavicon", () => ({ default: () => null }));

afterEach(() => {
  cleanup();
});

function navTarget(overrides: Partial<NavTarget>): NavTarget {
  return {
    id: "t1",
    display_name: "示例",
    target_type: "url",
    app_key: "https://example.com",
    exe_path: "",
    launch_args: "",
    working_dir: "",
    app_user_model_id: "",
    url: "https://example.com",
    path: "",
    agent_source_id: "",
    agent_session_id: "",
    window_title_hint: "",
    icon: "",
    category: "",
    favorite: false,
    hidden: false,
    last_used_at: null,
    use_count: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    browser_target_id: null,
    ...overrides,
  };
}

const chrome = navTarget({
  id: "chrome",
  display_name: "Chrome",
  target_type: "application",
  category: "browser",
  url: "",
});
const github = navTarget({
  id: "gh",
  display_name: "GitHub",
  url: "https://github.com",
  favorite: true,
  last_used_at: "2026-12-01T09:00:00Z",
  browser_target_id: "chrome",
});
const docs = navTarget({
  id: "docs",
  display_name: "内部文档",
  url: "https://docs.example.com/guide",
});

beforeEach(() => {
  navMock.navNavigate.mockReset().mockResolvedValue({
    success: true,
    requested_action: "open_url",
    actual_action: "open_url",
    fallback_used: false,
    target_id: "gh",
    verification_level: "process-spawned",
  });
  navMock.navUpdateTarget.mockReset().mockResolvedValue(undefined);
  navMock.navDeleteTarget.mockReset().mockResolvedValue(undefined);
  navMock.navSaveTarget.mockReset().mockResolvedValue(github);
  navMock.navTargetRunningStates.mockReset().mockResolvedValue({});
  storeMock.state.targets = [chrome, github, docs];
  storeMock.state.targetsLoaded = true;
  storeMock.state.targetsError = null;
  storeMock.state.loadTargets.mockClear();
  uiMock.showToast.mockClear();
  clipboardMock.copyText.mockClear();
});

describe("BrowserWorkspace", () => {
  it("只显示网址目标，左栏计数来自真实字段", () => {
    const onBack = vi.fn();
    render(<BrowserWorkspace onBack={onBack} />);
    expect(screen.getByRole("button", { name: "打开 GitHub" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开 内部文档" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "打开 Chrome" })).toBeNull();
    expect(screen.getByText("2 个网址")).toBeTruthy();
    const favorite = screen.getByRole("button", { name: /收藏网址/ });
    expect(within(favorite).getByText("1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回应用库" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("搜索按名称/域名过滤并显示空结果", () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    const search = screen.getByRole("textbox", { name: "搜索网址" });
    fireEvent.change(search, { target: { value: "docs.example" } });
    expect(screen.queryByRole("button", { name: "打开 GitHub" })).toBeNull();
    expect(screen.getByRole("button", { name: "打开 内部文档" })).toBeTruthy();
    fireEvent.change(search, { target: { value: "不存在" } });
    expect(screen.getByText("当前筛选下没有网址")).toBeTruthy();
  });

  it("点击卡片用统一导航打开并给出反馈", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 GitHub" }));
    await waitFor(() => expect(navMock.navNavigate).toHaveBeenCalledWith("gh"));
    await waitFor(() =>
      expect(uiMock.showToast).toHaveBeenCalledWith("「GitHub」已打开", { kind: "success" }),
    );
  });

  it("新增网址：自动生成名称并提交所选浏览器", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "添加网址" }));
    fireEvent.change(screen.getByLabelText("网址"), {
      target: { value: "example.com/docs" },
    });
    expect((screen.getByLabelText("网站名称") as HTMLInputElement).value).toBe("Example");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(navMock.navSaveTarget).toHaveBeenCalledWith(
        expect.objectContaining({
          target_type: "url",
          url: "https://example.com/docs",
          display_name: "Example",
        }),
      ),
    );
    await waitFor(() => expect(storeMock.state.loadTargets).toHaveBeenCalled());
  });

  it("非法网址就地提示且不提交", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "添加网址" }));
    fireEvent.change(screen.getByLabelText("网址"), {
      target: { value: "file:///C:/secret.txt" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("只支持 http/https 网址")).toBeTruthy();
    expect(navMock.navSaveTarget).not.toHaveBeenCalled();
  });

  it("收藏按钮走同一补丁，不打开网址", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "取消收藏 GitHub" }));
    await waitFor(() =>
      expect(navMock.navUpdateTarget).toHaveBeenCalledWith("gh", { favorite: false }),
    );
    expect(navMock.navNavigate).not.toHaveBeenCalled();
  });

  it("删除需要确认，确认后调用后端并刷新", async () => {
    render(<BrowserWorkspace onBack={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "GitHub 的更多操作" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }));
    expect(
      await screen.findByText("确定删除「GitHub」？该操作不会影响浏览器本身的收藏。"),
    ).toBeTruthy();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(navMock.navDeleteTarget).toHaveBeenCalledWith("gh"));
  });
});


/** 取选择器后的第一个声明块（本文件守卫的选择器为平铺声明）。 */
function declarationBlock(css: string, selector: string): string {
  const index = css.indexOf(selector);
  expect(index, `缺少选择器 ${selector}`).toBeGreaterThanOrEqual(0);
  const start = css.indexOf("{", index);
  const end = css.indexOf("}", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return css.slice(start + 1, end);
}

describe("BROWSER-GRID-01：网址网格按内容宽度自适应", () => {
  it("使用 auto-fit 与合理最小列宽，不再写死 auto-fill", () => {
    const grid = declarationBlock(browserCss, ".browser-grid");
    expect(grid).toMatch(/grid-template-columns:\s*repeat\(\s*auto-fit/);
    // min(220px, 100%)：窄内容区轨道不撑破容器。
    expect(grid).toMatch(/minmax\(min\(220px,\s*100%\),\s*1fr\)/);
    expect(grid).not.toMatch(/auto-fill/);
    expect(grid).toMatch(/justify-items:\s*center/);
    expect(grid).toMatch(/align-content:\s*start/);
    expect(grid).toMatch(/min-width:\s*0/);
  });

  it("卡片 100% 吃满轨道、单卡上限 360px、min-width 0 防横向溢出", () => {
    const card = declarationBlock(browserCss, ".browser-card");
    expect(card).toMatch(/width:\s*100%/);
    expect(card).toMatch(/max-width:\s*360px/);
    expect(card).toMatch(/min-width:\s*0/);
  });

  it("没有依赖视口宽度的强制单列规则", () => {
    // 网格只保留一个声明块；任何 @media 里的第二份 .browser-grid 都会破坏
    // 「列数由网格自身内容宽算出」的契约。
    expect((browserCss.match(/\.browser-grid\s*\{/g) ?? []).length).toBe(1);
    expect(browserCss).not.toMatch(/@media[^{]*max-width[^{]*\{[^}]*\.browser-grid/);
  });
});
