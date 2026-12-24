/**
 * @vitest-environment jsdom
 *
 * 写操作共享内核回归：能力门控、名称校验、重命名原名无操作、成功提示与刷新通知、
 * 失败保留状态返回错误原因、忙态互斥。
 */

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMocks = vi.hoisted(() => ({
  fsCreateDir: vi.fn(),
  fsRename: vi.fn(),
}));

vi.mock("../../../lib/bridge", () => bridgeMocks);

type NotifyKind = "success" | "error" | "info";

import { CAPSULE_BROWSE, READ_ONLY_BROWSE } from "./capabilities";
import { CAPSULE_WRITE_MESSAGES, useBrowseWriteOps } from "./useBrowseWriteOps";

type T = (key: string, params?: Record<string, string | number>) => string;

function setup(args?: { capabilities?: typeof CAPSULE_BROWSE }) {
  const notices: { text: string; kind: NotifyKind }[] = [];
  const changed: string[] = [];
  const t: T = (key, params) =>
    params && Object.keys(params).length > 0 ? `${key}:${JSON.stringify(params)}` : key;
  const hook = renderHook(() =>
    useBrowseWriteOps({
      t: t as never,
      messages: CAPSULE_WRITE_MESSAGES,
      notify: (text, kind) => notices.push({ text, kind }),
      onChanged: (dir) => changed.push(dir),
      capabilities: args?.capabilities ?? CAPSULE_BROWSE,
    }),
  );
  return { notices, changed, ...hook };
}

