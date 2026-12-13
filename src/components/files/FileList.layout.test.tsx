/**
 * @vitest-environment jsdom
 *
 * A04 文件工作区：列表响应式布局定向验证（第六轮补强）。
 * - 列表视图渲染吸顶表头（名称/修改时间/大小/类型），网格视图不渲染表头；
 * - 表头与文件行**共用**同一套 Grid 列定义，禁止各行自定列宽；
 * - 560/440/360 三个容器断点逐级隐藏次要列、缩短时间列，文件名列不归零；
 * - 超长文件名不撑破行，title 属性保留全名；
 * - 虚拟化只渲染窗口内行；表头高度与滚动偏移常量一致，不遮挡首行；
 * - 目录重挂载（布局预设切换/分栏重排）后按锚点文件恢复上次滚动位置。
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";

const localeMock = vi.hoisted(() => ({ current: "zh-CN" }));

afterEach(() => {
  cleanup();
  localeMock.current = "zh-CN";
  useFilesWorkspaceStore.setState({ colWidths: {}, trailGhost: 16, trailBaseWidths: null });
});

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: localeMock.current,
    preference: localeMock.current,
    setPreference: vi.fn(),
    t: (key: string) => {
      if (localeMock.current === "en-US") {
        if (key === "fw.inspector.kindFolder") return "Folder";
        if (key === "fw.inspector.kindFile") return "File";
      }
      return key;
    },
  }),
}));

import FileList, { BOTTOM_PAD, GRID_METRICS, LIST_ROW_H, TOP_PAD, type FileListProps } from "./FileList";
import type { FsEntry } from "../../lib/bridge";
import { readCssSource } from "../../test/readCssSource";

const css = readCssSource("src/components/files/files.css");

const entry = (name: string, index: number): FsEntry => ({
  name,
  kind: "file",
  ext: "txt",
  size: 100 + index,
  modifiedMs: 1,
  hidden: false,
  category: "text",
});

const baseProps: Omit<FileListProps, "entries" | "dirPath" | "viewMode"> = {
  selectedPaths: new Set(),
  activePath: null,
  dropTargetPath: null,
  thumbnails: false,
  onEntryPointerDown: vi.fn(),
  onEntryActivate: vi.fn(),
  onEntryContextMenu: vi.fn(),
  onBodyPointerDown: vi.fn(),
  onBodyContextMenu: vi.fn(),
};

const many = Array.from({ length: 60 }, (_, i) => entry(`file-${String(i).padStart(3, "0")}.txt`, i));

describe("FileList 列表表头", () => {
  it("列表视图渲染与列对齐的吸顶表头，网格视图不渲染表头", () => {
    const { rerender, container } = render(
      <FileList {...baseProps} entries={many} dirPath="D:\\a-list" viewMode="list" />,
    );

    const head = container.querySelector(".fw-list-head");
    expect(head).toBeTruthy();
    // 表头列名不带「按」字（排序菜单的 fw.sort.* 保留给排序入口；列名暂走代码内双语映射）。
    expect(head?.querySelector(".fw-row-name")?.textContent).toBe("名称");
    expect(head?.querySelector(".fw-row-time")?.textContent).toBe("修改日期");
    expect(head?.querySelector(".fw-row-size")?.textContent).toBe("大小");
    expect(head?.querySelector(".fw-row-type")?.textContent).toBe("类型");

    rerender(<FileList {...baseProps} entries={many} dirPath="D:\\a-list" viewMode="grid" />);
    expect(container.querySelector(".fw-list-head")).toBeNull();
  });

  it("英语模式下目录和无扩展名文件使用本地化类型，有扩展名时仍大写", () => {
    localeMock.current = "en-US";
    const mixed: FsEntry[] = [
      { ...entry("archive", 0), kind: "dir", ext: "", size: null, category: "folder" },
      { ...entry("LICENSE", 1), ext: "" },
      { ...entry("readme.txt", 2), ext: "txt" },
    ];
    render(<FileList {...baseProps} entries={mixed} dirPath="D:\\type-labels" viewMode="list" />);

    const typeOf = (name: string) =>
      screen.getByText(name).closest('[role="option"]')?.querySelector(".fw-row-type")?.textContent;
    expect(typeOf("archive")).toBe("Folder");
    expect(typeOf("LICENSE")).toBe("File");
    expect(typeOf("readme.txt")).toBe("TXT");
  });

  it("只有当前排序列显示真实方向箭头；其他列仅在悬停时出现低对比提示", () => {
    const onSortChange = vi.fn();
    const { container } = render(
      <FileList
        {...baseProps}
        entries={many}
        dirPath="D:\\a-list"
        viewMode="list"
        sortField="modified"
        sortAsc={false}
        onSortChange={onSortChange}
      />,
    );
    const head = container.querySelector(".fw-list-head");
    const nameHead = head?.querySelector<HTMLButtonElement>(".fw-row-name");
    const timeHead = head?.querySelector<HTMLButtonElement>(".fw-row-time");
    // 当前排序列：真实向下箭头容器 + is-sorted。
    expect(timeHead?.getAttribute("aria-pressed")).toBe("true");
    expect(timeHead?.querySelector(".fw-head-sort-direction")).toBeTruthy();
    expect(timeHead?.className).toContain("is-sorted");
    // 非当前列：只有带 hint 类的提示图标，没有方向容器，也不标记 aria-pressed。
    expect(nameHead?.getAttribute("aria-pressed")).toBe("false");
    expect(nameHead?.querySelector(".fw-head-sort-direction")).toBeNull();
    expect(nameHead?.querySelector(".fw-head-sort-hint")).toBeTruthy();
    fireEvent.click(nameHead!);
    expect(onSortChange).toHaveBeenCalledWith("name");
    fireEvent.click(timeHead!);
    expect(onSortChange).toHaveBeenCalledWith("modified");
  });

  it("网格小/中/大三档使用不同卡片尺寸，普通文档只占小图标容器", () => {
    const { container, rerender } = render(
      <FileList {...baseProps} entries={many} dirPath="D:\\a-list" viewMode="grid" gridSize="small" />,
    );
    const cell = () => container.querySelector<HTMLElement>(".fw-cell")!;
    expect(cell().style.width).toBe("104px");
    expect(cell().style.height).toBe("110px");

    rerender(
      <FileList {...baseProps} entries={many} dirPath="D:\\a-list" viewMode="grid" gridSize="medium" />,
    );
    expect(cell().style.width).toBe("144px");
    expect(cell().style.height).toBe("140px");

    rerender(
      <FileList {...baseProps} entries={many} dirPath="D:\\a-list" viewMode="grid" gridSize="large" />,
    );
    expect(cell().style.width).toBe("208px");
    expect(cell().style.height).toBe("196px");
  });

  it("网格卡片按类型分型：文档用 docThumb，文件夹用固定的较大 folderThumb，图片/视频仍用缩略图主体", () => {
    const mixed: FsEntry[] = [
      entry("readme.md", 0),
      { ...entry("folder", 1), kind: "dir", ext: "", category: "folder" },
      { ...entry("photo.png", 2), ext: "png", category: "image" },
      { ...entry("clip.mp4", 3), ext: "mp4", category: "video" },
    ];
    const { container } = render(
      <FileList {...baseProps} entries={mixed} dirPath="D:\\a-mixed" viewMode="grid" gridSize="medium" />,
    );
    const cells = Array.from(container.querySelectorAll<HTMLElement>(".fw-cell"));
    const art = (i: number) => cells[i].querySelector<HTMLElement>(".fw-cell-thumb")!;
    expect(art(0).className).toContain("is-document");
    expect(art(0).style.width).toBe("76px");
    expect(art(1).className).toContain("is-folder");
    expect(art(1).style.width).toBe(`${GRID_METRICS.medium.folderThumb}px`);
    expect(art(2).className).toContain("is-media");
    expect(art(2).style.width).toBe("88px");
    expect(art(3).className).toContain("is-media");
    expect(art(3).style.width).toBe("88px");
    // 卡片名称走全局 data-tip（不是浏览器原生 title），悬停可看完整文件名。
    expect(cells[0].querySelector(".fw-cell-name")?.getAttribute("data-tip")).toBe("readme.md");
  });

  it("卡片几何与 GRID_METRICS 同源：宽高/字号只用度量值，不另立尺寸", () => {
    const { container, rerender } = render(
      <FileList {...baseProps} entries={many} dirPath="D:\\a-metrics" viewMode="grid" gridSize="small" />,
    );
    const cell = () => container.querySelector<HTMLElement>(".fw-cell")!;
    for (const size of ["small", "medium", "large"] as const) {
      if (size !== "small") {
        rerender(
          <FileList {...baseProps} entries={many} dirPath="D:\\a-metrics" viewMode="grid" gridSize={size} />,
        );
      }
      const metrics = GRID_METRICS[size];
      expect(cell().style.width).toBe(`${metrics.width}px`);
      expect(cell().style.height).toBe(`${metrics.height}px`);
      expect(cell().style.fontSize).toBe(`${metrics.fontSize}px`);
    }
  });

  it("卡片六态类名齐备：selected/active(键盘焦点)/cut/drop-target 可在 DOM 断言", () => {
    const mixed: FsEntry[] = [
      entry("readme.md", 0),
      { ...entry("notes", 1), kind: "dir", ext: "", category: "folder" },
    ];
    const { container } = render(
      <FileList
        {...baseProps}
        entries={mixed}
        dirPath={"D:\\six-states"}
        viewMode="grid"
        gridSize="medium"
        selectedPaths={new Set(["D:\\six-states\\readme.md"])}
        activePath={"D:\\six-states\\readme.md"}
        cutPaths={new Set(["d:\\six-states\\readme.md"])}
        dropTargetPath={"D:\\six-states\\notes"}
      />,
    );
    const [doc, dir] = Array.from(container.querySelectorAll<HTMLElement>(".fw-cell"));
    expect(doc.className).toContain("is-selected");
    expect(doc.className).toContain("is-active");
    expect(doc.className).toContain("is-cut");
    expect(dir.className).toContain("is-drop-folder");
    // hover 与 focus-visible 是 CSS 伪类态；层叠结果由真实浏览器 getComputedStyle
    // 验证（testing §24.3），jsdom 不作层叠断言。
  });

  it("文件夹卡片与文档卡片分型：卡片有 dir 类别标记，CSS 用语义 Token 区分底色", () => {
    const mixed: FsEntry[] = [
      entry("readme.md", 0),
      { ...entry("notes", 1), kind: "dir", ext: "", category: "folder" },
    ];
    const { container } = render(
      <FileList {...baseProps} entries={mixed} dirPath="D:\\a-typed" viewMode="grid" gridSize="medium" />,
    );
    const [doc, dir] = Array.from(container.querySelectorAll<HTMLElement>(".fw-cell"));
    expect(doc.getAttribute("data-fw-kind")).toBe("file");
    expect(dir.getAttribute("data-fw-kind")).toBe("dir");
    // 文件夹卡片底色/边界走 accent 语义 Token 混合（亮暗主题各自成立），不硬编码 hex。
    const start = css.indexOf(".fw-cell[data-fw-kind=\"dir\"] {");
    expect(start).toBeGreaterThanOrEqual(0);
    const open = css.indexOf("{", start);
    const folderRule = css.slice(open + 1, css.indexOf("}", open));
    expect(folderRule).toContain("var(--surface-raised)");
    expect(folderRule).toContain("var(--accent)");
    expect(folderRule).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });

  it("超长文件名不撑破行，title 属性保留完整文件名", () => {
    const longName = "a-very-long-contiguous-filename-without-spaces-" + "x".repeat(60) + ".txt";
    render(
      <FileList
        {...baseProps}
        entries={[entry(longName, 0)]}
        dirPath="D:\\a-long-name"
        viewMode="list"
      />,
    );
    const rowName = screen.getByTitle(longName);
    expect(rowName.className).toContain("fw-row-name");
    expect(rowName.textContent).toBe(longName);
  });
});

describe("网格左右对称内边距（响应式验收补充）", () => {
  /** 窗格宽度档位（AGENTS §6 口径）；检查器开合/单双窗格只改变窗格有效宽度，等价覆盖。 */
  const WIDTHS = [320, 400, 527, 620, 900, 1200, 1440];

  function withClientWidth(width: number, run: () => void): void {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => width,
    });
    try {
      run();
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
      else delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
    }
  }

  it("三档密度 × 七档宽度：列数取整余数对半分，左右内缩差 ≤1px 且来源唯一", () => {
    for (const size of ["small", "medium", "large"] as const) {
      for (const width of WIDTHS) {
        withClientWidth(width, () => {
          const { container, unmount } = render(
            <FileList
              {...baseProps}
              entries={many}
              dirPath={"D:\\symmetry"}
              viewMode="grid"
              gridSize={size}
            />,
          );
          const row = container.querySelector<HTMLElement>(".fw-grid-row")!;
          // 单一来源：行内联 padding 由 gridLayout 写入，左右恒等（CSS 无第二份水平内边距）。
          const padL = Number.parseInt(row.style.paddingLeft, 10);
          const padR = Number.parseInt(row.style.paddingRight, 10);
          expect(Number.isNaN(padL)).toBe(false);
          expect(padL).toBe(padR);

          const metrics = GRID_METRICS[size];
          const cols = row.children.length;
          const used = cols * metrics.width + (cols - 1) * metrics.gap;
          // 左内缩 = body 6px + 行 padding；右内缩 = 宽度 − 左内缩 − 已用宽度；差 ≤1px。
          const leftInset = 6 + padL;
          const rightInset = width - leftInset - used;
          expect(rightInset).toBeGreaterThanOrEqual(0);
          expect(Math.abs(rightInset - leftInset)).toBeLessThanOrEqual(1);
          unmount();
        });
      }
    }
  });
});

