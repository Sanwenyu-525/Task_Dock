//! 布局抽屉（非侵入 Popover）：预设、布局编辑、收纳标签与我的模板。
//! 只负责展示与转发回调，状态所有权仍在面板。

import { Check, FolderOpen, LayoutGrid, PenLine, Plus, Redo2, Undo2 } from "lucide-react";
import Popover from "../../ui/Popover";
import type { useLocale } from "../../../hooks/useLocale";
import { LAYOUT_PRESETS } from "../../../lib/filesWorkspace/model";
import { basename } from "../../../lib/filesWorkspace/pathUtils";
import type { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import type { usePanelHydration } from "./usePanelHydration";

type PopoverProps = React.ComponentProps<typeof Popover>;
type StashedTab = ReturnType<typeof useFilesWorkspaceStore.getState>["stashed"][number];
type PersistedTemplates = ReturnType<typeof usePanelHydration>["persisted"];

export interface LayoutDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: PopoverProps["anchorRef"];
  positionOverride: PopoverProps["positionOverride"];
  t: ReturnType<typeof useLocale>["t"];
  store: typeof useFilesWorkspaceStore;
  showToast: (message: string, options?: { kind?: "info" | "success" | "warning" | "error" }) => void;
  layoutEditMode: boolean;
  undoCount: number;
  redoCount: number;
  stashed: readonly StashedTab[];
  persisted: PersistedTemplates;
  applyLayoutPreset: (preset: string) => void;
  setTemplatePending: (value: { id: string; name: string } | null) => void;
  setSaveTemplateOpen: (value: boolean) => void;
}

export function LayoutDrawer({
  open,
  onOpenChange,
  anchorRef,
  positionOverride,
  t,
  store,
  showToast,
  layoutEditMode,
  undoCount,
  redoCount,
  stashed,
  persisted,
  applyLayoutPreset,
  setTemplatePending,
  setSaveTemplateOpen,
}: LayoutDrawerProps) {
  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      anchorRef={anchorRef}
      positionOverride={positionOverride}
      placement="bottom-end"
      className="fw-layout-pop"
      role="dialog"
    >
      <div className="fw-layout-drawer" onPointerDown={(e) => e.stopPropagation()}>
        <div className="fw-drawer-section">
          <h3 className="fw-drawer-title">{t("fw.layout.presets")}</h3>
          <p className="fw-drawer-hint">{t("fw.layout.presetsHint")}</p>
          <div className="fw-preset-grid">
            {Object.values(LAYOUT_PRESETS).map((preset) => (
              <button key={preset.id} type="button" className="fw-preset-item" onClick={() => applyLayoutPreset(preset.id)}>
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="fw-drawer-section">
          <h3 className="fw-drawer-title">{t("fw.layout.editSection")}</h3>
          <p className="fw-drawer-hint">{t("fw.layout.editHint")}</p>
          <div className="fw-drawer-actions">
            <button
              type="button"
              className={`btn sm${layoutEditMode ? " primary" : ""}`}
              onClick={() => store.getState().setLayoutEditMode(!layoutEditMode)}
            >
              {layoutEditMode ? <Check size={12} aria-hidden="true" /> : <PenLine size={12} aria-hidden="true" />}
              {layoutEditMode ? t("fw.layout.exitEdit") : t("fw.layout.edit")}
            </button>
            <button type="button" className="btn sm" disabled={undoCount === 0} onClick={() => store.getState().undoLayout()}>
              <Undo2 size={12} aria-hidden="true" />
              {t("fw.layout.undo")}
            </button>
            <button type="button" className="btn sm" disabled={redoCount === 0} onClick={() => store.getState().redoLayout()}>
              <Redo2 size={12} aria-hidden="true" />
              {t("fw.layout.redo")}
            </button>
          </div>
        </div>

        {stashed.length > 0 && (
          <div className="fw-drawer-section">
            <h3 className="fw-drawer-title">
              {t("fw.layout.stashTitle")} · {stashed.length}
            </h3>
            <p className="fw-drawer-hint">{t("fw.layout.stashHint")}</p>
            <div className="fw-template-list">
              {stashed.map((item) => (
                <button
                  key={item.tabId}
                  type="button"
                  className="fw-template-item"
                  title={item.path}
                  onClick={() => {
                    const ok = store.getState().restoreStashedTab(item.tabId);
                    if (!ok) showToast(t("fw.layout.stashFull"), { kind: "warning" });
                  }}
                >
                  <FolderOpen size={13} aria-hidden="true" />
                  <span className="fw-template-name">{basename(item.path) || item.path}</span>
                  <span className="fw-stash-restore">{t("fw.layout.stashRestore")}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {persisted.templates.length > 0 && (
          <div className="fw-drawer-section">
            <h3 className="fw-drawer-title">{t("fw.layout.myTemplates")}</h3>
            <p className="fw-drawer-hint">{t("fw.layout.templatesHint")}</p>
            <div className="fw-template-list">
              {persisted.templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="fw-template-item"
                  onClick={() => setTemplatePending({ id: tpl.id, name: tpl.name })}
                >
                  <LayoutGrid size={14} aria-hidden="true" />
                  <span className="fw-template-name">{tpl.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="fw-drawer-foot">
          <button type="button" className="btn sm primary" onClick={() => setSaveTemplateOpen(true)}>
            <Plus size={12} aria-hidden="true" />
            {t("fw.layout.saveCurrent")}
          </button>
        </div>
      </div>
    </Popover>
  );
}
