import { creativeInvoke } from "../ipc";
import type { NovelVolume } from "../../../lib/bridge";

export type ManuscriptVolumeReorderInput = {
  volumeId: string;
  anchorVolumeId: string;
  placement: "before" | "after";
};

export type ManuscriptVolumeReorderPosition = {
  position: number;
  previousTitle: string | null;
  nextTitle: string | null;
};

export type ManuscriptVolumeReorderPreview = {
  previewHash: string;
  volumeTitle: string;
  from: ManuscriptVolumeReorderPosition;
  to: ManuscriptVolumeReorderPosition;
  affectedVolumes: number;
  affectedChapters: number;
  historicalExports: number;
  changed: boolean;
};

export type ManuscriptVolumeReorderResult = { volumes: NovelVolume[] };

export function novelVolumeReorderPreview(projectId: string, input: ManuscriptVolumeReorderInput) {
  return creativeInvoke<ManuscriptVolumeReorderPreview>("novel_volume_reorder_preview", { projectId, input });
}

export function novelVolumeReorderApply(projectId: string, input: ManuscriptVolumeReorderInput, previewHash: string) {
  return creativeInvoke<ManuscriptVolumeReorderResult>("novel_volume_reorder_apply", { projectId, input, previewHash });
}
