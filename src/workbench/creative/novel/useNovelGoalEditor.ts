import { useEffect, useRef, useState } from "react";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { novelProjectGoalSave } from "./ipc";
import { errorText } from "./shared";
import type { NovelOverviewStats } from "./types";

export const MAX_TARGET_WORDS = 50_000_000;

/** 目标草稿独立于外部统计刷新；事务提交只使用开始编辑时的版本。 */
export function useNovelGoalEditor(projectId: string, stats: NovelOverviewStats | null,
  archived: boolean, onSaved: (project: string) => Promise<void>) {
  const [editing, setEditing] = useState(false);
  const [targetInput, setTargetInput] = useState("");
  const [goalError, setGoalError] = useState<string | null>(null);
  const [savingGoal, setSavingGoal] = useState(false);
  const initialInput = useRef("");
  const revision = useRef<number | undefined>(undefined);
  const generation = useRef(0);
  const mounted = useRef(false);
  const busy = useRef(false);
  const scope = useRef(projectId);
  scope.current = projectId;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; };
  }, []);
  useEffect(() => {
    generation.current += 1;
    busy.current = false;
    revision.current = undefined;
    setEditing(false); setTargetInput(""); setGoalError(null); setSavingGoal(false);
  }, [projectId]);
  useEffect(() => {
    if (editing && stats?.goalRevision !== revision.current) {
      setGoalError("目标已被外部修改，当前草稿已保留；请取消后重新读取目标再编辑");
    }
  }, [editing, stats?.goalRevision]);

  function beginEdit() {
    if (archived || savingGoal) return;
    revision.current = stats?.goalRevision;
    initialInput.current = stats?.targetWords ? String(stats.targetWords) : "";
    setTargetInput(initialInput.current);
    setGoalError(null);
    setEditing(true);
  }
  function cancelEdit() {
    if (busy.current) return;
    setEditing(false); setTargetInput(""); setGoalError(null);
  }
  useModuleGuard({
    id: `novel-overview-goal:${projectId}`, label: "全书字数目标",
    dirty: savingGoal || (editing && targetInput.trim() !== initialInput.current), discard: cancelEdit,
  });
  async function saveGoal(nextTarget: number) {
    if (archived || busy.current || !editing) return;
    if (revision.current === undefined) {
      setGoalError("目标版本未读取，请刷新概览后重试");
      return;
    }
    const targetProject = projectId;
    busy.current = true;
    const token = ++generation.current;
    const current = () => mounted.current && token === generation.current && scope.current === targetProject;
    setSavingGoal(true); setGoalError(null);
    try {
      await novelProjectGoalSave(targetProject, nextTarget, revision.current);
      if (!current()) return;
      setEditing(false); setTargetInput("");
      await onSaved(targetProject);
    } catch (cause) {
      if (current()) setGoalError(errorText(cause));
    } finally {
      if (current()) { busy.current = false; setSavingGoal(false); }
    }
  }
  function submitGoal() {
    const raw = targetInput.trim();
    if (!raw) { setGoalError("请输入目标字数（1 ~ 5000 万），或点「取消」"); return; }
    if (!/^\d+$/.test(raw)) { setGoalError("目标字数必须是整数（单位：字）"); return; }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TARGET_WORDS) {
      setGoalError("目标字数需在 1 ~ 5000 万之间"); return;
    }
    void saveGoal(value);
  }
  return { editing, targetInput, setTargetInput, goalError, savingGoal,
    beginEdit, cancelEdit, saveGoal, submitGoal };
}
