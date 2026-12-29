//! P0-03 项目上下文竞态测试（2026-11-13）。
//!
//! 用「延迟响应 + 乱序兑现」模拟真实竞态，逐条覆盖验收要求的场景：
//! A→B 快速切换、A→B→A、A 慢于 B、A 失败 B 成功、B 失败但 A 曾成功、
//! 切换期间写事项、事项归属校验、切换/删除后的状态隔离。
//!
//! 这些断言只证明**前端不再被过期响应污染**；后端按 projectId 的归属约束
//! 由 Rust 侧测试保证（前端防竞态不是后端权限的替代品）。

// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  workspaceInstanceGet: vi.fn(),
  workspaceInstanceSave: vi.fn(),
  workspaceItemList: vi.fn(),
  workspaceItemSave: vi.fn(),
  workspaceItemDelete: vi.fn(),
  workspaceTaskLinkList: vi.fn(),
  workspaceTaskLinkAdd: vi.fn(),
  workspaceTaskUnlink: vi.fn(),
  listTasks: vi.fn(),
  devProjectList: vi.fn(),
  devProjectProbe: vi.fn(),
}));

vi.mock("../lib/bridge", () => bridge);

import {
  TASK_PICKER_MAX_LIMIT,
  TASK_PICKER_PAGE_SIZE,
  useWorkspaceDevContext,
  useWorkspaceProjectContext,
  useWorkspaceTaskPicker,
} from "./useWorkspaceProjectContext";
import { WORKSPACE_PROFILES } from "./workspaceProfiles";

const DEV = WORKSPACE_PROFILES.development;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
  settled: boolean;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (r?: unknown) => void;
  const state: Deferred<T> = {
    promise: new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    }),
    settled: false,
    resolve: (v: T) => {
      state.settled = true;
      resolve(v);
    },
    reject: (r?: unknown) => {
      state.settled = true;
      reject(r);
    },
  };
  return state;
}

/** 每项目一组挂起响应：读取顺序完全由测试控制。 */
interface Bucket {
  inst: Deferred<{ instance: unknown }>;
  items: Deferred<{ items: unknown[] }>;
  links: Deferred<{ links: unknown[] }>;
}

let buckets: Map<string, Bucket>;

function bucketFor(pid: string): Bucket {
  const existing = buckets.get(pid);
  if (existing) return existing;
  const b = {
    inst: deferred<{ instance: unknown }>(),
    items: deferred<{ items: unknown[] }>(),
    links: deferred<{ links: unknown[] }>(),
  };
  buckets.set(pid, b);
  return b;
}

const instanceRow = (pid: string, layoutJson = "") => ({
  projectId: pid,
  activeModule: "overview",
  layoutJson,
  lastOpenedAt: null,
});

const itemRow = (pid: string, title: string, id = `${pid}-${title}`) => ({
  id,
  projectId: pid,
  parentId: null,
  title,
  stage: "",
  status: "todo",
  sortOrder: 0,
  metadataJson: "{}",
  createdAt: "",
  updatedAt: "",
});

const linkRow = (pid: string, taskId: string) => ({
  projectId: pid,
  taskId,
  title: `任务-${taskId}`,
  status: "pending",
  priority: 0,
  dueAt: null,
  createdAt: "",
});

async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
}

function resolveBucket(pid: string, items: unknown[], links: unknown[] = []): void {
  const b = bucketFor(pid);
  b.inst.resolve({ instance: instanceRow(pid) });
  b.items.resolve({ items });
  b.links.resolve({ links });
}

beforeEach(() => {
  buckets = new Map();
  vi.clearAllMocks();
  const impl = (kind: keyof Bucket) => (pid: string) => bucketFor(pid)[kind].promise;
  bridge.workspaceInstanceGet.mockImplementation(impl("inst") as never);
  bridge.workspaceItemList.mockImplementation(impl("items") as never);
  bridge.workspaceTaskLinkList.mockImplementation(impl("links") as never);
  bridge.workspaceInstanceSave.mockResolvedValue({ instance: instanceRow("x") });
  bridge.workspaceItemSave.mockResolvedValue({ item: itemRow("x", "t") });
  bridge.workspaceItemDelete.mockResolvedValue({ ok: true });
  bridge.workspaceTaskLinkAdd.mockResolvedValue({ ok: true });
  bridge.workspaceTaskUnlink.mockResolvedValue({ ok: true });
  bridge.listTasks.mockResolvedValue([]);
  bridge.devProjectList.mockResolvedValue({ projects: [] });
  bridge.devProjectProbe.mockResolvedValue({ status: "ok" });
});

