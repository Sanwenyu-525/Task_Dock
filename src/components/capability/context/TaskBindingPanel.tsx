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
  profiles: readonly CapabilityContextProfile[];
  binding: CapabilityContextTaskBinding | null;
  selectedTaskId: string;
  busy: boolean;
  onTaskSelect: (taskId: string) => void;
  onSave: (profileId: string) => void;
  onUnbind: () => void;
}

export default function TaskBindingPanel({
  t,
  tasks,
  profiles,
  binding,
  selectedTaskId,
  busy,
  onTaskSelect,
  onSave,
  onUnbind,
}: TaskBindingPanelProps) {
  const [profileId, setProfileId] = useState("");

  useEffect(() => {
    setProfileId(binding?.profileId ?? "");
  }, [selectedTaskId, binding?.profileId]);

  const taskOptions = useMemo(
    () => tasks.map((task) => ({ value: task.id, label: task.title, hint: task.status })),
    [tasks],
  );

  const profileOptions = useMemo(
    () => profiles.map((profile) => ({ value: profile.id, label: profile.name })),
    [profiles],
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
            disabled={busy}
          />
        </label>
        <label>
          {t("cap.ctx.bindingCurrent")}
          {binding ? (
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
            disabled={busy || !selectedTaskId || !profileId}
            onClick={() => onSave(profileId)}
          >
            {t("cap.ctx.bindingSave")}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={busy || !binding}
            onClick={onUnbind}
          >
            {t("cap.ctx.bindingUnbind")}
          </button>
        </div>
      </div>
    </div>
  );
}
