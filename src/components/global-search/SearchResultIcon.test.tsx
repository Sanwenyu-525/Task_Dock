// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import {
  FileText,
  Globe,
  Image as ImageIcon,
  Link2,
  ListTodo,
  NotebookText,
  ShoppingBag,
  Type,
} from "lucide-react";
import { navAppIcon, navListTargets, navWebsiteFavicon } from "../../lib/navigation";
import type { GlobalSearchResult } from "../../lib/globalSearchBridge";
import type { NavTarget } from "../../lib/navigation";
import { useNavigationStore } from "../../store/useNavigationStore";
import { resetFaviconCacheForTests } from "../ui/websiteFaviconCache";
import {
  extractHttpUrl,
  resolveKindIcon,
  resolveResultUrl,
  resolveSearchIcon,
  SearchResultIcon,
} from "./SearchResultIcon";
import {
  ensureTargetUrlsLoaded,
  resetTargetUrlsRequestForTests,
  resolveTargetUrl,
} from "./searchTargetUrls";

vi.mock("../../lib/navigation", () => ({
  avatarHue: () => 210,
  navAppIcon: vi.fn(),
  navListTargets: vi.fn(),
  navWebsiteFavicon: vi.fn(),
}));

const PNG = "data:image/png;base64,AAAA";

function target(id: string, url: string): NavTarget {
  return { id, display_name: "QQ邮箱", target_type: "url", url } as unknown as NavTarget;
}

function item(over: Partial<GlobalSearchResult>): GlobalSearchResult {
  return {
    id: "r1",
    category: "apps",
    kind: "application",
    title: "QQ邮箱",
    subtitle: "",
    snippet: "",
    occurred_at: null,
    status: null,
    priority: null,
    target_id: "t1",
    parent_id: null,
    workspace_project_id: null,
    ...over,
  };
}

beforeEach(() => {
  resetTargetUrlsRequestForTests();
  resetFaviconCacheForTests();
  vi.mocked(navAppIcon).mockReset();
  vi.mocked(navWebsiteFavicon).mockReset();
  vi.mocked(navListTargets).mockReset();
  vi.mocked(navListTargets).mockResolvedValue([]);
  useNavigationStore.setState({ targets: [], targetsLoaded: false, targetsError: null });
});

describe("resolveSearchIcon", () => {
  it("仅应用与网址分类的目标 id 视为真实图标身份", () => {
    expect(resolveSearchIcon(item({}))).toEqual({ type: "app", targetId: "t1" });
    // 网址目标同样携带 navigation_targets.id：才能解析到站点 favicon。
    expect(resolveSearchIcon(item({ category: "websites", kind: "url", target_id: "site-1" }))).toEqual({
      type: "app",
      targetId: "site-1",
    });
    // 其他分类的 target_id 是跳转定位主键（任务/剪贴板条目 id），不能拿去提取应用图标。
    expect(resolveSearchIcon(item({ category: "tasks", kind: "task", target_id: "task-9" }))).toEqual({
      type: "placeholder",
    });
  });

  it("空白目标 id 按缺失处理", () => {
    expect(resolveSearchIcon(item({ target_id: "  " }))).toEqual({ type: "placeholder" });
    expect(
      resolveSearchIcon(item({ target_id: null, category: "clipboard", kind: "url" })),
    ).toEqual({ type: "placeholder" });
    expect(
      resolveSearchIcon(item({ target_id: null, category: "notes", kind: "mystery" })),
    ).toEqual({ type: "placeholder" });
  });

  // 契约锁死：除 apps / websites 外的分类一律没有真实图标身份，target_id 是跳转定位主键，
  // 严禁被当作应用 target_id 去提取图标。
  const NON_APP_CATEGORIES = [
    ["tasks", "task"],
    ["clipboard", "text"],
    ["capture", "capture"],
    ["shelf", "file"],
    ["notes", "note"],
    ["knowledge", "text"],
    ["life", "life_item"],
    ["agents", "session"],
    ["workspace", "snapshot"],
    ["planning", "feature"],
  ] as const;

  it.each(NON_APP_CATEGORIES)("%s 分类：target_id 是定位主键，只走类型图标", (category, kind) => {
    expect(resolveSearchIcon(item({ category, kind, target_id: "row-pk-99" }))).toEqual({
      type: "placeholder",
    });
  });

  it("apps 分类：null / 空串 / 纯空白 target_id 都按缺失处理", () => {
    for (const target_id of [null, "", "   "]) {
      expect(resolveSearchIcon(item({ category: "apps", kind: "application", target_id }))).toEqual({
        type: "placeholder",
      });
    }
  });
});

