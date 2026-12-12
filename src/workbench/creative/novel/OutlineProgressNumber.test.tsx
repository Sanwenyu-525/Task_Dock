/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { novelOutlineProgressRead } from "./outlineProgressIpc";
import { OutlineProgressPanel } from "./OutlineProgressPanel";

vi.mock("./outlineProgressIpc", () => ({ novelOutlineProgressRead: vi.fn() }));
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
afterEach(cleanup);

it("按全书和卷内章序辨认不同卷的同名章并打开对应正文，未分卷章只显示全书位置", async () => {
  vi.mocked(novelOutlineProgressRead).mockResolvedValueOnce({
    projectId: "p", outlineRevision: 1,
    volumes: [{ id: "a", title: "启程", sortOrder: 0 }, { id: "b", title: "归途", sortOrder: 1 }],
    chapters: [
      { id: "c1", volumeId: "a", volumeTitle: "启程", title: "渡口", wordCount: 50, sortOrder: 0 },
      { id: "c2", volumeId: "b", volumeTitle: "归途", title: "渡口", wordCount: 80, sortOrder: 0 },
      { id: "c3", volumeId: null, volumeTitle: null, title: "番外", wordCount: 10, sortOrder: 0 },
    ],
    nodes: [{ id: "n", parentId: null, nodeKind: "chapter_ref", title: "重逢", targetChapterId: "c2", status: "planned", sortOrder: 0 }],
  });
  const open = vi.fn();
  render(<OutlineProgressPanel projectId="p" blocked={false} archived={false}
    snapshot={{ brief: null, outlineRevision: 1, nodes: [], plotlines: [], nodePlotlines: [] }}
    onOpenNode={vi.fn()} openManuscriptChapter={open} refreshPlanning={vi.fn()} />);
  const search = await screen.findByRole("textbox", { name: "搜索进度对照" });
  expect(screen.getByTestId("chapter:c3").textContent).toContain("全书3 / 未分卷");
  fireEvent.change(search, { target: { value: "全书2" } });
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByTestId("node:n").textContent).toContain("全书2 / 归途 / 卷内1 / 渡口");
  fireEvent.click(screen.getByRole("button", { name: "查看正文：渡口" }));
  expect(open).toHaveBeenCalledExactlyOnceWith("c2");

  fireEvent.change(search, { target: { value: "卷内1" } });
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByTestId("node:n").textContent).toContain("全书2 / 归途 / 卷内1 / 渡口");
  const first = screen.getByTestId("chapter:c1");
  expect(first.textContent).toContain("全书1 / 启程 / 卷内1");
  expect(first.textContent?.match(/渡口/g)).toHaveLength(1);
  fireEvent.click(within(first).getByRole("button", { name: "查看正文：渡口" }));
  expect(open).toHaveBeenNthCalledWith(2, "c1");
});
