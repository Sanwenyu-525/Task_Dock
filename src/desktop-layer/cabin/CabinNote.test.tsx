//! 桌面便签面板与运行态测试：首次读取、防抖自动保存、失焦/关闭 flush、错误态、Esc 收起。
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocale } from "../../hooks/useLocale";
import CabinNote from "./CabinNote";
import { useCabinNote, type CabinNote as CabinNoteState } from "./useCabinNote";

const noteGet = vi.fn();
const noteSet = vi.fn();

vi.mock("../../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge/desktopLayer")>();
  return {
    ...actual,
    desktopLayerNoteGet: () => noteGet(),
    desktopLayerNoteSet: (text: string) => noteSet(text),
  };
});

/** 冲刷微任务，让防抖回调内的保存 promise 结算。 */
async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  noteGet.mockReset();
  noteSet.mockReset();
  noteGet.mockResolvedValue({ text: "已有便签", updated_at: "2026-12-20T14:32:00Z" });
  noteSet.mockImplementation((text: string) =>
    Promise.resolve({ text, updated_at: "2026-12-20T14:33:00Z" }),
  );
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useCabinNote", () => {
  it("首次打开读取持久化内容，编辑后 500ms 防抖自动保存", async () => {
    const hook = renderHook(() => useCabinNote({ cabinOpen: true, noteNonce: 0 }));

    act(() => hook.result.current.openNote());
    await flushMicrotasks();
    expect(hook.result.current.text).toBe("已有便签");

    act(() => hook.result.current.setText("新的内容"));
    expect(noteSet).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    await flushMicrotasks();
    expect(noteSet).toHaveBeenCalledWith("新的内容");
    expect(hook.result.current.status).toBe("saved");
  });

  it("flush 与关闭立即保存未保存内容，不等防抖", async () => {
    const hook = renderHook(() => useCabinNote({ cabinOpen: true, noteNonce: 0 }));
    act(() => hook.result.current.openNote());
    await flushMicrotasks();
    expect(hook.result.current.open).toBe(true);

    act(() => hook.result.current.setText("待保存内容"));
    act(() => hook.result.current.flush());
    await flushMicrotasks();
    expect(noteSet).toHaveBeenCalledWith("待保存内容");

    act(() => hook.result.current.setText("关闭前保存"));
    act(() => hook.result.current.closeNote());
    await flushMicrotasks();
    expect(noteSet).toHaveBeenCalledWith("关闭前保存");
    expect(hook.result.current.open).toBe(false);
  });

  it("保存失败进入错误态并如实显示原因", async () => {
    noteSet.mockRejectedValue(new Error("写入失败：磁盘不可用"));
    const hook = renderHook(() => useCabinNote({ cabinOpen: true, noteNonce: 0 }));
    act(() => hook.result.current.openNote());
    await flushMicrotasks();
    expect(hook.result.current.open).toBe(true);

    act(() => hook.result.current.setText("出错内容"));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    await flushMicrotasks();
    expect(hook.result.current.status).toBe("error");
    expect(hook.result.current.error).toContain("写入失败：磁盘不可用");
  });

  it("noteNonce 递增时展开便签面板", async () => {
    const hook = renderHook(
      ({ noteNonce }: { noteNonce: number }) => useCabinNote({ cabinOpen: true, noteNonce }),
      { initialProps: { noteNonce: 0 } },
    );
    expect(noteGet).not.toHaveBeenCalled();

    act(() => hook.rerender({ noteNonce: 1 }));
    await flushMicrotasks();
    expect(noteGet).toHaveBeenCalled();
    expect(hook.result.current.open).toBe(true);
  });
});

function NoteProbe({ note }: { note: CabinNoteState }) {
  const { t, locale } = useLocale();
  return <CabinNote note={note} locale={locale} t={t} />;
}

describe("CabinNote 面板", () => {
  it("Esc 收起便签；失焦触发 flush，不清搜索不关舱", () => {
    const flush = vi.fn();
    const closeNote = vi.fn();
    const setText = vi.fn();
    const note: CabinNoteState = {
      open: true,
      text: "面板内容",
      status: "saved",
      updatedAt: "2026-12-20T14:32:00Z",
      error: null,
      charCount: 4,
      overLimit: false,
      openNote: vi.fn(),
      closeNote,
      setText,
      flush,
    };

    render(<NoteProbe note={note} />);
    const input = screen.getByTestId("desktop-layer-cabin-note-input") as HTMLTextAreaElement;
    expect(input.value).toBe("面板内容");

    fireEvent.keyDown(input, { key: "Escape" });
    expect(closeNote).toHaveBeenCalled();

    fireEvent.blur(input);
    expect(flush).toHaveBeenCalled();
  });
});