describe("resolveKindIcon", () => {
  it("已登记子类型映射到对应线性图标", () => {
    expect(resolveKindIcon("url", "clipboard")).toBe(Globe);
    expect(resolveKindIcon("link", "capture")).toBe(Link2);
    expect(resolveKindIcon("task", "tasks")).toBe(ListTodo);
    expect(resolveKindIcon("image", "shelf")).toBe(ImageIcon);
    expect(resolveKindIcon("note", "notes")).toBe(NotebookText);
  });

  it("未登记 kind 回落到分类图标，分类也未知时用通用图标", () => {
    expect(resolveKindIcon("mystery", "clipboard")).toBe(Type);
    expect(resolveKindIcon("mystery", "life")).toBe(ShoppingBag);
    expect(resolveKindIcon("mystery", "unknown-category")).toBe(FileText);
  });
});

describe("extractHttpUrl / resolveResultUrl", () => {
  it("取首个 http(s) 网址，并去掉尾部标点", () => {
    expect(extractHttpUrl("https://wx.mail.qq.com/home")).toBe("https://wx.mail.qq.com/home");
    expect(extractHttpUrl("看这个 https://example.com/a?b=1，很实用")).toBe("https://example.com/a?b=1");
    expect(extractHttpUrl("（https://example.com/x）")).toBe("https://example.com/x");
    expect(extractHttpUrl("https://example.com/x.")).toBe("https://example.com/x");
  });

  it("没有 scheme / 非 http 一律不猜", () => {
    expect(extractHttpUrl("wx.mail.qq.com/home")).toBeNull();
    expect(extractHttpUrl("report.docx")).toBeNull();
    expect(extractHttpUrl("ftp://example.com/file")).toBeNull();
    expect(extractHttpUrl("")).toBeNull();
    expect(extractHttpUrl(null)).toBeNull();
  });

  it("只有链接类条目才取网址，且按分类选择先看摘要还是标题", () => {
    // 剪贴板：摘要就是原链接（标题已去掉 scheme）。
    expect(
      resolveResultUrl({
        category: "clipboard",
        kind: "url",
        title: "wx.mail.qq.com/home",
        snippet: "https://wx.mail.qq.com/home",
      }),
    ).toBe("https://wx.mail.qq.com/home");
    // 收集箱：标题是正文首行（链接），摘要可能是备注。
    expect(
      resolveResultUrl({
        category: "capture",
        kind: "link",
        title: "https://example.com/post",
        snippet: "周末再看",
      }),
    ).toBe("https://example.com/post");
    // 普通文本即使含网址也不是链接条目。
    expect(
      resolveResultUrl({
        category: "clipboard",
        kind: "text",
        title: "笔记",
        snippet: "https://example.com",
      }),
    ).toBeNull();
    // 文件暂存的 link 是文件引用，不是网址。
    expect(
      resolveResultUrl({
        category: "shelf",
        kind: "link",
        title: "wx.mail.qq.com/home",
        snippet: "",
      }),
    ).toBeNull();
  });
});

