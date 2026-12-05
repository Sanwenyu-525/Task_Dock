import type { NovelDeleteImpact } from "../lib/bridge";
import { invokeCommand } from "../lib/errors";

type StructureKind = "chapter" | "volume";

export type ManuscriptStructureDeletePreview = {
  projectId: string;
  target: { id: string; revision: number };
  previewHash: string;
  impact: NovelDeleteImpact;
};

export async function readManuscriptStructureDeletePreview(projectId: string, kind: StructureKind, id: string) {
  const scope = kind === "chapter" ? { chapterId: id } : { volumeId: id };
  const preview = await invokeCommand<ManuscriptStructureDeletePreview>(`novel_${kind}_delete_impact`, {
    projectId,
    ...scope,
    withConfirmation: true,
  });
  if (preview?.projectId !== projectId || preview.target?.id !== id ||
      !Number.isSafeInteger(preview.target.revision) || !preview.previewHash || preview.impact?.targetKind !== kind) {
    throw new Error("未读取卷章删除确认依据，请重新查询影响");
  }
  return preview;
}

export function deleteManuscriptStructure(kind: StructureKind, preview: ManuscriptStructureDeletePreview) {
  return invokeCommand<{ ok: true }>(`novel_${kind}_delete`, {
    id: preview.target.id,
    confirmation: { projectId: preview.projectId, expectedRevision: preview.target.revision, previewHash: preview.previewHash },
  });
}
