//! 旧主窗开发导航 API 的兼容适配：唯一完整宿主为工作台。
import { openWorkbench, type WorkbenchNavOutcome } from "./workbenchNav";

export type MainWindowNavigationStatus = "succeeded" | "pending" | "cancelled" | "failed";
export interface MainWindowNavigationOutcome {
  ok: boolean;
  pending: boolean;
  status: MainWindowNavigationStatus;
  error: string | null;
  steps: string[];
}
export interface MainWindowNavigationRequest { requestId: number; devProjectId: string; }
export interface MainWindowNavigationHooks { onSettled?: (outcome: MainWindowNavigationOutcome) => void; }
export function __resetMainWindowNavigationForTests(): void {}
function adapt(outcome: WorkbenchNavOutcome): MainWindowNavigationOutcome {
  return { ok: outcome.ok, pending: outcome.pending, status: outcome.status, error: outcome.error, steps: ["workbench-rerouted"] };
}
export async function openDevWorkbenchInMainWindow(req: MainWindowNavigationRequest, hooks: MainWindowNavigationHooks = {}): Promise<MainWindowNavigationOutcome> {
  const outcome = await openWorkbench({ tab: "workbench", devProjectId: req.devProjectId }, { requestId: req.requestId });
  if (outcome.pending) void outcome.settled.then((final) => hooks.onSettled?.(adapt(final)));
  return adapt(outcome);
}