describe("SearchResultIcon", () => {
  it("可执行应用：取到真实图标就显示图片，不再显示类型图标", async () => {
    vi.mocked(navAppIcon).mockResolvedValue({ url: PNG, light: false });
    const { container } = render(<SearchResultIcon item={item({ target_id: "icon-hit-app" })} />);

    await waitFor(() => expect(container.querySelector("img")).toBeTruthy());
    const img = container.querySelector("img") as HTMLImageElement;
    expect(img.src).toContain(PNG);
    expect(container.querySelector('[data-gs-icon="app"]')).toBeTruthy();
    // 类型图标只在没有真实图标身份时出现，真实图标加载成功后不应残留。
    expect(container.querySelector('[data-gs-icon="kind"]')).toBeNull();
    expect(navAppIcon).toHaveBeenCalledWith({ targetId: "icon-hit-app" });
  });

  it("可执行应用：提取失败回退名称首字母，回退边界仍在图标位内", async () => {
    vi.mocked(navAppIcon).mockResolvedValue(null);
    const { container } = render(<SearchResultIcon item={item({ target_id: "icon-miss-app", title: "微信" })} />);

    await waitFor(() => expect(container.querySelector(".app-icon-letter")?.textContent).toBe("微"));
    expect(container.querySelector('[data-gs-icon="app"]')).toBeTruthy();
    expect(container.querySelector('[data-gs-icon="kind"]')).toBeNull();
  });

  it("网址目标：清单里有 URL 时用站点真实图标", async () => {
    // 目标清单是权威来源：面板打开时会读一次，mock 与预置状态保持一致。
    vi.mocked(navListTargets).mockResolvedValue([target("url-target-app", "https://wx.mail.qq.com/home")]);
    useNavigationStore.setState({
      targets: [target("url-target-app", "https://wx.mail.qq.com/home")],
      targetsLoaded: true,
    });
    vi.mocked(navWebsiteFavicon).mockResolvedValue({
      data_url: PNG,
      mime: "image/png",
      source_url: "https://wx.mail.qq.com/favicon.ico",
      fetched_at: new Date().toISOString(),
      cached: false,
    });

    const { container } = render(
      <SearchResultIcon
        item={item({ category: "websites", target_id: "url-target-app", kind: "url" })}
      />,
    );

    await waitFor(() => expect(container.querySelector("img.website-favicon")).toBeTruthy());
    expect(container.querySelector('[data-gs-icon="site"]')).toBeTruthy();
    expect(navWebsiteFavicon).toHaveBeenCalledWith("https://wx.mail.qq.com/home", false);
    expect(navAppIcon).not.toHaveBeenCalled();
  });

  it("网址目标：URL 未就绪时保持字母头像，不请求 exe 图标", () => {
    const { container } = render(
      <SearchResultIcon
        item={item({ category: "websites", target_id: "url-no-map", kind: "url", title: "QQ邮箱" })}
      />,
    );
    expect(navAppIcon).not.toHaveBeenCalled();
    expect(navWebsiteFavicon).not.toHaveBeenCalled();
    expect(container.querySelector(".app-icon-letter")?.textContent).toBe("Q");
    expect(container.querySelector('[data-gs-icon="app"]')).toBeTruthy();
  });

  it("剪贴板链接条目：结果自带网址时直接复用站点 favicon 链路", async () => {
    vi.mocked(navWebsiteFavicon).mockResolvedValue({
      data_url: PNG,
      mime: "image/png",
      source_url: "https://derived.example.com/favicon.ico",
      fetched_at: new Date().toISOString(),
      cached: false,
    });

    const { container } = render(
      <SearchResultIcon
        item={item({
          category: "clipboard",
          kind: "url",
          target_id: "clip-1",
          title: "derived.example.com/page",
          snippet: "https://derived.example.com/page",
        })}
      />,
    );

    await waitFor(() => expect(container.querySelector("img.website-favicon")).toBeTruthy());
    expect(container.querySelector('[data-gs-icon="site"]')).toBeTruthy();
    expect(navWebsiteFavicon).toHaveBeenCalledWith("https://derived.example.com/page", false);
    // 剪贴板条目没有导航目标身份，不走 exe 图标提取。
    expect(navAppIcon).not.toHaveBeenCalled();
  });

  it("没有真实图标身份的条目渲染子类型线性图标（不再用两字占位字形）", () => {
    const { container } = render(
      <SearchResultIcon item={item({ category: "clipboard", kind: "url", target_id: null })} />,
    );
    const chip = container.querySelector('[data-gs-icon="kind"]');
    expect(chip).toBeTruthy();
    expect(chip?.textContent).toBe("");
    expect(chip?.querySelector("svg")).toBeTruthy();
    expect(chip?.className).toContain("gs-kind-url");
    expect(container.querySelector("img")).toBeNull();
    expect(navAppIcon).not.toHaveBeenCalled();
    expect(navWebsiteFavicon).not.toHaveBeenCalled();
  });
});

describe("非应用分类的图标身份契约（组件层）", () => {
  const NON_APP = [
    ["tasks", "task"],
    ["clipboard", "text"],
    ["capture", "link"],
    ["shelf", "file"],
    ["notes", "note"],
    ["knowledge", "text"],
    ["life", "life_item"],
    ["agents", "session"],
    ["workspace", "snapshot"],
    ["planning", "feature"],
  ] as const;

  it.each(NON_APP)("%s 分类：渲染子类型线性图标，不取应用图标/站点 favicon", (category, kind) => {
    const { container } = render(
      <SearchResultIcon
        item={item({ category, kind, target_id: "row-pk-99", title: "条目" })}
      />,
    );
    const chip = container.querySelector('[data-gs-icon="kind"]');
    expect(chip?.querySelector("svg")).toBeTruthy();
    expect(chip?.className).toContain(`gs-kind-${kind}`);
    expect(container.querySelector("img")).toBeNull();
    expect(navAppIcon).not.toHaveBeenCalled();
    expect(navWebsiteFavicon).not.toHaveBeenCalled();
  });
});

