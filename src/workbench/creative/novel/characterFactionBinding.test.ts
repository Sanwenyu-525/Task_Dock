import { beforeEach, expect, it, vi } from "vitest";
import { novelCharacterList, novelCharacterSave } from "./ipc";
import { novelCharacterSaveWithAdoptions } from "./characterAdoptionIpc";
import { characterEditorAdapter } from "./entityEditorAdapters";
import { charA } from "./characterRelationFixtures";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue({ character: charA }); });

it.each(["faction-A", null, undefined])("普通保存保留自由文字并区分关联三态：%s", async (factionEntryId) => {
  const draft = { ...characterEditorAdapter.empty, faction: "组织名之外的身份", factionEntryId, factionEntryName: "显示名称" };
  await novelCharacterSave("p1", draft, "ca", 1);
  const args = invoke.mock.calls[0][1];
  expect(args.faction).toBe(draft.faction);
  if (factionEntryId === undefined) expect(args).not.toHaveProperty("factionBinding");
  else expect(args.factionBinding).toEqual({ entryId: factionEntryId });
  expect(args).not.toHaveProperty("factionEntryName");
});

it.each(["faction-A", null, undefined])("调研原子保存使用相同关联三态：%s", async (factionEntryId) => {
  const draft = { ...characterEditorAdapter.empty, faction: "调研采纳的身份文字", factionEntryId, factionEntryName: "显示名称" };
  await novelCharacterSaveWithAdoptions("p1", "ca", 1, draft, []);
  const args = invoke.mock.calls[0][1].draft;
  expect(args.faction).toBe(draft.faction);
  if (factionEntryId === undefined) expect(args).not.toHaveProperty("factionBinding");
  else expect(args.factionBinding).toEqual({ entryId: factionEntryId });
  expect(args).not.toHaveProperty("factionEntryId");
  expect(args).not.toHaveProperty("factionEntryName");
});

it("读入人物时保留明确关联和旧字段缺省，成员列表按稳定 ID 过滤", async () => {
  expect(characterEditorAdapter.toDraft({ ...charA, factionEntryId: "faction-A", factionEntryName: "改名后的组织" }))
    .toMatchObject({ factionEntryId: "faction-A", factionEntryName: "改名后的组织" });
  expect(characterEditorAdapter.toDraft(charA).factionEntryId).toBeUndefined();
  await novelCharacterList("p1", null, { factionEntryId: "faction-A", limit: 200, offset: 200 });
  expect(invoke).toHaveBeenLastCalledWith("novel_character_list", expect.objectContaining({
    projectId: "p1", factionEntryId: "faction-A", faction: null, limit: 200, offset: 200,
  }));
});