describe("useWorkspaceProjectContext：项目切换不串数据", () => {
  it("A→B 快速切换：A 的迟到响应不得覆盖 B", async () => {
    const { result, rerender } = renderHook(
      ({ pid }: { pid: string }) => useWorkspaceProjectContext(pid, DEV),
      { initialProps: { pid: "A" } },
    );

    // 切到 B（A 的请求仍挂起）
    rerender({ pid: "B" });
    expect(result.current.items).toEqual([]); // 立即清空，避免旧内容短暂挂在新项目名下
    expect(result.current.status).toBe("loading");

    // B 先返回
    await act(async () => {
      resolveBucket("B", [itemRow("B", "B-事项")], [linkRow("B", "t-b")]);
      await flush();
    });
    expect(result.current.projectId).toBe("B");
    expect(result.current.items.map((i) => i.title)).toEqual(["B-事项"]);

    // A 的响应迟到
    await act(async () => {
      resolveBucket("A", [itemRow("A", "A-事项")], []);
      await flush();
    });
    expect(result.current.projectId).toBe("B");
    expect(result.current.items.map((i) => i.title)).toEqual(["B-事项"]);
    expect(result.current.links.map((l) => l.taskId)).toEqual(["t-b"]);
  });

  it("A→B→A：回到 A 后只接受第二次 A 请求的结果", async () => {
    const { result, rerender } = renderHook(
      ({ pid }: { pid: string }) => useWorkspaceProjectContext(pid, DEV),
      { initialProps: { pid: "A" } },
    );

    await act(async () => {
      resolveBucket("A", [itemRow("A", "A1")], []);
      await flush();
    });
    expect(result.current.items.map((i) => i.title)).toEqual(["A1"]);

    rerender({ pid: "B" });
    expect(result.current.items).toEqual([]);

    // 回到 A：第一轮的 bucket 已被替换，代表第二次请求
    buckets.delete("A");
    rerender({ pid: "A" });
    expect(result.current.items).toEqual([]);

    await act(async () => {
      resolveBucket("A", [itemRow("A", "A2")], []);
      await flush();
    });
    expect(result.current.items.map((i) => i.title)).toEqual(["A2"]);
  });

  it("A 请求失败但 B 成功：错误不得清空 B 数据", async () => {
    const { result, rerender } = renderHook(
      ({ pid }: { pid: string }) => useWorkspaceProjectContext(pid, DEV),
      { initialProps: { pid: "A" } },
    );
    rerender({ pid: "B" });
    await act(async () => {
      resolveBucket("B", [itemRow("B", "B-事项")], []);
      await flush();
    });
    await act(async () => {
      bucketFor("A").inst.reject(new Error("A 读取失败"));
      await flush();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.items.map((i) => i.title)).toEqual(["B-事项"]);
  });

  it("B 读取失败：不回退显示 A 的数据", async () => {
    const { result, rerender } = renderHook(
      ({ pid }: { pid: string }) => useWorkspaceProjectContext(pid, DEV),
      { initialProps: { pid: "A" } },
    );
    await act(async () => {
      resolveBucket("A", [itemRow("A", "A-事项")], []);
      await flush();
    });
    rerender({ pid: "B" });
    await act(async () => {
      bucketFor("B").inst.reject(new Error("B 读取失败"));
      await flush();
    });
    expect(result.current.projectId).toBe("B");
    expect(result.current.status).toBe("error");
    expect(result.current.error).toContain("B 读取失败");
    expect(result.current.items).toEqual([]); // 绝不拿 A 的数据顶替
  });

  it("项目清空（删除当前项目）后回到 idle，不保留上一项目内容", async () => {
    const { result, rerender } = renderHook(
      ({ pid }: { pid: string | null }) => useWorkspaceProjectContext(pid, DEV),
      { initialProps: { pid: "A" as string | null } },
    );
    await act(async () => {
      resolveBucket("A", [itemRow("A", "A-事项")], []);
      await flush();
    });
    rerender({ pid: null });
    expect(result.current.status).toBe("idle");
    expect(result.current.items).toEqual([]);
    expect(result.current.links).toEqual([]);
  });

  it("切换期间写事项：结果不刷新到新项目，并如实提示", async () => {
    const { result, rerender } = renderHook(
      ({ pid }: { pid: string }) => useWorkspaceProjectContext(pid, DEV),
      { initialProps: { pid: "A" } },
    );
    await act(async () => {
      resolveBucket("A", [itemRow("A", "A-事项")], []);
      await flush();
    });

    let save!: Deferred<unknown>;
    bridge.workspaceItemSave.mockImplementation(() => {
      save = deferred<unknown>();
      return save.promise as never;
    });

    let pendingResult: Promise<string> | undefined;
    act(() => {
      pendingResult = result.current.addItem({ title: "新事项", stage: "" });
    });

    rerender({ pid: "B" });
    await act(async () => {
      resolveBucket("B", [itemRow("B", "B-事项")], []);
      await flush();
    });

    await act(async () => {
      save.resolve({ item: itemRow("A", "新事项") });
      const outcome = await pendingResult!;
      expect(outcome).toBe("stale");
      await flush();
    });

    expect(result.current.projectId).toBe("B");
    expect(result.current.items.map((i) => i.title)).toEqual(["B-事项"]);
    expect(result.current.lastStaleNotice).toContain("原项目");
    // 没有用 B 的项目 ID 再发写请求
    expect(bridge.workspaceItemSave).toHaveBeenCalledTimes(1);
    expect((bridge.workspaceItemSave.mock.calls[0][0] as { projectId: string }).projectId).toBe("A");
  });

  it("事项归属校验：切走后点击旧事项不得写入新项目", async () => {
    const { result } = renderHook(
      ({ pid }: { pid: string }) => useWorkspaceProjectContext(pid, DEV),
      { initialProps: { pid: "B" } },
    );
    await act(async () => {
      resolveBucket("B", [], []);
      await flush();
    });
    const foreign = itemRow("A", "A-事项");
    const outcome = await result.current.cycleItemStatus(foreign as never);
    expect(outcome).toBe("stale");
    expect(bridge.workspaceItemSave).not.toHaveBeenCalled();
  });
});

describe("useWorkspaceProjectContext：读取失败来源归属（2026-11-30 第二轮）", () => {
  it("事项成功、任务关联失败：事项数据保留，错误只归到关联通道", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").inst.resolve({ instance: instanceRow("A") });
      bucketFor("A").items.resolve({ items: [itemRow("A", "A-事项")] });
      bucketFor("A").links.reject(new Error("links db down"));
      await flush();
    });
    expect(result.current.itemsStatus).toBe("ready");
    expect(result.current.items.map((i) => i.title)).toEqual(["A-事项"]);
    expect(result.current.itemsError).toBeNull();
    expect(result.current.linksStatus).toBe("error");
    expect(result.current.linksError).toContain("任务关联读取失败");
    expect(result.current.errorSource).toBe("links");
    expect(result.current.error).not.toContain("事项读取失败");
  });

  it("事项失败、任务关联成功：关联数据保留，错误只归到事项通道", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").inst.resolve({ instance: instanceRow("A") });
      bucketFor("A").items.reject(new Error("items db down"));
      bucketFor("A").links.resolve({ links: [linkRow("A", "t-a")] });
      await flush();
    });
    expect(result.current.linksStatus).toBe("ready");
    expect(result.current.links.map((l) => l.taskId)).toEqual(["t-a"]);
    expect(result.current.linksError).toBeNull();
    expect(result.current.itemsStatus).toBe("error");
    expect(result.current.itemsError).toContain("事项读取失败");
    expect(result.current.errorSource).toBe("items");
    expect(result.current.error).not.toContain("任务关联读取失败");
  });

  it("实例读取失败：不把事项通道写成失败，事项成功数据仍保留", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").inst.reject(new Error("instance db down"));
      bucketFor("A").items.resolve({ items: [itemRow("A", "A-事项")] });
      bucketFor("A").links.resolve({ links: [] });
      await flush();
    });
    expect(result.current.instanceStatus).toBe("error");
    expect(result.current.instanceError).toContain("项目实例读取失败");
    expect(result.current.itemsStatus).toBe("ready");
    expect(result.current.itemsError).toBeNull();
    expect(result.current.linksStatus).toBe("ready");
    expect(result.current.linksError).toBeNull();
    expect(result.current.items.map((i) => i.title)).toEqual(["A-事项"]);
  });

  it("多路失败：分别记录三条通道错误，整体来源为 multiple", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").inst.reject(new Error("instance down"));
      bucketFor("A").items.reject(new Error("items down"));
      bucketFor("A").links.reject(new Error("links down"));
      await flush();
    });
    expect(result.current.status).toBe("error");
    expect(result.current.instanceStatus).toBe("error");
    expect(result.current.itemsStatus).toBe("error");
    expect(result.current.linksStatus).toBe("error");
    expect(result.current.errorSource).toBe("multiple");
    expect(result.current.error).toContain("项目实例读取失败");
    expect(result.current.error).toContain("事项读取失败");
    expect(result.current.error).toContain("任务关联读取失败");
  });

  it("项目切换时旧请求的迟到成功不会污染新项目的通道状态", async () => {
    const { result, rerender } = renderHook(
      ({ pid }: { pid: string }) => useWorkspaceProjectContext(pid, DEV),
      { initialProps: { pid: "A" } },
    );
    rerender({ pid: "B" });
    await act(async () => {
      bucketFor("B").inst.resolve({ instance: instanceRow("B") });
      bucketFor("B").items.resolve({ items: [itemRow("B", "B-事项")] });
      bucketFor("B").links.resolve({ links: [linkRow("B", "t-b")] });
      await flush();
    });
    expect(result.current.projectId).toBe("B");
    expect(result.current.itemsStatus).toBe("ready");
    expect(result.current.linksStatus).toBe("ready");

    await act(async () => {
      bucketFor("A").inst.reject(new Error("A instance late"));
      bucketFor("A").items.reject(new Error("A items late"));
      bucketFor("A").links.reject(new Error("A links late"));
      await flush();
    });
    expect(result.current.projectId).toBe("B");
    expect(result.current.itemsStatus).toBe("ready");
    expect(result.current.linksStatus).toBe("ready");
    expect(result.current.itemsError).toBeNull();
    expect(result.current.linksError).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("项目实例读取失败：navStatus=error，navError 指向项目实例", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").items.resolve({ items: [] });
      bucketFor("A").links.resolve({ links: [] });
      bucketFor("A").inst.reject(new Error("instance db down"));
      await flush();
    });
    expect(result.current.status).toBe("error");
    expect(result.current.errorSource).toBe("instance");
    expect(result.current.navStatus).toBe("error");
    expect(result.current.navError).toContain("项目实例读取失败");
    expect(result.current.navError).toContain("instance db down");
    expect(result.current.error).toContain("项目实例读取失败");
  });

  it("事项读取失败：导航仍为 ready，错误来源是事项而不是导航配置", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").inst.resolve({ instance: instanceRow("A") });
      bucketFor("A").links.resolve({ links: [] });
      bucketFor("A").items.reject(new Error("items db down"));
      await flush();
    });
    expect(result.current.status).toBe("error");
    expect(result.current.errorSource).toBe("items");
    expect(result.current.navStatus).toBe("ready");
    expect(result.current.navError).toBeNull();
    expect(result.current.error).toContain("事项读取失败");
    expect(result.current.error).not.toContain("导航配置");
  });

  it("任务关联读取失败：导航仍为 ready，错误来源是任务关联", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").inst.resolve({ instance: instanceRow("A") });
      bucketFor("A").items.resolve({ items: [] });
      bucketFor("A").links.reject(new Error("links db down"));
      await flush();
    });
    expect(result.current.status).toBe("error");
    expect(result.current.errorSource).toBe("links");
    expect(result.current.navStatus).toBe("ready");
    expect(result.current.navError).toBeNull();
    expect(result.current.error).toContain("任务关联读取失败");
    expect(result.current.error).not.toContain("导航配置");
  });

  it("正常导航但其他项目数据失败：布局仍可用，不把错误归到导航", async () => {
    const novel = WORKSPACE_PROFILES.novel;
    const layoutJson = JSON.stringify({
      version: 1,
      activeModule: "manuscript",
      moduleOrder: novel.modules.map((module) => module.id),
      hiddenModules: [],
    });
    const { result } = renderHook(() => useWorkspaceProjectContext("A", novel));
    await act(async () => {
      bucketFor("A").inst.resolve({ instance: instanceRow("A", layoutJson) });
      bucketFor("A").links.resolve({ links: [] });
      bucketFor("A").items.reject(new Error("items partial down"));
      await flush();
    });
    expect(result.current.navStatus).toBe("ready");
    expect(result.current.navError).toBeNull();
    expect(result.current.errorSource).toBe("items");
    expect(result.current.layout.activeModule).toBe("manuscript");
    expect(result.current.error).toContain("items partial down");
  });
});

