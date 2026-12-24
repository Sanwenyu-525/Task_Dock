//! useShelfStore 契约测试（mock bridge，不发真实 IPC）：
//! - 列表加载与筛选代际（旧响应不得覆盖新状态）；
//! - 添加后本地合并 + 元数据刷新；
//! - 删除收敛选中态与详情态；
//! - 分组删除后筛选回退；
//! - 引用存在性核对落回条目。

import { beforeEach, describe, expect, it, vi } from "vitest";

const { calls, mockShelf, makeItem } = vi.hoisted(() => {
  const makeItem = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    kind: "file",
    display_name: `条目${id}`,
    source_kind: "picker",
    storage_mode: "reference",
    original_path: `D:\\tmp\\${id}.txt`,
    managed_path: null,
    content: null,
    byte_size: 10,
    file_ext: "txt",
    favorite: false,
    pinned: false,
    exists_state: "ok",
    group_id: "shelf-default",
    scene_id: null,
    note: "",
    expire_at: null,
    created_at: `2026-01-0${id.length}T00:00:00.000Z`,
    updated_at: "2026-01-01T00:00:00.000Z",
    ...over,
  } as ShelfItem);
  return {
    calls: {} as Record<string, unknown[]>,
    mockShelf: { server: [] as ReturnType<typeof makeItem>[] },
    makeItem,
  };
});

vi.mock("../lib/bridge", () => {
  /** 模拟服务端状态：添加动作会真实写入，load 返回它（与服务端权威语义一致）。 */
  mockShelf.server = [
    makeItem("a"),
    makeItem("b", { exists_state: "unknown" }),
  ];
  const reportDelete = (ids: string[], includeProtected: boolean) => {
    const requested = new Set(ids);
    const selected = mockShelf.server.filter((item) => requested.has(item.id));
    const skipped = includeProtected
      ? []
      : selected.filter((item) => item.favorite || item.pinned);
    const deleted = selected.filter((item) => !skipped.includes(item));
    mockShelf.server = mockShelf.server.filter((item) => !deleted.includes(item));
    return { deleted: deleted.length, skipped: skipped.length, freed_bytes: 0, failed_files: 0 };
  };
  return {
    SHELF_PAGE_SIZE: undefined,
    shelfList: vi.fn(async (opts: {
      offset?: number;
      limit?: number;
      sort?: "default" | "recent";
      search?: string;
      kind?: string;
      group_id?: string;
      favorite_only?: boolean;
    }) => {
      calls.shelfList?.push(opts);
      let filtered = [...mockShelf.server];
      if (opts.search) filtered = filtered.filter((item) => item.display_name.includes(opts.search!));
      if (opts.kind && opts.kind !== "all") filtered = filtered.filter((item) => item.kind === opts.kind);
      if (opts.group_id && opts.group_id !== "all") {
        filtered = filtered.filter((item) => item.group_id === opts.group_id);
      }
      if (opts.favorite_only) filtered = filtered.filter((item) => item.favorite);
      if (opts.sort === "recent") {
        filtered.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
      } else {
        filtered.sort((a, b) => Number(b.pinned) - Number(a.pinned));
      }
      const offset = opts.offset ?? 0;
      const limit = opts.limit ?? 100;
      return { items: filtered.slice(offset, offset + limit), total: filtered.length };
    }),
    shelfStats: vi.fn(async () => {
      calls.shelfStats?.push(1);
      return { total: mockShelf.server.length, managed_bytes: 20, quota_mb: 2048 };
    }),
    shelfGroups: vi.fn(async () => [
      {
        id: "shelf-default",
        name: "默认暂存",
        builtin: true,
        sort_order: 0,
        item_count: mockShelf.server.length,
      },
    ]),
    shelfUngroupedStats: vi.fn(async () => {
      const ungrouped = mockShelf.server.filter((item) => item.group_id === null);
      return {
        total: ungrouped.length,
        file_count: ungrouped.filter((item) => item.kind !== "folder").length,
        folder_count: ungrouped.filter((item) => item.kind === "folder").length,
      };
    }),
    shelfGroupReorder: vi.fn(async () => undefined),
    shelfGroupAssignMany: vi.fn(async (ids: string[], groupId: string | null) => {
      const gid = groupId ?? null;
      mockShelf.server = mockShelf.server.map((item) =>
        ids.includes(item.id) ? { ...item, group_id: gid } : item,
      );
      return { assigned: ids.length, rejected: [] };
    }),
    shelfAddPaths: vi.fn(async (paths: string[]) => {
      const added = paths.map((p) => makeItem(p, { display_name: p }));
      mockShelf.server = [...added, ...mockShelf.server];
      return { added, failed: [] };
    }),
    shelfAddLink: vi.fn(async (url: string) => {
      const item = makeItem(url, { kind: "link", content: url });
      mockShelf.server = [item, ...mockShelf.server];
      return item;
    }),
    shelfAddText: vi.fn(async () => {
      const item = makeItem("text1", { kind: "text" });
      mockShelf.server = [item, ...mockShelf.server];
      return item;
    }),
    shelfAddFromClipboard: vi.fn(async (ids: string[]) => {
      const added = ids.map((x) => makeItem(x));
      mockShelf.server = [...added, ...mockShelf.server];
      return { added, failed: [{ path: "bad", reason: "已被清理" }] };
    }),
    shelfUpdate: vi.fn(async (id: string, patch: Record<string, unknown>) => {
      const previous = mockShelf.server.find((item) => item.id === id) ?? makeItem(id);
      const updated = makeItem(id, { ...previous, ...patch });
      mockShelf.server = mockShelf.server.map((item) => item.id === id ? updated : item);
      return updated;
    }),
    shelfDelete: vi.fn(async (ids: string[], includeProtected: boolean) =>
      reportDelete(ids, includeProtected),
    ),
    shelfClear: vi.fn(async (includeProtected: boolean) =>
      reportDelete(mockShelf.server.map((item) => item.id), includeProtected),
    ),
    shelfCleanup: vi.fn(async (dryRun: boolean) => {
      calls.shelfCleanup?.push(dryRun);
      return {
        dry_run: dryRun,
        candidates: 1,
        skipped_protected: 0,
        temporary_files_skipped: 0,
        freed_bytes: 10,
        failed_files: 0,
        orphan_files_removed: 0,
      };
    }),
    shelfCheckExists: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, exists_state: id === "b" ? "missing" : "ok" })),
    ),
    shelfGroupCreate: vi.fn(async (name: string) => ({
      id: `g-${name}`,
      name,
      builtin: false,
      sort_order: 9,
      item_count: 0,
    })),
    shelfGroupRename: vi.fn(async () => undefined),
    shelfGroupDelete: vi.fn(async () => undefined),
    shelfUnlinkTask: vi.fn(async () => undefined),
    // 通用拖入：只传 operationId，内容由后端暂存区读取（这里返回构造好的结果）
    dragPayloadCommitShelf: vi.fn(async () => ({
      operation_id: "op",
      kind: "local-files",
      added: [],
      failed: [],
      failures: [],
      skipped: 0,
    })),
  };
});

