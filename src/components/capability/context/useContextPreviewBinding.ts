//! 装配预览与任务绑定的选择身份保护；迟到回包不得跨草稿或任务生效。
import { useEffect, useRef, useState } from "react";
import {
  capabilityContextPreview, capabilityContextTaskBindingGet, capabilityContextTaskBindingSet,
  type CapabilityAssemblyPreview, type CapabilityContextTaskBinding,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import type { ContextDraft, Translator } from "./shared";

const IDLE = { data: null as CapabilityAssemblyPreview | null, loading: false, error: null as string | null };

export function useContextPreviewBinding(t: Translator, identity: string, onError: (error: string) => void, onNotice: (notice: string) => void) {
  const [preview, setPreview] = useState(IDLE);
  const [binding, setBinding] = useState<CapabilityContextTaskBinding | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const [bindingBusy, setBindingBusy] = useState(false);
  const generation = useRef(0);
  const previewRequest = useRef(0);
  const taskRequest = useRef(0);
  const previousIdentity = useRef(identity);
  if (previousIdentity.current !== identity) {
    previousIdentity.current = identity;
    generation.current += 1;
  }
  useEffect(() => {
    setPreview(IDLE); setBinding(null); setSelectedTaskId(""); setBindingBusy(false);
  }, [identity]);
  useEffect(() => () => { generation.current += 1; }, []);

  function reset() {
    generation.current += 1;
    setPreview(IDLE); setBinding(null); setSelectedTaskId(""); setBindingBusy(false);
  }

  function clearPreview() {
    previewRequest.current += 1;
    setPreview(IDLE);
  }

  async function runPreview(profile: ContextDraft, query: string, maxChars: string) {
    const epoch = generation.current;
    const request = ++previewRequest.current;
    setPreview({ data: null, loading: true, error: null });
    try {
      const data = await capabilityContextPreview({ id: profile.id, projectId: profile.projectId || null,
        query: query.trim() || undefined, maxChars: Number(maxChars) || undefined });
      if (epoch === generation.current && request === previewRequest.current) setPreview({ data, loading: false, error: null });
    } catch (e) {
      if (epoch === generation.current && request === previewRequest.current) setPreview({ data: null, loading: false, error: t("cap.ctx.previewError", { error: errorMessage(e) }) });
    }
  }

  async function selectTask(taskId: string) {
    const epoch = generation.current;
    const request = ++taskRequest.current;
    setSelectedTaskId(taskId);
    setBindingBusy(true); setBinding(null);
    try {
      const bound = await capabilityContextTaskBindingGet(taskId);
      if (epoch === generation.current && request === taskRequest.current) setBinding(bound);
    } catch (e) { if (epoch === generation.current && request === taskRequest.current) onError(errorMessage(e)); }
    finally { if (epoch === generation.current && request === taskRequest.current) setBindingBusy(false); }
  }

  async function updateBinding(profileId: string, projectId: string | null = null) {
    if (!selectedTaskId) return false;
    const epoch = generation.current;
    const request = ++taskRequest.current;
    setBindingBusy(true);
    try {
      // 归属由后端当前任务链接与所选 Profile 核验，不能复用旧绑定的项目缓存。
      const saved = await capabilityContextTaskBindingSet(selectedTaskId, profileId, projectId);
      if (epoch !== generation.current || request !== taskRequest.current) return false;
      setBinding(profileId ? saved : null);
      onNotice(t(profileId ? "cap.ctx.bindingSaved" : "cap.ctx.bindingCleared"));
      return true;
    } catch (e) { if (epoch === generation.current && request === taskRequest.current) onError(errorMessage(e)); }
    finally { if (epoch === generation.current && request === taskRequest.current) setBindingBusy(false); }
    return false;
  }

  return { preview, binding, selectedTaskId, bindingBusy, reset, clearPreview, runPreview, selectTask,
    saveBinding: updateBinding, unbind: (projectId: string | null = null) => updateBinding("", projectId) };
}
