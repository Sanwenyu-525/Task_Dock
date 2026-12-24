/**
 * @vitest-environment jsdom
 *
 * 浏览动作内核执行器回归：复制成功/失败文案、忙态互斥、系统动作调用表与失败归因出口、
 * 行操作条动作按能力过滤。
 */

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMocks = vi.hoisted(() => ({
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsOpenTerminal: vi.fn(),
  fsShowProperties: vi.fn(),
}));
const clipboardMocks = vi.hoisted(() => ({
  copyText: vi.fn(),
}));

vi.mock("../../../lib/bridge", () => bridgeMocks);
vi.mock("../../../lib/clipboard", () => clipboardMocks);

import { CAPSULE_BROWSE, FULL_BROWSE, READ_ONLY_BROWSE } from "./capabilities";
import { entryActionsForRow } from "./browseEntryActions";
import {
  CAPSULE_BROWSE_MESSAGES,
  FULL_PAGE_BROWSE_MESSAGES,
  useBrowseActions,
  type BrowseActionFeedbackKind,
  type BrowseSystemActionId,
} from "./useBrowseActions";

type NotifyCall = { text: string; kind: BrowseActionFeedbackKind };
type FailureHandler = (
  action: BrowseSystemActionId,
  error: unknown,
  fallbackText: string,
) => void;

function setup(args?: { onSystemFailure?: FailureHandler }) {
  const notices: NotifyCall[] = [];
  const hook = renderHook(() =>
    useBrowseActions({
      t: (key: string) => key,
      messages: CAPSULE_BROWSE_MESSAGES,
      notify: (text, kind) => notices.push({ text, kind }),
      onSystemFailure: args?.onSystemFailure,
    }),
  );
  return { notices, ...hook };
}

beforeEach(() => {
  bridgeMocks.fsOpen.mockResolvedValue(undefined);
  bridgeMocks.fsReveal.mockResolvedValue(undefined);
  bridgeMocks.fsOpenTerminal.mockResolvedValue(undefined);
  bridgeMocks.fsShowProperties.mockResolvedValue(undefined);
  clipboardMocks.copyText.mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("复制动作", () => {
  it("copyPath 成功：写入整条路径，提示「已复制路径」", async () => {
    const { result, notices } = setup();
    act(() => result.current.copyPath("D:\\lab\\a.txt"));
    await vi.waitFor(() => expect(clipboardMocks.copyText).toHaveBeenCalledWith("D:\\lab\\a.txt"));
    expect(notices).toEqual([{ text: "capsule.files.copied", kind: "success" }]);
  });

  it("copyPath 失败：提示「复制失败，请重试」", async () => {
    clipboardMocks.copyText.mockResolvedValue(false);
    const { result, notices } = setup();
    act(() => result.current.copyPath("D:\\lab\\a.txt"));
    await vi.waitFor(() => expect(notices.at(-1)?.kind).toBe("error"));
    expect(notices.at(-1)?.text).toBe("capsule.files.copyFailed");
  });

  it("copyName 目录复制目录名、文件复制文件名（取 basename）", async () => {
    const { result, notices } = setup();
    act(() => result.current.copyName("D:\\lab\\Docs", true));
    act(() => result.current.copyName("D:\\lab\\a.txt", false));
    await vi.waitFor(() => expect(clipboardMocks.copyText).toHaveBeenCalledTimes(2));
    expect(clipboardMocks.copyText).toHaveBeenNthCalledWith(1, "Docs");
    expect(clipboardMocks.copyText).toHaveBeenNthCalledWith(2, "a.txt");
    expect(notices.map((n) => n.text)).toEqual([
      "capsule.files.copiedDirName",
      "capsule.files.copiedName",
    ]);
  });

  it("copyText 可用可选键覆盖成功文案并带计数", async () => {
    const { result, notices } = setup();
    act(() => result.current.copyText("a\r\nb", { count: 2, doneKey: "fw.menu.copyTextSuccess" }));
    await vi.waitFor(() => expect(notices.at(-1)?.kind).toBe("success"));
    expect(notices.at(-1)?.text).toBe("fw.menu.copyTextSuccess");
  });
});

describe("系统动作调用表", () => {
  it("open / reveal / terminal / properties 分别调用对应 fs* 接口", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.open("D:\\lab\\a.txt");
      await result.current.reveal("D:\\lab");
      await result.current.terminal("D:\\lab", "wt");
      await result.current.properties("D:\\lab\\a.txt");
    });
    expect(bridgeMocks.fsOpen).toHaveBeenCalledWith("D:\\lab\\a.txt");
    expect(bridgeMocks.fsReveal).toHaveBeenCalledWith("D:\\lab");
    expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith("D:\\lab", "wt");
    expect(bridgeMocks.fsShowProperties).toHaveBeenCalledWith("D:\\lab\\a.txt");
  });

  it("terminal 不传 kind 时不向 Rust 透传 undefined 参数", async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.terminal("D:\\lab");
    });
    expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith("D:\\lab");
  });

  it("忙态互斥：在途系统动作期间第二个动作直接返回 false，不重复 IPC", async () => {
    let resolveOpen!: () => void;
    bridgeMocks.fsOpen.mockReturnValue(
      new Promise<void>((resolve) => { resolveOpen = resolve; }),
    );
    const { result } = setup();
    // 不 await 在途动作；忙态由 busyPath 暴露，避免挂住测试。
    result.current.open("D:\\lab\\a.txt");
    await waitFor(() => expect(result.current.busyPath).toBe("D:\\lab\\a.txt"));
    let second = true;
    await act(async () => {
      second = await result.current.reveal("D:\\lab");
    });
    expect(second).toBe(false);
    expect(bridgeMocks.fsReveal).not.toHaveBeenCalled();
    act(() => resolveOpen());
    await waitFor(() => expect(result.current.busyPath).toBeNull());
  });
});

