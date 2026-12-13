import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../components/ui";
import { workspaceProjectSave, type WorkspaceProject } from "../lib/bridge";
import { errorMessage, normalizeError } from "../lib/errors";
import { pickFolder } from "../lib/filesWorkspace/folderPicker";

type Notice = (kind: "ok" | "error" | "info", text: string) => void;
type Candidate = { project: WorkspaceProject; path: string; revision: number; epoch: number };

export function useProjectWorkFolderChange({
  project,
  onProjectsChanged,
  reload,
  onNotice,
}: {
  project: WorkspaceProject | null;
  onProjectsChanged: () => Promise<WorkspaceProject[]>;
  reload: () => Promise<void>;
  onNotice: Notice;
}) {
  const host = useRef({ project, onProjectsChanged, reload, onNotice });
  host.current = { project, onProjectsChanged, reload, onNotice };
  const epoch = useRef(0);
  const picking = useRef(false);
  const writing = useRef(false);
  const [pending, setPending] = useState<Candidate | null>(null);
  const [saving, setSaving] = useState(false);
  const projectId = project?.id;
  const editable = project?.kind === "development" && project.status !== "archived";

  useEffect(() => {
    setPending(null);
    setSaving(false);
    return () => { epoch.current += 1; };
  }, [editable, projectId]);

  function current(id: string, selectedEpoch: number) {
    const value = host.current.project;
    return epoch.current === selectedEpoch && value?.id === id && value.kind === "development" && value.status !== "archived";
  }

  async function choose() {
    if (!project || !editable || picking.current || writing.current || pending) return;
    const revision = project.revision ?? 0;
    if (!Number.isSafeInteger(revision) || revision < 1) {
      onNotice("error", "项目缺少有效版本，请重新打开项目后重试");
      return;
    }
    const selectedEpoch = epoch.current;
    picking.current = true;
    try {
      const result = await pickFolder({ title: "选择项目工作目录", defaultPath: project.rootPath || undefined });
      if (!current(project.id, selectedEpoch)) return;
      if (result.status === "ok" && result.path !== project.rootPath) {
        setPending({ project, path: result.path, revision, epoch: selectedEpoch });
      } else if (result.status === "invalid") {
        const reason = result.reason === "notFound" ? "目录不存在" : result.reason === "notDir"
          ? "选择的不是文件夹" : result.message || "无法读取目录";
        host.current.onNotice("error", "未选择工作目录：" + reason);
      }
    } catch (cause) {
      if (current(project.id, selectedEpoch)) host.current.onNotice("error", "未选择工作目录：" + errorMessage(cause));
    } finally {
      picking.current = false;
    }
  }

  async function confirm() {
    if (!pending || writing.current) return;
    const { project: original, path, revision, epoch: selectedEpoch } = pending;
    if (!current(original.id, selectedEpoch)) return;
    if (host.current.project?.revision !== revision) {
      setPending(null);
      host.current.onNotice("error", "项目已更新，未更换工作目录。请重新选择目录。");
      return;
    }
    writing.current = true;
    setSaving(true);
    try {
      try {
        await workspaceProjectSave({
          id: original.id, name: original.name, kind: original.kind, note: original.note || null,
          devProjectId: original.devProjectId, rootPath: path, expectedProjectRevision: revision,
        });
      } catch (cause) {
        if (!current(original.id, selectedEpoch)) return;
        const error = normalizeError(cause);
        if (error.category === "conflict") {
          setPending(null);
          host.current.onNotice("error", "项目已更新，未更换工作目录。请刷新项目后重试。");
        } else {
          host.current.onNotice("error", "保存工作目录失败：" + error.message);
        }
        return;
      }
      if (!current(original.id, selectedEpoch)) return;
      setPending(null);
      try {
        await host.current.onProjectsChanged();
        if (!current(original.id, selectedEpoch)) return;
        await host.current.reload();
        if (current(original.id, selectedEpoch)) host.current.onNotice("ok", "工作目录已更新");
      } catch (cause) {
        if (current(original.id, selectedEpoch)) {
          host.current.onNotice("info", "工作目录已保存，但读取最新数据失败：" + errorMessage(cause));
        }
      }
    } finally {
      writing.current = false;
      if (current(original.id, selectedEpoch)) setSaving(false);
    }
  }

  return {
    choose: editable ? choose : undefined,
    dialog: <ConfirmDialog open={!!pending && current(pending.project.id, pending.epoch)} title="更换工作目录？"
      detail={pending ? <>将工作目录更换为：<strong>{pending.path}</strong>。不会移动现有文件。</> : undefined}
      confirmLabel="保存工作目录" cancelLabel="取消" busy={saving}
      onConfirm={() => void confirm()} onCancel={() => { if (!writing.current) setPending(null); }} />,
  };
}
