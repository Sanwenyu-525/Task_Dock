/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { charA } from "./characterRelationFixtures";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(), novelCharacterSave: vi.fn(), novelCharacterRelationList: vi.fn(),
  novelEntityRefList: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn(),
}));
const resources = vi.hoisted(() => ({ list: vi.fn(), invoke: vi.fn() }));
vi.mock("./ipc", async (original) => ({ ...await original<typeof import("./ipc")>(), ...api }));
vi.mock("../../../lib/bridge", async (original) => ({ ...await original<object>(), workspaceResourceList: resources.list }));
vi.mock("../ipc", () => ({ creativeInvoke: resources.invoke }));
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));

import { CharactersPanel } from "./CharactersPanel";

const props = {
  projectId: "p1", projectName: "小说 A", kind: "novel" as const, rootPath: null,
  rootExists: false, devProjectId: null, archived: false, switchModule: vi.fn(), onNotice: vi.fn(),
};
const research = { id: "note-A", title: "码头调查", revision: 2, content: "潮水退时能看见石阶。\n领路人只听钟声。" };
const excerpt = "领路人只听钟声。";
const conclusion = "人物在港口长大。\n他习惯通过钟声记路。";
const action = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.resetAllMocks();
  api.novelCharacterList.mockResolvedValue({ characters: [charA], total: 1, truncated: false });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelEntityRefList.mockResolvedValue({ refs: [], refsRevision: 1 });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  resources.list.mockResolvedValue({ links: [{ id: "link-A", projectId: "p1", kind: "note", target: research.id,
    label: research.title, note: "", targetExists: true }], total: 1, offset: 0, limit: 20, hasMore: false });
});
afterEach(cleanup);

async function chooseBackground() {
  fireEvent.click(await screen.findByText(charA.name));
  fireEvent.click(action("从本书笔记摘录"));
  fireEvent.click(await screen.findByRole("button", { name: research.title }));
  const input = await screen.findByLabelText(`笔记原文：${research.title}`) as HTMLTextAreaElement;
  fireEvent.click(screen.getByRole("combobox", { name: "追加到人物档案字段" }));
  fireEvent.click(screen.getByRole("option", { name: "背景经历" }));
  fireEvent.focus(input);
  input.setSelectionRange(input.value.indexOf(excerpt), input.value.length);
  fireEvent.select(input);
  fireEvent.click(action("追加选中文字"));
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe(excerpt);
  fireEvent.change(screen.getByLabelText("摘录或我的结论"), { target: { value: conclusion } });
  fireEvent.click(action("确认追加到草稿"));
}

it("提交旧原文时保留人物草稿和来源，重试只使用原子保存接口", async () => {
  const bound = { ...charA, factionEntryId: "faction-A", factionEntryName: "本书势力" };
  api.novelCharacterList.mockResolvedValue({ characters: [bound], total: 1, truncated: false });
  const saved = { ...bound, revision: 2, background: `背景\n\n${conclusion}` };
  resources.invoke.mockImplementation(async (command) => {
    if (command === "notes_get") return research;
    throw new Error("原始笔记已变化");
  });
  render(<CharactersPanel {...props} />);
  await chooseBackground();
  fireEvent.click(action("保存人物"));
  await screen.findByText("原始笔记已变化");
  expect((screen.getByLabelText("背景经历") as HTMLTextAreaElement).value).toBe(saved.background);
  expect(screen.getByRole("region", { name: "待保存的人物摘录来源" })).toBeTruthy();
  expect(api.novelCharacterSave).not.toHaveBeenCalled();

  resources.invoke.mockResolvedValueOnce({ character: saved });
  api.novelCharacterList.mockResolvedValue({ characters: [saved], total: 1, truncated: false });
  fireEvent.click(action("保存人物"));
  await waitFor(() => expect(screen.queryByRole("region", { name: "待保存的人物摘录来源" })).toBeNull());
  expect(resources.invoke).toHaveBeenLastCalledWith("novel_character_save_with_adoptions", {
    projectId: "p1", characterId: charA.id, expectedRevision: 1,
    draft: expect.objectContaining({ background: saved.background, factionBinding: { entryId: "faction-A" } }),
    adoptions: [{ linkId: "link-A", noteId: research.id, noteRevision: 2, field: "background", sourceExcerpts: [excerpt], appliedText: conclusion }],
  });
  expect(api.novelCharacterSave).not.toHaveBeenCalled();
});

it("文字改动后先保留来源，明确解除后仅保存改写的字段", async () => {
  resources.invoke.mockResolvedValue(research);
  const saved = { ...charA, revision: 2, background: "作者改写后的经历" };
  api.novelCharacterSave.mockResolvedValue({ character: saved });
  render(<CharactersPanel {...props} />);
  await chooseBackground();
  fireEvent.change(screen.getByLabelText("背景经历"), { target: { value: saved.background } });
  fireEvent.click(action("保存人物"));
  await screen.findByText(/请恢复该段文字/);
  expect(resources.invoke).toHaveBeenCalledExactlyOnceWith("notes_get", { id: research.id });
  fireEvent.click(action("仅保留字段文字"));
  fireEvent.click(action("保存人物"));
  await waitFor(() => expect(api.novelCharacterSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({
    background: saved.background,
  }), charA.id, 1));
});

it("作品级历史中可读取已删除人物与解除关联笔记的当时的原文和作者结论", async () => {
  resources.invoke.mockResolvedValue({ hasMore: false, items: [{
    id: "adoption-A", characterId: charA.id, characterName: charA.name, characterRevision: 2,
    characterAvailable: false, linkId: "link-A", noteId: research.id, noteTitle: research.title, noteRevision: 2,
    field: "background", sourceExcerpts: [excerpt], appliedText: conclusion, sourceAvailable: false,
    createdAt: "2026-12-07T03:35:00Z",
  }] });
  render(<CharactersPanel {...props} />);
  fireEvent.click(action("本书人物调研记录"));
  const history = screen.getByRole("dialog", { name: "本书人物调研记录" });
  expect(await within(history).findByText(/林雷（已删除） v2/)).toBeTruthy();
  fireEvent.click(within(history).getByText("背景经历 · 码头调查"));
  expect((within(history).getByLabelText("当时选中的笔记原文") as HTMLTextAreaElement).value).toBe(excerpt);
  expect(within(history).queryByRole("button", { name: "查看当前笔记" })).toBeNull();
  expect(resources.invoke).toHaveBeenCalledExactlyOnceWith("novel_character_adoptions_list", {
    projectId: "p1", characterId: null, limit: 12, offset: 0,
  });
});