describe("Agent 分类图标", () => {
  it("会话与轮次都用产品「智能体核心」图标，和 Agent 页/导航同一枚", () => {
    for (const kind of ["session", "run"]) {
      const { container } = render(
        <SearchResultIcon
          item={item({
            category: "agents",
            kind,
            target_id: "row-pk-99",
            title: "ZCode 会话 · 4fc8e019",
          })}
        />,
      );
      const chip = container.querySelector('[data-gs-icon="kind"]');
      expect(chip?.querySelector('[data-agent-icon="core"]')).toBeTruthy();
    }
  });

  it("其他分类不受影响，仍是各自的线性图标", () => {
    const { container } = render(
      <SearchResultIcon item={item({ category: "clipboard", kind: "text", target_id: "clip-1" })} />,
    );
    expect(container.querySelector('[data-agent-icon="core"]')).toBeNull();
  });
});

describe("网址目标降级：清单未就绪 / 未命中都保持字母头像", () => {
  it("清单已加载但 id 不在清单里：保持字母头像，不闪空位、不报错", () => {
    useNavigationStore.setState({
      targets: [target("other-app", "https://example.com")],
      targetsLoaded: true,
    });
    const { container } = render(
      <SearchResultIcon item={item({ target_id: "url-missing", kind: "url", title: "QQ邮箱" })} />,
    );
    expect(navWebsiteFavicon).not.toHaveBeenCalled();
    expect(navAppIcon).not.toHaveBeenCalled();
    expect(container.querySelector(".app-icon-letter")?.textContent).toBe("Q");
    expect(container.querySelector('[data-gs-icon="app"]')).toBeTruthy();
  });

  it("清单未就绪（targets 为空）：保持字母头像，不请求 favicon", () => {
    const { container } = render(
      <SearchResultIcon item={item({ target_id: "url-not-ready", kind: "url", title: "钉钉" })} />,
    );
    expect(navWebsiteFavicon).not.toHaveBeenCalled();
    expect(navAppIcon).not.toHaveBeenCalled();
    expect(container.querySelector(".app-icon-letter")?.textContent).toBe("钉");
  });
});

describe("ensureTargetUrlsLoaded 失败链路", () => {
  async function flushMicrotasks() {
    await Promise.resolve();
    await Promise.resolve();
  }

  it("loadTargets 返回 error：不抛未捕获异常，下次打开面板可重试（不无限循环）", async () => {
    const spy = vi.spyOn(useNavigationStore.getState(), "loadTargets");
    spy.mockResolvedValue("error");

    expect(() => ensureTargetUrlsLoaded()).not.toThrow();
    await flushMicrotasks();
    expect(spy).toHaveBeenCalledTimes(1);

    // 失败复位单飞标志：下一次 ensure 调用允许重新请求（下次打开面板重试）。
    ensureTargetUrlsLoaded();
    await flushMicrotasks();
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  it("loadTargets reject：不产生未捕获异常，下次打开面板可重试", async () => {
    const spy = vi.spyOn(useNavigationStore.getState(), "loadTargets");
    spy.mockRejectedValue(new Error("boom"));

    expect(() => ensureTargetUrlsLoaded()).not.toThrow();
    await flushMicrotasks();
    expect(spy).toHaveBeenCalledTimes(1);

    ensureTargetUrlsLoaded();
    await flushMicrotasks();
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});

describe("resolveTargetUrl 纯函数：空清单/未命中/空白网址稳定回落 null", () => {
  it("targetId 为空、清单为空、id 未命中、url 为空白时都返回 null", () => {
    expect(resolveTargetUrl([], null)).toBeNull();
    expect(resolveTargetUrl([], "t1")).toBeNull();
    expect(resolveTargetUrl([target("t1", "https://a.com")], "missing")).toBeNull();
    expect(resolveTargetUrl([target("t1", "   ")], "t1")).toBeNull();
  });

  it("命中时返回 trim 后的网址；相同输入返回稳定引用（原始值）", () => {
    const targets = [target("t1", "  https://a.com/  ")];
    const first = resolveTargetUrl(targets, "t1");
    const second = resolveTargetUrl(targets, "t1");
    expect(first).toBe("https://a.com/");
    expect(Object.is(first, second)).toBe(true);
  });
});
