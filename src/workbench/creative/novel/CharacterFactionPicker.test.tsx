/** @vitest-environment jsdom */
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CharacterFactionPicker } from "./CharacterFactionPicker";
import { characterEditorAdapter } from "./entityEditorAdapters";
import type { CharacterEditorDraft } from "./characterAdoptionIpc";
import type { NovelWorldviewEntry } from "./types";

const api = vi.hoisted(() => ({ novelWorldviewList: vi.fn(), novelWorldviewGet: vi.fn() }));
vi.mock("./ipc", async (original) => ({ ...await original<typeof import("./ipc")>(), ...api }));

const entry = (id: string, description: string, projectId = "p1"): NovelWorldviewEntry => ({
  id, projectId, kind: "faction", name: "青云盟", description, tags: [], sortOrder: 0, createdAt: "", updatedAt: "",
});
const page = (entries: NovelWorldviewEntry[], filteredTotal = entries.length, truncated = false) => ({ entries, filteredTotal, truncated });
function Harness({ projectId = "p1", initial = { ...characterEditorAdapter.empty, faction: "江湖散人" }, disabled = false, nameRefreshKey = 0 }: {
  projectId?: string; initial?: CharacterEditorDraft; disabled?: boolean; nameRefreshKey?: number;
}) {
  const [draft, setDraft] = useState(initial);
  return <><CharacterFactionPicker {...{ projectId, draft, setDraft, disabled, nameRefreshKey }} /><output data-testid="draft">{JSON.stringify(draft)}</output></>;
}
beforeEach(() => { vi.resetAllMocks(); api.novelWorldviewList.mockResolvedValue(page([])); });
afterEach(cleanup);

it("同一势力的现名旧响应不覆盖新响应，派生显示不修改人物草稿", async () => {
  let finish!: (result: { entry: NovelWorldviewEntry }) => void;
  api.novelWorldviewGet.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce({ entry: { ...entry("faction-A", ""), name: "最新势力名称" } });
  const initial = { ...characterEditorAdapter.empty, factionEntryId: "faction-A", factionEntryName: "存档名称" };
  const { rerender } = render(<Harness initial={initial} nameRefreshKey={1} />);
  await waitFor(() => expect(api.novelWorldviewGet).toHaveBeenCalledTimes(1));
  rerender(<Harness initial={initial} nameRefreshKey={2} />);
  await screen.findByText("已关联势力：最新势力名称");
  await act(async () => finish({ entry: { ...entry("faction-A", ""), name: "迟到旧名称" } }));
  expect(screen.getByText("已关联势力：最新势力名称")).toBeTruthy();
  expect(JSON.parse(screen.getByTestId("draft").textContent!)).toEqual(initial);
});

it("切换势力后旧现名读取不会串到新选择，外项目的精确读取结果被拒绝", async () => {
  let finish!: (result: { entry: NovelWorldviewEntry }) => void;
  api.novelWorldviewGet.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValueOnce({ entry: entry("faction-B", "外项目", "p2") });
  api.novelWorldviewList.mockResolvedValue(page([{ ...entry("faction-B", "新的选择"), name: "新势力" }]));
  render(<Harness initial={{ ...characterEditorAdapter.empty, factionEntryId: "faction-A", factionEntryName: "旧势力" }} nameRefreshKey={1} />);
  fireEvent.click(screen.getByRole("button", { name: "更换关联势力" }));
  fireEvent.click(await screen.findByRole("radio", { name: /新的选择/ }));
  await screen.findByText(/势力现名读取失败.*读取结果不是当前项目的目标势力/);
  await act(async () => finish({ entry: { ...entry("faction-A", ""), name: "迟到旧势力" } }));
  expect(screen.getByText("已关联势力：新势力")).toBeTruthy();
  expect(screen.queryByText("已关联势力：迟到旧势力")).toBeNull();
  expect(JSON.parse(screen.getByTestId("draft").textContent!)).toMatchObject({ factionEntryId: "faction-B", factionEntryName: "新势力" });
});