describe("useWorkspaceProjectContext：导航错误恢复（2026-12-01 第三轮）", () => {
  it("实例首次失败、模块切换重读成功后导航恢复 ready 并清除实例错误", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").inst.reject(new Error("instance db down"));
      bucketFor("A").items.resolve({ items: [] });
      bucketFor("A").links.resolve({ links: [] });
      await flush();
    });
    expect(result.current.navStatus).toBe("error");
    expect(result.current.errorSource).toBe("instance");
    expect(result.current.error).toContain("项目实例读取失败");

    // saveModule 会重新读取项目实例；这一次成功，导航应恢复可用。
    bridge.workspaceInstanceGet.mockResolvedValueOnce({
      instance: instanceRow("A"),
    } as never);
    bridge.workspaceInstanceSave.mockResolvedValueOnce({
      instance: instanceRow("A"),
    } as never);
    await act(async () => {
      expect(await result.current.saveModule("settings")).toBe("ok");
      await flush();
    });

    expect(result.current.navStatus).toBe("ready");
    expect(result.current.navError).toBeNull();
    // 实例归因的读取错误已失效：不再让顶部横幅声称「项目实例读取失败」。
    expect(result.current.error).toBeNull();
    expect(result.current.errorSource).toBeNull();
    expect(result.current.instance).not.toBeNull();
  });

  it("事项仍失败时导航恢复 ready，但事项错误与来源保持", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      // 事项先拒绝 → errorSource=items；实例随后拒绝 → 导航进入 error。
      bucketFor("A").items.reject(new Error("items db down"));
      bucketFor("A").links.resolve({ links: [] });
      bucketFor("A").inst.reject(new Error("instance db down"));
      await flush();
    });
    expect(result.current.errorSource).toBe("multiple");
    expect(result.current.navStatus).toBe("error");
    expect(result.current.navError).toContain("项目实例读取失败");

    bridge.workspaceInstanceGet.mockResolvedValueOnce({
      instance: instanceRow("A"),
    } as never);
    bridge.workspaceInstanceSave.mockResolvedValueOnce({
      instance: instanceRow("A"),
    } as never);
    await act(async () => {
      expect(await result.current.saveModule("settings")).toBe("ok");
      await flush();
    });

    // 导航恢复，但事项读取失败是另一条通道的错误，不得被顺手清掉。
    expect(result.current.navStatus).toBe("ready");
    expect(result.current.navError).toBeNull();
    expect(result.current.errorSource).toBe("items");
    expect(result.current.error).toContain("items db down");
  });

  it("项目 A 的迟到实例成功不会覆盖项目 B 的状态", async () => {
    const { result, rerender } = renderHook(
      ({ pid }: { pid: string }) => useWorkspaceProjectContext(pid, DEV),
      { initialProps: { pid: "A" } },
    );
    await act(async () => {
      bucketFor("A").inst.reject(new Error("A instance down"));
      bucketFor("A").items.resolve({ items: [] });
      bucketFor("A").links.resolve({ links: [] });
      await flush();
    });
    expect(result.current.navStatus).toBe("error");

    // 让 A 的 saveModule 重读实例挂起，随后切换到 B。
    const pendingInstance = deferred<{ instance: unknown }>();
    bridge.workspaceInstanceGet.mockImplementationOnce(
      () => pendingInstance.promise as never,
    );
    let saveResult: Promise<unknown> | undefined;
    await act(async () => {
      saveResult = result.current.saveModule("settings");
      await flush();
    });

    rerender({ pid: "B" });
    await act(async () => {
      await flush();
    });
    expect(result.current.projectId).toBe("B");
    expect(result.current.navStatus).toBe("loading");

    await act(async () => {
      pendingInstance.resolve({ instance: instanceRow("A") });
      expect(await saveResult).toBe("stale");
      await flush();
    });

    // B 仍在读取：A 的迟到成功不得写入 B 的实例或导航状态。
    expect(result.current.projectId).toBe("B");
    expect(result.current.navStatus).toBe("loading");
    expect(result.current.instance).toBeNull();
    expect(result.current.navError).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("实例读取失败后 reload 重试成功，导航与页面恢复 ready", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").inst.reject(new Error("first down"));
      bucketFor("A").items.resolve({ items: [] });
      bucketFor("A").links.resolve({ links: [] });
      await flush();
    });
    expect(result.current.status).toBe("error");
    expect(result.current.navStatus).toBe("error");

    bridge.workspaceInstanceGet.mockResolvedValueOnce({
      instance: instanceRow("A"),
    } as never);
    await act(async () => {
      await result.current.reload();
      await flush();
    });

    expect(result.current.status).toBe("ready");
    expect(result.current.navStatus).toBe("ready");
    expect(result.current.navError).toBeNull();
    expect(result.current.error).toBeNull();
  });
});