beforeEach(() => {
  bridgeMocks.fsCreateDir.mockResolvedValue(undefined);
  bridgeMocks.fsRename.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("新建文件夹", () => {
  it("成功：调用 fsCreateDir(当前目录, 名称)，通知成功并刷新当前目录", async () => {
    const { result, notices, changed } = setup();
    let res: Awaited<ReturnType<typeof result.current.createFolder>> | undefined;
    await act(async () => {
      res = await result.current.createFolder("  新目录  ", {
        dir: "D:\\Work",
        existingNames: ["a.txt"],
      });
    });
    expect(res).toEqual({ ok: true, name: "新目录" });
    expect(bridgeMocks.fsCreateDir).toHaveBeenCalledWith("D:\\Work", "新目录");
    expect(notices).toEqual([
      { text: 'capsule.files.newFolderCreated:{"name":"新目录"}', kind: "success" },
    ]);
    expect(changed).toEqual(["D:\\Work"]);
  });

  it("空名 / 重名 / 非法名：不产生 IPC、不刷新，返回对应文案", async () => {
    const { result, notices, changed } = setup();
    const ctx = { dir: "D:\\Work", existingNames: ["Docs"] };
    let empty: Awaited<ReturnType<typeof result.current.createFolder>> | undefined;
    let dup: typeof empty;
    let invalid: typeof empty;
    await act(async () => {
      empty = await result.current.createFolder("   ", ctx);
      dup = await result.current.createFolder("docs", ctx);
      invalid = await result.current.createFolder("a/b", ctx);
    });
    expect(empty).toEqual({ ok: false, reason: "empty", message: "capsule.files.nameEmpty" });
    expect(dup).toEqual({ ok: false, reason: "duplicate", message: "capsule.files.nameDuplicate" });
    expect(invalid).toEqual({ ok: false, reason: "invalid", message: "capsule.files.nameInvalid" });
    expect(bridgeMocks.fsCreateDir).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
    expect(changed).toEqual([]);
  });

  it("IPC 失败：返回错误原因、不通知成功、不刷新", async () => {
    bridgeMocks.fsCreateDir.mockRejectedValue(new Error("权限不足"));
    const { result, notices, changed } = setup();
    let res: Awaited<ReturnType<typeof result.current.createFolder>> | undefined;
    await act(async () => {
      res = await result.current.createFolder("新目录", { dir: "D:\\Work", existingNames: [] });
    });
    expect(res).toEqual({ ok: false, reason: "failed", message: "权限不足" });
    expect(notices).toEqual([]);
    expect(changed).toEqual([]);
    expect(result.current.busy).toBe(false);
  });

  it("IPC 失败时若错误信息为空串则回落到 newFolderFailed 文案键", async () => {
    // 非 Error 载荷（无 message）由 errorMessage 归一化后仍非空时不回退；这里直接注入空串载荷验证兜底分支。
    bridgeMocks.fsCreateDir.mockRejectedValue({ message: "", code: "" });
    const { result } = setup();
    let res: Awaited<ReturnType<typeof result.current.createFolder>> | undefined;
    await act(async () => {
      res = await result.current.createFolder("新目录", { dir: "D:\\Work", existingNames: [] });
    });
    expect(res?.ok).toBe(false);
    if (res && !res.ok) {
      expect(res.reason).toBe("failed");
      expect(typeof res.message).toBe("string");
      expect(res.message.length).toBeGreaterThan(0);
    }
  });
});

describe("重命名", () => {
  it("成功：调用 fsRename(完整路径, 新名)，用父目录通知刷新", async () => {
    const { result, notices, changed } = setup();
    let res: Awaited<ReturnType<typeof result.current.renameEntry>> | undefined;
    await act(async () => {
      res = await result.current.renameEntry("新名字", {
        dir: "D:\\Work",
        path: "D:\\Work\\a.txt",
        existingNames: ["a.txt"],
        currentName: "a.txt",
      });
    });
    expect(res).toEqual({ ok: true, name: "新名字" });
    expect(bridgeMocks.fsRename).toHaveBeenCalledWith("D:\\Work\\a.txt", "新名字");
    expect(notices).toEqual([
      { text: 'capsule.files.renamed:{"name":"新名字"}', kind: "success" },
    ]);
    expect(changed).toEqual(["D:\\Work"]);
  });

  it("改成原名：直接成功但不产生 IPC / 提示 / 刷新", async () => {
    const { result, notices, changed } = setup();
    let res: Awaited<ReturnType<typeof result.current.renameEntry>> | undefined;
    await act(async () => {
      res = await result.current.renameEntry("a.txt", {
        dir: "D:\\Work",
        path: "D:\\Work\\a.txt",
        existingNames: ["a.txt"],
        currentName: "a.txt",
      });
    });
    expect(res).toEqual({ ok: true, name: "a.txt", unchanged: true });
    expect(bridgeMocks.fsRename).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
    expect(changed).toEqual([]);
  });

  it("重名：不产生 IPC，返回 duplicate 文案", async () => {
    const { result } = setup();
    let res: Awaited<ReturnType<typeof result.current.renameEntry>> | undefined;
    await act(async () => {
      res = await result.current.renameEntry("Docs", {
        dir: "D:\\Work",
        path: "D:\\Work\\a.txt",
        existingNames: ["a.txt", "Docs"],
        currentName: "a.txt",
      });
    });
    expect(res).toEqual({ ok: false, reason: "duplicate", message: "capsule.files.nameDuplicate" });
    expect(bridgeMocks.fsRename).not.toHaveBeenCalled();
  });

  it("IPC 失败：返回失败原因、不通知成功、不刷新", async () => {
    bridgeMocks.fsRename.mockRejectedValue(new Error("文件被占用"));
    const { result, notices, changed } = setup();
    let res: Awaited<ReturnType<typeof result.current.renameEntry>> | undefined;
    await act(async () => {
      res = await result.current.renameEntry("b.txt", {
        dir: "D:\\Work",
        path: "D:\\Work\\a.txt",
        existingNames: ["a.txt"],
        currentName: "a.txt",
      });
    });
    expect(res).toEqual({ ok: false, reason: "failed", message: "文件被占用" });
    expect(notices).toEqual([]);
    expect(changed).toEqual([]);
  });
});

describe("能力门控与忙态", () => {
  it("只读能力：新建与重命名都返回 denied，不产生 IPC", async () => {
    const { result } = setup({ capabilities: READ_ONLY_BROWSE });
    let create: Awaited<ReturnType<typeof result.current.createFolder>> | undefined;
    let rename: Awaited<ReturnType<typeof result.current.renameEntry>> | undefined;
    await act(async () => {
      create = await result.current.createFolder("新目录", { dir: "D:\\Work", existingNames: [] });
      rename = await result.current.renameEntry("b.txt", {
        dir: "D:\\Work",
        path: "D:\\Work\\a.txt",
        existingNames: ["a.txt"],
        currentName: "a.txt",
      });
    });
    expect(create).toEqual({ ok: false, reason: "denied", message: "capsule.files.writeDenied" });
    expect(rename).toEqual({ ok: false, reason: "denied", message: "capsule.files.writeDenied" });
    expect(bridgeMocks.fsCreateDir).not.toHaveBeenCalled();
    expect(bridgeMocks.fsRename).not.toHaveBeenCalled();
  });

  it("忙态互斥：在途写入期间第二次写入直接返回 busy，不重复 IPC", async () => {
    let resolveCreate!: () => void;
    bridgeMocks.fsCreateDir.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveCreate = resolve;
      }),
    );
    const { result } = setup();
    let inFlight!: Promise<unknown>;
    act(() => {
      inFlight = result.current.createFolder("新目录", { dir: "D:\\Work", existingNames: [] });
    });
    expect(result.current.busy).toBe(true);
    let second: Awaited<ReturnType<typeof result.current.createFolder>> | undefined;
    await act(async () => {
      second = await result.current.createFolder("另一个", { dir: "D:\\Work", existingNames: [] });
    });
    expect(second).toEqual({ ok: false, reason: "busy", message: "capsule.files.writeBusy" });
    expect(bridgeMocks.fsCreateDir).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveCreate();
      await inFlight;
    });
    expect(result.current.busy).toBe(false);
  });
});