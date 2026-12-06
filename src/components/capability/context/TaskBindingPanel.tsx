//! 任务级 Profile 绑定面板：任务候选用搜索选择器，绑定独立持久化；
//! 展示当前绑定并支持解除绑定。删除/禁用 Profile 后不静默换用其它 Profile。

import { useEffect, useMemo, useState } from "react";
import { Combobox, Select } from "../../ui";
import type {
  CapabilityContextProfile,
  CapabilityContextTaskBinding,
} from "../../../lib/bridge";
import type { Translator } from "./shared";

export interface TaskBindingPanelProps {
  t: Translator;
  tasks: readonly { id: string; title: string; status: string }[];
  projects: readonly { id: string; name: string }[];
  projectId: string;
  profiles: readonly CapabilityContextProfile[];
  binding: CapabilityContextTaskBinding | null;
  selectedTaskId: string;
  busy: boolean;
  loading: boolean;
  onProjectChange: (projectId: string) => void;
  onPreview: () => void;
  onTaskSelect: (taskId: string) => void;
  onSave: (profileId: string) => void;
  onUnbind: () => void;
}

export default function TaskBindingPanel({
  t,
  tasks,
  projects,
  projectId,
  profiles,
  binding,
  selectedTaskId,
  busy,
  loading,
  onProjectChange,
  onPreview,
  onTaskSelect,
  onSave,
  onUnbind,
}: TaskBindingPanelProps) {
  const [profileId, setProfileId] = useState("");
  const foreignBinding = binding && (binding.projectId ?? "") !== projectId;
  const currentBinding = foreignBinding ? null : binding;

  useEffect(() => {
    setProfileId(currentBinding?.profileId ?? "");
  }, [selectedTaskId, currentBinding?.profileId]);

  const taskOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of tasks) counts.set(task.title, (counts.get(task.title) ?? 0) + 1);
    return tasks.map((task) => ({
      value: task.id,
      label: counts.get(task.title) === 1 ? task.title : `${task.title} · ${task.id}`,
      hint: task.status,
    }));
  }, [tasks]);

  const profileOptions = useMemo(
    () => profiles.filter((profile) => profile.scopeKind !== "orphaned" &&
      (profile.projectId ?? "") === projectId)
      .map((profile) => ({ value: profile.id, label: profile.name })),
    [profiles, projectId],
  );

  const boundProfile = binding
    ? profiles.find((profile) => profile.id === binding.profileId) ?? null
    : null;

  return (
    <div className="cap-card">
      <div className="cap-card-title">{t("cap.ctx.taskBindingSection")}</div>
      <p className="cap-muted">{t("cap.ctx.bindingHint")}</p>
      <div className="cap-form ctx-binding-form">
        <label>
          {t("cap.ctx.taskProject")}
          <Select
            value={projectId}
            options={[{ value: "", label: t("cap.ctx.taskGlobal") },
              ...projects.map((project) => ({ value: project.id, label: project.name }))]}
            onChange={onProjectChange}
            ariaLabel={t("cap.ctx.taskProject")}
            block
          />
        </label>
        <label>
          {t("cap.ctx.bindingTask")}
          <Combobox
            value={selectedTaskId}
            options={taskOptions}
            onChange={onTaskSelect}
            placeholder={t("cap.ctx.pickTasks")}
            searchPlaceholder={t("cap.ctx.pickerSearch")}
            emptyText={t("cap.ctx.pickerEmpty")}
            ariaLabel={t("cap.ctx.pickTasks")}
            size="sm"
            disabled={loading}
          />
        </label>
        <label>
          {t("cap.ctx.bindingCurrent")}
          {foreignBinding ? (
            <span className="cap-muted">{t("cap.ctx.bindingOtherProject")}</span>
          ) : currentBinding ? (
            boundProfile ? (
              <span className="cap-inline">{boundProfile.name}</span>
            ) : (
              <span className="cap-danger">{t("cap.ctx.conflict")}</span>
            )
          ) : (
            <span className="cap-muted">{t("cap.ctx.bindingNone")}</span>
          )}
        </label>
        <label>
          {t("cap.ctx.bindingProfile")}
          <Select
            value={profileId}
            options={profileOptions}
            onChange={setProfileId}
            placeholder={t("cap.ctx.bindingNone")}
            ariaLabel={t("cap.ctx.bindingProfile")}
            block
            disabled={busy || !selectedTaskId}
          />
        </label>
        <div className="cap-inline">
          <button
            type="button"
            className="btn sm primary"
            disabled={busy || loading || !selectedTaskId || !profileOptions.some((profile) => profile.value === profileId)}
            onClick={() => onSave(profileId)}
          >
            {t("cap.ctx.bindingSave")}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={busy || !currentBinding}
            onClick={onUnbind}
          >
            {t("cap.ctx.bindingUnbind")}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={loading || !selectedTaskId}
            onClick={onPreview}
          >
            {t("cap.ctx.taskPreviewRun")}
          </button>
        </div>
      </div>
      {loading ? <p className="cap-muted">{t("cap.ctx.optionsLoading")}</p> : null}
    </div>
  );
}