import { useShelfStore, __resetShelfRecentCache, SHELF_RECENT_LIMIT } from "./useShelfStore";
import {
  clientDiagnosticsStats,
  flushDiagnostics,
  setClientVerboseMode,
  setDiagnosticTransport,
  type DiagnosticInput,
} from "../lib/diagnostics";
import {
  shelfAddPaths,
  shelfList,
  shelfStats,
  shelfGroups,
  shelfCheckExists,
  shelfDelete,
  shelfCleanup,
  shelfUngroupedStats,
  shelfGroupReorder,
  shelfGroupAssignMany,
  dragPayloadCommitShelf,
  type ShelfItem,
} from "../lib/bridge";

const flush = () => new Promise((r) => setTimeout(r, 0));

/** 捕获一次操作产生的 `shelf_add_paths` 诊断事件（先清掉旧队列）。 */
async function captureShelfAddEvents(
  run: () => Promise<unknown>,
): Promise<DiagnosticInput[]> {
  // 先清空此前用例可能残留的队列，确保只断言本用例产生的事件。
  setDiagnosticTransport(async () => {});
  while (clientDiagnosticsStats().queued > 0) await flushDiagnostics();

  const events: DiagnosticInput[] = [];
  setDiagnosticTransport(async (batch) => {
    events.push(...batch);
  });
  try {
    await run();
    while (clientDiagnosticsStats().queued > 0) await flushDiagnostics();
  } finally {
    setDiagnosticTransport(null);
  }
  return events.filter((event) => event.action === "shelf_add_paths");
}

