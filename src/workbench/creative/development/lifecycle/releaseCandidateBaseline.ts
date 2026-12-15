import type { LifecyclePage, WorkItem } from "../../../../lib/developmentLifecycle";

export type ReleaseCandidateBaseline =
  | { state: "loading" }
  | { state: "error"; error: string }
  | { state: "ready"; items: readonly WorkItem[]; total: number | null; partial: boolean;
    hasNextPage: boolean; incompleteSources: boolean; readOnly: boolean };

export function candidateBaselineState(read: { data: LifecyclePage | null; busy: boolean; error: string | null }): ReleaseCandidateBaseline {
  if (read.busy) return { state: "loading" };
  if (read.error || !read.data || read.data.coverage.state === "error") return {
    state: "error", error: read.error ?? "候选读取不完整，无法确认版本范围。",
  };
  const { data } = read;
  const incompleteSources = data.coverage.state === "partial" || Boolean(data.unavailableSources?.length);
  return {
    state: "ready", items: data.items, total: data.coverage.total,
    partial: incompleteSources || data.coverage.truncated || Boolean(data.nextCursor),
    hasNextPage: Boolean(data.nextCursor), incompleteSources, readOnly: data.readOnly,
  };
}

export function baselineAllowsDraft(state: ReleaseCandidateBaseline): boolean {
  return state.state === "ready" && !state.readOnly;
}
