/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TimelinePresentations } from "./TimelinePresentationEditor";
import { emptyEventDraft, emptySceneDraft, type NovelEventPresentation } from "./timelineScene";
import { novelEventPresentationSave } from "./ipc";

vi.mock("./ipc", () => ({ novelEventPresentationSave: vi.fn() }));
afterEach(cleanup);

it("编辑呈现时按卷和数字章号找同名章，换章清除原场景，并保存真实章节 ID", async () => {
  const event = { ...emptyEventDraft(), projectId: "novel", id: "event", title: "风起", createdAt: "", updatedAt: "" };
  const east = { id: "east-ch", projectId: event.projectId, volumeId: "east", title: "第十二章 靠岸",
    wordCount: 0, sortOrder: 0, createdAt: "", updatedAt: "" };
  const west = { ...east, id: "west-ch", volumeId: "west" };
  const chapters = [east, ...Array.from({ length: 64 }, (_, index) => ({
    ...east, id: `bg-${index}`, title: `第${index + 100}章`, sortOrder: index + 1,
  })), west];
  const scene = { ...emptySceneDraft(east.id), id: "scene", title: "原卷场景", projectId: event.projectId, createdAt: "", updatedAt: "" };
  const original: NovelEventPresentation = { id: "presentation", projectId: event.projectId, eventId: event.id,
    chapterId: east.id, sceneId: scene.id, presentationOrder: 1, presentationMode: "flashback", disclosureLevel: "full",
    note: "", createdAt: "", updatedAt: "" };
  vi.mocked(novelEventPresentationSave).mockResolvedValue({ ...original, chapterId: west.id, sceneId: null, revision: 8 });
  render(<TimelinePresentations projectId={event.projectId} selected={event} chapters={chapters}
    volumes={[{ id: "east", title: "东岸卷", sortOrder: 0 }, { id: "west", title: "西岸卷", sortOrder: 1 }]}
    scenes={[scene]} presentations={[original]} revision={7} archived={false} saving={false}
    location={null} onGuardChange={vi.fn()} onNotice={vi.fn()} refresh={vi.fn()} />);

  const record = within(screen.getByRole("listitem"));
  expect(record.getByText("东岸卷 / 第十二章 靠岸")).toBeTruthy();
  fireEvent.click(record.getByRole("button", { name: "编辑事件呈现" }));
  const picker = screen.getByRole("combobox", { name: "呈现章节" });
  fireEvent.focus(picker);
  const list = within(screen.getByRole("listbox", { name: "呈现章节" }));
  expect(list.getAllByRole("option")).toHaveLength(50);
  fireEvent.change(picker, { target: { value: "12" } });
  expect(list.getAllByRole("option")).toHaveLength(2);
  fireEvent.click(list.getByRole("option", { name: "西岸卷 / 第十二章 靠岸" }));
  fireEvent.click(screen.getByRole("button", { name: "保存事件呈现" }));
  await waitFor(() => expect(novelEventPresentationSave).toHaveBeenCalledWith(event.projectId,
    expect.objectContaining({ chapterId: west.id, sceneId: null, eventId: event.id, presentationMode: "flashback" }),
    original.id, 7));
});
