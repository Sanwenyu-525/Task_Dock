//! 布局预设与模板应用：保留全部已打开目录，容量不足明确阻断，绝不截断标签。
//! 模板应用失败分「不存在（刷新列表）」与「已应用但未保存」两类，绝不显示成功。

import type { Dispatch, SetStateAction } from "react";
import { useLocale } from "../../../hooks/useLocale";
import { errorMessage } from "../../../lib/errors";
import type { normalizePersisted } from "../../../lib/filesWorkspace/persist";
import { useFilesWorkspaceStore, type ApplyTemplateResult } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";

export interface PanelLayoutActionsDeps {
  persisted: ReturnType<typeof normalizePersisted>;
  setLayoutOpen: (value: boolean) => void;
  templatePending: { id: string; name: string } | null;
  setTemplatePending: (value: { id: string; name: string } | null) => void;
  templateName: string;
  setTemplateName: (value: string) => void;
  setSaveTemplateOpen: (value: boolean) => void;
  setSettingsRevision: Dispatch<SetStateAction<number>>;
}

export function usePanelLayoutActions({
  persisted,
  setLayoutOpen,
  templatePending,
  setTemplatePending,
  templateName,
  setTemplateName,
  setSaveTemplateOpen,
  setSettingsRevision,
}: PanelLayoutActionsDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  /**
   * 应用布局预设：**保留全部已打开目录**（先收集标签 → 生成目标布局 → 稳定重分配），
   * 容量不足时阻止并给出明确反馈，绝不截断标签。
   */
  const applyLayoutPreset = (presetId: string) => {
    const result = store.getState().applyLayoutPresetPreservingTabs(presetId);
    if (!result.ok) {
      if (result.reason === "capacity") {
        showToast(t("fw.layout.capacityBlocked", { count: result.overflow }), { kind: "warning" });
      } else {
        showToast(t("fw.layout.unknownPreset"), { kind: "error" });
      }
      return;
    }
    if (!result.unchanged && result.stashedCount > 0) {
      showToast(t("fw.layout.stashed", { count: result.stashedCount }), { kind: "info" });
    }
    setLayoutOpen(false);
  };

  /**
   * 应用模板（快捷入口与模板抽屉共用同一实现）：按 store 返回结果反馈。
   * persist-failed 明确「已应用但未保存」，绝不显示成功；missing 刷新模板列表。
   */
  const applyCustomTemplate = async (templateId: string) => {
    const templates = persisted.templates.map((tpl) => ({ id: tpl.id, tree: tpl.tree, panes: tpl.panes }));
    // R13: store 已返回结构化结果并在内部完成持久化；失败必须在结果里显式说明。
    const result: ApplyTemplateResult = await store.getState().applyTemplate(templateId, templates);
    setTemplatePending(null);
    setLayoutOpen(false);
    if (!result.ok) {
      if (result.reason === "missing") {
        showToast("模板不存在或已被删除，已刷新模板列表", { kind: "warning" });
        setSettingsRevision((n) => n + 1);
        return;
      }
      showToast(`已应用模板，但${t("fw.persist.failed", { error: result.error ?? "" })}`, { kind: "error" });
      return;
    }
    // 应用会改变最近使用顺序（recentTemplates），重建列表让快捷入口跟随新顺序。
    setSettingsRevision((n) => n + 1);
    showToast(t("fw.template.applied"), { kind: "success" });
  };

  const saveCurrentTemplate = async (name: string) => {
    await store.getState().saveCurrentAsTemplate(name);
    setSettingsRevision((n) => n + 1);
  };

  const submitSaveTemplate = async () => {
    const name = templateName.trim();
    if (!name) return;
    try {
      await saveCurrentTemplate(name);
      showToast(t("fw.template.saved", { name }), { kind: "success" });
      setSaveTemplateOpen(false);
      setTemplateName("");
    } catch (e) {
      showToast(errorMessage(e), { kind: "error" });
    }
  };

  /** 模板确认：先保存当前现场再应用（用户不丢失当前工作区）。 */
  const saveThenApplyTemplate = async () => {
    if (!templatePending) return;
    const name = `${t("fw.template.autoPrefix")} ${new Date().toLocaleString()}`;
    try {
      await saveCurrentTemplate(name);
    } catch (e) {
      showToast(errorMessage(e), { kind: "error" });
      return;
    }
    await applyCustomTemplate(templatePending.id);
  };


  return {
    applyLayoutPreset,
    applyCustomTemplate,
    saveCurrentTemplate,
    submitSaveTemplate,
    saveThenApplyTemplate,
  };
}
