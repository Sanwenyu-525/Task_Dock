import { useContext, useEffect, useRef, useState } from "react";
import { errorMessage } from "../lib/errors";
import { TaskNavigationContext } from "../workbench/taskNavigation";

/** 任务入口只认真实导航回执；后发请求与卸载会忽略旧请求的迟到提示。 */
export function useTaskNavigation() {
  const navigate = useContext(TaskNavigationContext);
  const sequence = useRef(0);
  const [openingTaskId, setOpeningTaskId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ taskId: string; message: string } | null>(null);

  useEffect(() => () => { sequence.current += 1; }, []);

  async function openTask(taskId: string) {
    const current = ++sequence.current;
    setOpeningTaskId(taskId);
    setFeedback(null);
    try {
      if (!navigate) throw new Error("当前页面没有任务导航宿主，请从工作台打开");
      const transaction = navigate(taskId);
      let outcome = await transaction.initial;
      if (current !== sequence.current) return;
      if (outcome.status === "pending") {
        setFeedback({ taskId, message: outcome.error ?? "请先处理未保存内容，再打开任务" });
        outcome = await transaction.settled;
      }
      if (current !== sequence.current) return;
      if (outcome.status !== "succeeded") {
        const message = outcome.status === "cancelled" ? "已取消打开任务" : "打开任务失败，请重试";
        setFeedback({ taskId, message: outcome.error ?? message });
      } else {
        setFeedback(null);
      }
    } catch (error) {
      if (current === sequence.current) {
        setFeedback({ taskId, message: `打开任务失败：${errorMessage(error)}` });
      }
    } finally {
      if (current === sequence.current) setOpeningTaskId(null);
    }
  }

  return { openTask, openingTaskId, feedback };
}
