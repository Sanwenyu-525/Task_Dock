// 手机端每日目标读取：从小说 companion 快照解析目标/休息日，并合并本机字数。
// 这里不持久化目标；目标唯一来源仍是电脑端 novel_companion。

import { getNovelCompanionSnapshot, type NovelCompanionSnapshotRow } from "./novels";
import { getNovelDailyWords } from "./novelProgress";
import {
  mergeLocalPhoneWords,
  parseCompanionDailyGoal,
  type DailyGoal,
} from "../lib/novelDailyGoal";

export interface NovelDailyGoalView extends DailyGoal {
  /** 本机 KV 中今日净增字数（可能小于快照中的手机来源，合并时取 max）。 */
  localPhoneWords: number;
  snapshotGeneratedAt: number | null;
}

export async function getNovelDailyGoalView(
  projectId: string,
  now: number = Date.now(),
): Promise<NovelDailyGoalView | null> {
  if (!projectId) return null;

  let snapshot: NovelCompanionSnapshotRow | null = null;
  try {
    snapshot = await getNovelCompanionSnapshot(projectId);
  } catch {
    snapshot = null;
  }

  let payload: unknown = null;
  if (snapshot) {
    try {
      payload = JSON.parse(snapshot.payload);
    } catch {
      payload = null;
    }
  }
  const goal = payload ? parseCompanionDailyGoal(payload, now) : null;
  const localPhoneWords = await getNovelDailyWords(projectId, now).catch(() => 0);

  if (!goal && localPhoneWords <= 0) return null;

  const merged = mergeLocalPhoneWords(goal, localPhoneWords, now);
  return {
    ...merged,
    localPhoneWords,
    snapshotGeneratedAt: snapshot?.generatedAt ?? null,
  };
}