describe("表头与文件行共用列定义", () => {
  /** 取某个选择器规则块（允许前后空白与逗号分隔的选择器）。 */
  function ruleBlock(selectorPattern: RegExp): string | null {
    const match = selectorPattern.exec(css);
    if (!match) return null;
    return ruleBlockAt(match.index);
  }

  function ruleBlockAt(index: number): string {
    const start = css.indexOf("{", index);
    const end = css.indexOf("}", start);
    return css.slice(start + 1, end);
  }

  /** 取完整的 @container 规则块（按花括号层级配对，避免嵌套规则截断）。 */
  function containerBlock(header: string): string {
    const start = css.indexOf(header);
    expect(start).toBeGreaterThanOrEqual(0);
    const open = css.indexOf("{", start);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") {
        depth -= 1;
        if (depth === 0) return css.slice(open + 1, i);
      }
    }
    throw new Error(`unclosed container block: ${header}`);
  }

  it("共享规则同时声明 .fw-row 与 .fw-list-head，且 grid-template-columns 只出现一次", () => {
    expect(css).toMatch(/\.fw-row,\s*\.fw-list-head\s*\{/);
    const shared = ruleBlock(/\.fw-row,\s*\.fw-list-head\s*\{/);
    expect(shared).toBeTruthy();
    expect(shared).toContain("display: grid");
    expect(shared).toContain("grid-template-columns");
    expect(shared).toContain("var(--fw-col-name)");
    expect(shared).toContain("var(--fw-col-time)");
    expect(shared).toContain("var(--fw-col-size)");
    expect(shared).toContain("var(--fw-col-type)");

    const rowOnly = ruleBlock(/\.fw-row\s*\{/);
    expect(rowOnly).not.toContain("grid-template-columns");
  });

  it("表头 sticky 且高度为 26px（与滚动范围换算的 headOffset 一致）", () => {
    // 共享列定义里 `.fw-list-head` 也位于行首；用 sticky 声明唯一定位表头规则块。
    const match = /\.fw-list-head\s*\{\s*position:\s*sticky/.exec(css);
    expect(match).toBeTruthy();
    const head = ruleBlockAt(match!.index);
    expect(head).toContain("position: sticky");
    expect(head).toContain("top: 0");
    expect(head).toContain("height: 26px");
  });

  it("560px 断点隐藏类型列；440px 隐藏大小列；360px 缩短时间列并保留文件名", () => {
    const b560 = containerBlock("@container (max-width: 560px)");
    expect(b560).toContain(".fw-row-type");
    expect(b560).toContain(".fw-list-head .fw-row-type");

    const b440 = containerBlock("@container (max-width: 440px)");
    expect(b440).toContain(".fw-row-size");
    expect(b440).toContain(".fw-list-head .fw-row-size");
    expect(b440).toContain("var(--fw-col-name)");

    const b360 = containerBlock("@container (max-width: 360px)");
    expect(b360).toContain(".fw-row,");
    expect(b360).toContain(".fw-list-head");
    expect(b360).toContain("min(var(--fw-col-time), 96px)");
    expect(b360).toContain("font-size: 10.5px");
  });

  it("表头渲染在滚动容器内、首行之前；表头不参与绝对定位偏移", () => {
    const { container } = render(
      <FileList {...baseProps} entries={many} dirPath="D:\\a-head" viewMode="list" />,
    );
    const body = container.querySelector<HTMLElement>(".fw-body")!;
    const head = body.querySelector<HTMLElement>(".fw-list-head")!;
    // 表头含排序按钮，必须留在 listbox 之外；虚拟化内层包在 display:contents 的 listbox 中。
    const listbox = head.nextElementSibling as HTMLElement | null;
    const inner = listbox?.firstElementChild as HTMLElement | null;
    expect(head).toBeTruthy();
    expect(listbox?.getAttribute("role")).toBe("listbox");
    expect(listbox?.contains(head)).toBe(false);
    expect(inner).toBeTruthy();
    expect(head.compareDocumentPosition(inner!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(body.firstElementChild).toBe(head);
    // 内层高度 = 行数 × 行高；表头占普通流高度，不叠加到行绝对定位。
    expect(inner!.style.height).not.toBe("");
  });

  it("虚拟化只渲染窗口内行，不把 60 个条目全部挂载", () => {
    const { container } = render(
      <FileList {...baseProps} entries={many} dirPath="D:\\a-virtual" viewMode="list" />,
    );
    const rows = container.querySelectorAll(".fw-row");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(many.length);
  });

  it("日期/大小列左对齐：数据行不再右对齐（与表头同起点）", () => {
    const time = ruleBlock(/\.fw-row-time\s*\{/);
    const size = ruleBlock(/\.fw-row-size\s*\{/);
    expect(time).not.toContain("justify-self: end");
    expect(time).not.toContain("text-align: right");
    expect(size).not.toContain("justify-self: end");
    expect(size).not.toContain("text-align: right");
  });

  it("表头列显式锚定轨道；拖拽手柄贴列左缘；窄栏断点隐藏对应手柄", () => {
    // 名称表头跨「图标+名称」两轨与文件行图标左缘对齐；其余列锚定各自轨道。
    const nameAnchor = ruleBlock(/\.fw-list-head \.fw-row-name\s*\{ grid-column: 1 \/ 3; grid-row: 1;/);
    expect(nameAnchor).toBeTruthy();
    for (const [cls, track] of [
      [".fw-row-time", 3],
      [".fw-row-size", 4],
      [".fw-row-type", 5],
    ] as const) {
      expect(ruleBlock(new RegExp(`\\.fw-list-head \\${cls}\\s*\\{ grid-column: ${track};`))).toBeTruthy();
    }
    const handle = ruleBlock(/\.fw-col-handle\s*\{/);
    expect(handle).toContain("cursor: col-resize");
    // 边界语义：手柄贴列左缘（分隔线=两列边界，随光标移动、两侧列互补）。
    expect(handle).toContain("justify-self: start");
    expect(handle).toContain("margin-left: -6px");
    // 分隔线静止可见（加强色），悬停/拖拽/聚焦变强调色。
    expect(ruleBlock(/\.fw-col-handle::after\s*\{/)).toContain("var(--border-strong)");
    expect(ruleBlock(/\.fw-col-handle--time\s*\{/)).toContain("grid-column: 3");
    expect(ruleBlock(/\.fw-col-handle--size\s*\{/)).toContain("grid-column: 4");
    expect(ruleBlock(/\.fw-col-handle--type\s*\{/)).toContain("grid-column: 5");
    // 类型列右缘手柄：贴列右缘（justify-self: end），线画在盒中心（右侧无列距中线）。
    const trailHandle = ruleBlock(/\.fw-col-handle--trail\s*\{/);
    expect(trailHandle).toContain("justify-self: end");
    // 负右 margin 把它推到「行右缘 - 留白」处（与删除按钮右缘共线）。
    expect(trailHandle).toContain(
      "margin-right: calc(var(--fw-trail-ghost) - var(--fw-trail-pad) - var(--space-1-5))",
    );
    expect(ruleBlock(/\.fw-col-handle--trail::after\s*\{/)).toContain("left: 5px");

    const b560 = containerBlock("@container (max-width: 560px)");
    expect(b560).toContain(".fw-col-handle--type");
    expect(b560).toContain(".fw-col-handle--trail");
    const b440 = containerBlock("@container (max-width: 440px)");
    expect(b440).toContain(".fw-col-handle--size");
  });
});

describe("表头列宽拖拽手柄（边界语义）", () => {
  const renderList = () =>
    render(<FileList {...baseProps} entries={many} dirPath="D:\a-handle" viewMode="list" />);

  it("列表视图渲染 4 个边界手柄（含类型列右缘的空白区起点），网格视图不渲染；手柄暴露 aria", () => {
    const { container, rerender } = renderList();
    const handles = container.querySelectorAll(".fw-col-handle");
    expect(handles.length).toBe(4);
    const timeHandle = container.querySelector<HTMLElement>(".fw-col-handle--time")!;
    expect(timeHandle.getAttribute("role")).toBe("separator");
    expect(timeHandle.getAttribute("aria-orientation")).toBe("vertical");
    // 边界手柄文案描述两侧列（名称/修改日期）。
    expect(timeHandle.getAttribute("aria-label")).toBe("调整名称与修改日期列宽");
    expect(timeHandle.getAttribute("tabindex")).toBe("0");
    expect(timeHandle.getAttribute("data-tip")).toContain("双击");
    // 第 4 条手柄骑在「列区右边界 / 行尾空白起点」：宽栏拖它按列最小宽度从右往左级联压缩。
    const trailHandle = container.querySelector<HTMLElement>(".fw-col-handle--trail")!;
    expect(trailHandle.getAttribute("role")).toBe("separator");
    expect(trailHandle.getAttribute("aria-label")).toBe("调整行尾留白与列宽");

    rerender(<FileList {...baseProps} entries={many} dirPath="D:\a-handle" viewMode="grid" />);
    expect(container.querySelectorAll(".fw-col-handle").length).toBe(0);
  });

  it("store 列宽以内联 CSS 变量注入（仅定制列，未定制走 CSS 默认）", () => {
    act(() => useFilesWorkspaceStore.setState({ colWidths: { time: 200 } }));
    const { container } = renderList();
    const body = container.querySelector<HTMLElement>(".fw-body")!;
    expect(body.style.getPropertyValue("--fw-col-time")).toBe("200px");
    expect(body.style.getPropertyValue("--fw-col-size")).toBe("");
  });

  it("双击边界手柄恢复两侧列默认；键盘 ←/→ 沿边界互补调宽", () => {
    useFilesWorkspaceStore.setState({ colWidths: { time: 200, size: 120 } });
    const { container } = renderList();
    fireEvent.doubleClick(container.querySelector<HTMLElement>(".fw-col-handle--time")!);
    // name-time 边界只复位日期列；time-size 边界复位日期+大小两列。
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ size: 120 });
    fireEvent.doubleClick(container.querySelector<HTMLElement>(".fw-col-handle--size")!);
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({});

    const sizeHandle = container.querySelector<HTMLElement>(".fw-col-handle--size")!;
    fireEvent.keyDown(sizeHandle, { key: "ArrowRight" });
    // 边界互补：time +8 / size -8（time-size 边界只受两列上下限钳制）。
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ time: 126, size: 68 });
    expect(sizeHandle.getAttribute("aria-label")).toBe("调整修改日期与大小列宽");

    // name-time 边界：jsdom 容器宽 0 → 名称保底（96）不可能满足，位移被钳到
    // hi（日期列自身下限 72），分隔线停在钳制点（与 Windows 一致）。
    fireEvent.keyDown(container.querySelector<HTMLElement>(".fw-col-handle--time")!, { key: "ArrowRight" });
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ time: 72, size: 68 });
  });

  it("行尾留白手柄：双击回默认 16px，键盘 →/← 步进 8（线跟鼠标语义）", () => {
    useFilesWorkspaceStore.setState({ trailGhost: 40 });
    const { container } = renderList();
    withHeadWidth(container, 520);
    const trail = container.querySelector<HTMLElement>(".fw-col-handle--trail")!;
    // → = 线右移 = 留白变窄（40-8）。
    fireEvent.keyDown(trail, { key: "ArrowRight" });
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(32);
    fireEvent.keyDown(trail, { key: "ArrowLeft" });
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(40);
    fireEvent.doubleClick(trail);
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(16);
  });

  /** jsdom 无布局：提供表头宽度以覆盖容器查询的各个宽度档。 */
  function withHeadWidth(container: HTMLElement, width: number): void {
    const head = container.querySelector<HTMLElement>(".fw-list-head")!;
    vi.spyOn(head, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, width, 26));
  }

  it("宽栏行尾线按列最小宽度级联：先压类型列，再压大小列；留白同步变宽", () => {
    useFilesWorkspaceStore.setState({ colWidths: {}, trailGhost: 16 });
    const { container } = renderList();
    withHeadWidth(container, 900);
    const trail = container.querySelector<HTMLElement>(".fw-col-handle--trail")!;
    const body = container.querySelector<HTMLElement>(".fw-body")!;

    fireEvent.keyDown(trail, { key: "ArrowLeft" });
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(24);
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ type: 48 });
    expect(body.style.getPropertyValue("--fw-col-type")).toBe("48px");
    expect(body.style.getPropertyValue("--fw-trail-ghost")).toBe("24px");
    expect(body.style.getPropertyValue("--fw-col-size")).toBe("");

    fireEvent.keyDown(trail, { key: "ArrowLeft" });
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ type: 40 });
    fireEvent.keyDown(trail, { key: "ArrowLeft" });
    // 类型列已到最小宽度 40：位移改由大小列承担（76→68），不再继续压类型。
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ type: 40, size: 68 });
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(40);
    expect(useFilesWorkspaceStore.getState().trailBaseWidths).toEqual({
      time: 118,
      size: 76,
      type: 56,
    });
    expect(body.style.getPropertyValue("--fw-col-size")).toBe("68px");
    expect(body.style.getPropertyValue("--fw-trail-ghost")).toBe("40px");

    // 回拖按基线恢复（不是把类型列涨到 MAX）：先还类型，再还大小。
    fireEvent.keyDown(trail, { key: "ArrowRight" });
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ type: 48, size: 68 });
    fireEvent.keyDown(trail, { key: "ArrowRight" });
    // 类型列回到默认 56 后不再保留键（只存定制列）。
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ size: 68 });
    fireEvent.keyDown(trail, { key: "ArrowRight" });
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({});
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(16);
    expect(useFilesWorkspaceStore.getState().trailBaseWidths).toBeNull();
  });

  it("行尾线双击：恢复留白并回滚它压缩过的列宽（其他手柄的自定义列宽不动）", () => {
    useFilesWorkspaceStore.setState({ colWidths: { time: 150 }, trailGhost: 16 });
    const { container } = renderList();
    withHeadWidth(container, 900);
    const trail = container.querySelector<HTMLElement>(".fw-col-handle--trail")!;
    // 自定义 time=150 作为基线：压缩类型/大小后双击，三列都回到各自压缩前宽度。
    fireEvent.keyDown(trail, { key: "ArrowLeft" });
    fireEvent.keyDown(trail, { key: "ArrowLeft" });
    fireEvent.keyDown(trail, { key: "ArrowLeft" });
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({
      time: 150,
      type: 40,
      size: 68,
    });
    fireEvent.doubleClick(trail);
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ time: 150 });
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(16);
    expect(useFilesWorkspaceStore.getState().trailBaseWidths).toBeNull();
  });

  it("宽栏指针拖拽：预览同步级联结果，松手一次性提交留白与列宽", async () => {
    useFilesWorkspaceStore.setState({ colWidths: {}, trailGhost: 16 });
    const { container } = renderList();
    withHeadWidth(container, 900);
    const trail = container.querySelector<HTMLElement>(".fw-col-handle--trail")!;
    const body = container.querySelector<HTMLElement>(".fw-body")!;

    fireEvent.pointerDown(trail, { button: 0, pointerId: 9, clientX: 600 });
    await act(async () => {
      fireEvent.pointerMove(trail, { pointerId: 9, clientX: 560 });
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    // 拖 40px：类型 56→40（16）、大小 76→52（24）；预览只走内联变量，尚未写 store。
    expect(body.style.getPropertyValue("--fw-col-type")).toBe("40px");
    expect(body.style.getPropertyValue("--fw-col-size")).toBe("52px");
    expect(body.style.getPropertyValue("--fw-trail-ghost")).toBe("56px");
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({});
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(16);

    fireEvent.pointerUp(trail, { pointerId: 9, clientX: 560 });
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ type: 40, size: 52 });
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(56);
    expect(useFilesWorkspaceStore.getState().trailBaseWidths).toEqual({
      time: 118,
      size: 76,
      type: 56,
    });

    // 松手后再按住向右拖 40：沿用已持久化的基线恢复，不会把类型列涨到上限。
    fireEvent.pointerDown(trail, { button: 0, pointerId: 10, clientX: 560 });
    await act(async () => {
      fireEvent.pointerMove(trail, { pointerId: 10, clientX: 600 });
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(body.style.getPropertyValue("--fw-col-type")).toBe("56px");
    expect(body.style.getPropertyValue("--fw-col-size")).toBe("76px");
    expect(body.style.getPropertyValue("--fw-trail-ghost")).toBe("16px");
    fireEvent.pointerUp(trail, { pointerId: 10, clientX: 600 });
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({});
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(16);
    expect(useFilesWorkspaceStore.getState().trailBaseWidths).toBeNull();
  });

  it("窄栏向左拖行尾线：大小列到下限后才压修改日期列", async () => {
    useFilesWorkspaceStore.setState({ colWidths: { type: 88 }, trailGhost: 16 });
    const { container } = renderList();
    withHeadWidth(container, 520);
    const trail = container.querySelector<HTMLElement>(".fw-col-handle--trail")!;
    const body = container.querySelector<HTMLElement>(".fw-body")!;

    fireEvent.pointerDown(trail, { button: 0, pointerId: 11, clientX: 500 });
    fireEvent.pointerMove(trail, { pointerId: 11, clientX: 492 });
    await waitFor(() => expect(body.style.getPropertyValue("--fw-col-size")).toBe("68px"));
    expect(body.style.getPropertyValue("--fw-col-time")).toBe("");

    fireEvent.pointerMove(trail, { pointerId: 11, clientX: 460 });
    await waitFor(() => expect(body.style.getPropertyValue("--fw-col-time")).toBe("106px"));
    expect(body.style.getPropertyValue("--fw-col-size")).toBe("48px");
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ type: 88 });
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(16);

    fireEvent.pointerUp(trail, { pointerId: 11, clientX: 460 });
    expect(useFilesWorkspaceStore.getState().colWidths).toEqual({ type: 88, size: 48, time: 106 });
    expect(useFilesWorkspaceStore.getState().trailGhost).toBe(56);
  });
});

