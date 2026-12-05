import type { NovelDeleteImpact } from "../lib/bridge";
import type { ManuscriptStructureDeletePreview } from "./manuscriptStructureDeletion";

type Handlers = {
  novelChapterDelete: (id: string) => unknown;
  novelVolumeDelete: (id: string) => unknown;
  novelChapterDeleteImpact: (projectId: string, id: string) => unknown;
  novelVolumeDeleteImpact: (projectId: string, id: string) => unknown;
};

export function manuscriptStructureDeletionFixture(api: Handlers) {
  return {
    async readManuscriptStructureDeletePreview(projectId: string, kind: "chapter" | "volume", id: string) {
      const read = kind === "chapter" ? api.novelChapterDeleteImpact : api.novelVolumeDeleteImpact;
      const impact = await read(projectId, id) as NovelDeleteImpact | undefined;
      if (impact?.targetKind !== kind) throw new Error("未读取卷章删除确认依据");
      return { projectId, target: { id, revision: 1 }, previewHash: "preview", impact };
    },
    deleteManuscriptStructure(kind: "chapter" | "volume", preview: ManuscriptStructureDeletePreview) {
      const remove = kind === "chapter" ? api.novelChapterDelete : api.novelVolumeDelete;
      return remove(preview.target.id);
    },
  };
}
