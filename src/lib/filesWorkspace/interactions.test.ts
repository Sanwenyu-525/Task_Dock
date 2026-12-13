//! 内部拖拽协调单测：效果解析（Ctrl/Shift/默认同异卷）、合法性、剪贴板暂存、
//! 广播纪律（重入收敛/变更检测/取消清理）——P0 拖拽重入缺陷的回归钉。

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./volumeCache", () => ({
  volumeDecision: vi.fn(),
}));

import { volumeDecision } from "./volumeCache";
import {
  defaultEffect,
  resolveEffect,
  validateFileDrop,
  getFwClipboard,
  setFwClipboard,
  stampFwClipboardSequence,
  clearFwClipboard,
  hasFwClipboardItems,
  getFwClipboardOperation,
  subscribeFwClipboard,
  subscribeFwDrag,
  startFwDrag,
  moveFwDrag,
  updateFwHover,
  finishFwDrag,
  cancelFwDrag,
  getFwDragState,
  isFwDragging,
  sameZone,
  TRASH_DROP_PANE_ID,
} from "./interactions";

it("ignores stale sequence metadata without replacing the current file clipboard batch", () => {
  setFwClipboard({ mode: "cut", paths: ["D:/old"] });
  const old = getFwClipboard()!;
  setFwClipboard({ mode: "copy", paths: ["D:/new"] });
  const current = getFwClipboard()!;
  stampFwClipboardSequence(old.paths, 77);
  expect(getFwClipboard()).toBe(current);
  stampFwClipboardSequence(current.paths, 88);
  expect(getFwClipboard()?.paths).toBe(current.paths);
  expect(getFwClipboard()?.sysSeqAtSet).toBe(88);
  clearFwClipboard();
  stampFwClipboardSequence(current.paths, 99);
  expect(getFwClipboard()).toBeNull();
});

const volume = vi.mocked(volumeDecision);

beforeEach(() => {
  volume.mockReset();
  // 默认按同卷处理，便于拖拽状态机测试；未知/跨卷用例显式覆盖。
  volume.mockReturnValue("move");
});

describe("defaultEffect 同/异卷", () => {
  it("卷未知时默认复制，不按盘符猜移动（P0 安全默认）", () => {
    volume.mockReturnValue(null);
    expect(defaultEffect(["D:\\a\\f.txt"], "D:\\b")).toBe("copy");
    expect(defaultEffect(["\\\\srv\\share\\a\\f.txt"], "\\\\srv\\share\\b")).toBe("copy");
  });
  it("明确同卷默认移动", () => {
    volume.mockReturnValue("move");
    expect(defaultEffect(["D:\\a\\f.txt"], "D:\\b")).toBe("move");
  });
  it("明确跨卷默认复制", () => {
    volume.mockReturnValue("copy");
    expect(defaultEffect(["C:\\a\\f.txt"], "D:\\b")).toBe("copy");
  });
  it("拖拽期间目标变化时按新目标重新判定，不沿用旧目标效果", () => {
    volume.mockReturnValueOnce(null).mockReturnValueOnce("move");
    const paths = ["D:\\a\\f.txt"];
    expect(defaultEffect(paths, "D:\\changed-target")).toBe("copy");
    expect(defaultEffect(paths, "D:\\same-volume-target")).toBe("move");
  });
});

describe("resolveEffect 修饰键", () => {
  const files = { kind: "files" as const, paths: ["C:\\x\\a.txt"], fromPaneId: "p1" };
  it("Ctrl 强制复制", () => {
    expect(resolveEffect(files, "D:\\y", { ctrlKey: true })).toBe("copy");
  });
  it("Shift 强制移动", () => {
    expect(resolveEffect(files, "D:\\y", { shiftKey: true })).toBe("move");
  });
  it("无修饰键按真实卷判定；未知按复制", () => {
    volume.mockReturnValue("move");
    expect(resolveEffect(files, "C:\\z", {})).toBe("move");
    volume.mockReturnValue("copy");
    expect(resolveEffect(files, "D:\\z", {})).toBe("copy");
    volume.mockReturnValue(null);
    expect(resolveEffect(files, "C:\\z", {})).toBe("copy");
  });
  it("标签拖拽恒为 tab 效果", () => {
    const tabs = { kind: "tabs" as const, tabIds: ["t1"], fromPaneId: "p1", paths: [] };
    expect(resolveEffect(tabs, null, {})).toBe("tab");
  });
});

