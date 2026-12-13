import { useRef, useState } from "react";
import { FolderKanban, Trash2 } from "lucide-react";
import { ConfirmDialog } from "../../components/ui";
import { errorMessage } from "../../lib/errors";

export interface ProjectSettingsLifecycleProps {
  projectName: string;
  archived: boolean;
  onArchive: () => Promise<boolean>;
  onRestore: () => Promise<boolean>;
  onDelete: () => Promise<boolean>;
}

type Confirmation = "archive" | "restore" | "delete-impact" | "delete-final";

export function ProjectSettingsLifecycle({
  projectName, archived, onArchive, onRestore, onDelete,
}: ProjectSettingsLifecycleProps) {
  const [step, setStep] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const submitting = useRef(false);

  function open(next: Confirmation | null) {
    if (submitting.current) return;
    setFailure(null);
    setStep(next);
  }

  async function confirm() {
    if (!step || submitting.current) return;
    if (step === "delete-impact") {
      open("delete-final");
      return;
    }
    if ((step === "archive" && archived) || (step === "restore" && !archived)) {
      open(null);
      return;
    }
    submitting.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const action = step === "archive" ? onArchive : step === "restore" ? onRestore : onDelete;
      if (await action()) setStep(null);
      else setFailure("操作未完成，请核对后重试。");
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const title = step === "archive" ? "归档项目？" : step === "restore" ? "恢复项目？"
    : step === "delete-impact" ? "查看删除影响" : "永久删除项目？";
  const confirmLabel = step === "archive" ? "确认归档" : step === "restore" ? "确认恢复"
    : step === "delete-impact" ? "继续确认" : "永久删除";

  return (
    <section className="ws-card ws-settings-danger" aria-label="项目生命周期" data-mode="editable">
      <header className="ws-card-head">
        <div className="ws-settings-info-title">
          <h3>项目生命周期</h3>
          <span className="ws-meta">归档、恢复或永久删除当前项目。</span>
        </div>
      </header>
      <div className="ws-settings-danger-grid">
        <div className="ws-settings-danger-item">
          <span className="ws-settings-danger-icon" aria-hidden="true"><FolderKanban size={17} /></span>
          <div className="ws-settings-danger-copy">
            <strong>{archived ? "恢复项目" : "归档项目"}</strong>
            <p>{archived ? "恢复项目编辑权限，不改变计划执行状态。"
              : "将项目设为只读，保留项目记录和外部文件，可随时恢复。"}</p>
          </div>
          <button type="button" className="ws-btn" disabled={busy} onClick={() => open(archived ? "restore" : "archive")}>
            <FolderKanban size={12} aria-hidden="true" />{archived ? "恢复为进行中" : "归档项目"}
          </button>
        </div>
        <div className="ws-settings-danger-item" data-tone="danger">
          <span className="ws-settings-danger-icon" aria-hidden="true"><Trash2 size={17} /></span>
          <div className="ws-settings-danger-copy">
            <strong>永久删除项目</strong>
            <p>删除项目记录和自有计划数据，解除共享资源关联；保留外部原始文件和仓库。</p>
          </div>
          <button type="button" className="ws-btn ws-btn-danger" disabled={busy} onClick={() => open("delete-impact")}>
            <Trash2 size={12} aria-hidden="true" />删除项目
          </button>
        </div>
      </div>
      <ConfirmDialog key={step} open={step !== null} title={title} confirmLabel={confirmLabel}
        danger={step === "delete-final"} busy={busy}
        onCancel={() => open(null)} onConfirm={() => void confirm()}
        detail={<>
          <p>项目：<strong>{projectName}</strong></p>
          {step === "archive" && <p>归档后项目只读，项目与外部文件仍保留，计划执行状态不变。</p>}
          {step === "restore" && <p>恢复后可继续编辑项目，计划执行状态不变。</p>}
          {step === "delete-impact" && <>
            <p>将删除项目记录及其自有计划和项目数据，解除全局任务、知识库和共享资源的项目关联。</p>
            <p>保留全局任务、知识库和共享资源本体、外部原始文件及仓库。此步不会删除项目。</p>
          </>}
          {step === "delete-final" && <p>永久删除不可撤销。请确认只删除上述项目及其自有项目数据。</p>}
          {failure && <p role="alert">{failure}</p>}
        </>}
      />
    </section>
  );
}

export default ProjectSettingsLifecycle;

