import { beforeEach, describe, expect, it, vi } from "vitest";
import { creativeInvoke } from "../ipc";
import { novelCharacterRelationDelete, novelCharacterRelationDeletePreview, novelCharacterRelationList } from "./relationIpc";

vi.mock("../ipc", () => ({ creativeInvoke: vi.fn() }));
const invoke = vi.mocked(creativeInvoke);

describe("novel character relation IPC pagination", () => {
  beforeEach(() => invoke.mockReset());

  it("preserves legacy arguments and response shape", async () => {
    const response = { relations: [] };
    invoke.mockResolvedValueOnce(response);
    await expect(novelCharacterRelationList("p")).resolves.toBe(response);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("novel_character_relation_list", {
      projectId: "p", characterId: null,
    });
  });

  it("passes limit/offset and a character scope to the same desktop command", async () => {
    const response = { relations: [], limit: 20, offset: 40, total: 40, hasMore: false };
    invoke.mockResolvedValueOnce(response);
    await expect(novelCharacterRelationList("p", "character", { limit: 20, offset: 40 }))
      .resolves.toBe(response);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("novel_character_relation_list", {
      projectId: "p", characterId: "character", limit: 20, offset: 40,
    });
  });

  it("keeps zero limit for count-only and omits absent offset", async () => {
    await novelCharacterRelationList("p", undefined, { limit: 0 });
    expect(invoke).toHaveBeenCalledExactlyOnceWith("novel_character_relation_list", {
      projectId: "p", characterId: null, limit: 0,
    });
  });

  it("从只读入口获取影响，解除时传回同一项目、版本和指纹", async () => {
    await novelCharacterRelationDeletePreview("p", "relation");
    expect(invoke).toHaveBeenNthCalledWith(1, "novel_character_relation_list", { projectId: "p", deleteId: "relation" });
    await novelCharacterRelationDelete("p", "relation", 7, "preview");
    expect(invoke).toHaveBeenNthCalledWith(2, "novel_character_relation_delete", {
      projectId: "p", id: "relation", expectedRevision: 7, previewHash: "preview",
    });
  });
});