describe("网格名称换行与非活动列排序提示 CSS 契约", () => {
  function ruleBlock(selector: string): string {
    const start = css.indexOf(`\n${selector}`);
    expect(start).toBeGreaterThanOrEqual(0);
    const open = css.indexOf("{", start);
    const end = css.indexOf("}", open);
    return css.slice(open + 1, end);
  }

  it("网格名称最多两行，中文/英文正常换行，连续字符才任意断行", () => {
    const nameRule = ruleBlock(".fw-cell-name {");
    expect(nameRule).toContain("-webkit-line-clamp: 2");
    expect(nameRule).toContain("word-break: normal");
    expect(nameRule).toContain("overflow-wrap: anywhere");
    expect(nameRule).not.toContain("break-all");
    expect(nameRule).toContain("white-space: normal");
    expect(nameRule).toContain("padding: 0 calc(var(--space-1) / 2)");
  });

  it("非当前排序列的箭头默认透明，仅悬停/聚焦出现低对比提示", () => {
    expect(css).toMatch(/\.fw-head-sort \.fw-head-sort-hint\s*\{[^}]*opacity:\s*0;/);
    expect(css).toMatch(/\.fw-head-sort:hover \.fw-head-sort-hint[^}]*\{[^}]*opacity:\s*0\.4;/);
    expect(css).toMatch(/\.fw-head-sort-direction\s*\{[^}]*color:\s*var\(--accent\)/);
  });

  it("视图切换是直接分段控件；搜索框弹性宽度且窄窗格收纳低频设置", () => {
    expect(css).toMatch(/\.fw-view-switch\s*\{[^}]*display:\s*inline-flex/);
    const activeView = css.match(/\.fw-view-switch-btn\.is-active\s*\{([^}]*)\}/)?.[1];
    expect(activeView).toMatch(/background:\s*var\(--surface-base\)/);
    expect(activeView).toMatch(/border-color:\s*var\(--border-strong\)/);
    expect(activeView).toMatch(/(?:^|;)\s*color:\s*var\(--text-primary\)/);
    expect(css).toMatch(/\.fw-view-switch-btn:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
    expect(css).toMatch(/\.fw-searchbox\s*\{[^}]*width:\s*clamp\(140px, 18cqw, 240px\)/);
    expect(css).toMatch(/\.fw-searchbox\s*\{[^}]*min-width:\s*120px/);
    // 层叠修复契约（架构 §2.5.5）：压制成符合必须用高于 .fw-icon-btn 的复合选择器，
    // 禁止裸单类选择器（会被靠后的 .fw-icon-btn display:inline-flex 覆盖）。
    expect(css).toMatch(/\.fw-icon-btn\.fw-narrow-view-trigger\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(
      /@container fw-pane \(max-width: 620px\)\s*\{[\s\S]*?\.fw-icon-btn\.fw-narrow-view-trigger\s*\{[^}]*display:\s*inline-flex/,
    );
    // 不再允许裸单类规则残留（复合选择器子串除外）。
    expect(css).not.toMatch(/(?<!\.fw-icon-btn)\.fw-narrow-view-trigger\s*\{/);
    expect(css).toMatch(/@container fw-pane \(max-width: 460px\)\s*\{[\s\S]*?\.fw-searchbox\s*\{[^}]*flex:\s*1 1 100%/);
    // 宽/窄档的实际显隐结果（computed display）归 §24.3 真实浏览器验证，jsdom 不作层叠断言。
  });
});

describe("内容顶部/底部留白成对（§15.5 + 2026-11-29 验收补充）", () => {
  it("列表与网格都把 TOP_PAD/BOTTOM_PAD 计入虚拟内容高度，首行起点 = TOP_PAD", () => {
    for (const viewMode of ["list", "grid"] as const) {
      const { container, unmount } = render(
        <FileList {...baseProps} entries={many} dirPath={"D:\content-pads"} viewMode={viewMode} />,
      );
      const inner = container.querySelector<HTMLElement>('[role="listbox"] > div')!;
      // jsdom clientWidth=0：网格按 2 列兜底、medium 档行高 140+10。
      const rowH = viewMode === "list" ? 26 : GRID_METRICS.medium.height + GRID_METRICS.medium.gap;
      const rows = viewMode === "list" ? many.length : Math.ceil(many.length / 2);
      // 顶部留白与底部留白成对计入同一内容高度（单一来源 TOP_PAD/BOTTOM_PAD 常量）。
      expect(inner.style.height).toBe(`${TOP_PAD + rows * rowH + BOTTOM_PAD}px`);
      // scrollTop=0 时窗口内首行 start=0：首行视觉起点下移 TOP_PAD，不贴工具栏/表头。
      const offset = inner.firstElementChild as HTMLElement;
      expect(offset.style.top).toBe(`${TOP_PAD}px`);
      unmount();
    }
  });
});

describe("行/卡片悬停删除按钮（2026-11-29 验收）", () => {
  const few = many.slice(0, 3);

  /** 取第 n 次出现的选择器规则块（.fw-list-head 有共享列定义与 sticky 两个块）。 */
  function ruleBlock(selector: string, occurrence = 1): string {
    let start = -1;
    for (let i = 0; i < occurrence; i += 1) {
      start = css.indexOf(selector, start + 1);
      expect(start).toBeGreaterThanOrEqual(0);
    }
    const open = css.indexOf("{", start);
    return css.slice(open + 1, css.indexOf("}", open));
  }

  it("列表行与网格卡片渲染删除按钮；点击只回调条目，pointerdown 不改变选择", () => {
    const onEntryDelete = vi.fn();
    const { container, rerender } = render(
      <FileList
        {...baseProps}
        entries={few}
        dirPath={"D:\\hover-del"}
        viewMode="list"
        onEntryDelete={onEntryDelete}
      />,
    );
    const row = container.querySelector<HTMLElement>(".fw-row")!;
    const btn = row.querySelector<HTMLButtonElement>(".fw-entry-delete")!;
    expect(btn.getAttribute("aria-label")).toBe("fw.menu.delete");
    expect(btn.getAttribute("data-tip")).toBe("fw.menu.delete");
    // pointerdown 被 stopPropagation：行上的选择/拖拽候选不触发（框选互斥不受影响）。
    fireEvent.pointerDown(btn, { button: 0, pointerId: 2 });
    expect(baseProps.onEntryPointerDown).not.toHaveBeenCalled();
    fireEvent.doubleClick(btn);
    expect(baseProps.onEntryActivate).not.toHaveBeenCalled();
    fireEvent.click(btn);
    expect(onEntryDelete).toHaveBeenCalledTimes(1);
    expect(onEntryDelete.mock.calls[0][0].name).toBe(few[0].name);

    rerender(
      <FileList
        {...baseProps}
        entries={few}
        dirPath={"D:\\hover-del"}
        viewMode="grid"
        onEntryDelete={onEntryDelete}
      />,
    );
    const cell = container.querySelector<HTMLElement>(".fw-cell")!;
    expect(cell.querySelector(".fw-entry-delete")).toBeTruthy();
  });

  it("未提供 onEntryDelete 时不渲染按钮（回收站等只读场景不受影响）", () => {
    const { container } = render(
      <FileList {...baseProps} entries={few} dirPath={"D:\\hover-del"} viewMode="list" />,
    );
    expect(container.querySelector(".fw-entry-delete")).toBeNull();
  });

  it("CSS 契约：hover/focus-visible reveal；列表行与表头同步预留右带，列对齐不跳", () => {
    const rowRule = ruleBlock(".fw-row {");
    const headRule = ruleBlock(".fw-list-head {", 2);
    const listVars = ruleBlock(".fw-body.fw-list {");
    // 右侧预留带由单一变量给出（行尾删除按钮 + 可右键空白），行与表头共用。
    expect(listVars).toContain("--fw-trail-pad: calc(var(--space-8) + var(--space-3))");
    expect(listVars).toContain("--fw-trail-ghost: var(--space-4)");
    expect(rowRule).toContain("padding: 0 var(--fw-trail-pad) 0 var(--space-2)");
    expect(headRule).toContain("padding: 0 var(--fw-trail-pad) 0 var(--space-2)");
    // hover-reveal + 键盘 focus 常显（真实显隐层叠归 §24.3 原生验证）。
    expect(css).toMatch(/\.fw-entry-delete\s*\{[^}]*opacity:\s*0/);
    expect(css).toMatch(/\.fw-row:hover \.fw-entry-delete,|\.fw-cell:hover \.fw-entry-delete/);
    expect(css).toMatch(/\.fw-entry-delete:focus-visible\s*\{[^}]*opacity:\s*1/);
    // 按钮绝对定位：不参与 grid/flex 布局，行宽零跳动。
    expect(ruleBlock(".fw-entry-delete {")).toContain("position: absolute");
    // 行背景右缘止于纯空白线：悬停/选中/落点都不染右侧可右键空白带。
    expect(ruleBlock(".fw-row::before {")).toContain("inset: 1px var(--fw-trail-ghost) 1px 2px");
    // 列表行按钮不贴行右缘：左侧 ~10px 缝隙，右侧 16px 纯空白（卡片仍贴右上角）。
    const rowBtn = ruleBlock(".fw-row .fw-entry-delete {");
    expect(rowBtn).toContain("right: var(--fw-trail-ghost)");
    // 行内按钮不要白色圆底：默认透明底 + 透明描边，图标直接压在行悬停背景上。
    expect(rowBtn).toContain("background: transparent");
    expect(rowBtn).toContain("border-color: transparent");
    // 悬停在按钮上的红色样式保持不变（图标 + 描边转 error 色，不加底色）。
    const hoverRule = ruleBlock(".fw-entry-delete:hover {");
    expect(hoverRule).toContain("color: var(--color-error)");
    expect(hoverRule).toContain("border-color: var(--color-error)");
    expect(hoverRule).not.toContain("background");
    expect(ruleBlock(".fw-cell .fw-entry-delete {")).not.toContain("right:");
  });
});

describe("行尾空白带等同目录空白（2026-11-29 验收补充）", () => {
  const few = many.slice(0, 3);
  const ROW_RECT = {
    left: 0,
    top: 0,
    right: 300,
    bottom: 26,
    width: 300,
    height: 26,
    x: 0,
    y: 0,
    toJSON: () => {},
  } as DOMRect;

  function renderTrailRow(overrides: Partial<FileListProps>) {
    return render(
      <FileList
        {...baseProps}
        entries={few}
        dirPath={"D:\\trail"}
        viewMode="list"
        onEntryDelete={vi.fn()}
        {...overrides}
      />,
    );
  }

  it("空白带右键开目录菜单、按下不选行、点击清空选择；行内右键仍是行菜单", () => {
    const onEntryContextMenu = vi.fn();
    const onEntryPointerDown = vi.fn();
    const onTrailContextMenu = vi.fn();
    const onTrailPointerDown = vi.fn();
    const onBlankClick = vi.fn();
    const { container } = renderTrailRow({
      onEntryContextMenu,
      onEntryPointerDown,
      onTrailContextMenu,
      onTrailPointerDown,
      onBlankClick,
    });
    const row = container.querySelector<HTMLElement>(".fw-row")!;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(ROW_RECT);

    // 右预留带内（右缘 10px）：右键 → 空白菜单回调，行菜单不触发。
    fireEvent.contextMenu(row, { clientX: 290, clientY: 13 });
    expect(onTrailContextMenu).toHaveBeenCalledTimes(1);
    expect(onEntryContextMenu).not.toHaveBeenCalled();
    // 行内容区右键：仍是行菜单。
    fireEvent.contextMenu(row, { clientX: 100, clientY: 13 });
    expect(onEntryContextMenu).toHaveBeenCalledTimes(1);
    // 空白带按下：不触发行选择/拖拽候选；点击走空白清空出口。
    fireEvent.pointerDown(row, { clientX: 290, clientY: 13, button: 0, pointerId: 3 });
    expect(onTrailPointerDown).toHaveBeenCalledTimes(1);
    expect(onEntryPointerDown).not.toHaveBeenCalled();
    fireEvent.click(row, { clientX: 290, clientY: 13 });
    expect(onBlankClick).toHaveBeenCalledTimes(1);
    // 删除按钮上右键仍是行菜单（按钮是独立交互分区）。
    const btn = row.querySelector<HTMLElement>(".fw-entry-delete")!;
    fireEvent.contextMenu(btn, { clientX: 290, clientY: 13 });
    expect(onEntryContextMenu).toHaveBeenCalledTimes(2);
    expect(onTrailContextMenu).toHaveBeenCalledTimes(1);
  });

  it("未提供空白带回调时行为与旧行为一致（几何无效的 jsdom 默认不算命中）", () => {
    const onEntryContextMenu = vi.fn();
    const { container } = renderTrailRow({ onEntryContextMenu });
    const row = container.querySelector<HTMLElement>(".fw-row")!;
    // jsdom rect 宽 0：clientX 无论多少都不落入空白带。
    fireEvent.contextMenu(row, { clientX: 290, clientY: 13 });
    expect(onEntryContextMenu).toHaveBeenCalledTimes(1);
  });
});

describe("大目录虚拟内容高度（2026-12-01 专项）", () => {
  /**
   * Chromium/WebView2 单个可滚动元素的高度上限约 2^25px（33,554,428）。
   * 前端加载上限 100,000 条；这里直接按最坏情况（网格大档、1 列）核算，
   * 防止「DOM 已虚拟化 = 没有滚动高度风险」的错误假设。
   */
  const MAX_SCROLL_HEIGHT = 33_554_428;
  const MAX_ENTRIES = 100_000;

  it("100,000 条在列表与网格大档 1 列下都不超过浏览器滚动高度上限", () => {
    const listHeight = TOP_PAD + MAX_ENTRIES * LIST_ROW_H + BOTTOM_PAD;
    const largeGrid = GRID_METRICS.large;
    const gridHeight = TOP_PAD + MAX_ENTRIES * (largeGrid.height + largeGrid.gap) + BOTTOM_PAD;
    expect(listHeight).toBeLessThan(MAX_SCROLL_HEIGHT);
    expect(gridHeight).toBeLessThan(MAX_SCROLL_HEIGHT);
  });

  it("网格中/小档位的高度不超过大档（大档是唯一需要关注的上界）", () => {
    for (const size of ["small", "medium"] as const) {
      const grid = GRID_METRICS[size];
      const height = TOP_PAD + MAX_ENTRIES * (grid.height + grid.gap) + BOTTOM_PAD;
      expect(height).toBeLessThan(MAX_SCROLL_HEIGHT);
      expect(grid.height + grid.gap).toBeLessThanOrEqual(
        GRID_METRICS.large.height + GRID_METRICS.large.gap,
      );
    }
  });
});