describe("validateFileDrop", () => {
  it("目录拖进自身子树非法", () => {
    expect(validateFileDrop(["D:\\proj"], "D:\\proj\\sub")).toBeNull();
    expect(validateFileDrop(["D:\\proj"], "D:\\proj")).toBeNull();
  });
  it("常规目标返回目标目录", () => {
    expect(validateFileDrop(["D:\\proj\\a.txt"], "D:\\other")).toBe("D:\\other");
  });
});

describe("fwClipboard", () => {
  it("设置与读取（含来源窗格与创建时间）", () => {
    setFwClipboard(null);
    expect(getFwClipboard()).toBeNull();
    expect(hasFwClipboardItems()).toBe(false);
    expect(getFwClipboardOperation()).toBeNull();

    setFwClipboard({ mode: "cut", paths: ["C:\\a"], sourcePaneId: "pane-1" });
    const clip = getFwClipboard();
    expect(clip?.mode).toBe("cut");
    expect(clip?.paths).toEqual(["C:\\a"]);
    expect(clip?.sourcePaneId).toBe("pane-1");
    expect(clip?.createdAt).toBeTypeOf("number");
    expect(hasFwClipboardItems()).toBe(true);
    expect(getFwClipboardOperation()).toBe("cut");
  });

  it("空路径等同清空；clear 显式清理", () => {
    setFwClipboard({ mode: "copy", paths: [] });
    expect(getFwClipboard()).toBeNull();
    setFwClipboard({ mode: "copy", paths: ["C:\\b"] });
    clearFwClipboard();
    expect(getFwClipboard()).toBeNull();
  });
});

describe("fwClipboard 订阅（r9：剪切态视觉与清除入口的数据源）", () => {
  it("set/clear 后通知订阅者；空路径等同清空也通知", () => {
    const seen: Array<"copy" | "cut" | null> = [];
    const unsub = subscribeFwClipboard((payload) => seen.push(payload?.mode ?? null));
    setFwClipboard({ mode: "cut", paths: ["C:\\a"] });
    setFwClipboard({ mode: "copy", paths: ["C:\\b"] });
    setFwClipboard({ mode: "copy", paths: [] });
    clearFwClipboard();
    expect(seen).toEqual(["cut", "copy", null, null]);
    unsub();
    setFwClipboard({ mode: "cut", paths: ["C:\\c"] });
    expect(seen).toEqual(["cut", "copy", null, null]);
    clearFwClipboard();
  });

  it("取消订阅释放监听；多个订阅者互不影响", () => {
    const a = vi.fn();
    const b = vi.fn();
    const unsubA = subscribeFwClipboard(a);
    subscribeFwClipboard(b);
    setFwClipboard({ mode: "cut", paths: ["C:\\a"] });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    unsubA();
    setFwClipboard({ mode: "copy", paths: ["C:\\b"] });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    clearFwClipboard();
  });

  it("getSnapshot 引用稳定：内容不变时重复读取返回同一对象（useSyncExternalStore 前提）", () => {
    setFwClipboard({ mode: "cut", paths: ["C:\\a"] });
    const first = getFwClipboard();
    expect(getFwClipboard()).toBe(first);
    clearFwClipboard();
    expect(getFwClipboard()).toBeNull();
  });
});

