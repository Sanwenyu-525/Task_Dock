/** 构建台账状态判定：概览与详情共用同一口径。 */
const BUILD_STATUS_LABELS: Record<string, string> = {
  succeeded: "成功",
  success: "成功",
  failed: "失败",
  failure: "失败",
  running: "进行中",
  building: "构建中",
  pending: "排队中",
  queued: "排队中",
  cancelled: "已取消",
  canceled: "已取消",
  unknown: "未知",
};

export type BuildBadgeTone = "ok" | "bad" | "warn";

export interface BuildStatusView {
  tone: BuildBadgeTone;
  label: string;
  /** 状态与退出码冲突 / 缺证据时的说明，用于 data-tip 与测试断言。 */
  hint: string | null;
}

/**
 * 构建状态判定（导出以便单测）：状态优先、退出码做交叉校验。
 * 成功/失败别名一起参与冲突判定，避免 `success + 2` 漏进绿色成功分支。
 */
export function describeBuildStatus(status: string, exitCode: number | null): BuildStatusView {
  const raw = (status ?? "").trim();
  const key = raw.toLowerCase();
  const label = BUILD_STATUS_LABELS[key] ?? (raw || "未知");
  const successStatus = key === "succeeded" || key === "success";
  const failureStatus = key === "failed" || key === "failure";
  const conflict = (successStatus && exitCode !== null && exitCode !== 0) || (failureStatus && exitCode === 0);
  if (conflict) {
    return {
      tone: "bad",
      label: `${label}（退出码 ${exitCode}，状态冲突）`,
      hint: "构建状态与退出码不一致，按异常处理；请核对构建日志后再判定。",
    };
  }
  if (successStatus) {
    if (exitCode === null) {
      return {
        tone: "warn",
        label: "成功（退出码未记录）",
        hint: "台账声称成功但没有退出码记录，证据不足，请以构建日志为准。",
      };
    }
    return { tone: "ok", label: "成功", hint: null };
  }
  if (failureStatus) {
    return { tone: "bad", label: "失败", hint: exitCode === null ? "台账未记录退出码。" : null };
  }
  if (!raw || key === "unknown") {
    return {
      tone: "warn",
      label: exitCode === 0 ? "未知（退出码 0）" : "未知",
      hint: "台账没有可识别的构建状态，不能仅凭退出码判定成功。",
    };
  }
  if (exitCode !== null && exitCode !== 0) {
    return { tone: "bad", label: `${label}（退出码 ${exitCode}）`, hint: null };
  }
  return { tone: "warn", label, hint: null };
}

export function buildStatusTone(view: BuildStatusView): "success" | "danger" | "warning" {
  return view.tone === "ok" ? "success" : view.tone === "bad" ? "danger" : "warning";
}
