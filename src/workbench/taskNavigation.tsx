import { createContext } from "react";
import type { WorkbenchNavStatus } from "../lib/bridge";

export interface TaskNavigationResult {
  status: WorkbenchNavStatus;
  error: string | null;
}

export interface TaskNavigationTransaction {
  initial: Promise<TaskNavigationResult>;
  settled: Promise<TaskNavigationResult>;
  acknowledge: (result: TaskNavigationResult) => void;
}

/** 工作台内入口由本窗 Shell 消费，不调用仅允许主窗口使用的开窗命令。 */
export const TaskNavigationContext = createContext<((taskId: string) => TaskNavigationTransaction) | null>(null);

export function createTaskNavigationTransaction(): TaskNavigationTransaction {
  let initialResolved = false;
  let resolveInitial!: (result: TaskNavigationResult) => void;
  let resolveSettled!: (result: TaskNavigationResult) => void;
  const initial = new Promise<TaskNavigationResult>((resolve) => { resolveInitial = resolve; });
  const settled = new Promise<TaskNavigationResult>((resolve) => { resolveSettled = resolve; });
  return {
    initial,
    settled,
    acknowledge(result) {
      if (!initialResolved) {
        initialResolved = true;
        resolveInitial(result);
      }
      if (result.status !== "pending") resolveSettled(result);
    },
  };
}