describe("useWorkspaceProjectContext：布局持久化（P1-02 7.1）", () => {
  it("切换模块保留 moduleOrder / hiddenModules，不再写 \"{}\"", async () => {
    const layoutJson = JSON.stringify({
      version: 1,
      moduleOrder: ["items", "overview", "settings"],
      hiddenModules: ["links"],
      activeModule: "overview",
    });
    bridge.workspaceInstanceGet.mockResolvedValueOnce({ instance: instanceRow("A", layoutJson) } as never);
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      resolveBucket("A", [], []);
      await flush();
    });

    await act(async () => {
      await result.current.saveModule("settings");
      await flush();
    });

    expect(bridge.workspaceInstanceSave).toHaveBeenCalledTimes(1);
    const payload = bridge.workspaceInstanceSave.mock.calls[0][0] as {
      projectId: string;
      activeModule: string;
      layoutJson: string;
    };
    expect(payload.projectId).toBe("A");
    expect(payload.activeModule).toBe("settings");
    expect(payload.layoutJson).not.toBe("{}");
    const saved = JSON.parse(payload.layoutJson) as {
      moduleOrder: string[];
      hiddenModules: string[];
      activeModule: string;
    };
    expect(saved.moduleOrder).toEqual(["items", "overview", "settings"]);
    expect(saved.hiddenModules).toEqual(["links"]);
    expect(saved.activeModule).toBe("settings");
  });

  it("加载期间切换模块后，迟到的实例读取不把已保存模块回滚", async () => {
    const oldLayout = {
      version: 1,
      moduleOrder: ["overview", "items", "links", "settings"],
      hiddenModules: [],
      activeModule: "overview",
    };
    const initialInst = deferred<{ instance: unknown }>();
    bridge.workspaceInstanceGet.mockReset();
    bridge.workspaceInstanceGet
      .mockImplementationOnce(() => initialInst.promise as never)
      .mockResolvedValueOnce({ instance: instanceRow("A", JSON.stringify(oldLayout)) } as never);
    bridge.workspaceInstanceSave.mockImplementation(async (input: {
      projectId: string;
      activeModule: string;
      layoutJson: string;
    }) => ({
      instance: { ...instanceRow(input.projectId, input.layoutJson), activeModule: input.activeModule },
    }) as never);

    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    let saved: unknown;
    await act(async () => {
      saved = await result.current.saveModule("settings");
      await flush();
    });
    expect(saved).toBe("ok");
    expect(result.current.instance?.layoutJson).toContain('"activeModule":"settings"');

    const b = bucketFor("A");
    await act(async () => {
      b.items.resolve({ items: [] });
      b.links.resolve({ links: [] });
      initialInst.resolve({ instance: instanceRow("A", JSON.stringify(oldLayout)) });
      await flush(6);
    });
    expect(result.current.status).toBe("ready");
    expect(result.current.navStatus).toBe("ready");
    expect(result.current.instance?.layoutJson).toContain('"activeModule":"settings"');
  });

  it("saveLayout 写回排序/显隐；隐藏当前模块时回落到概览", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      resolveBucket("A", [], []);
      await flush();
    });

    await act(async () => {
      await result.current.saveLayout({
        version: 1,
        moduleOrder: ["items", "overview", "links", "settings"],
        hiddenModules: ["items"],
        activeModule: "items",
      });
      await flush();
    });

    expect(bridge.workspaceInstanceSave).toHaveBeenCalledTimes(1);
    const payload = bridge.workspaceInstanceSave.mock.calls[0][0] as {
      projectId: string;
      activeModule: string;
      layoutJson: string;
    };
    const saved = JSON.parse(payload.layoutJson) as {
      moduleOrder: string[];
      hiddenModules: string[];
      activeModule: string;
    };
    expect(payload.projectId).toBe("A");
    expect(payload.activeModule).toBe("overview");
    expect(saved.hiddenModules).toEqual(["items"]);
    expect(saved.activeModule).toBe("overview");
  });

  it("布局保存与模块切换共用串行链：后一次基于前一次落库布局", async () => {
    bridge.workspaceInstanceSave.mockImplementation((async (input: {
      projectId: string;
      activeModule: string;
      layoutJson: string;
    }) => ({
      instance: {
        projectId: input.projectId,
        activeModule: input.activeModule,
        layoutJson: input.layoutJson,
        lastOpenedAt: null,
      },
    })) as never);
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      resolveBucket("A", [], []);
      await flush();
    });

    await act(async () => {
      await Promise.all([
        result.current.saveLayout({
          version: 1,
          moduleOrder: ["overview", "items", "links", "settings"],
          hiddenModules: ["items"],
          activeModule: "overview",
        }),
        result.current.saveModule("settings"),
      ]);
      await flush();
    });

    expect(bridge.workspaceInstanceSave).toHaveBeenCalledTimes(2);
    const second = bridge.workspaceInstanceSave.mock.calls[1][0] as {
      activeModule: string;
      layoutJson: string;
    };
    expect(second.activeModule).toBe("settings");
    const saved = JSON.parse(second.layoutJson) as { hiddenModules: string[]; activeModule: string };
    expect(saved.hiddenModules).toEqual(["items"]);
    expect(saved.activeModule).toBe("settings");
  });

  it("布局损坏时安全回退并标记 repaired", async () => {
    bridge.workspaceInstanceGet.mockResolvedValueOnce({ instance: instanceRow("A", "{broken") } as never);
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      resolveBucket("A", [], []);
      await flush();
    });
    expect(result.current.layoutRepaired).toBe(true);
    expect(result.current.layout.activeModule).toBe("overview");
    expect(result.current.layout.moduleOrder).toEqual(DEV.modules.map((m) => m.id));
  });

  // 截图回归（2026-11-29）：保存失败曾被写成「读取项目数据失败」，并伴随 TypeError。
  it("写入失败只进 actionError：读取横幅（error）保持为空", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      resolveBucket("A", [], []);
      await flush();
    });
    bridge.workspaceInstanceSave.mockRejectedValueOnce(new Error("磁盘写入失败"));
    await act(async () => {
      expect(await result.current.saveModule("settings")).toBe("failed");
      await flush();
    });
    expect(result.current.status).toBe("ready");
    expect(result.current.error).toBeNull();
    expect(result.current.actionError).toContain("磁盘写入失败");

    // 下一次写成功要清掉上一次写失败的提示，读取错误不受影响。
    await act(async () => {
      expect(await result.current.saveModule("overview")).toBe("ok");
      await flush();
    });
    expect(result.current.actionError).toBeNull();
  });

  it("实例读取返回空载荷：给出可读原因，不让 null.instance 变成 TypeError", async () => {
    bridge.workspaceInstanceGet.mockResolvedValueOnce(null as never);
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      bucketFor("A").items.resolve({ items: [] });
      bucketFor("A").links.resolve({ links: [] });
      await flush();
    });
    expect(result.current.status).toBe("error");
    expect(result.current.error).toContain("项目实例返回为空");
  });

  it("实例保存返回空载荷：判定 failed 并给出可读原因", async () => {
    const { result } = renderHook(() => useWorkspaceProjectContext("A", DEV));
    await act(async () => {
      resolveBucket("A", [], []);
      await flush();
    });
    bridge.workspaceInstanceSave.mockResolvedValueOnce(null as never);
    await act(async () => {
      expect(await result.current.saveModule("settings")).toBe("failed");
      await flush();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.actionError).toContain("项目实例保存失败");
  });
});