describe("useShelfStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(calls)) calls[key] = [];
    mockShelf.server = [makeItem("a"), makeItem("b", { exists_state: "unknown" })];
    __resetShelfRecentCache();
    useShelfStore.setState({
      items: [],
      total: 0,
      groups: [],
      stats: null,
      ungrouped: { total: 0, file_count: 0, folder_count: 0 },
      filter: { search: "", kind: "all", group_id: "all", favorite_only: false },
      loading: false,
      error: null,
      mutationSyncError: null,
      deletionBusy: false,
      cleanupBusy: false,
      recent: [],
      recentLoading: false,
      recentLoaded: false,
      recentError: null,
      selectedIds: [],
      detailId: null,
      lastCleanup: null,
    });
  });

  it("load 拉取列表并按服务端结果收敛选中/详情", async () => {
    useShelfStore.setState({ selectedIds: ["a", "ghost"], detailId: "ghost" });
    await useShelfStore.getState().load();
    expect(shelfList).toHaveBeenCalled();
    const s = useShelfStore.getState();
    expect(s.items).toHaveLength(2);
    expect(s.total).toBe(2);
    expect(s.selectedIds).toEqual(["a"]);
    expect(s.detailId).toBeNull();
    expect(s.error).toBeNull();
  });

  it("请求代际：慢的旧响应不覆盖新筛选结果", async () => {
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => (releaseFirst = r));
    (shelfList as ReturnType<typeof vi.fn>).mockImplementationOnce(() => gate.then(() => ({
      items: [{ id: "old" }],
      total: 1,
    })));
    const p1 = useShelfStore.getState().load();
    await flush();
    await useShelfStore.getState().setFilter({ kind: "image" });
    releaseFirst();
    await p1;
    const s = useShelfStore.getState();
    expect(s.filter.kind).toBe("image");
    // 旧响应（无 image 筛选）不得写入
    expect(s.items.find((i) => i.id === "old")).toBeUndefined();
  });

  it("addPaths 本地合并并刷新统计", async () => {
    await useShelfStore.getState().addPaths(["D:\\a.txt"], "reference", "drag");
    const s = useShelfStore.getState();
    expect(s.items.some((i) => i.display_name === "D:\\a.txt")).toBe(true);
    expect(shelfStats).toHaveBeenCalled();
    expect(shelfGroups).toHaveBeenCalled();
  });

  it("addPaths 只记录数量/来源，不把文件路径写进诊断日志", async () => {
    // 先清空此前用例留下的诊断队列，避免旧事件混入本次断言。
    setDiagnosticTransport(async () => {});
    while (clientDiagnosticsStats().queued > 0) await flushDiagnostics();

    const events: DiagnosticInput[] = [];
    setDiagnosticTransport(async (batch) => {
      events.push(...batch);
    });
    try {
      await useShelfStore.getState().addPaths(["D:\\secret\\note.txt"], "reference", "drag");
      while (clientDiagnosticsStats().queued > 0) await flushDiagnostics();

      const opEvents = events.filter((event) => event.action === "shelf_add_paths");
      expect(opEvents.filter((event) => event.status === "started")).toHaveLength(1);
      expect(opEvents.filter((event) => event.status === "success")).toHaveLength(1);
      expect(opEvents.find((event) => event.status === "success")?.metadata).toMatchObject({
        count: 1,
        added: 1,
        failed: 0,
      });
      // 隐私红线：路径与文件名不得进入诊断事件。
      const payload = JSON.stringify(opEvents);
      expect(payload).not.toContain("secret");
      expect(payload).not.toContain("note.txt");
    } finally {
      setDiagnosticTransport(null);
    }
  });

  it("addPaths 记录 validate → persist → finalize 阶段推进", async () => {
    setClientVerboseMode(true);
    try {
      const events = await captureShelfAddEvents(() =>
        useShelfStore.getState().addPaths(["D:\\stage.txt"], "reference", "drag"),
      );
      const stages = events
        .filter((event) => event.event === "stage")
        .map((event) => event.stage);
      expect(stages).toEqual(["validate", "persist", "finalize"]);
      // 同一 operation_id 贯穿阶段与终态。
      expect(new Set(events.map((event) => event.operation_id)).size).toBe(1);
    } finally {
      setClientVerboseMode(false);
    }
  });

  it("addPaths 部分失败（validation）记 WARN/SHELF_ADD_PARTIAL_FAILED，仍返回逐条结果", async () => {
    (shelfAddPaths as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      added: [makeItem("ok")],
      failed: [
        {
          path: "D:\\secret\\bad.txt",
          reason: "格式不支持",
          code: "VALIDATION_ERROR",
          category: "validation",
        },
      ],
    });

    const events = await captureShelfAddEvents(async () => {
      const result = await useShelfStore
        .getState()
        .addPaths(["D:\\secret\\ok.txt", "D:\\secret\\bad.txt"], "reference", "drag");
      expect(result.added).toBe(1);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0].path).toBe("D:\\secret\\bad.txt");
    });

    const started = events.find((event) => event.status === "started");
    const terminal = events.find((event) => event.status === "failed");
    expect(terminal).toMatchObject({
      level: "WARN",
      module: "file",
      status: "failed",
      stage: "persist",
      error_code: "SHELF_ADD_PARTIAL_FAILED",
      error_category: "validation",
      metadata: {
        count: 2,
        total: 2,
        added: 1,
        failed: 1,
        mode: "reference",
        source: "drag",
        failure_codes: "VALIDATION_ERROR",
      },
    });
    // 一个批次只有一个 operation_id。
    expect(terminal?.operation_id).toBe(started?.operation_id);
    expect(new Set(events.map((event) => event.operation_id)).size).toBe(1);
    // 隐私红线：路径/文件名只存在于返回给 UI 的 report，不进诊断事件。
    const payload = JSON.stringify(events);
    expect(payload).not.toContain("secret");
    expect(payload).not.toContain("bad.txt");
  });

  it("addPaths 部分失败按故障分类升级：io/database→ERROR，integrity→CRITICAL", async () => {
    const cases = [
      { code: "IO_ERROR", category: "io", level: "ERROR" },
      { code: "DATABASE_ERROR", category: "database", level: "ERROR" },
      { code: "DATA_INTEGRITY_ERROR", category: "integrity", level: "CRITICAL" },
    ] as const;

    for (const failure of cases) {
      (shelfAddPaths as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        added: [makeItem(`ok-${failure.code}`)],
        failed: [{ path: "x", reason: "r", code: failure.code, category: failure.category }],
      });
      // 预检已下沉到 store：必须传绝对路径，否则在 validate 阶段被拦截、不进后端。
      const events = await captureShelfAddEvents(() =>
        useShelfStore.getState().addPaths(["D:\\x.txt"], "managed", "picker"),
      );
      const terminal = events.find((event) => event.status === "failed");
      expect(terminal?.level, failure.code).toBe(failure.level);
      expect(terminal?.error_code).toBe("SHELF_ADD_PARTIAL_FAILED");
    }
  });

  it("addPaths 全部失败复用一致的稳定后端错误码，并带 failure_codes", async () => {
    (shelfAddPaths as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      added: [],
      failed: [
        { path: "a", reason: "r1", code: "IO_ERROR", category: "io" },
        { path: "b", reason: "r2", code: "IO_ERROR", category: "io" },
      ],
    });

    const events = await captureShelfAddEvents(async () => {
      // 预检已下沉到 store：占位路径必须是绝对路径，否则不进后端。
      const result = await useShelfStore
        .getState()
        .addPaths(["D:\\a.txt", "D:\\b.txt"], "reference", "drag");
      expect(result.added).toBe(0);
      expect(result.failed).toHaveLength(2);
    });

    const terminal = events.find((event) => event.status === "failed");
    expect(terminal).toMatchObject({
      level: "ERROR",
      status: "failed",
      stage: "persist",
      error_code: "IO_ERROR",
      error_category: "io",
      metadata: {
        count: 2,
        total: 2,
        added: 0,
        failed: 2,
        mode: "reference",
        source: "drag",
        failure_codes: "IO_ERROR",
      },
    });
    // 全部失败不触发收尾刷新。
    expect(shelfList).not.toHaveBeenCalled();
  });

  it("addPaths 全部失败但错误码不一致时使用合成码 SHELF_ADD_FAILED", async () => {
    (shelfAddPaths as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      added: [],
      failed: [
        { path: "a", reason: "r", code: "IO_ERROR", category: "io" },
        { path: "b", reason: "r", code: "NOT_FOUND", category: "not_found" },
      ],
    });

    const events = await captureShelfAddEvents(() =>
      useShelfStore.getState().addPaths(["D:\\a.txt", "D:\\b.txt"], "reference", "drag"),
    );

    const terminal = events.find((event) => event.status === "failed");
    expect(terminal).toMatchObject({
      level: "ERROR",
      error_code: "SHELF_ADD_FAILED",
      metadata: { failure_codes: "IO_ERROR,NOT_FOUND" },
    });
  });

  it("addPaths 0 添加 0 失败记 WARN/SHELF_ADD_NO_INPUT，不伪装成功", async () => {
    (shelfAddPaths as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      added: [],
      failed: [],
    });

    const events = await captureShelfAddEvents(async () => {
      const result = await useShelfStore
        .getState()
        .addPaths(["D:\\ignored.txt"], "reference", "drag");
      expect(result).toEqual({ added: 0, failed: [], addedIds: [] });
    });

    const terminal = events.find((event) => event.status === "failed");
    expect(terminal).toMatchObject({
      level: "WARN",
      status: "failed",
      stage: "persist",
      error_code: "SHELF_ADD_NO_INPUT",
      error_category: "validation",
      metadata: { added: 0, failed: 0, total: 1 },
    });
  });

  it("收尾刷新失败只记 WARN，不 reject 添加结果", async () => {
    (shelfStats as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("stats down"));

    const events = await captureShelfAddEvents(async () => {
      const result = await useShelfStore
        .getState()
        .addPaths(["D:\\new.txt"], "reference", "drag");
      expect(result.added).toBe(1);
    });

    const refresh = events.find((event) => event.error_code === "SHELF_ADD_REFRESH_FAILED");
    const success = events.find((event) => event.status === "success");
    expect(refresh).toMatchObject({
      level: "WARN",
      module: "file",
      stage: "finalize",
      error_category: "unknown",
      metadata: { added: 1, failed: 0 },
    });
    // 次级故障不写终态：同一 operation_id 只能有一个 success 终态，
    // 否则操作链里会同时出现 failed 与 success。
    expect(refresh?.status).toBeUndefined();
    expect(success).toBeTruthy();
    expect(refresh?.operation_id).toBe(success?.operation_id);
    // 添加结论不被刷新失败改写。
    expect(success?.metadata).toMatchObject({ added: 1, failed: 0 });
  });

  it("addFromClipboard 上报逐条失败原因", async () => {
    const r = await useShelfStore.getState().addFromClipboard(["x"], "reference");
    expect(r.added).toBe(1);
    expect(r.failed).toEqual([{ path: "bad", reason: "已被清理" }]);
  });

  it("deleteItems 移除条目并收敛选中/详情", async () => {
    useShelfStore.setState({
      items: [
        { id: "a" } as never,
        { id: "b" } as never,
      ],
      selectedIds: ["a", "b"],
      detailId: "a",
      total: 2,
    });
    await useShelfStore.getState().deleteItems(["a"], false);
    const s = useShelfStore.getState();
    expect(s.items.map((i) => i.id)).toEqual(["b"]);
    expect(s.selectedIds).toEqual(["b"]);
    expect(s.detailId).toBeNull();
  });

  it("混合批量删除按后端报告刷新，保留收藏/置顶条目的选择与详情", async () => {
    const rows = [
      makeItem("a"),
      makeItem("b", { favorite: true }),
      makeItem("c", { pinned: true }),
      makeItem("d"),
      makeItem("e", { favorite: true, pinned: true }),
    ];
    mockShelf.server = rows;
    await useShelfStore.getState().load();
    await useShelfStore.getState().loadRecent({ force: true });
    useShelfStore.setState({ selectedIds: rows.map((item) => item.id), detailId: "b" });

    const result = await useShelfStore.getState().deleteItems(rows.map((item) => item.id), false);
    const state = useShelfStore.getState();

    expect(result.report).toMatchObject({ deleted: 2, skipped: 3, failed_files: 0 });
    expect(state.items.map((item) => item.id).sort()).toEqual(["b", "c", "e"]);
    expect(state.recent.map((item) => item.id).sort()).toEqual(["b", "c", "e"]);
    expect(state.total).toBe(3);
    expect(state.stats?.total).toBe(3);
    expect(state.groups[0]?.item_count).toBe(3);
    expect(state.selectedIds.sort()).toEqual(["b", "c", "e"]);
    expect(state.detailId).toBe("b");
    expect(result.synced).toBe(true);

    const explicit = await useShelfStore.getState().deleteItems(["b", "c", "e"], true);
    expect(explicit.report).toMatchObject({ deleted: 3, skipped: 0 });
    expect(useShelfStore.getState().stats?.total).toBe(0);
  });

  it("删除后旧列表响应不能把已删除条目写回", async () => {
    const rows = [makeItem("a"), makeItem("b")];
    mockShelf.server = rows;
    useShelfStore.setState({ selectedIds: ["a", "b"], detailId: "a" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    (shelfList as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await gate;
      return { items: rows, total: rows.length };
    });

    const staleLoad = useShelfStore.getState().load();
    await flush();
    const result = await useShelfStore.getState().deleteItems(["a"], false);
    expect(result.synced).toBe(true);
    expect(useShelfStore.getState().items.map((item) => item.id)).toEqual(["b"]);

    release();
    await staleLoad;
    const state = useShelfStore.getState();
    expect(state.items.map((item) => item.id)).toEqual(["b"]);
    expect(state.selectedIds).toEqual(["b"]);
    expect(state.detailId).toBeNull();
  });

  it("清空在收藏筛选下保留受保护条目，并同步最近列表与统计", async () => {
    mockShelf.server = [
      makeItem("a"),
      makeItem("b", { favorite: true }),
      makeItem("c", { pinned: true }),
      makeItem("d", { favorite: true, pinned: true }),
    ];
    await useShelfStore.getState().loadRecent({ force: true });
    await useShelfStore.getState().setFilter({ favorite_only: true });
    useShelfStore.setState({ selectedIds: ["b", "d"], detailId: "b" });

    const result = await useShelfStore.getState().clearShelf(false);
    const state = useShelfStore.getState();

    expect(result.report).toMatchObject({ deleted: 1, skipped: 3 });
    expect(result.remainingTotal).toBe(3);
    expect(state.items.map((item) => item.id).sort()).toEqual(["b", "d"]);
    expect(state.total).toBe(2);
    expect(state.recent.map((item) => item.id).sort()).toEqual(["b", "c", "d"]);
    expect(state.stats?.total).toBe(3);
    expect(state.selectedIds.sort()).toEqual(["b", "d"]);
    expect(state.detailId).toBe("b");
  });

  it("删除成功但权威列表刷新失败时保留现状并提供完整重试", async () => {
    useShelfStore.setState({
      items: [makeItem("a"), makeItem("b")],
      total: 2,
      selectedIds: ["a", "b"],
      detailId: "a",
    });
    (shelfList as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("列表不可用"));

    const result = await useShelfStore.getState().deleteItems(["a"], false);
    expect(result.report.deleted).toBe(1);
    expect(result.synced).toBe(false);
    expect(useShelfStore.getState().items.map((item) => item.id)).toEqual(["a", "b"]);
    expect(useShelfStore.getState().mutationSyncError).toContain("刷新失败");

    expect(await useShelfStore.getState().retryShelfSync()).toBe(true);
    expect(useShelfStore.getState().items.map((item) => item.id)).toEqual(["b"]);
    expect(useShelfStore.getState().mutationSyncError).toBeNull();
  });

  it("后端删除请求失败时保留列表、选择、详情和既有同步告警", async () => {
    const existingWarning = "上一轮状态刷新失败";
    useShelfStore.setState({
      items: [makeItem("a"), makeItem("b")],
      total: 2,
      selectedIds: ["a"],
      detailId: "a",
      mutationSyncError: existingWarning,
    });
    (shelfDelete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("db locked"));

    await expect(useShelfStore.getState().deleteItems(["a"], false)).rejects.toThrow("db locked");
    const state = useShelfStore.getState();
    expect(state.items.map((item) => item.id)).toEqual(["a", "b"]);
    expect(state.total).toBe(2);
    expect(state.selectedIds).toEqual(["a"]);
    expect(state.detailId).toBe("a");
    expect(state.mutationSyncError).toBe(existingWarning);
    expect(state.deletionBusy).toBe(false);
  });

  it("删除操作在途时拒绝第二次提交", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    (shelfDelete as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await gate;
      mockShelf.server = mockShelf.server.filter((item) => item.id !== "a");
      return { deleted: 1, skipped: 0, freed_bytes: 0, failed_files: 0 };
    });

    const first = useShelfStore.getState().deleteItems(["a"], false);
    await expect(useShelfStore.getState().deleteItems(["a"], false)).rejects.toThrow("正在处理");
    release();
    await first;
    expect(shelfDelete).toHaveBeenCalledTimes(1);
  });

  it("verifyExists 把存在性写回条目", async () => {
    useShelfStore.setState({
      items: [
        { id: "a", exists_state: "unknown" } as never,
        { id: "b", exists_state: "unknown" } as never,
      ],
    });
    await useShelfStore.getState().verifyExists(["a", "b"]);
    const s = useShelfStore.getState();
    expect(s.items.find((i) => i.id === "a")?.exists_state).toBe("ok");
    expect(s.items.find((i) => i.id === "b")?.exists_state).toBe("missing");
    expect(shelfCheckExists).toHaveBeenCalledWith(["a", "b"]);
  });

  it("removeGroup 后筛选停在被删分组时回退全部", async () => {
    useShelfStore.setState({
      filter: { search: "", kind: "all", group_id: "g-x", favorite_only: false },
      items: [],
    });
    await useShelfStore.getState().removeGroup("g-x");
    expect(useShelfStore.getState().filter.group_id).toBe("all");
  });

  it("toggleSelect 与 clearSelection", () => {
    const store = useShelfStore.getState();
    store.toggleSelect("a");
    store.toggleSelect("b");
    expect(useShelfStore.getState().selectedIds).toEqual(["a", "b"]);
    store.toggleSelect("a");
    expect(useShelfStore.getState().selectedIds).toEqual(["b"]);
    useShelfStore.getState().clearSelection();
    expect(useShelfStore.getState().selectedIds).toEqual([]);
  });

  it("loadRecent 只取轻量片段并回填存在性，不加载完整历史", async () => {
    await useShelfStore.getState().loadRecent();
    const s = useShelfStore.getState();
    expect(shelfList).toHaveBeenCalledWith({
      sort: "recent",
      limit: SHELF_RECENT_LIMIT,
      offset: 0,
    });
    expect(s.recent.length).toBeLessThanOrEqual(SHELF_RECENT_LIMIT);
    expect(s.recent.length).toBeGreaterThan(0);
    expect(s.recent.find((i) => i.id === "b")?.exists_state).toBe("missing");
    expect(s.recentLoaded).toBe(true);
    expect(s.items).toEqual([]); // 完整列表不受影响
  });

  it("loadRecent 在 TTL 内复用缓存，force 才重新请求", async () => {
    await useShelfStore.getState().loadRecent();
    await useShelfStore.getState().loadRecent();
    expect(shelfList).toHaveBeenCalledTimes(1);
    await useShelfStore.getState().loadRecent({ force: true });
    expect(shelfList).toHaveBeenCalledTimes(2);
  });

  it("loadRecent 在途去重：并发调用只发一次请求", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (shelfList as ReturnType<typeof vi.fn>).mockImplementationOnce(() =>
      gate.then(() => ({ items: [], total: 0 })),
    );
    const a = useShelfStore.getState().loadRecent();
    const b = useShelfStore.getState().loadRecent();
    release();
    await Promise.all([a, b]);
    expect(shelfList).toHaveBeenCalledTimes(1);
  });

  it("loadRecent 失败保留上次结果并给出错误，不伪装成空列表", async () => {
    await useShelfStore.getState().loadRecent();
    const before = useShelfStore.getState().recent.length;
    (shelfList as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("db locked"));
    await useShelfStore.getState().loadRecent({ force: true });
    const s = useShelfStore.getState();
    expect(s.recent).toHaveLength(before);
    expect(s.recentError).toContain("db locked");
    expect(s.recentLoading).toBe(false);
  });

  it("新增暂存后缓存失效，最近列表立即反映新条目", async () => {
    await useShelfStore.getState().loadRecent();
    expect(useShelfStore.getState().recentLoaded).toBe(true);
    await useShelfStore.getState().addPaths(["D:\\new.txt"], "reference", "drag");
    expect(useShelfStore.getState().recent[0]?.display_name).toBe("D:\\new.txt");
    // 不等待 TTL：下一次访问必须重新取权威结果
    await useShelfStore.getState().loadRecent();
    const last = (shelfList as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
    expect(last).toEqual({ sort: "recent", limit: SHELF_RECENT_LIMIT, offset: 0 });
  });

  it("删除/改名后最近切片同步，不继续展示旧条目", async () => {
    await useShelfStore.getState().loadRecent();
    const first = useShelfStore.getState().recent[0];
    expect(first).toBeTruthy();
    await useShelfStore.getState().deleteItems([first.id], false);
    expect(useShelfStore.getState().recent.some((i) => i.id === first.id)).toBe(false);
  });

  it("慢的旧最近响应不能覆盖变更后的结果", async () => {
    await useShelfStore.getState().loadRecent();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (shelfList as ReturnType<typeof vi.fn>).mockImplementationOnce(() =>
      gate.then(() => ({
        items: [
          {
            id: "stale",
            kind: "file",
            display_name: "过期结果",
            exists_state: "ok",
            storage_mode: "reference",
          },
        ],
        total: 1,
      })),
    );
    const pending = useShelfStore.getState().loadRecent({ force: true });
    // 数据发生变化：旧响应返回时必须被丢弃
    await useShelfStore.getState().deleteItems(["other"], false);
    release();
    await pending;
    expect(useShelfStore.getState().recent.some((i) => i.id === "stale")).toBe(false);
    expect(useShelfStore.getState().recentLoading).toBe(false);
  });

  it("runCleanup 的 dry-run 只读：不改列表/统计，也不失效最近缓存", async () => {
    await useShelfStore.getState().loadRecent({ force: true });
    const listCalls = (shelfList as ReturnType<typeof vi.fn>).mock.calls.length;
    const statsCalls = (shelfStats as ReturnType<typeof vi.fn>).mock.calls.length;

    const result = await useShelfStore.getState().runCleanup(true, false);

    expect(shelfCleanup).toHaveBeenCalledWith(true, false);
    expect(result.synced).toBe(true);
    expect(result.report.dry_run).toBe(true);
    expect(useShelfStore.getState().lastCleanup?.dry_run).toBe(true);
    expect((shelfList as ReturnType<typeof vi.fn>).mock.calls.length).toBe(listCalls);
    expect((shelfStats as ReturnType<typeof vi.fn>).mock.calls.length).toBe(statsCalls);
    expect(useShelfStore.getState().recentLoaded).toBe(true);
  });

  it("runCleanup 真实执行后同步列表、统计、分组与最近暂存，并保留当前筛选", async () => {
    mockShelf.server = [makeItem("a"), makeItem("b")];
    await useShelfStore.getState().setFilter({ kind: "file" });
    await useShelfStore.getState().loadRecent({ force: true });
    useShelfStore.setState({ selectedIds: ["a", "b"], detailId: "a" });

    (shelfCleanup as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      mockShelf.server = [makeItem("b")];
      return {
        dry_run: false,
        candidates: 1,
        skipped_protected: 0,
        temporary_files_skipped: 0,
        freed_bytes: 10,
        failed_files: 0,
        orphan_files_removed: 0,
      };
    });

    const result = await useShelfStore.getState().runCleanup(false, false);
    const state = useShelfStore.getState();

    expect(result.synced).toBe(true);
    expect(result.report.candidates).toBe(1);
    expect(state.items.map((item) => item.id)).toEqual(["b"]);
    expect(state.total).toBe(1);
    expect(state.stats?.total).toBe(1);
    expect(state.groups[0]?.item_count).toBe(1);
    expect(state.recent.map((item) => item.id)).toEqual(["b"]);
    expect(state.selectedIds).toEqual(["b"]);
    expect(state.detailId).toBeNull();
    expect(state.filter.kind).toBe("file");
    // 清理沿用当前筛选加载权威列表，而不是清空筛选重载。
    const lastFilteredList = (shelfList as ReturnType<typeof vi.fn>).mock.calls
      .filter(([opts]) => (opts as { sort?: string } | undefined)?.sort !== "recent")
      .at(-1)?.[0];
    expect(lastFilteredList).toMatchObject({ kind: "file" });

    // 最近暂存没有被 TTL 复用：清理后强制重新取权威切片。
    const recentLists = (shelfList as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([opts]) => (opts as { sort?: string } | undefined)?.sort === "recent",
    );
    expect(recentLists.length).toBeGreaterThanOrEqual(2);
  });

  it("清理后旧的最近响应不能覆盖新的最近切片", async () => {
    mockShelf.server = [makeItem("a"), makeItem("b")];
    await useShelfStore.getState().loadRecent({ force: true });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    (shelfList as ReturnType<typeof vi.fn>).mockImplementationOnce(() =>
      gate.then(() => ({
        items: [makeItem("stale")],
        total: 1,
      })),
    );
    const stale = useShelfStore.getState().loadRecent({ force: true });

    (shelfCleanup as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      mockShelf.server = [makeItem("b")];
      return {
        dry_run: false,
        candidates: 1,
        skipped_protected: 0,
        temporary_files_skipped: 0,
        freed_bytes: 10,
        failed_files: 0,
        orphan_files_removed: 0,
      };
    });
    await useShelfStore.getState().runCleanup(false, false);

    release();
    await stale;
    expect(useShelfStore.getState().recent.some((item) => item.id === "stale")).toBe(false);
    expect(useShelfStore.getState().recent.map((item) => item.id)).toEqual(["b"]);
  });

  it("runCleanup 成功但同步失败时返回 synced=false，重试只同步不重复清理", async () => {
    useShelfStore.setState({ items: [makeItem("a"), makeItem("b")], total: 2 });
    (shelfCleanup as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({
      dry_run: false,
      candidates: 1,
      skipped_protected: 0,
      temporary_files_skipped: 0,
      freed_bytes: 10,
      failed_files: 0,
      orphan_files_removed: 0,
    }));
    (shelfList as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("列表不可用"));

    const result = await useShelfStore.getState().runCleanup(false, false);
    expect(result.synced).toBe(false);
    expect(useShelfStore.getState().mutationSyncError).toContain("刷新失败");
    expect(shelfCleanup).toHaveBeenCalledTimes(1);

    await useShelfStore.getState().retryShelfSync();
    expect(shelfCleanup).toHaveBeenCalledTimes(1);
    expect(useShelfStore.getState().mutationSyncError).toBeNull();
  });

  it("清理在途时拒绝第二次执行，预览与执行共用同一闸", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    (shelfCleanup as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await gate;
      return {
        dry_run: false,
        candidates: 1,
        skipped_protected: 0,
        temporary_files_skipped: 0,
        freed_bytes: 10,
        failed_files: 0,
        orphan_files_removed: 0,
      };
    });

    const first = useShelfStore.getState().runCleanup(false, false);
    await flush();
    await expect(useShelfStore.getState().runCleanup(false, false)).rejects.toThrow("正在清理");
    await expect(useShelfStore.getState().runCleanup(true, false)).rejects.toThrow("正在清理");
    release();
    await first;
    expect(shelfCleanup).toHaveBeenCalledTimes(1);
    expect(useShelfStore.getState().cleanupBusy).toBe(false);
  });

  it("分区排序失败时恢复原始顺序并重新抛出，不留半成功本地态", async () => {
    const groups = [
      { id: "shelf-default", name: "默认暂存", builtin: true, sort_order: 0, item_count: 1, icon_key: "folder" as const, color_token: "neutral" as const, file_count: 1, folder_count: 0 },
      { id: "g1", name: "分组一", builtin: false, sort_order: 1, item_count: 0, icon_key: "star" as const, color_token: "accent" as const, file_count: 0, folder_count: 0 },
      { id: "g2", name: "分组二", builtin: false, sort_order: 2, item_count: 0, icon_key: "tag" as const, color_token: "blue" as const, file_count: 0, folder_count: 0 },
    ];
    useShelfStore.setState({ groups });
    (shelfGroupReorder as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("默认分区必须留在第一位"));

    await expect(useShelfStore.getState().reorderGroups(["g1", "g2", "shelf-default"])).rejects.toThrow(
      "默认分区必须留在第一位",
    );
    expect(useShelfStore.getState().groups.map((g) => g.id)).toEqual([
      "shelf-default",
      "g1",
      "g2",
    ]);
  });

  it("moveToGroup 先剔除文件夹：folder 不发给后端，进入 rejected，普通文件正常归组", async () => {
    const file = makeItem("a");
    const folder = makeItem("f", { kind: "folder", display_name: "文件夹 f" });
    mockShelf.server = [file, folder];
    useShelfStore.setState({ items: [file, folder], selectedIds: [] });

    const report = await useShelfStore.getState().moveToGroup(["a", "f"], "g1");

    expect(shelfGroupAssignMany).toHaveBeenCalledWith(["a"], "g1");
    expect(report.assigned).toBe(1);
    expect(report.rejected).toEqual([{ id: "f", reason: "文件夹不参与归组，固定显示在固定文件夹区" }]);
    const after = useShelfStore.getState().items;
    expect(after.find((i) => i.id === "a")?.group_id).toBe("g1");
    expect(after.find((i) => i.id === "f")?.group_id).toBe("shelf-default");
  });

  it("refreshUngrouped 从库内读取未分组真实统计，不从首屏列表推算", async () => {
    mockShelf.server = [
      makeItem("u1", { group_id: null }),
      makeItem("u2", { kind: "folder", group_id: null }),
      makeItem("g1-item", { group_id: "g1" }),
    ];
    await useShelfStore.getState().refreshUngrouped();
    expect(shelfUngroupedStats).toHaveBeenCalled();
    expect(useShelfStore.getState().ungrouped).toEqual({
      total: 2,
      file_count: 1,
      folder_count: 1,
    });
  });
});

