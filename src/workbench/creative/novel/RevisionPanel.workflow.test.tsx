/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { revisionFixture, revisionListFixture } from "./revisionCliFixtures";
import { props } from "./reviewCliFixtures";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelReviewSnapshot: vi.fn(),
  novelManuscriptRevisionList: vi.fn(), novelManuscriptRevisionGet: vi.fn(),
  novelManuscriptRevisionDiff: vi.fn(), novelManuscriptRevisionCreate: vi.fn(),
  novelManuscriptRevisionRestore: vi.fn(), novelManuscriptRevisionDelete: vi.fn(),
  novelManuscriptRevisionPreview: vi.fn(),
}));
vi.mock("./ipc", () => api);
import { RevisionPanel } from "./RevisionPanel";

function list(restored = false) {
  return { ...revisionListFixture(restored ? 8 : 7), revisions: [
    ...(restored ? [revisionFixture({ id: "r3", revisionNo: 3, source: "pre_restore" })] : []),
    revisionFixture({ id: "r2", revisionNo: 2 }),
    revisionFixture({ matchesCurrent: restored }),
  ] };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "ch1", projectId: "p1", title: "第一章", wordCount: 4, volumeId: null }] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelReviewSnapshot.mockResolvedValue({ issues: [], summary: {} });
  api.novelManuscriptRevisionList.mockResolvedValue(list());
  api.novelManuscriptRevisionDiff.mockImplementation(async (_project, _chapter, fromId, toId) => ({
    from: { revisionId: fromId, revisionNo: Number(fromId.slice(1)), label: "选中快照" },
    to: { revisionId: toId, revisionNo: toId ? Number(toId.slice(1)) : null, label: toId ? "另一快照" : "当前正文" },
    stats: { equal: 1, added: 0, removed: 0, changed: 0 }, lines: [],
  }));
});
afterEach(cleanup);

async function chooseCompare(label: string) {
  const select = screen.getByRole<HTMLButtonElement>("combobox", { name: "对比目标版本" });
  await waitFor(() => expect(select.disabled).toBe(false));
  fireEvent.click(select);
  fireEvent.click(await screen.findByRole("option", { name: label }));
}

it("默认比较当前正文，切为历史快照后仍可明确切回当前正文", async () => {
  render(<RevisionPanel {...props()} />);
  await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenLastCalledWith("p1", "ch1", "r2", null));
  await chooseCompare("第 1 版 · 手动快照");
  await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenLastCalledWith("p1", "ch1", "r2", "r1"));
  await chooseCompare("当前正文");
  await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenLastCalledWith("p1", "ch1", "r2", null));
});

it("切到差异较少的版本后，上一处从当前显示的行立即向前定位", async () => {
  api.novelManuscriptRevisionDiff.mockImplementation(async (_project, _chapter, fromId, toId) => {
    const count = toId ? 2 : 7;
    return {
      from: { revisionId: fromId, revisionNo: 2, label: "选中快照", wordCount: count },
      to: { revisionId: toId, revisionNo: toId ? 1 : null, label: toId ? "另一快照" : "当前正文", wordCount: count },
      stats: { equal: 0, added: 0, removed: 0, changed: count },
      lines: Array.from({ length: count }, (_, index) => ({
        kind: "changed" as const, oldLine: index + 1, newLine: index + 1,
        oldText: `旧内容 ${index + 1}`, newText: `${toId ? "历史" : "正文"}差异 ${index + 1}`,
      })),
    };
  });
  render(<RevisionPanel {...props()} />);
  function expectActive(text: string) {
    const panel = screen.getByRole("article", { name: "对比版本内容" });
    expect(panel.querySelector(".novel-rev-line.is-active .novel-rev-line-text")?.textContent).toBe(text);
  }
  await screen.findByText("正文差异 7");
  for (let index = 0; index < 6; index++) {
    fireEvent.click(screen.getByRole("button", { name: /下一处/ }));
  }
  expectActive("正文差异 7");

  await chooseCompare("第 1 版 · 手动快照");
  await screen.findByText("历史差异 2");
  expectActive("历史差异 2");
  fireEvent.click(screen.getByRole("button", { name: /上一处/ }));
  expectActive("历史差异 1");
  fireEvent.click(screen.getByRole("button", { name: /下一处/ }));
  expectActive("历史差异 2");
});

it("较早快照也标明与正文一致，版本信息始终归属于选中快照", async () => {
  api.novelManuscriptRevisionList.mockResolvedValue(list(true));
  render(<RevisionPanel {...props()} />);
  const old = await screen.findByRole("button", { name: "第 1 版快照" });
  expect(within(old).getByText("与当前正文一致")).toBeTruthy();
  expect(within(screen.getByRole("button", { name: "第 3 版快照" })).getByText("最新快照")).toBeTruthy();
  fireEvent.click(old);
  await chooseCompare("第 2 版 · 手动快照");
  const info = screen.getByText("选中快照").parentElement!;
  expect(within(info).getByText("第 1 版 · 手动快照")).toBeTruthy();
  expect(screen.getByText("历史快照 v1")).toBeTruthy();
  expect(screen.queryByText("当前版本")).toBeNull();
});

it("恢复后比较当前正文并从原章继续写作，同时保留恢复前自动快照提示", async () => {
  let restored = false;
  api.novelManuscriptRevisionList.mockImplementation(async () => list(restored));
  api.novelManuscriptRevisionPreview.mockResolvedValue({ projectId: "p1", target: revisionFixture(),
    chapter: list().chapter, previewHash: "restore-preview", impact: { canRestore: true, reviewLocationsMayChange: 2 } });
  api.novelManuscriptRevisionRestore.mockImplementation(async () => {
    restored = true;
    return { restoredFromRevisionNo: 1, restoredFromRevisionId: "r1", preRestoreRevisionId: "r3", chapter: { id: "ch1" } };
  });
  const openManuscriptChapter = vi.fn();
  render(<RevisionPanel {...props()} openManuscriptChapter={openManuscriptChapter} />);
  fireEvent.click(await screen.findByRole("button", { name: "第 1 版快照" }));
  await chooseCompare("第 2 版 · 手动快照");
  const restore = screen.getByRole<HTMLButtonElement>("button", { name: "恢复到 v1" });
  await waitFor(() => expect(restore.disabled).toBe(false));
  fireEvent.click(restore);
  await screen.findByText(/恢复前的正文会自动创建一条「恢复前自动快照」/);
  fireEvent.click(screen.getByRole("button", { name: "恢复并保留当前正文" }));
  fireEvent.click(await screen.findByRole("button", { name: "回本章继续写作" }));
  expect(openManuscriptChapter).toHaveBeenCalledWith("ch1");
  expect(api.novelManuscriptRevisionRestore).toHaveBeenCalledWith("p1", "r1", "body-7", 7, "restore-preview");
  await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenLastCalledWith("p1", "ch1", "r1", null));
  expect(within(screen.getByRole("button", { name: "第 1 版快照" })).getByText("与当前正文一致")).toBeTruthy();
  expect(screen.getByRole("button", { name: "第 3 版快照" })).toBeTruthy();
});
