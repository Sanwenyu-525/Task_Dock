import { beforeEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelEntityDeleteImpact, validEntityDeletePreview, type EntityDeletePreview } from "./entityIpc";
import { novelCharacterDelete, novelWorldviewDelete, novelEntityRefAdd, novelEntityRefUpdate, novelEntityRefReorder, novelEntityRefDelete } from "./ipc";

import { entityDeletePreview } from "./entityDeleteFixtures";
import { entityDeleteText } from "./entityDeleteText";
const preview = () => entityDeletePreview("p", "id", "对象", "character", 0);
beforeEach(() => invoke.mockReset());
describe("人物设定删除契约", () => {
  it("预览绑定项目、类型和对象", async () => {
    await novelEntityDeleteImpact("p", "character", "id");
    expect(invoke).toHaveBeenCalledWith("novel_character_get", { projectId: "p", id: "id", deletePreview: true });
    expect(validEntityDeletePreview(preview(), "p", "id")).toBe(true);
    expect(validEntityDeletePreview(preview(), "other", "id")).toBe(false);
    expect(validEntityDeletePreview(preview(), "p", "other")).toBe(false);
  });
  it("缺版本、缺计数、负数和不完整旧后端响应禁止确认", () => {
    for (const mutate of [
      (v: EntityDeletePreview) => { v.target.revision = Number.NaN; },
      (v: EntityDeletePreview) => { v.previewHash = ""; },
      (v: EntityDeletePreview) => { v.impact = {}; },
      (v: EntityDeletePreview) => { delete v.impact.arcNodesDeleted; },
      (v: EntityDeletePreview) => { delete v.impact.factionMembersDetached; },
      (v: EntityDeletePreview) => { v.impact.manuscriptsDeleted = 1; },
      (v: EntityDeletePreview) => { v.impact.entityRefsDeleted = -1; },
      (v: EntityDeletePreview) => { v.target.projectId = "foreign"; },
    ]) { const v = preview(); mutate(v); expect(validEntityDeletePreview(v, "p", "id")).toBe(false); }
  });
  it("势力删除确认展示解除的成员关联数量，并明确保留人物原文字", () => {
    const value = entityDeletePreview("p", "id", "青云盟", "worldview");
    value.impact.factionMembersDetached = 3;
    expect(validEntityDeletePreview(value, "p", "id")).toBe(true);
    expect(entityDeleteText(value, "势力")).toContain("解除的人物势力关联（人物及原阵营文字保留） 3 项");
  });
  it("人物与设定删除传递原预览版本和指纹，零版本不丢失", async () => {
    for (const [remove, command] of [[novelCharacterDelete, "novel_character_delete"], [novelWorldviewDelete, "novel_worldview_delete"]] as const) {
      await remove("id", { expectedRevision: 0, previewHash: "original" });
      expect(invoke).toHaveBeenLastCalledWith(command, { id: "id", expectedRevision: 0, previewHash: "original" });
    }
  });
});
it("引用所有写操作携带读取时的聚合版本", async () => {
  await novelEntityRefAdd({ projectId: "p", entityType: "character", entityId: "c", chapterId: "ch", expectedRevision: 0 });
  expect(invoke).toHaveBeenLastCalledWith("novel_entity_ref_add", expect.objectContaining({ expectedRevision: 0 }));
  await novelEntityRefUpdate({ id: "r", projectId: "p", note: "旧草稿", expectedRevision: 4 });
  expect(invoke).toHaveBeenLastCalledWith("novel_entity_ref_update", expect.objectContaining({ expectedRevision: 4 }));
  await novelEntityRefReorder({ projectId: "p", chapterId: "ch", entityType: "character", orderedRefIds: ["r"], expectedRevision: 4 });
  expect(invoke).toHaveBeenLastCalledWith("novel_entity_ref_reorder", expect.objectContaining({ expectedRevision: 4 }));
  await novelEntityRefDelete("r", 4);
  expect(invoke).toHaveBeenLastCalledWith("novel_entity_ref_delete", { id: "r", expectedRevision: 4, previewHash: null });
});
