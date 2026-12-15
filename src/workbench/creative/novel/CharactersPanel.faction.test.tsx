/** @vitest-environment jsdom */
//! 人物稳定势力关联：正常保存、解除、现名投影及未保存草稿保护。
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { charA, charB } from "./characterRelationFixtures";
import { CharactersPanel } from "./CharactersPanel";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelCharacterRelationList: vi.fn(),
  novelCharacterRelationSave: vi.fn(),
  novelCharacterRelationDelete: vi.fn(),
  novelCharacterSave: vi.fn(),
  novelCharacterDelete: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelWorldviewGet: vi.fn(),
  novelWorldviewSave: vi.fn(),
  novelWorldviewDelete: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefUpdate: vi.fn(),
  novelEntityRefDelete: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));

const base = {
  projectId: "p1",
  projectName: "小说 A",
  kind: "novel" as const,
  rootPath: null,
  rootExists: false,
  devProjectId: null,
  switchModule: vi.fn(),
};

beforeEach(() => {
  vi.resetAllMocks();
  useAgentOperationsStore.setState({ recent: [] });
  api.novelCharacterList.mockResolvedValue({ characters: [charA, charB] });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelEntityRefList.mockResolvedValue({ refs: [], refsRevision: 1 });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelCharacterSave.mockResolvedValue({ character: charA });
});
afterEach(cleanup);

describe("CharactersPanel · 稳定势力关联", () => {
  it.each([false, true])("人物版本未变时势力现名独立刷新且不产生脏草稿；当前人物在首屏之外=%s", async (outsideFirstPage) => {
    useAgentOperationsStore.setState({ recent: [] });
    const bound = { ...charA, factionEntryId: "faction-A", factionEntryName: "旧势力名称" };
    api.novelCharacterList.mockResolvedValue({ characters: [bound, charB], total: 2 });
    api.novelWorldviewGet.mockResolvedValue({ entry: { id: "faction-A", projectId: "p1", kind: "faction", name: "现用势力名称" } });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByText(charA.name));
    await screen.findByText("已关联势力：旧势力名称");
    api.novelCharacterList.mockResolvedValue({ characters: outsideFirstPage ? [charB] : [
      { ...bound, factionEntryName: "现用势力名称" }, charB,
    ], total: 2 });
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "same-revision-world", projectId: "p1",
      resourceKind: "novel.worldview", status: "committed" } as AgentOperation] }));
    await screen.findByText("已关联势力：现用势力名称");
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));
    expect(api.novelWorldviewGet).toHaveBeenCalledExactlyOnceWith("faction-A");
    expect(dirtyModuleGuard()).toBeNull();
    expect(screen.getByDisplayValue(charA.name)).toBeTruthy();
    expect(api.novelCharacterSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(charB.name));
    await screen.findByDisplayValue(charB.name);
  });

  it("脏人物中的势力现名可以刷新，保留用户输入、保存原版本并在保存后补读列表", async () => {
    useAgentOperationsStore.setState({ recent: [] });
    const bound = { ...charA, factionEntryId: "faction-A", factionEntryName: "旧势力名称" };
    api.novelCharacterList.mockResolvedValue({ characters: [bound, charB], total: 2 });
    api.novelWorldviewGet.mockResolvedValue({ entry: { id: "faction-A", projectId: "p1", kind: "faction", name: "改名后的势力" } });
    const saved = { ...bound, factionEntryName: "改名后的势力", background: "作者尚未保存的经历", revision: 2 };
    api.novelCharacterSave.mockResolvedValue({ character: saved });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByText(charA.name));
    fireEvent.change(screen.getByLabelText("背景经历"), { target: { value: saved.background } });
    const calls = api.novelCharacterList.mock.calls.length;
    act(() => useAgentOperationsStore.setState({ recent: [{ id: "dirty-world-name", projectId: "p1",
      resourceKind: "novel.worldview", status: "committed" } as AgentOperation] }));
    await screen.findByText("已关联势力：改名后的势力");
    expect(screen.getByDisplayValue(saved.background)).toBeTruthy();
    expect(dirtyModuleGuard()).not.toBeNull();
    expect(api.novelCharacterList).toHaveBeenCalledTimes(calls);
    api.novelCharacterList.mockResolvedValue({ characters: [saved, charB], total: 2 });
    fireEvent.click(screen.getByRole("button", { name: "保存人物" }));
    await waitFor(() => expect(api.novelCharacterSave).toHaveBeenCalledWith("p1", expect.objectContaining({
      factionEntryId: "faction-A", factionEntryName: "旧势力名称", background: saved.background,
    }), charA.id, 1));
    await waitFor(() => expect(dirtyModuleGuard()).toBeNull());
    expect(api.novelCharacterList.mock.calls.length).toBeGreaterThan(calls);
  });

  it("明确选择势力后保存并重新打开保留选择，解除关联只改变 ID 不改阵营文字", async () => {
    const bound = { ...charA, factionEntryId: "faction-A", factionEntryName: "同名组织", faction: "自由身份", revision: 2 };
    api.novelWorldviewList.mockResolvedValue({ entries: [{ id: "faction-A", projectId: "p1", kind: "faction", name: "同名组织", description: "南方组织" }], filteredTotal: 1 });
    api.novelCharacterSave.mockResolvedValue({ character: bound });
    render(<CharactersPanel {...base} archived={false} onNotice={vi.fn()} />);
    fireEvent.click(await screen.findByText(charA.name));
    fireEvent.click(screen.getByRole("button", { name: "选择关联势力" }));
    fireEvent.click(await screen.findByRole("radio", { name: /南方组织/ }));
    fireEvent.change(screen.getByLabelText("阵营 / 身份 / 组织"), { target: { value: "自由身份" } });
    api.novelCharacterList.mockResolvedValue({ characters: [bound, charB], total: 2 });
    fireEvent.click(screen.getByRole("button", { name: "保存人物" }));
    await waitFor(() => expect(api.novelCharacterSave).toHaveBeenCalledWith("p1", expect.objectContaining({
      factionEntryId: "faction-A", factionEntryName: "同名组织", faction: "自由身份",
    }), charA.id, 1));
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存人物" }).disabled).toBe(false));
    fireEvent.click(screen.getByText(charB.name));
    await screen.findByDisplayValue(charB.name);
    fireEvent.click(screen.getByText(charA.name));
    await screen.findByText("已关联势力：同名组织");
    fireEvent.click(screen.getByRole("button", { name: "解除势力关联" }));
    api.novelCharacterSave.mockResolvedValue({ character: { ...bound, factionEntryId: null, factionEntryName: null, revision: 3 } });
    fireEvent.click(screen.getByRole("button", { name: "保存人物" }));
    await waitFor(() => expect(api.novelCharacterSave).toHaveBeenLastCalledWith("p1", expect.objectContaining({
      faction: "自由身份", factionEntryId: null, factionEntryName: null,
    }), charA.id, 2));
  });

});