describe("fwDrag 会话", () => {
  it("start/finish 状态与订阅", () => {
    const seen: Array<unknown> = [];
    const unsub = subscribeFwDrag((s) => seen.push(s.payload?.kind ?? null));
    expect(isFwDragging()).toBe(false);
    startFwDrag({ kind: "files", paths: ["C:\\a"], fromPaneId: "p" }, 10, 20);
    expect(isFwDragging()).toBe(true);
    const st = getFwDragState();
    expect(st.x).toBe(10);
    expect(st.y).toBe(20);
    finishFwDrag();
    expect(isFwDragging()).toBe(false);
    expect(seen).toEqual(["files", null]);
    unsub();
  });

  it("moveFwDrag 更新坐标与修饰键（P0：旧实现坐标冻结在起点）", () => {
    try {
      startFwDrag({ kind: "files", paths: ["C:\\a\\f.txt"], fromPaneId: "p" }, 0, 0);
      moveFwDrag(300, 400, { ctrlKey: true });
      const st = getFwDragState();
      expect(st.x).toBe(300);
      expect(st.y).toBe(400);
      expect(st.modifiers.ctrlKey).toBe(true);
      // hover 指向同卷目录时 Ctrl 覆盖默认 → copy。
      updateFwHover({ type: "center", paneId: "p2", dir: "C:\\b" });
      expect(getFwDragState().effect).toBe("copy");
      moveFwDrag(320, 402, { shiftKey: true });
      expect(getFwDragState().effect).toBe("move");
    } finally {
      finishFwDrag();
    }
  });

  it("垃圾桶只把文件拖拽解析为 trash，标签拖拽保持原语义", () => {
    try {
      const trash = { type: "trash" as const, paneId: TRASH_DROP_PANE_ID };
      startFwDrag({ kind: "files", paths: ["C:\\a\\f.txt"], fromPaneId: "p" }, 10, 10);
      expect(updateFwHover(trash, TRASH_DROP_PANE_ID)).toBe(true);
      expect(getFwDragState().effect).toBe("trash");
      expect(sameZone(trash, { type: "trash", paneId: TRASH_DROP_PANE_ID })).toBe(true);
      expect(sameZone(trash, { type: "center", paneId: "p", dir: "C:\\b" })).toBe(false);
    } finally {
      finishFwDrag();
    }
    try {
      startFwDrag({ kind: "tabs", tabIds: ["t1"], fromPaneId: "p", paths: ["C:\\a"] }, 10, 10);
      expect(updateFwHover({ type: "trash", paneId: TRASH_DROP_PANE_ID }, TRASH_DROP_PANE_ID)).toBe(true);
      expect(getFwDragState().effect).toBe("tab");
    } finally {
      finishFwDrag();
    }
  });

  it("非目标窗格上报 null 不覆盖目标窗格落点（B→A 方向缺陷钉）", () => {    try {
      startFwDrag({ kind: "files", paths: ["C:\\b\\f.txt"], fromPaneId: "p2" }, 10, 10);
      expect(updateFwHover({ type: "center", paneId: "p1", dir: "C:\\a" }, "p1")).toBe(true);
      // 源窗格 p2 在目标 p1 内算出 null：必须被忽略，不能清空 p1 的 center。
      expect(updateFwHover(null, "p2")).toBe(false);
      expect(getFwDragState().hover).toEqual({ type: "center", paneId: "p1", dir: "C:\\a" });
      // 落点拥有者 p1 自己离开时才允许清除。
      expect(updateFwHover(null, "p1")).toBe(true);
      expect(getFwDragState().hover).toBeNull();
    } finally {
      finishFwDrag();
    }
  });

  it("订阅回调内调用 updateFwHover 收敛不递归（P0 重入缺陷钉）", () => {
    try {
      let calls = 0;
      const unsub = subscribeFwDrag((fw) => {
        calls += 1;
        if (!fw.payload) return;
        // 模拟 FilePane 订阅者：按坐标计算命中并回写 hover。
        const zone = fw.x > 100 ? ({ type: "center", paneId: "p2", dir: "C:\\t" } as const) : null;
        updateFwHover(zone);
      });
      startFwDrag({ kind: "files", paths: ["C:\\a\\f.txt"], fromPaneId: "p" }, 200, 10);
      // 若递归不收敛，这里早已栈溢出；再推两次坐标仍收敛。
      moveFwDrag(210, 12, {});
      moveFwDrag(220, 14, {});
      expect(calls).toBeLessThan(20);
      expect(getFwDragState().hover).toEqual({ type: "center", paneId: "p2", dir: "C:\\t" });
      unsub();
    } finally {
      finishFwDrag();
    }
  });

  it("无变化不重复广播（变更检测）", () => {
    try {
      const seen = vi.fn();
      const unsub = subscribeFwDrag(seen);
      startFwDrag({ kind: "files", paths: ["C:\\a"], fromPaneId: "p" }, 5, 5);
      const afterStart = seen.mock.calls.length;
      // 相同坐标/修饰键重复 move：签名不变 → 不广播。
      moveFwDrag(5, 5, {});
      expect(seen.mock.calls.length).toBe(afterStart);
      moveFwDrag(6, 5, {});
      expect(seen.mock.calls.length).toBe(afterStart + 1);
      unsub();
    } finally {
      finishFwDrag();
    }
  });

  it("cancelFwDrag 清空载荷与 hover（Escape/失焦/卸载清理语义）", () => {
    startFwDrag({ kind: "files", paths: ["C:\\a"], fromPaneId: "p" }, 1, 1);
    updateFwHover({ type: "center", paneId: "p2", dir: "C:\\b" });
    expect(getFwDragState().hover).not.toBeNull();
    cancelFwDrag();
    expect(isFwDragging()).toBe(false);
    expect(getFwDragState().hover).toBeNull();
    // 幂等：再次取消不报错。
    cancelFwDrag();
  });
});