describe("useWorkspaceDevContext：Git 用开发项目根目录（P1-02 7.3）", () => {
  const dev = {
    id: "dev-1",
    name: "task_dock",
    rootPath: "D:/Develop/task_dock",
    note: "",
    createdAt: "",
    updatedAt: "",
    exists: true,
  };

  it("探测的是 dev_projects 的 rootPath，而不是工作空间工作目录", async () => {
    bridge.devProjectList.mockResolvedValue({ projects: [dev] });
    bridge.devProjectProbe.mockResolvedValue({
      status: "ok",
      branch: "main",
      detached: false,
      isWorktree: false,
      mainRepoPath: null,
      headSha: "abc",
      dirtyCount: 3,
      probedAt: "2026-11-13T00:00:00Z",
    });
    const { result } = renderHook(() => useWorkspaceDevContext("dev-1"));
    await act(async () => {
      await flush(5);
    });
    expect(bridge.devProjectProbe).toHaveBeenCalledWith("D:/Develop/task_dock");
    expect(result.current.status).toBe("ready");
    expect(result.current.probe?.dirtyCount).toBe(3);
  });

  it("登记被删除时给出明确原因且不探测", async () => {
    bridge.devProjectList.mockResolvedValue({ projects: [] });
    const { result } = renderHook(() => useWorkspaceDevContext("dev-missing"));
    await act(async () => {
      await flush(5);
    });
    expect(result.current.status).toBe("missing");
    expect(result.current.reason).toContain("已不存在");
    expect(bridge.devProjectProbe).not.toHaveBeenCalled();
  });

  it("根目录失效时跳过探测并保留登记", async () => {
    bridge.devProjectList.mockResolvedValue({ projects: [{ ...dev, exists: false }] });
    const { result } = renderHook(() => useWorkspaceDevContext("dev-1"));
    await act(async () => {
      await flush(5);
    });
    expect(result.current.status).toBe("missing");
    expect(result.current.devProject?.exists).toBe(false);
    expect(result.current.reason).toContain("根目录不存在");
    expect(bridge.devProjectProbe).not.toHaveBeenCalled();
  });

  it("未关联开发项目时保持 idle", async () => {
    const { result } = renderHook(() => useWorkspaceDevContext(null));
    await act(async () => {
      await flush(2);
    });
    expect(result.current.status).toBe("idle");
    expect(bridge.devProjectList).not.toHaveBeenCalled();
  });
});

