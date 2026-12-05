import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../../../components/ui";
import type { ArcDeletionKind } from "./arcIpc";
import { novelArcDeletePreview } from "./ipc";
import { errorText } from "./shared";

export type ArcDeletion = {
  projectId: string;
  kind: ArcDeletionKind;
  id: string;
  label: string;
  revision: number;
  previewHash: string;
  arcNodes: number;
};

export function useArcDeletion(projectId: string, setError: (message: string | null) => void) {
  const [pending, setPending] = useState<ArcDeletion | null>(null);
  const requestId = useRef(0);
  useEffect(() => {
    setPending(null);
    return () => { requestId.current += 1; };
  }, [projectId]);

  function cancel() {
    requestId.current += 1;
    setPending(null);
  }

  async function preview(kind: ArcDeletionKind, id: string) {
    cancel();
    const currentRequest = requestId.current;
    setError(null);
    try {
      const result = await novelArcDeletePreview(projectId, kind, id);
      if (requestId.current !== currentRequest) return;
      const label = kind === "relation-stage" ? result?.target?.label : result?.target?.title;
      if (!label || result.projectId !== projectId || result.target.id !== id || !result.previewHash
        || !Number.isSafeInteger(result.target.revision) || !Number.isSafeInteger(result.impact?.arcNodes)) {
        throw new Error("删除预览无效，请重新读取后再试");
      }
      setPending({ projectId, kind, id, label, revision: result.target.revision, previewHash: result.previewHash, arcNodes: result.impact.arcNodes });
    } catch (error) {
      if (requestId.current === currentRequest) setError(`无法读取删除影响：${errorText(error)}`);
    }
  }

  return { target: pending?.projectId === projectId ? pending : null, cancel, preview };
}

const copy = {
  arc: { title: "删除人物弧光？", confirmLabel: "删除弧光", impact: "人物档案与章节出场引用将保留。" },
  "arc-node": { title: "删除弧光节点？", confirmLabel: "删除节点", impact: "所属弧光及已关联的章节、场景与事件将保留。" },
  "relation-stage": { title: "删除关系阶段？", confirmLabel: "删除阶段", impact: "所属人物关系、章节、场景与时间事件将保留。" },
};

export function ArcDeletionDialog({ target, onCancel, onConfirm }: {
  target: ArcDeletion | null;
  onCancel: () => void;
  onConfirm: (target: ArcDeletion) => void;
}) {
  if (!target) return null;
  const { title, confirmLabel, impact } = copy[target.kind];
  const children = target.kind === "arc" ? `及其 ${target.arcNodes} 个弧光节点` : "";
  return (
    <ConfirmDialog open title={title} danger confirmLabel={confirmLabel}
      detail={`“${target.label}”${children}将删除。${impact}`}
      onCancel={onCancel} onConfirm={() => onConfirm(target)} />
  );
}
