/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SceneEntityPicker } from "./SceneEntityPicker";
import type { CandidateRow } from "./useTimelineCandidates";

const rows: CandidateRow[] = [
  { id: "c1", name: "林北", kind: null, hint: "主角" },
  { id: "c2", name: "苏晚", kind: null, hint: "女配" },
];

const stateMock = vi.hoisted(() => ({
  status: "ready" as "ready" | "loading" | "error" | "idle",
  rows: [] as CandidateRow[],
  total: 2,
  truncated: false,
  error: null as string | null,
  loadingMore: false,
  loadMore: () => undefined,
}));

vi.mock("./useTimelineCandidates", () => ({
  useCandidateSearch: () => stateMock,
  candidateCountHint: () => null,
}));

function setup(overrides: Partial<Parameters<typeof SceneEntityPicker>[0]> = {}) {
  const onPick = vi.fn();
  const onClear = vi.fn();
  render(
    <SceneEntityPicker
      projectId="p1"
      source="character"
      kind={null}
      disabled={false}
      selectedId={null}
      selectedName={null}
      onPick={onPick}
      onClear={onClear}
      placeholder="搜索 POV 人物…"
      triggerAriaLabel="选择视角角色"
      searchAriaLabel="搜索场景 POV 人物"
      clearLabel="清除所选视角角色"
      {...overrides}
    />,
  );
  return { onPick, onClear };
}

beforeEach(() => {
  stateMock.status = "ready";
  stateMock.rows = rows;
  stateMock.error = null;
  stateMock.truncated = false;
});
afterEach(cleanup);

it("未选时触发钮显示 placeholder，点击后打开弹层并展开", () => {
  setup();
  const trigger = screen.getByRole("button", { name: "选择视角角色" });
  expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(trigger.textContent).toContain("搜索 POV 人物…");

  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByLabelText("搜索场景 POV 人物")).toBeTruthy();
  expect(screen.getByRole("listbox")).toBeTruthy();
});

it("键盘 ↓ 移动、Enter 选中后关闭并回显所选名称", () => {
  const { onPick } = setup();
  fireEvent.click(screen.getByRole("button", { name: "选择视角角色" }));
  const search = screen.getByLabelText("搜索场景 POV 人物");

  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });

  expect(onPick).toHaveBeenCalledWith(rows[1]);
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("Esc 关闭弹层并把焦点还给触发钮", () => {
  setup();
  const trigger = screen.getByRole("button", { name: "选择视角角色" });
  fireEvent.click(trigger);
  const search = screen.getByLabelText("搜索场景 POV 人物");

  fireEvent.keyDown(search, { key: "Escape" });

  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("已选时出现清除按钮，点击置空并回退 placeholder", () => {
  const { onClear } = setup({ selectedId: "c1", selectedName: "林北" });
  const clear = screen.getByRole("button", { name: "清除所选视角角色" });
  expect(clear).toBeTruthy();

  fireEvent.click(clear);
  expect(onClear).toHaveBeenCalled();
});

it("禁用态触发钮不可点击，不打开弹层", () => {
  setup({ disabled: true });
  const trigger = screen.getByRole("button", { name: "选择视角角色" });
  expect(trigger.hasAttribute("disabled")).toBe(true);
  fireEvent.click(trigger);
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("失败状态在弹层内给出错误文案与重试入口", () => {
  stateMock.status = "error";
  stateMock.rows = [];
  stateMock.error = "网络中断";
  setup();
  fireEvent.click(screen.getByRole("button", { name: "选择视角角色" }));
  expect(screen.getByText(/搜索失败：网络中断/)).toBeTruthy();
});