describe("useWorkspaceTaskPicker：待办 + 已完成、有界按需查询（P1-02 7.2）", () => {
  it("默认 all + 40 条，已关联项被剔除", async () => {
    bridge.listTasks.mockResolvedValue([
      { id: "t1", title: "待办 A", status: "pending" },
      { id: "t2", title: "已完成 B", status: "completed" },
    ]);
    const { result } = renderHook(() => useWorkspaceTaskPicker(true, ["t2"]));
    await act(async () => {
      await flush(4);
    });
    expect(bridge.listTasks).toHaveBeenCalledWith(
      expect.objectContaining({ status: "all", limit: TASK_PICKER_PAGE_SIZE, sort: "created" }),
    );
    expect(result.current.tasks.map((t) => t.id)).toEqual(["t1"]);
  });

  it("可切换到已完成，并支持按需扩大窗口（上限 200）", async () => {
    bridge.listTasks.mockResolvedValue([]);
    const { result } = renderHook(() => useWorkspaceTaskPicker(true, []));
    await act(async () => {
      await flush(4);
    });
    act(() => result.current.setStatus("completed"));
    await act(async () => {
      await flush(4);
    });
    expect(bridge.listTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "completed" }),
    );

    for (let i = 0; i < 10; i += 1) {
      act(() => result.current.loadMore());
    }
    await act(async () => {
      await flush(4);
    });
    const limits = bridge.listTasks.mock.calls.map((c) => (c[0] as { limit: number }).limit);
    expect(Math.max(...limits)).toBe(TASK_PICKER_MAX_LIMIT);
    expect(result.current.limit).toBe(TASK_PICKER_MAX_LIMIT);
    expect(result.current.canLoadMore).toBe(false);
  });

  it("未启用（不在任务关联页）时不发请求", async () => {
    const { result } = renderHook(() => useWorkspaceTaskPicker(false, []));
    await act(async () => {
      await flush(3);
    });
    expect(bridge.listTasks).not.toHaveBeenCalled();
    expect(result.current.tasks).toEqual([]);
  });

  it("本页大部分已关联但服务端仍返回满页：必须还能加载更多（P1-B 根因）", async () => {
    const raw = Array.from({ length: TASK_PICKER_PAGE_SIZE }, (_, i) => ({
      id: `t${i}`,
      title: `任务 ${i}`,
      status: "pending",
    }));
    bridge.listTasks.mockResolvedValue(raw);
    // 40 条里 32 条已关联，只有 8 条可显示；旧实现按 8 >= 40 判断 → 错误隐藏「加载更多」。
    const linked = raw.slice(0, 32).map((t) => t.id);
    const { result } = renderHook(() => useWorkspaceTaskPicker(true, linked));
    await act(async () => {
      await flush(4);
    });
    expect(result.current.tasks).toHaveLength(8);
    expect(result.current.canLoadMore).toBe(true);

    act(() => result.current.loadMore());
    await act(async () => {
      await flush(4);
    });
    expect(bridge.listTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: TASK_PICKER_PAGE_SIZE * 2 }),
    );
  });

  it("服务端不足一页：不显示加载更多", async () => {
    bridge.listTasks.mockResolvedValue([{ id: "t1", title: "唯一", status: "pending" }]);
    const { result } = renderHook(() => useWorkspaceTaskPicker(true, []));
    await act(async () => {
      await flush(4);
    });
    expect(result.current.canLoadMore).toBe(false);
    expect(result.current.atWindowLimit).toBe(false);
  });

  it("达到 200 条窗口上限：明确提示只能靠搜索缩小范围", async () => {
    const raw = Array.from({ length: TASK_PICKER_MAX_LIMIT }, (_, i) => ({
      id: `t${i}`,
      title: `任务 ${i}`,
      status: "pending",
    }));
    bridge.listTasks.mockResolvedValue(raw);
    const { result } = renderHook(() => useWorkspaceTaskPicker(true, []));
    await act(async () => {
      await flush(4);
    });
    // 一次性扩到上限（模拟用户连续点加载更多）
    for (let i = 0; i < 4; i += 1) {
      act(() => result.current.loadMore());
    }
    await act(async () => {
      await flush(4);
    });
    expect(result.current.limit).toBe(TASK_PICKER_MAX_LIMIT);
    expect(result.current.canLoadMore).toBe(false);
    expect(result.current.atWindowLimit).toBe(true);
  });

  it("切换状态时重置窗口并按新状态查询", async () => {
    bridge.listTasks.mockResolvedValue([]);
    const { result } = renderHook(() => useWorkspaceTaskPicker(true, []));
    await act(async () => {
      await flush(3);
    });
    for (let i = 0; i < 2; i += 1) act(() => result.current.loadMore());
    await act(async () => {
      await flush(3);
    });
    expect(result.current.limit).toBeGreaterThan(TASK_PICKER_PAGE_SIZE);

    act(() => result.current.setStatus("completed"));
    await act(async () => {
      await flush(4);
    });
    expect(result.current.limit).toBe(TASK_PICKER_PAGE_SIZE);
    expect(bridge.listTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "completed", limit: TASK_PICKER_PAGE_SIZE }),
    );
  });
});
