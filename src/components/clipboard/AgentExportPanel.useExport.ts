//! 从 AgentExportPanel 拆出的状态与副作用 hook：Agent 列表探测、导出预览/确认/复制的
//! 代际与在途请求管理，以及面板内全部展示态。
//! 副作用的建立时机、依赖数组、alive 守卫与 cleanup 顺序与原组件保持一致；
//! 本 hook 不渲染任何 JSX，动作结果通过返回的状态与回调交给主组件编排。

import { useEffect, useRef, useState } from "react";
import {
  clipboardAgentTargets,
  clipboardExportForAgent,
  clipboardExportPreview,
  type AgentClipboardTarget,
  type ClipboardExportPreview,
  type ExportPackage,
} from "../../lib/bridge";
import { copyText } from "../../lib/clipboard";
import { errorMessage } from "../../lib/errors";
import { useUiStore } from "../../store/useUiStore";

export interface AgentExportPanelProps {
  targetType: "item" | "group";
  targetId: string;
  taskId?: string | null;
}

export function useExportPanel({ targetType, targetId, taskId }: AgentExportPanelProps) {
  const showToast = useUiStore((s) => s.showToast);
  const [open, setOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [expandedAgent, setExpandedAgent] = useState<string | null>(null);
  const [targets, setTargets] = useState<AgentClipboardTarget[] | null>(null);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [pkg, setPkg] = useState<ExportPackage | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ClipboardExportPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [probedAt, setProbedAt] = useState<number | null>(null);
  const [probedCached, setProbedCached] = useState(false);
  const aliveRef = useRef(true);
  const probingRef = useRef(false);
  // 当前上下文的代际：切换条目/分组或关闭面板时递增。
  // 异步回调用发起时捕获的代际比对，只有代际未变才允许写回界面。
  const contextVersionRef = useRef(0);
  // 当前代际内已发起的预览/导出（同上下文连点只允许一个在途请求）。
  const pendingPreviewRef = useRef<number | null>(null);
  const pendingExportRef = useRef<number | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // 切换条目/分组后不能沿用上一次的导出结果、确认框与展开状态。
  useEffect(() => {
    contextVersionRef.current += 1;
    pendingPreviewRef.current = null;
    pendingExportRef.current = null;
    setOpen(false);
    setNoteOpen(false);
    setAgentsOpen(false);
    setExpandedAgent(null);
    setPkg(null);
    setExportError(null);
    setPreview(null);
    setPreviewing(false);
    setBusy(false);
  }, [targetType, targetId, taskId]);

  function handlePanelToggle(next: boolean) {
    // 关闭即视为当前上下文作废：在途预览/导出/复制回调的结果都会被丢弃。
    // 注意这只丢弃前端结果，不会取消后端已开始的导出，也不会删除已生成的文件。
    contextVersionRef.current += 1;
    pendingPreviewRef.current = null;
    pendingExportRef.current = null;
    setOpen(next);
    setPreviewing(false);
    setBusy(false);
    setPreview(null);
    if (!next) {
      // 重开面板时不展示旧的导出成功状态，技术说明与兼容详情也回到默认收起。
      setPkg(null);
      setExportError(null);
      setNoteOpen(false);
      setAgentsOpen(false);
      setExpandedAgent(null);
    }
  }

  async function loadTargets(force: boolean) {
    if (probingRef.current) return;
    probingRef.current = true;
    setProbing(true);
    setTargetsError(null);
    try {
      const snapshot = await clipboardAgentTargets(force);
      if (!aliveRef.current) return;
      setTargets(snapshot.targets);
      // `probed_at_ms` 是后端快照的真实扫描时间；cached 表示本次只是读到 5 分钟内的旧快照，
      // 不能用「前端收到响应的时间」冒充扫描时间。
      setProbedAt(snapshot.probed_at_ms);
      setProbedCached(snapshot.cached);
      setExpandedAgent((prev) =>
        prev && snapshot.targets.some((t) => t.source_id === prev) ? prev : null,
      );
    } catch (e) {
      // 失败时保留最近一次有效列表与时间，错误单独展示，避免把旧数据说成刚探测。
      if (!aliveRef.current) return;
      setTargetsError(errorMessage(e));
    } finally {
      probingRef.current = false;
      if (aliveRef.current) setProbing(false);
    }
  }

  function handleAgentsToggle(next: boolean) {
    setAgentsOpen(next);
    if (!next) {
      setExpandedAgent(null);
      return;
    }
    if (targets === null && !probingRef.current) void loadTargets(false);
  }

  async function onExport() {
    const version = contextVersionRef.current;
    // 同一上下文连点只发一次预览；确认框已打开时不再重复请求。
    if (pendingPreviewRef.current === version || preview !== null || busy) return;
    pendingPreviewRef.current = version;
    setPreviewing(true);
    setExportError(null);
    setPkg(null);
    try {
      const result = await clipboardExportPreview(targetType, targetId, taskId ?? null);
      // 只丢弃过期响应：预览不创建文件，也不会改变后端状态。
      if (!aliveRef.current || version !== contextVersionRef.current) return;
      setPreview(result);
    } catch (e) {
      if (!aliveRef.current || version !== contextVersionRef.current) return;
      setExportError(errorMessage(e));
    } finally {
      if (pendingPreviewRef.current === version) pendingPreviewRef.current = null;
      if (aliveRef.current && version === contextVersionRef.current) setPreviewing(false);
    }
  }

  function cancelExport() {
    if (busy) return;
    setPreview(null);
    setExportError(null);
  }

  async function confirmExport() {
    const pending = preview;
    if (!pending || busy) return;
    const version = contextVersionRef.current;
    if (pendingExportRef.current === version) return;
    pendingExportRef.current = version;
    setBusy(true);
    setExportError(null);
    setPkg(null);
    try {
      const result = await clipboardExportForAgent(
        targetType,
        targetId,
        taskId ?? null,
        pending.confirmationToken,
      );
      // 这里只是「忽略异步结果」：后端导出任务已在独立线程完成并留下文件，不会中断或删除。
      // 只有代际仍属于当前上下文时才写回；否则旧结果不得覆盖新目标，也不得弹提示。
      if (!aliveRef.current || version !== contextVersionRef.current) return;
      setPkg(result);
      setPreview(null);
      showToast(`已导出 ${result.item_count} 项到本地文件（未发送）`, { kind: "success" });
    } catch (e) {
      if (!aliveRef.current || version !== contextVersionRef.current) return;
      // token 已消费或已过期，失败后必须重新预览并确认。
      setPreview(null);
      setExportError(errorMessage(e));
    } finally {
      if (pendingExportRef.current === version) pendingExportRef.current = null;
      if (aliveRef.current && version === contextVersionRef.current) setBusy(false);
    }
  }

  async function onCopyPath(path: string) {
    const version = contextVersionRef.current;
    const ok = await copyText(path);
    // 上下文已切换/面板已关闭/组件已卸载：只丢弃提示，不重试也不写回。
    if (!aliveRef.current || version !== contextVersionRef.current) return;
    showToast(ok ? "路径已复制" : `路径：${path}`, { kind: ok ? "success" : "info" });
  }

  return {
    open,
    setOpen,
    noteOpen,
    setNoteOpen,
    agentsOpen,
    setAgentsOpen,
    expandedAgent,
    setExpandedAgent,
    targets,
    targetsError,
    probing,
    pkg,
    exportError,
    preview,
    previewing,
    busy,
    probedAt,
    probedCached,
    handlePanelToggle,
    handleAgentsToggle,
    loadTargets,
    onExport,
    cancelExport,
    confirmExport,
    onCopyPath,
  };
}
