//! 工作空间面板 · 速录卡「任务」的创建与项目关联状态机。
//!
//! 一次提交拆成两步：`useTasksStore.create({ title, due_at })` → `workspace_task_link_add`。
//! - 两步都成功：`onCreated` 交给外层关闭速录卡、提示并重读；
//! - 任务创建失败：只提示，不调用关联；
//! - 任务已落库但关联失败：保留 `partialTask`，卡片只提供重试关联（`submit` 再次调用时只走
//!   关联这一步），绝不重复创建任务；也不能切走丢掉它；
//! - 截止时间沿用 `datetime-local` 本地值，提交前用 `fromLocalInputValue` 转 ISO。

import { useEffect, useRef, useState } from "react";
import { workspaceTaskLinkAdd } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { fromLocalInputValue } from "../../lib/format";
import { useTasksStore } from "../../store/useTasksStore";
import type { Translate } from "./WorkspaceLite.shared";

export function useComposeTask({
  projectId,
  onCreated,
  t,
}: {
  projectId: string;
  onCreated: (message: string) => void;
  t: Translate;
}) {
  const [taskDue, setTaskDue] = useState("");
  /** 任务已创建但挂项目失败：保留 id，卡内只允许重试关联，不再重复建任务。 */
  const [partialTask, setPartialTask] = useState<{ id: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const lock = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const clearError = () => {
    if (!lock.current) setError(null);
  };

  const submit = async (title: string) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      // 已落库但未关联：只重试关联，绝不重新建任务
      if (partialTask) {
        try {
          await workspaceTaskLinkAdd(projectId, partialTask.id);
          if (!mounted.current) return;
          onCreated(t("capsule.workspace.composeCreatedTask", { title: partialTask.title }));
        } catch (e) {
          if (!mounted.current) return;
          setError(
            t("capsule.workspace.composeTaskLinkFailed", {
              title: partialTask.title,
              reason: errorMessage(e),
            }),
          );
        }
        return;
      }
      let task: { id: string; title: string };
      try {
        task = await useTasksStore.getState().create({
          title,
          due_at: fromLocalInputValue(taskDue),
        });
      } catch (e) {
        if (mounted.current) {
          setError(t("capsule.workspace.composeFailed", { reason: errorMessage(e) }));
        }
        return;
      }
      if (!mounted.current) return;
      const taskTitle = (task.title || title).trim() || title;
      try {
        await workspaceTaskLinkAdd(projectId, task.id);
        if (!mounted.current) return;
        onCreated(t("capsule.workspace.composeCreatedTask", { title: taskTitle }));
      } catch (e) {
        if (!mounted.current) return;
        setPartialTask({ id: task.id, title: taskTitle });
        setError(
          t("capsule.workspace.composeTaskLinkFailed", {
            title: taskTitle,
            reason: errorMessage(e),
          }),
        );
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return { taskDue, setTaskDue, partialTask, busy, error, clearError, submit };
}