describe("useShelfStore 提交拖入会话（commitDragPayload）", () => {
  const commit = (id: string) =>
    useShelfStore.getState().commitDragPayload(id, "reference", null);

  beforeEach(() => {
    vi.clearAllMocks();
    mockShelf.server = [makeItem("a")];
    __resetShelfRecentCache();
    useShelfStore.setState({ items: [], recent: [], recentLoaded: false, stats: null, error: null });
  });

  it("成功：只传 operationId，后端返回的条目并入列表与最近，并刷新统计", async () => {
    const item = makeItem("img-1", { kind: "image", display_name: "拖入图片.png" });
    (dragPayloadCommitShelf as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      operation_id: "op-1",
      kind: "image",
      added: [item],
      failed: [],
      failures: [],
      skipped: 0,
    });

    const r = await commit("op-1");
    // 前端不传路径、不传字节，只传会话 id 与存储模式
    expect(dragPayloadCommitShelf).toHaveBeenCalledWith("op-1", "reference", null);
    expect(r).toEqual({ added: 1, failed: [], failures: [], skipped: 0, kind: "image", addedIds: ["img-1"] });
    expect(useShelfStore.getState().recent[0].id).toBe("img-1");
    expect(shelfStats).toHaveBeenCalled();
  });

  it("部分失败：提交阶段逐条失败与拖入阶段失败合并成一份清单（带错误码）", async () => {
    (dragPayloadCommitShelf as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      operation_id: "op-2",
      kind: "mixed",
      added: [makeItem("ok-1")],
      failed: [{ path: "big.zip", reason: "超过托管上限" }],
      failures: [
        { code: "DRAG_SIZE_LIMIT_EXCEEDED", scope: "item", format: "PNG", reason: "图片超过 64MB" },
      ],
      skipped: 2,
    });

    const r = await commit("op-2");
    expect(r.added).toBe(1);
    expect(r.failed).toHaveLength(2);
    expect(r.failed[1]).toMatchObject({
      path: "PNG",
      reason: "图片超过 64MB",
      code: "DRAG_SIZE_LIMIT_EXCEEDED",
    });
    expect(r.skipped).toBe(2);
  });

  it("什么都没收下（0/0）：如实返回空结果，不伪装成功，并记 DRAG_NO_READABLE_CONTENT", async () => {
    const events: DiagnosticInput[] = [];
    setDiagnosticTransport(async (batch) => {
      events.push(...batch);
    });
    (dragPayloadCommitShelf as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      operation_id: "op-3",
      kind: "unsupported",
      added: [],
      failed: [],
      failures: [],
      skipped: 0,
    });

    try {
      const r = await commit("op-3");
      while (clientDiagnosticsStats().queued > 0) await flushDiagnostics();
      expect(r.added).toBe(0);
      expect(r.failed).toHaveLength(0);
      const commitEvent = events
        .filter((e) => e.action === "drag_payload_commit_shelf")
        .at(-1);
      expect(commitEvent?.status).toBe("failed");
      expect(commitEvent?.error_code).toBe("DRAG_NO_READABLE_CONTENT");
    } finally {
      setDiagnosticTransport(null);
    }
  });

  it("后端拒绝（会话过期）：抛给调用方并且不写任何条目", async () => {
    (dragPayloadCommitShelf as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("DRAG_OPERATION_EXPIRED：op-x"),
    );
    await expect(commit("op-x")).rejects.toThrow("DRAG_OPERATION_EXPIRED");
    expect(useShelfStore.getState().recent).toHaveLength(0);
  });
});

