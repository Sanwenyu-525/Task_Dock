import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../lib/bridge";
import { confirmWorkspaceItemDeletion, previewWorkspaceItemDeletion, type WorkspaceItemDeletePreview } from "./workspaceItemDeletion";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("../lib/errors", () => ({ invokeCommand: invoke }));
const item = { id: "a", projectId: "root", title: "Old title" } as WorkspaceItem;
const preview: WorkspaceItemDeletePreview = {
  projectId: "root", target: { id:"a", title:"Actual title", revision:6 },
  impact: { descendantsDeleted:1, gameLinksDeleted:0, issueLinksDeleted:2, visualLinksDeleted:3, itemReviewsDeleted:4 },
  previewHash:"a".repeat(64),
};
beforeEach(() => invoke.mockReset());
describe("checked item deletion bridge", () => {
  it("accepts all real counts and submits the exact original preview", async () => {
    invoke.mockResolvedValueOnce(preview).mockResolvedValueOnce({ id:"a", projectId:"root", deleted:true });
    const result = await previewWorkspaceItemDeletion(item);
    expect(result).toEqual(preview);
    await confirmWorkspaceItemDeletion(result);
    expect(invoke).toHaveBeenNthCalledWith(1,"workspace_item_delete_checked",{id:"a",request:{action:"preview",projectId:"root"}});
    expect(invoke).toHaveBeenNthCalledWith(2,"workspace_item_delete_checked",{id:"a",request:{action:"confirm",projectId:"root",expectedRevision:6,previewHash:preview.previewHash,cascadeChildren:true}});
  });
  it.each(["issueLinksDeleted","visualLinksDeleted","itemReviewsDeleted"] as const)("rejects missing %s instead of inventing zero", async (field) => {
    const malformed = { ...preview, impact:{...preview.impact} } as { impact:Partial<WorkspaceItemDeletePreview["impact"]> };
    delete malformed.impact[field];
    invoke.mockResolvedValueOnce(malformed);
    await expect(previewWorkspaceItemDeletion(item)).rejects.toThrow("无法确认事项的删除范围");
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("rejects wrong project and unknown commit", async () => {
    invoke.mockResolvedValueOnce({...preview,projectId:"other"});
    await expect(previewWorkspaceItemDeletion(item)).rejects.toThrow("无法确认事项的删除范围");
    invoke.mockResolvedValueOnce({id:"a",projectId:"other",deleted:true});
    await expect(confirmWorkspaceItemDeletion(preview)).rejects.toThrow("无法确认删除结果");
  });
});
