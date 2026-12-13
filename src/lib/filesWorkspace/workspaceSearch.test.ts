//! 多目录搜索/重复查找纯逻辑：只搜选中目录、深度、类别/扩展名、大小预筛与哈希分组。

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FsEntry } from "../bridge";

vi.mock("../bridge", () => ({
  fsListDir: vi.fn(),
  fsHashFiles: vi.fn(),
}));

import { fsHashFiles, fsListDir } from "../bridge";
import {
  collectWorkspaceFiles,
  hashDuplicateGroups,
  parseExtensions,
  searchWorkspace,
  sizeGroups,
  type SearchOptions,
} from "./workspaceSearch";

const list = vi.mocked(fsListDir);
const hash = vi.mocked(fsHashFiles);

beforeEach(() => {
  list.mockClear();
  hash.mockClear();
});

function entry(name: string, kind: FsEntry["kind"], size = 10, category = "other", hidden = false): FsEntry {
  return { name, kind, ext: name.split(".").pop()?.toLowerCase() ?? "", size, modifiedMs: 1000, hidden, category };
}

/** 构造一页后端载荷：nextOffset 为绝对磁盘偏移（契约 3）。 */
function page(entries: FsEntry[], nextOffset: number, hasMore = false) {
  return { path: "", entries, scanned: nextOffset, nextOffset, hasMore };
}

describe("searchWorkspace", () => {
  it("只在传入目录内递归，并应用类别/扩展名/深度", async () => {
    list.mockImplementation(async (path: string) => ({
      path,
      entries:
        path === "D:\\a"
          ? [entry("sub", "dir"), entry("x.png", "file", 10, "image"), entry("y.txt", "file", 10, "text")]
          : [entry("z.png", "file", 10, "image")],
      scanned: 3,
      nextOffset: 3,
      hasMore: false,
    }));
    const result = await searchWorkspace(
      [{ paneId: "p1", label: "A", path: "D:\\a" }],
      { query: "x", extensions: ["png"], category: "image", modifiedWithinDays: null, maxDepth: 1, maxResults: 50, maxDirs: 10 },
    );
    expect(result.hits.map((hit) => hit.path)).toEqual(["D:\\a\\x.png"]);
    expect(list).toHaveBeenCalledTimes(2);
    expect(result.complete).toBe(true);
  });

  it("文件夹名称也参与联合搜索，不被 query 排除", async () => {
    list.mockImplementation(async (path: string) => ({
      path,
      entries: [entry("Characters", "dir", 0, "folder"), entry("notes.txt", "file", 10, "text")],
      scanned: 2,
      nextOffset: 2,
      hasMore: false,
    }));
    const result = await searchWorkspace(
      [{ paneId: "p1", label: "A", path: "D:\\a" }],
      { query: "char", extensions: [], category: null, modifiedWithinDays: null, maxDepth: 0, maxResults: 50, maxDirs: 10 },
    );
    expect(result.hits.map((hit) => hit.entry.name)).toEqual(["Characters"]);
  });

  it("土耳其区域下仍用统一规则匹配大写 INFO 文件夹和文件", async () => {
    list.mockResolvedValue(page([
      entry("INFO", "dir", 0, "folder"),
      entry("INFO.txt", "file", 10, "text"),
    ], 2));
    const original = String.prototype.toLocaleLowerCase;
    const localeLowerCase = vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(
      function (this: string, ...args: Parameters<typeof original>) {
        return original.call(this, args[0] ?? "tr");
      },
    );
    try {
      const result = await searchWorkspace(
        [{ paneId: "p1", label: "A", path: "D:\\a" }],
        baseOpts({ query: "info" }),
      );
      expect(result.hits.map((hit) => hit.entry.name).sort()).toEqual(["INFO", "INFO.txt"]);
    } finally {
      localeLowerCase.mockRestore();
    }
  });
});

