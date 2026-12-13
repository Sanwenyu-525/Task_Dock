//! 顶部工具栏：文件/回收站切换、作用域、模板快捷入口与三组动作。
//! 只做展示与转发，状态与动作仍由面板持有。

import {
  Archive,
  ChevronDown,
  Columns2,
  Columns3,
  Eye,
  FolderPlus,
  FolderTree,
  LayoutGrid,
  LayoutPanelTop,
  MoreHorizontal,
  Rows2,
  Square,
} from "lucide-react";
import type { WorkspaceProject } from "../../../lib/bridge";
import type { DropdownMenuItem } from "../../ui/DropdownMenu";
import DropdownMenu from "../../ui/DropdownMenu";
import SplitButton from "../../ui/SplitButton";
import type { useLocale } from "../../../hooks/useLocale";
import FilesWorkspaceToolbar from "../FilesWorkspaceToolbar";
import TrashDropTarget from "../TrashDropTarget";
import type { OpenFolderMode } from "./panelTypes";
import type { usePanelHydration } from "./usePanelHydration";

type Hydration = ReturnType<typeof usePanelHydration>;

export interface PanelToolbarProps {
  source: "files" | "recycle";
  project: WorkspaceProject | null;
  projectScoped: boolean;
  onSource: (source: "files" | "recycle") => void;
  onScope: (scope: "project" | "global") => void;
  persisted: Hydration["persisted"];
  quickTemplates: Hydration["quickTemplates"];
  remainingTemplates: Hydration["remainingTemplates"];
  templateMenuItem: (tpl: { id: string; name: string }) => DropdownMenuItem;
  setTemplatePending: (value: { id: string; name: string } | null) => void;
  t: ReturnType<typeof useLocale>["t"];
  browseFolder: (paneId: string, mode: OpenFolderMode, fromDialog?: boolean) => Promise<void>;
  activePaneId: string;
  pickBusy: boolean;
  setFolderPath: (value: string) => void;
  setPickError: (value: string | null) => void;
  setOpenFolder: (value: { paneId: string; mode: OpenFolderMode } | null) => void;
  setWorkspaceFoldersOpen: (value: boolean) => void;
  selectedPaths: readonly string[];
  addSelectedToTray: () => Promise<void>;
  applyLayoutPreset: (preset: string) => void;
  layoutBtnRef: { current: HTMLButtonElement | null };
  layoutOpen: boolean;
  setDrawerAnchor: (value: "toolbar" | "more") => void;
  setLayoutOpen: (updater: (open: boolean) => boolean) => void;
  previewPaneOpen: boolean;
  togglePreviewPane: () => void;
  moreBtnRef: { current: HTMLButtonElement | null };
  moreItems: DropdownMenuItem[];
}

