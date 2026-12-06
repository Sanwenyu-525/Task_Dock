//! 独立的任务范围/绑定入口：不继承正在编辑的 Profile 项目，也不要求已有 Profile。
import { useEffect, useState } from "react";
import { capabilityPickerOptions, type CapabilityContextProfile, type CapabilityPickerOptions } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { Dialog } from "../../ui";
import AssemblyPreviewPanel from "./AssemblyPreviewPanel";
import TaskBindingPanel from "./TaskBindingPanel";
import { useContextPreviewBinding } from "./useContextPreviewBinding";
import { useTaskContextPreview } from "./useTaskContextPreview";
import type { Translator } from "./shared";

interface Props {
  t: Translator;
  active: boolean;
  projects: readonly { id: string; name: string }[];
  profiles: readonly CapabilityContextProfile[];
}

export default function TaskContextPanel({ t, active, projects, profiles }: Props) {
  const [projectId, setProjectId] = useState("");
  const [options, setOptions] = useState<CapabilityPickerOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const related = useContextPreviewBinding(t, projectId, setError, setNotice);
  const { preview, refresh } = useTaskContextPreview(t, active && open, related.selectedTaskId, projectId);

  useEffect(() => {
    if (!active) return;
    let current = true;
    setLoading(true); setOptions(null); setError(null);
    void capabilityPickerOptions(projectId || null)
      .then((data) => { if (current) setOptions(data); })
      .catch((error) => { if (current) setError(t("cap.ctx.optionsError", { error: errorMessage(error) })); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [active, projectId, t]);

  function changeProject(next: string) {
    related.reset(); setOpen(false); setError(null); setNotice(null); setOptions(null); setLoading(true);
    setProjectId(next);
  }

  async function save(profileId: string) {
    setError(null); setNotice(null);
    if (await related.saveBinding(profileId, projectId || null)) refresh();
  }

  const task = options?.tasks.find((item) => item.id === related.selectedTaskId);
  const previewProject = preview.data?.projectId;

  return (
    <>
      <TaskBindingPanel
        t={t} tasks={options?.tasks ?? []} projects={projects} projectId={projectId} profiles={profiles}
        binding={related.binding} selectedTaskId={related.selectedTaskId} busy={related.bindingBusy}
        loading={loading} onProjectChange={changeProject}
        onTaskSelect={(id) => { setError(null); setNotice(null); void related.selectTask(id); }}
        onSave={(id) => void save(id)} onUnbind={() => void save("")}
        onPreview={() => { refresh(); setOpen(true); }}
      />
      {error ? <p className="cap-danger" role="alert">{error}</p> : null}
      {notice ? <p className="cap-muted" role="status">{notice}</p> : null}
      <Dialog open={active && open} onClose={() => setOpen(false)} title={t("cap.ctx.taskPreviewTitle")}
        size="lg" className="ctx-task-dialog">
        <div className="capability-panel">
          <AssemblyPreviewPanel
            t={t} preview={preview.data} loading={preview.loading} error={preview.error}
            taskTitle={task?.title ?? related.selectedTaskId}
            projectName={projects.find((item) => item.id === previewProject)?.name ?? previewProject ?? null}
            onRun={refresh}
          />
        </div>
      </Dialog>
    </>
  );
}