describe("sameZone 落点相等", () => {
  it("类型/边缘/目录/索引逐项比较", () => {
    expect(sameZone(null, null)).toBe(true);
    expect(sameZone(null, { type: "center", paneId: "p", dir: "C:\\a" })).toBe(false);
    expect(sameZone({ type: "edge", paneId: "p", edge: "left" }, { type: "edge", paneId: "p", edge: "left" })).toBe(true);
    expect(sameZone({ type: "edge", paneId: "p", edge: "left" }, { type: "edge", paneId: "p", edge: "right" })).toBe(false);
    expect(sameZone({ type: "center", paneId: "p", dir: "C:\\a" }, { type: "center", paneId: "p", dir: "c:\\a\\" })).toBe(true);
    expect(sameZone({ type: "center", paneId: "p", dir: "C:\\a" }, { type: "center", paneId: "p2", dir: "C:\\a" })).toBe(false);
    expect(sameZone({ type: "tabbar", paneId: "p", index: 1 }, { type: "tabbar", paneId: "p", index: 2 })).toBe(false);
  });
});

describe("fwClipboard sysSeqAtSet（FW-FILE-005）", () => {
  beforeEach(() => setFwClipboard(null));

  it("setFwClipboard 记录可选 sysSeqAtSet（复制/剪切时刻的系统序列号，仅内存态）", () => {
    setFwClipboard({ mode: "copy", paths: ["C:\a"], sourcePaneId: "pane-1", sysSeqAtSet: 42 });
    expect(getFwClipboard()?.sysSeqAtSet).toBe(42);
    setFwClipboard({ mode: "cut", paths: ["C:\a"] });
    // 未提供时字段缺省，不伪造序列号。
    expect(getFwClipboard()?.sysSeqAtSet).toBeUndefined();
  });

  it("清空/空路径后 sysSeqAtSet 随载荷一起消失，不残留", () => {
    setFwClipboard({ mode: "cut", paths: ["C:\a"], sysSeqAtSet: 7 });
    clearFwClipboard();
    expect(getFwClipboard()).toBeNull();
    setFwClipboard({ mode: "copy", paths: ["C:\a"], sysSeqAtSet: 7 });
    setFwClipboard({ mode: "copy", paths: [] });
    expect(getFwClipboard()).toBeNull();
  });

  it("订阅通知不受 sysSeqAtSet 影响：set/clear 照常广播", () => {
    const seen: Array<string | null> = [];
    const unsub = subscribeFwClipboard((payload) => seen.push(payload?.mode ?? null));
    try {
      setFwClipboard({ mode: "copy", paths: ["C:\a"], sysSeqAtSet: 3 });
      setFwClipboard(null);
      expect(seen).toContain("copy");
      expect(seen.at(-1)).toBeNull();
    } finally {
      unsub();
    }
  });
});