it("保留自由文字，同名势力按简介和稳定 ID 选择；分页和搜索由服务端完成", async () => {
  api.novelWorldviewList.mockResolvedValueOnce(page([entry("old", "北方分盟")], 2, true))
    .mockResolvedValueOnce(page([entry("new", "南方分盟")], 2));
  render(<Harness />);
  expect(screen.getByText("仅文本：未关联世界观势力。")).toBeTruthy();
  expect(api.novelWorldviewList).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "选择关联势力" }));
  await screen.findByText("北方分盟");
  fireEvent.click(screen.getByRole("button", { name: "加载更多势力" }));
  fireEvent.click(await screen.findByRole("radio", { name: /南方分盟/ }));
  expect(screen.getByText("已关联势力：青云盟")).toBeTruthy();
  expect(JSON.parse(screen.getByTestId("draft").textContent!)).toMatchObject({ faction: "江湖散人", factionEntryId: "new" });
  expect(api.novelWorldviewList).toHaveBeenNthCalledWith(2, "p1", "faction", null, { limit: 20, offset: 1, includeKindCounts: false });
  api.novelWorldviewList.mockResolvedValue(page([entry("remote", "第 201 条命中")], 1));
  fireEvent.change(screen.getByRole("textbox", { name: "搜索可关联势力" }), { target: { value: "第 201 条" } });
  await screen.findByText("第 201 条命中");
  expect(api.novelWorldviewList).toHaveBeenLastCalledWith("p1", "faction", "第 201 条", { limit: 20, offset: 0, includeKindCounts: false });
  expect(screen.queryByText("北方分盟")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "解除势力关联" }));
  expect(JSON.parse(screen.getByTestId("draft").textContent!)).toMatchObject({ faction: "江湖散人", factionEntryId: null, factionEntryName: null });
});

it("缺字段的旧版人物明确说明未知关联，可仅保留文字；归档时禁止修改", () => {
  const initial = { ...characterEditorAdapter.empty, factionEntryId: undefined, factionEntryName: undefined };
  const { unmount } = render(<Harness initial={initial} />);
  expect(screen.getByText(/旧版记录未提供关联信息/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "仅保留阵营文字" }));
  expect(screen.getByText("仅文本：未关联世界观势力。")).toBeTruthy();
  unmount();
  render(<Harness initial={{ ...initial, factionEntryId: "old", factionEntryName: "青云盟" }} disabled />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "更换关联势力" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "解除势力关联" }).disabled).toBe(true);
});

it("分页失败保留候选并重试同一 offset，搜索与项目切换后的旧响应不回写", async () => {
  let finish!: (value: ReturnType<typeof page>) => void;
  api.novelWorldviewList.mockResolvedValueOnce(page([entry("first", "首屏")], 3, true))
    .mockRejectedValueOnce(new Error("读取中断"))
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const { rerender } = render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "选择关联势力" }));
  await screen.findByText("首屏");
  fireEvent.click(screen.getByRole("button", { name: "加载更多势力" }));
  await screen.findByText("读取势力失败：读取中断");
  expect(screen.getByText("首屏")).toBeTruthy();
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "重试" }));
  await waitFor(() => expect(api.novelWorldviewList).toHaveBeenCalledTimes(3));
  expect(api.novelWorldviewList.mock.calls[2][3].offset).toBe(1);
  api.novelWorldviewList.mockResolvedValue(page([entry("current", "当前项目", "p2"), entry("foreign", "外项目数据")], 1));
  rerender(<Harness projectId="p2" />);
  await screen.findByText("当前项目");
  await act(async () => finish(page([entry("stale", "迟到分页")], 3)));
  expect(screen.queryByText("首屏")).toBeNull();
  expect(screen.queryByText("迟到分页")).toBeNull();
  expect(screen.queryByText("外项目数据")).toBeNull();
});