it("目录超过单页时按 nextOffset 续拉，不遗漏第一页之后的条目", async () => {
  list.mockImplementation(async (_path: string, _showHidden: boolean, offset: number | undefined) => {
    if (offset === 0) return page([entry("a.png", "file", 10, "image")], 2, true);
    return page([entry("b.png", "file", 10, "image")], 3, false);
  });
  const result = await searchWorkspace(
    [{ paneId: "p1", label: "A", path: "D:\\a" }],
    { query: "", extensions: [], category: null, modifiedWithinDays: null, maxDepth: 0, maxResults: 50, maxDirs: 10 },
  );
  expect(result.hits.map((hit) => hit.path)).toEqual(["D:\\a\\a.png", "D:\\a\\b.png"]);
  expect(list).toHaveBeenNthCalledWith(1, "D:\\a", false, 0);
  expect(list).toHaveBeenNthCalledWith(2, "D:\\a", false, 2);
  expect(result.complete).toBe(true);
  expect(result.truncated).toBe(false);
});

it("重叠根产生的同路径命中只保留一条", async () => {
  list.mockImplementation(async (path: string) => ({
    path,
    entries: [entry("a.txt", "file", 10, "text")],
    scanned: 1,
    nextOffset: 1,
    hasMore: false,
  }));
  const result = await searchWorkspace(
    [
      { paneId: "p1", label: "A", path: "D:\\a" },
      { paneId: "p2", label: "B", path: "D:\\a" },
    ],
    { query: "", extensions: [], category: null, modifiedWithinDays: null, maxDepth: 0, maxResults: 50, maxDirs: 10 },
  );
  expect(result.hits.map((hit) => hit.path)).toEqual(["D:\\a\\a.txt"]);
});

const baseOpts = (over: Partial<SearchOptions> = {}): SearchOptions => ({
  query: "",
  extensions: [],
  category: null,
  modifiedWithinDays: null,
  maxDepth: 0,
  maxResults: 50,
  maxDirs: 10,
  ...over,
});

