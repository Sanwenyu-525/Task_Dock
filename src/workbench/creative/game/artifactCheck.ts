import { invokeCommand } from "../../../lib/errors";

export type GameArtifactStatus = "available" | "stale" | "missing" | "untrusted" | "blocked";

/** 当前复核事实独立于不可变执行回执；时间与摘要只接受服务端观察。 */
export interface GameArtifactCheck {
  id: string | null;
  status: GameArtifactStatus;
  reason: string;
  checkedAt: string | null;
  source: string;
  originalSha256: string;
  currentSha256: string | null;
  artifactPath: string;
  executorId: string;
}

export const artifactStatusLabels: Record<GameArtifactStatus, string> = {
  available: "当前有效", stale: "证据已失效", missing: "文件已丢失",
  untrusted: "路径不可信", blocked: "复核受阻",
};

export const recheckGameArtifact = (projectId: string, runId: string) =>
  invokeCommand<GameArtifactCheck>("game_test_artifact_recheck", { projectId, runId });