export function PanelToolbar({
  source,
  project,
  projectScoped,
  onSource,
  onScope,
  persisted,
  quickTemplates,
  remainingTemplates,
  templateMenuItem,
  setTemplatePending,
  t,
  browseFolder,
  activePaneId,
  pickBusy,
  setFolderPath,
  setPickError,
  setOpenFolder,
  setWorkspaceFoldersOpen,
  selectedPaths,
  addSelectedToTray,
  applyLayoutPreset,
  layoutBtnRef,
  layoutOpen,
  setDrawerAnchor,
  setLayoutOpen,
  previewPaneOpen,
  togglePreviewPane,
  moreBtnRef,
  moreItems,
}: PanelToolbarProps) {
  return (
    <FilesWorkspaceToolbar source={source} project={project} projectScoped={projectScoped} onSource={onSource} onScope={onScope}>
      {/* 垃圾桶拖放落点紧邻「文件/回收站」导航（架构 §2.5.4）；打开回收站
          由上面的 Tabs 负责，组件只承担拖放删除语义。回收站数据源下没有文件拖拽。 */}
      {source === "files" && <TrashDropTarget enabled />}

      {/* 已保存布局模板的快捷入口：紧邻「文件 / 回收站」切换右侧，不新增工具栏行。
          最近使用优先取前 2 个；其余走紧凑菜单；无模板时整块不渲染（无空白占位）。 */}
      {persisted.templates.length > 0 && (
        <div className="fw-quick-templates" role="group" aria-label={t("fw.toolbar.templates")}>
          {quickTemplates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              className="btn sm fw-quick-template"
              data-tip={tpl.name}
              onClick={() => setTemplatePending({ id: tpl.id, name: tpl.name })}
            >
              <LayoutGrid size={13} aria-hidden="true" />
              <span className="fw-quick-template-name">{tpl.name}</span>
            </button>
          ))}
          {remainingTemplates.length > 0 && (
            <DropdownMenu
              menuLabel={t("fw.toolbar.templates")}
              placement="bottom-start"
              trigger={({ ref, expanded, onClick, onKeyDown }) => (
                <button
                  ref={ref}
                  type="button"
                  className="fw-icon-btn fw-quick-template-more"
                  aria-haspopup="menu"
                  aria-expanded={expanded}
                  aria-label={t("fw.toolbar.templates")}
                  data-tip={t("fw.toolbar.templates")}
                  onClick={onClick}
                  onKeyDown={onKeyDown}
                >
                  <ChevronDown size={14} aria-hidden="true" />
                </button>
              )}
              items={remainingTemplates.map(templateMenuItem)}
            />
          )}
          {/* 窄内容区：快捷按钮与其余菜单收纳为单个「模板」图标菜单（CSS 控制显隐）。 */}
          <DropdownMenu
            menuLabel={t("fw.toolbar.templates")}
            placement="bottom-start"
            trigger={({ ref, expanded, onClick, onKeyDown }) => (
              <button
                ref={ref}
                type="button"
                className="fw-icon-btn fw-quick-template-compact"
                aria-haspopup="menu"
                aria-expanded={expanded}
                aria-label={t("fw.toolbar.templates")}
                data-tip={t("fw.toolbar.templates")}
                onClick={onClick}
                onKeyDown={onKeyDown}
              >
                <LayoutPanelTop size={14} aria-hidden="true" />
              </button>
            )}
            items={persisted.templates.map(templateMenuItem)}
          />
        </div>
      )}

      <div className="fw-toolbar-actions">
        {/* 文件操作组：打开文件夹 / 加入工作篮 / 撤销 / 重做 */}
        <div className="fw-toolbar-group fw-toolbar-group--files">
        {/* 主操作：系统文件夹选择器 → 当前窗格新标签；右侧菜单切换打开方式。
            统一使用全局 SplitButton，与其它工具栏的主操作 + 更多菜单保持同构。 */}
        <SplitButton
          label={t("fw.toolbar.addFolder")}
          icon={<FolderPlus size={13} aria-hidden="true" />}
          quickAriaLabel={t("fw.toolbar.addFolder")}
          quickTip={t("fw.toolbar.addFolder")}
          onQuickAction={() => void browseFolder(activePaneId, "newTab")}
          disabled={pickBusy}
          menuItems={[
            { key: "replace", label: t("fw.openMode.replace"), onSelect: () => void browseFolder(activePaneId, "replace") },
            { key: "left", label: t("fw.openMode.left"), onSelect: () => void browseFolder(activePaneId, "left") },
            { key: "right", label: t("fw.openMode.right"), onSelect: () => void browseFolder(activePaneId, "right") },
            { key: "top", label: t("fw.openMode.top"), onSelect: () => void browseFolder(activePaneId, "top") },
            { key: "bottom", label: t("fw.openMode.bottom"), onSelect: () => void browseFolder(activePaneId, "bottom") },
            { key: "sep", separator: true },
            {
              key: "path",
              label: t("fw.openMode.byPath"),
              onSelect: () => {
                setFolderPath("");
                setPickError(null);
                setOpenFolder({ paneId: activePaneId, mode: "newTab" });
              },
            },
          ]}
          menuAriaLabel={t("fw.toolbar.openMode")}
          menuLabel={t("fw.toolbar.openMode")}
          menuTip={t("fw.toolbar.openMode")}
          menuPlacement="bottom-start"
          labelClassName="fw-btn-label"
        />

        <button
          type="button"
          className="btn sm"
          data-tip={t("fw.folders.subtitle")}
          onClick={() => setWorkspaceFoldersOpen(true)}
        >
          <FolderTree size={13} aria-hidden="true" />
          <span className="fw-btn-label">{t("fw.folders.title")}</span>
        </button>

        {/* 跨模块入口：把当前选中项作为引用加入工作篮，不复制文件。 */}
        <button
          type="button"
          className="btn sm"
          disabled={selectedPaths.length === 0}
          data-tip="把当前窗格选中的文件/目录引用加入全局工作篮"
          onClick={() => void addSelectedToTray()}
        >
          <Archive size={13} aria-hidden="true" />
          <span className="fw-btn-label">加入工作篮</span>
        </button>

        {/* 布局撤销/重做常驻约 60px，且无历史时两个按钮都 disabled；统一收进「更多」菜单
            （菜单项保留 `undoCount/redoCount` 禁用态），工具栏不再保留空占位。 */}
        </div>

        {/* 布局操作组：当前布局 / 布局模板；「保存为布局模板」只在更多菜单和抽屉内，
            避免宽窗也重复占一条工具栏。 */}
        <div className="fw-toolbar-group fw-toolbar-group--layout" role="group" aria-label={t("fw.toolbar.layout")}>
        <DropdownMenu
          menuLabel={t("fw.layout.menu")}
          placement="bottom-start"
          trigger={({ ref, expanded, onClick, onKeyDown }) => (
            <button
              ref={ref}
              type="button"
              className="btn sm"
              aria-label={t("fw.toolbar.layout")}
              data-tip={t("fw.toolbar.layout")}
              aria-haspopup="menu"
              aria-expanded={expanded}
              onClick={onClick}
              onKeyDown={onKeyDown}
            >
              <LayoutGrid size={13} aria-hidden="true" />
              <span className="fw-btn-label">{t("fw.toolbar.layout")}</span>
            </button>
          )}
          items={[
            { key: "single", label: t("fw.preset.single"), icon: <Square size={13} />, onSelect: () => applyLayoutPreset("single") },
            { key: "leftRight", label: t("fw.preset.leftRight"), icon: <Columns2 size={13} />, onSelect: () => applyLayoutPreset("leftRight") },
            { key: "topBottom", label: t("fw.preset.topBottom"), icon: <Rows2 size={13} />, onSelect: () => applyLayoutPreset("topBottom") },
            { key: "threeLeft", label: t("fw.preset.three"), icon: <Columns3 size={13} />, onSelect: () => applyLayoutPreset("threeLeft") },
            { key: "quad", label: t("fw.preset.quad"), icon: <LayoutGrid size={13} />, onSelect: () => applyLayoutPreset("quad") },
          ]}
        />

        <button
          ref={layoutBtnRef}
          type="button"
          className={`btn sm fw-hide-narrow${layoutOpen ? " is-on" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={layoutOpen}
          onClick={(e) => {
            e.stopPropagation();
            setDrawerAnchor("toolbar");
            setLayoutOpen((v) => !v);
          }}
        >
          <LayoutPanelTop size={13} aria-hidden="true" />
          {t("fw.toolbar.templates")}
        </button>

        {/* 右侧文件检查器（预览 / 详细信息）：与 Alt+P 同一动作。 */}
        <button
          type="button"
          className={`btn sm fw-preview-toggle${previewPaneOpen ? " is-on" : ""}`}
          aria-pressed={previewPaneOpen}
          aria-controls={previewPaneOpen ? "fw-preview-pane" : undefined}
          data-tip={t("fw.inspector.toggleTip")}
          onClick={togglePreviewPane}
        >
          <Eye size={13} aria-hidden="true" />
          <span className="fw-btn-label">{t("fw.inspector.toggle")}</span>
        </button>
        </div>

        {/* 其他组：低频操作；窄窗被收纳的模板/存为模板/撤销重做在此兜底 */}
        <div className="fw-toolbar-group fw-toolbar-group--more">
        <DropdownMenu
          menuLabel={t("fw.toolbar.more")}
          placement="bottom-end"
          trigger={({ ref, expanded, onClick, onKeyDown }) => (
            <button
              ref={(el) => {
                ref(el);
                moreBtnRef.current = el as HTMLButtonElement | null;
              }}
              type="button"
              className="fw-icon-btn"
              aria-haspopup="menu"
              aria-expanded={expanded}
              aria-label={t("fw.toolbar.more")}
              onClick={onClick}
              onKeyDown={onKeyDown}
            >
              <MoreHorizontal size={15} aria-hidden="true" />
            </button>
          )}
          items={moreItems}
        />
        </div>
      </div>
    </FilesWorkspaceToolbar>
  );
}