describe("失败归因出口", () => {
  it("注入 onSystemFailure 时：失败转交归因，不弹兜底内联文案", async () => {
    const onSystemFailure = vi.fn<FailureHandler>();
    const { result, notices } = setup({ onSystemFailure });
    bridgeMocks.fsReveal.mockRejectedValue(new Error("REVEAL_FAILED"));
    result.current.reveal("D:\\lab");
    await waitFor(() => expect(onSystemFailure).toHaveBeenCalledTimes(1));
    expect(onSystemFailure.mock.calls[0][0]).toBe("reveal");
    expect(String((onSystemFailure.mock.calls[0][1] as Error).message)).toBe("REVEAL_FAILED");
    expect(notices).toEqual([]);
  });

  it("缺省 onSystemFailure：走 messages.systemFailed 内联错误提示", async () => {
    const { result, notices } = setup();
    bridgeMocks.fsShowProperties.mockRejectedValue(new Error("PROPS_FAILED"));
    result.current.properties("D:\\lab\\a.txt");
    await waitFor(() =>
      expect(notices).toEqual([{ text: "capsule.files.propertiesFailed", kind: "error" }]),
    );
  });

  it("完整页消息表的失败键占位为 fw.error.systemAction", () => {
    for (const action of ["open", "reveal", "terminal", "properties"] as const) {
      expect(FULL_PAGE_BROWSE_MESSAGES.systemFailed[action]).toBe("fw.error.systemAction");
    }
  });
});

describe("行操作条动作元数据", () => {
  it("READ_ONLY_BROWSE 放行全部 4 个只读动作，顺序与现网一致", () => {
    const metas = entryActionsForRow(READ_ONLY_BROWSE, false);
    expect(metas.map((m) => m.id)).toEqual(["copyPath", "copyName", "terminal", "properties"]);
  });

  it("目录与文件的复制名称标签 / 成功键 / 图标区分", () => {
    const dirMeta = entryActionsForRow(READ_ONLY_BROWSE, true)[1];
    const fileMeta = entryActionsForRow(READ_ONLY_BROWSE, false)[1];
    expect(dirMeta.labelKey).toBe("capsule.files.copyDirName");
    expect(dirMeta.copiedKey).toBe("capsule.files.copiedDirName");
    expect(fileMeta.labelKey).toBe("capsule.files.copyName");
    expect(fileMeta.copiedKey).toBe("capsule.files.copiedName");
  });

  it("FULL_BROWSE 暴露 5 个动作（含受 allowWrite 门控的重命名，仍不含删除）", () => {
    const ids = entryActionsForRow(FULL_BROWSE, true).map((m) => m.id);
    expect(ids).toEqual(["copyPath", "copyName", "rename", "terminal", "properties"]);
    expect(ids).not.toContain("delete");
  });

  it("CAPSULE_BROWSE 放行重命名，且仍不出现删除动作", () => {
    const metas = entryActionsForRow(CAPSULE_BROWSE, false);
    expect(metas.map((m) => m.id)).toEqual([
      "copyPath",
      "copyName",
      "rename",
      "terminal",
      "properties",
    ]);
    const rename = metas.find((m) => m.id === "rename");
    expect(rename?.labelKey).toBe("capsule.files.rename");
    expect(rename?.icon).toBeTruthy();
  });
});
