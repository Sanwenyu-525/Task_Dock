/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OutlineBriefBoard } from "./OutlineBriefBoard";
import type { NovelOutlineNode } from "./storyPlanning";
import type { NovelChapterSummary } from "./types";

const save = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => ({ novelOutlineNodeSave: save }));
vi.mock("./OutlineBriefEditor", () => ({ OutlineBriefEditor: () => null }));
vi.mock("./WorldviewSceneReferences", () => ({ OutlineSceneReferences: () => null }));

const volumes = [{ id: "b", title: "归途", sortOrder: 2 }, { id: "a", title: "启程", sortOrder: 1 }];
const chapters: NovelChapterSummary[] = Array.from({ length: 96 }, (_, i) => ({
  id: `c${i + 1}`, projectId: "p", volumeId: i < 94 ? "a" : i === 94 ? "b" : null,
  title: i === 0 || i === 94 ? "渡口" : "沿途", sortOrder: i * 10, wordCount: 95, createdAt: "t", updatedAt: "t",
})).reverse();

function edit(targetChapterId: string | null, volumeError: string | null = null) {
  const node: NovelOutlineNode = { id: "n", projectId: "p", title: "第一幕", summary: "", nodeKind: "act",
    status: "planned", sortOrder: 0, parentId: null, targetChapterId, createdAt: "t", updatedAt: "t" };
  save.mockImplementation(async (_, draft) => ({ ...node, ...draft, revision: 2, plotlineIds: [] }));
  render(<OutlineBriefBoard projectId="p" chapters={chapters} volumes={volumeError ? [] : volumes} volumeError={volumeError}
    snapshot={{ brief: null, nodes: [node], outlineRevision: 1, plotlines: [], nodePlotlines: [] }}
    archived={false} refresh={vi.fn()} onNotice={vi.fn()} onGoPlotlines={vi.fn()} />);
  return screen.getByRole<HTMLInputElement>("combobox", { name: "目标章节" });
}
const list = () => within(screen.getByRole("listbox", { name: "目标章节" }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("按正文目录跨批查找同名章节，键盘选中后保存实际 ID", async () => {
  const input = edit(null);
  fireEvent.focus(input);
  expect(list().getAllByRole("option")).toHaveLength(50);
  const search = (value: string) => fireEvent.change(input, { target: { value } });
  for (const query of ["渡口", "卷内1"]) {
    search(query);
    expect(list().getAllByRole("option").map(row => row.textContent)).toEqual([
      expect.stringContaining("全书1 / 启程 / 卷内1 / 渡口"), expect.stringContaining("全书95 / 归途 / 卷内1 / 渡口"),
    ]);
  }
  search("95");
  expect(list().getByText("没有匹配的章节")).toBeTruthy();
  for (const query of ["归途", "全书第九十五章", "全书95"]) {
    search(query);
    expect(list().getByRole("option").textContent).toContain("全书95 / 归途 / 卷内1 / 渡口");
  }
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("全书95 / 归途 / 卷内1 / 渡口");
  fireEvent.click(screen.getByRole("button", { name: "保存节点" }));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith("p", expect.objectContaining({ targetChapterId: "c95" }), "n", 1, []));
});

it("分卷读取失败仍回显原章节，解除关联保存 null", async () => {
  const input = edit("c95", "未取得分卷顺序");
  expect(input.value).toBe("分卷未知 / 渡口");
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "未关联" } });
  fireEvent.click(list().getByRole("option", { name: "未关联章节" }));
  expect(input.value).toBe("未关联章节");
  fireEvent.click(screen.getByRole("button", { name: "保存节点" }));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith("p", expect.objectContaining({ targetChapterId: null }), "n", 1, []));
});

it("已读取的目录不含原关联章节时明确回显失效关联，只有主动解除才保存 null", async () => {
  const input = edit("missing-chapter");
  expect(input.value).toBe("原关联章节已不在当前目录");
  expect(screen.getByText("原关联仍保留，请重新选择或明确解除关联。")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  fireEvent.focus(input);
  fireEvent.change(input,{ target:{value:"未关联"} });
  fireEvent.click(list().getByRole("option",{name:"未关联章节"}));
  fireEvent.click(screen.getByRole("button",{name:"保存节点"}));
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith("p", expect.objectContaining({targetChapterId:null}), "n",1,[]));
});