describe("searchWorkspace 分页完整性", () => {
  it("跨 100/7999/8000/8001/12000/16000/16001/24000/32000 边界多页遍历，命中集合不重不漏", async () => {
    const offsets = [0, 100, 7999, 8000, 8001, 12000, 16000, 16001, 24000, 32000];
    const nextOf = (i: number) => offsets[i + 1] ?? offsets[i] + 1;
    list.mockImplementation(async (_p: string, _h: boolean, offset: number | undefined) => {
      const i = offsets.indexOf(offset ?? 0);
      const entries = [entry(`f${offset}.png`, "file", 10, "image")];
      return page(entries, nextOf(i), i < offsets.length - 1);
    });
    const result = await searchWorkspace([{ paneId: "p1", label: "A", path: "D:\\big" }], baseOpts());
    expect(result.hits.map((hit) => hit.path)).toEqual(offsets.map((o) => `D:\\big\\f${o}.png`));
    expect(result.complete).toBe(true);
    expect(result.truncated).toBe(false);
    expect(list).toHaveBeenCalledTimes(offsets.length);
  });

  it("中间页 hasMore=true 是正常分页，不置 truncated；连续多页后收敛为完整", async () => {
    list.mockImplementation(async (_p: string, _h: boolean, offset: number | undefined) => {
      if (offset === 0) return page([entry("a.txt", "file", 10, "text")], 2, true);
      return page([entry("b.txt", "file", 10, "text")], 3, false);
    });
    const result = await searchWorkspace([{ paneId: "p1", label: "A", path: "D:\\a" }], baseOpts());
    expect(result.hits.map((hit) => hit.path)).toEqual(["D:\\a\\a.txt", "D:\\a\\b.txt"]);
    expect(result.truncated).toBe(false);
    expect(result.complete).toBe(true);
  });

  it("命中结果达到 maxResults 上限：truncated=true 且 complete=false", async () => {
    list.mockResolvedValue(
      page([
        entry("a.txt", "file", 10, "text"),
        entry("b.txt", "file", 10, "text"),
        entry("c.txt", "file", 10, "text"),
      ], 3, false),
    );
    const result = await searchWorkspace([{ paneId: "p1", label: "A", path: "D:\\a" }], baseOpts({ maxResults: 2 }));
    expect(result.hits).toHaveLength(2);
    expect(result.truncated).toBe(true);
    expect(result.complete).toBe(false);
  });

  it("最终页最后一项刚好达到上限时，完整结果不误报截断", async () => {
    list.mockResolvedValue(page([entry("a.txt", "file"), entry("b.txt", "file")], 2));
    const result = await searchWorkspace(
      [{ paneId: "p1", label: "A", path: "D:\\a" }],
      baseOpts({ maxDepth: 0, maxResults: 2 }),
    );
    expect(result.hits).toHaveLength(2);
    expect(result).toMatchObject({ truncated: false, complete: true });
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("进入目录数达到 maxDirs 上限：truncated=true 且 complete=false", async () => {
    list.mockImplementation(async (_path: string) =>
      page([entry("x.txt", "file", 10, "text")], 1, false),
    );
    const result = await searchWorkspace(
      [
        { paneId: "p1", label: "A", path: "D:\\a" },
        { paneId: "p2", label: "B", path: "D:\\b" },
      ],
      baseOpts({ maxDirs: 1 }),
    );
    expect(result.dirsVisited).toBe(1);
    expect(result.truncated).toBe(true);
    expect(result.complete).toBe(false);
  });

  it("开始前取消：cancelled=true，不发目录请求", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await searchWorkspace(
      [{ paneId: "p1", label: "A", path: "D:\\a" }],
      baseOpts(),
      undefined,
      controller.signal,
    );
    expect(result.cancelled).toBe(true);
    expect(result.complete).toBe(false);
    expect(list).not.toHaveBeenCalled();
  });

  it("翻页中取消：保留已命中结果，cancelled=true 且不再续拉", async () => {
    const controller = new AbortController();
    list.mockImplementation(async (_p: string, _h: boolean, offset: number | undefined) => {
      if (offset === 0) return page([entry("a.txt", "file", 10, "text")], 2, true);
      controller.abort();
      return page([entry("b.txt", "file", 10, "text")], 3, false);
    });
    const result = await searchWorkspace(
      [{ paneId: "p1", label: "A", path: "D:\\a" }],
      baseOpts(),
      undefined,
      controller.signal,
    );
    expect(result.hits.map((hit) => hit.path)).toEqual(["D:\\a\\a.txt"]);
    expect(result.cancelled).toBe(true);
    expect(result.complete).toBe(false);
  });

  it("分页停滞（hasMore 但 nextOffset 未推进）：truncated/complete=false，不重复请求同一页", async () => {
    list.mockImplementation(async (_p: string, _h: boolean, _offset: number | undefined) => {
      // 停滞：声明还有更多，但 nextOffset 停在 0。
      return page([entry("a.txt", "file", 10, "text")], 0, true);
    });
    const result = await searchWorkspace([{ paneId: "p1", label: "A", path: "D:\\a" }], baseOpts());
    expect(result.hits).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(result.complete).toBe(false);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("目录多页有漏读只计一次失败，不中断本目录及其他目录分页", async () => {
    list
      .mockResolvedValueOnce({ ...page([entry("a1.txt", "file")], 2, true), skippedUnreadable: 1 })
      .mockResolvedValueOnce({ ...page([entry("a2.txt", "file")], 4), skippedUnreadable: 1 })
      .mockResolvedValueOnce(page([entry("b1.txt", "file")], 1, true))
      .mockResolvedValueOnce(page([entry("b2.txt", "file")], 2));
    const result = await searchWorkspace(
      [{ paneId: "p1", label: "A", path: "D:\\a" }, { paneId: "p2", label: "B", path: "D:\\b" }],
      baseOpts(),
    );

    expect(result.hits.map(({ entry: hit }) => hit.name)).toEqual(["a1.txt", "a2.txt", "b1.txt", "b2.txt"]);
    expect(result).toMatchObject({ truncated: false, complete: false, failedDirs: 1 });
    expect(list.mock.calls).toEqual([["D:\\a", false, 0], ["D:\\a", false, 2], ["D:\\b", false, 0], ["D:\\b", false, 1]]);
  });

  it("一个目录翻页停滞后仍读取其他目录的后续页", async () => {
    list.mockImplementation(async (path: string, _hidden: boolean, offset: number | undefined) => {
      if (path === "D:\\a") return page([entry("a.txt", "file", 10, "text")], 0, true);
      if (offset === 0) return page([entry("b1.txt", "file", 10, "text")], 1, true);
      return page([entry("b2.txt", "file", 10, "text")], 2, false);
    });
    const result = await searchWorkspace(
      [{ paneId: "p1", label: "A", path: "D:\\a" }, { paneId: "p2", label: "B", path: "D:\\b" }],
      baseOpts(),
    );
    expect(result.hits.map((hit) => hit.path)).toEqual(["D:\\a\\a.txt", "D:\\b\\b1.txt", "D:\\b\\b2.txt"]);
    expect(list.mock.calls).toEqual([["D:\\a", false, 0], ["D:\\b", false, 0], ["D:\\b", false, 1]]);
    expect(result.truncated).toBe(true);
    expect(result.complete).toBe(false);
  });

  it("翻页中目录变化产生重复路径：保留唯一命中，但不视为完整", async () => {
    list.mockImplementation(async (_p: string, _h: boolean, offset: number | undefined) => {
      if (offset === 0) return page([entry("a.txt", "file", 10, "text")], 2, true);
      return page([entry("b.txt", "file", 10, "text"), entry("a.txt", "file", 10, "text")], 4, false);
    });
    const result = await searchWorkspace([{ paneId: "p1", label: "A", path: "D:\\a" }], baseOpts());
    expect(result.hits.map((hit) => hit.path)).toEqual(["D:\\a\\a.txt", "D:\\a\\b.txt"]);
    expect(result).toMatchObject({ complete: false, failedDirs: 1, cancelled: false });
  });

  it("未命中的目录重复也算漏读，不重复递归，并继续其他来源", async () => {
    const root = "D:\\root";
    const child = "D:\\root\\unmatched";
    const independent = "D:\\independent";
    list.mockImplementation(async (path, _hidden, offset) => {
      if (path === root) {
        return offset === 0
          ? page([entry("unmatched", "dir")], 1, true)
          : page([entry("unmatched", "dir"), entry("hit-root.txt", "file")], 3, true);
      }
      return path === child
        ? page([entry("hit-child.txt", "file")], 1)
        : page([entry("hit-independent.txt", "file")], 1);
    });
    const result = await searchWorkspace([
      { paneId: "a", label: "A", path: root },
      { paneId: "b", label: "B", path: independent },
    ], { ...baseOpts(), query: "hit", maxDepth: 1 });
    expect(result.hits.map((hit) => hit.entry.name)).toEqual([
      "hit-root.txt", "hit-independent.txt", "hit-child.txt",
    ]);
    expect(result).toMatchObject({ complete: false, failedDirs: 1, cancelled: false });
    expect(list.mock.calls.filter(([path]) => path === child)).toHaveLength(1);
    expect(list).not.toHaveBeenCalledWith(root, false, 3);
  });

  it("不同来源的合法同路径可去重，大小写不同的名称仍保留", async () => {
    const path = "D:\\shared";
    list.mockImplementation(async (_path, _hidden, offset) =>
      offset === 0 ? page([entry("B.txt", "file")], 1, true) : page([entry("b.txt", "file")], 2));
    const result = await searchWorkspace([
      { paneId: "a", label: "A", path },
      { paneId: "b", label: "B", path },
    ], baseOpts());
    expect(result.hits.map((hit) => hit.entry.name)).toEqual(["B.txt", "b.txt"]);
    expect(result).toMatchObject({ complete: true, failedDirs: 0, cancelled: false });
  });

  it("搜索向后端请求 showHidden=false；隐藏项由后端过滤，前端按返回结果入列", async () => {
    // 隐藏项的偏移消耗与过滤语义属后端 list_dir 契约，在 Rust 测试覆盖；
    // 前端职责是把 showHidden=false 透传给后端，不二次自行过滤。
    list.mockResolvedValue(page([entry("visible.txt", "file", 10, "text")], 1, false));
    const result = await searchWorkspace([{ paneId: "p1", label: "A", path: "D:\\a" }], baseOpts());
    expect(list).toHaveBeenCalledWith("D:\\a", false, 0);
    expect(result.hits.map((hit) => hit.entry.name)).toEqual(["visible.txt"]);
    expect(result.complete).toBe(true);
  });

  it("includeHidden=true 时透传后端并保留隐藏项", async () => {
    list.mockResolvedValue(
      page([entry("visible.txt", "file", 10, "text"), entry("secret.txt", "file", 10, "text", true)], 2, false),
    );
    const result = await searchWorkspace(
      [{ paneId: "p1", label: "A", path: "D:\\a" }],
      baseOpts({ includeHidden: true }),
    );
    expect(list).toHaveBeenCalledWith("D:\\a", true, 0);
    expect(result.hits.map((hit) => hit.entry.name)).toEqual(["visible.txt", "secret.txt"]);
  });

  it("minSize/maxSize 过滤文件，目录不受大小限制", async () => {
    list.mockResolvedValue(
      page(
        [
          entry("dir", "dir", 0, "folder"),
          entry("small.txt", "file", 5, "text"),
          entry("mid.txt", "file", 50, "text"),
          entry("large.txt", "file", 500, "text"),
        ],
        4,
        false,
      ),
    );
    const result = await searchWorkspace(
      [{ paneId: "p1", label: "A", path: "D:\\a" }],
      baseOpts({ minSize: 10, maxSize: 100 }),
    );
    expect(result.hits.map((hit) => hit.entry.name)).toEqual(["dir", "mid.txt"]);
  });
});

describe("collectWorkspaceFiles 候选文件上限", () => {
  it("目录占满第一页时仍会读取下一页的重复文件候选", async () => {
    const directories = Array.from({ length: 8000 }, (_, index) => entry("dir-" + index, "dir"));
    list.mockImplementation(async (_path, _hidden, offset) =>
      offset === 0
        ? page(directories, directories.length, true)
        : page([entry("a.txt", "file"), entry("b.txt", "file")], directories.length + 2),
    );
    const result = await collectWorkspaceFiles([{ paneId: "p1", label: "A", path: "D:\\root" }], 0);
    expect(result.files.map((file) => file.name)).toEqual(["a.txt", "b.txt"]);
    expect(result.complete).toBe(true);
    expect(result.truncated).toBe(false);
  });
});

describe("collectWorkspaceFiles 失败目录透传", () => {
  it("读取失败的目录计入 failedDirs 并随结果返回", async () => {
    list.mockImplementation(async (path: string) => {
      if (path === "D:\\bad") throw new Error("denied");
      return { path, entries: [entry("a.txt", "file", 10, "text")], scanned: 1, nextOffset: 1, hasMore: false };
    });
    const result = await collectWorkspaceFiles(
      [
        { paneId: "p1", label: "A", path: "D:\\bad" },
        { paneId: "p2", label: "B", path: "D:\\ok" },
      ],
      0,
    );
    expect(result.failedDirs).toBe(1);
    expect(result.files.map((file) => file.path)).toEqual(["D:\\ok\\a.txt"]);
    expect(result.complete).toBe(false);
  });
});

describe("parseExtensions", () => {
  it("接受逗号/空格/点前缀并去重", () => {
    expect(parseExtensions(".PNG, mp4;tsx png")).toEqual(["png", "mp4", "tsx"]);
  });
});

describe("duplicate", () => {
  it("大小预筛同大小组，哈希后只保留真正重复", async () => {
    const files = [
      { path: "D:\\a\\one.txt", dirPath: "D:\\a", paneId: "p1", paneLabel: "A", name: "one.txt", size: 10 },
      { path: "D:\\b\\two.txt", dirPath: "D:\\b", paneId: "p2", paneLabel: "B", name: "two.txt", size: 10 },
      { path: "D:\\b\\three.txt", dirPath: "D:\\b", paneId: "p2", paneLabel: "B", name: "three.txt", size: 10 },
      { path: "D:\\b\\other.txt", dirPath: "D:\\b", paneId: "p2", paneLabel: "B", name: "other.txt", size: 5 },
    ];
    const groups = sizeGroups(files);
    expect(groups).toHaveLength(1);
    expect(groups[0].files).toHaveLength(3);
    hash.mockResolvedValue([
      { path: "D:\\a\\one.txt", size: 10, hash: "same", error: null },
      { path: "D:\\b\\two.txt", size: 10, hash: "same", error: null },
      { path: "D:\\b\\three.txt", size: 10, hash: "diff", error: null },
    ]);
    const confirmed = await hashDuplicateGroups(groups);
    expect(confirmed.groups).toHaveLength(1);
    expect(confirmed.totalGroups).toBe(1);
    expect(confirmed.groups[0].hash).toBe("same");
    expect(confirmed.groups[0].files.map((file) => file.name)).toEqual(["one.txt", "two.txt"]);
  });

  it("哈希匹配 301 组时仍只返回前 300 组，并保留完整计数", async () => {
    const dirPath = "D:\\a";
    const files = Array.from({ length: 602 }, (_, index) => {
      const name = String(index).padStart(3, "0") + ".txt";
      return { path: dirPath + "\\" + name, dirPath, paneId: "p1", paneLabel: "A", name, size: 10 };
    });
    const hashes = new Map(files.map((file, index) => [file.path, String(Math.floor(index / 2))]));
    hash.mockImplementation(async (paths) => paths.map((path) => ({
      path, size: 10, hash: hashes.get(path) ?? null, error: null,
    })));

    const confirmed = await hashDuplicateGroups(sizeGroups(files));
    expect(confirmed.totalGroups).toBe(301);
    expect(confirmed.groups).toHaveLength(300);
    expect(confirmed.groups[0].hash).toBe("0");
    expect(confirmed.groups[299].hash).toBe("299");
  });

  it("至少两个零字节文件可进入候选组，哈希仍会确认", async () => {
    const files = [
      { path: "D:\\a\\empty1.txt", dirPath: "D:\\a", paneId: "p1", paneLabel: "A", name: "empty1.txt", size: 0 },
      { path: "D:\\a\\empty2.txt", dirPath: "D:\\a", paneId: "p1", paneLabel: "A", name: "empty2.txt", size: 0 },
      { path: "D:\\a\\one.txt", dirPath: "D:\\a", paneId: "p1", paneLabel: "A", name: "one.txt", size: 0 },
    ];
    const groups = sizeGroups(files);
    expect(groups).toHaveLength(1);
    expect(groups[0].size).toBe(0);
    expect(groups[0].files).toHaveLength(3);
    hash.mockResolvedValue([
      { path: "D:\\a\\empty1.txt", size: 0, hash: "e3b0c442", error: null },
      { path: "D:\\a\\empty2.txt", size: 0, hash: "e3b0c442", error: null },
      { path: "D:\\a\\one.txt", size: 0, hash: "other", error: null },
    ]);
    const confirmed = await hashDuplicateGroups(groups);
    expect(confirmed.groups).toHaveLength(1);
    expect(confirmed.totalGroups).toBe(1);
    expect(confirmed.groups[0].files.map((file) => file.name)).toEqual(["empty1.txt", "empty2.txt"]);
  });
});
