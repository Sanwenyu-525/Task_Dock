//! 项目设置页：左主区 项目信息 / 项目目标资料 / 工作空间能力 / 仓库与目录配置 / 项目资源；
//! 右辅助区 工作空间配置（只读）/ 成员与权限 / 数据与安全 / 项目生命周期。
//!
//! 从 ProjectWorkspacePanel 拆出：编辑/归档/删除的状态与写操作由本组件自持有，
//! 父级只提供项目、能力声明与「保存后刷新 / 切换守卫」回调。颜色只用语义 Token。
//!
//! 2026-11-29 UI 治理：
//! - 左主区保留项目自身的资料与能力（项目信息 → 项目目标资料 → 工作空间能力 →
//!   仓库与目录配置 → 项目资源）；跨模块的只读说明与生命周期操作归入右辅助区
//!   （工作空间配置 → 成员与权限 → 数据与安全 → 项目生命周期），两列高度相近，
//!   右栏不再只剩两张卡悬空留白；
//! - 只读 / 未接入配置显式标注原因，不渲染可点击的假入口；
//! - 成员与权限：本机单用户，无账号/角色/权限接口，不摆演示成员；
//! - 项目信息编辑注册 `useModuleGuard`：字段与基线不同即视为未保存，
//!   放弃修改时恢复基线并退出编辑。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock3,
  FolderGit2,
  FolderKanban,
  FolderOpen,
  GitBranch,
  GripVertical,
  History,
  Info,
  Layers,
  Layout,
  LayoutDashboard,
  Link2,
  ListChecks,
  Package,
  Pencil,
  Pin,
  RefreshCw,
  Settings2,
  Shield,
  Target,
  Trash2,
  Users,
  type LucideIcon,
} from "lucide-react";

import { CollapsibleSection, ConfirmDialog, DatePicker, InlineDisclosure, Select, StatusBadge, WorkspaceState } from "../components/ui";
import { useProjectOperationRefresh } from "../hooks/useProjectOperationRefresh";
import { useModuleGuard } from "../lib/moduleGuard";
import type { DevProject, WorkspaceKind, WorkspaceProject } from "../lib/bridge";
import {
  planningUpdateProjectRoot,
  projectHubGetProject,
  workspaceProjectDelete,
  workspaceProjectSave,
  workspaceProjectSetStatus,
  type ProjectHubProjectSummary,
} from "../lib/bridge";
import { errorMessage, normalizeError } from "../lib/errors";
import { pickFolder } from "../lib/filesWorkspace/folderPicker";
import {
  CAPABILITY_STATE_LABEL,
  WORKSPACE_CAPABILITIES,
  WORKSPACE_LAYOUT_VERSION,
  type WorkspaceLayoutConfig,
  type WorkspaceModuleId,
  type WorkspaceProfile,
} from "../workspace/workspaceProfiles";
import { ProjectResourcesCard } from "../workspace/ProjectWorkspaceExtras";
import { KIND_OPTIONS, SETTINGS_COOP_PROCESS } from "./projectPanelText";
import { DevModuleHead } from "./creative/development/DevModuleHead";
import "./ProjectSettingsPanel.css";
import "./projectSettingsDev.css";

export interface ProjectSettingsPanelProps {
  project: WorkspaceProject;
  initialSection?: "devProject";
  onNavigateWorkbench?: () => void;
  /** 项目已归档：项目信息只读，保存/编辑入口禁用。 */
  archived: boolean;
  profile: WorkspaceProfile;
  devProjects: DevProject[];
  onNotice: (kind: "ok" | "error" | "info", text: string) => void;
  onProjectsChanged: () => Promise<WorkspaceProject[]>;
  onSelectProject: (id: string | null) => Promise<boolean> | void;
  /** 复用宿主的未保存修改守卫，必须在删除确认框打开前完成。 */
  beforeDelete?: () => Promise<boolean>;
  onRefreshDevProjects: () => Promise<void>;
  /** 保存成功后重读当前项目上下文（事项/关联/概览）。 */
  onReloadContext: () => Promise<void>;
  /** 保存返回时项目是否仍是当前项目（切走后不得改写新项目界面）。 */
  isCurrentProject: () => boolean;
  openFolder: (path: string) => Promise<void> | void;
  /** 开发设置「界面布局」卡可选布局 props；未传时按 Profile 默认顺序只读展示。 */
  layout?: WorkspaceLayoutConfig;
  onSaveLayout?: (layout: WorkspaceLayoutConfig) => Promise<unknown>;
  onOpenLayoutEditor?: () => void;
  onSwitchModule?: (module: WorkspaceModuleId) => void;
}

type RootRefreshMode = "read" | "write-recovery" | "committed";
const PROJECT_ROOT_OPERATIONS = ["project"];
const WORKSPACE_CONFIG_ROWS = [
  { icon: GitBranch, label: "自动关联 Git 分支", description: "按当前分支自动标记开发事项与构建记录", state: "未接入" },
  { icon: Package, label: "构建产物存放目录", description: "台账只登记路径与校验值，不复制产物", state: "未接入" },
  { icon: ClipboardCheck, label: "测试报告存放目录", description: "检查结果来自构建台账", state: "未接入" },
  { icon: History, label: "最大构建记录保留", description: "保留策略与清理在全局设置里维护", state: "全局设置" },
  { icon: Link2, label: "任务与开发事项联动", description: "关联任务与开发事项是两种对象，不互相替代", state: "未接入" },
] as const;

const DEV_SETTINGS_NAV = [
  { key: "info", label: "项目信息", targetId: "dev-settings-info", icon: Info },
  { key: "goal", label: "目标资料", targetId: "dev-settings-goal", icon: Target },
  { key: "cap", label: "工作空间能力", targetId: "dev-settings-cap", icon: Layers },
  { key: "repo", label: "仓库与目录配置", targetId: "dev-settings-repo", icon: FolderGit2 },
  { key: "members", label: "成员与权限", targetId: "dev-settings-members", icon: Users },
  { key: "security", label: "数据与安全", targetId: "dev-settings-security", icon: Shield },
  { key: "config", label: "界面布局", targetId: "dev-settings-config", icon: Layout },
  { key: "lifecycle", label: "项目生命周期", targetId: "dev-settings-lifecycle", icon: Archive },
] as const;

const DEV_MODULE_ICONS: Partial<Record<WorkspaceModuleId, LucideIcon>> = {
  overview: LayoutDashboard,
  projectManagement: ClipboardCheck,
  visuals: Layers,
  items: ListChecks,
  git: GitBranch,
  agents: Bot,
  builds: Package,
  links: Link2,
  settings: Settings2,
};

/** Profile 模块为底叠加已保存顺序；overview 固定首位（与 ProjectLayoutEditor 一致）。 */
function orderedDevModuleIds(
  profile: WorkspaceProfile,
  moduleOrder: readonly WorkspaceModuleId[] | undefined,
): WorkspaceModuleId[] {
  const base = profile.modules.map((module) => module.id);
  const result: WorkspaceModuleId[] = [];
  for (const id of moduleOrder ?? []) {
    if (base.includes(id) && !result.includes(id)) result.push(id);
  }
  for (const id of base) {
    if (!result.includes(id)) result.push(id);
  }
  return result.includes("overview")
    ? ["overview", ...result.filter((id) => id !== "overview")]
    : result;
}

export default function ProjectSettingsPanel({
  project,
  initialSection,
  onNavigateWorkbench,
  archived,
  profile,
  devProjects,
  onNotice,
  onProjectsChanged,
  onSelectProject,
  beforeDelete,
  onRefreshDevProjects,
  onReloadContext,
  isCurrentProject,
  openFolder,
  layout,
  onSaveLayout,
  onOpenLayoutEditor,
  onSwitchModule,
}: ProjectSettingsPanelProps) {
  const isDevelopment = profile.kind === "development";
  const [editingRevision, setEditingRevision] = useState<number | null>(null);
  const editing = editingRevision !== null;
  const [editName, setEditName] = useState("");
  const [editKind, setEditKind] = useState<WorkspaceKind>("general");
  const [editRoot, setEditRoot] = useState("");
  const [editDev, setEditDev] = useState("");
  const [editNote, setEditNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteOpening = useRef(false);
  const [busy, setBusy] = useState(false);

  // ADR-0027 §3.4：根目标资料有独立快照和事务，避免与 workspace_project_save 部分成功。
  const [rootInfo, setRootInfo] = useState<ProjectHubProjectSummary | null>(null);
  const [rootInfoLoading, setRootInfoLoading] = useState(false);
  const [rootInfoError, setRootInfoError] = useState<string | null>(null);
  const [editingRoot, setEditingRoot] = useState(false);
  const [editGoal, setEditGoal] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editTargetDate, setEditTargetDate] = useState("");
  const [rootBusy, setRootBusy] = useState(false);
  /** 目标资料保存失败的页内错误位；草稿保留，不清空。 */
  const [rootSaveError, setRootSaveError] = useState<string | null>(null);
  const [rootRecovery, setRootRecovery] = useState<RootRefreshMode>("read");
  const rootSeq = useRef(0);
  const rootLifetime = useRef(0);
  const rootWriting = useRef(false);
  const committedMinimumRevision = useRef(0);
  const rootHost = useRef({ isCurrentProject, onReloadContext, onNotice });
  rootHost.current = { isCurrentProject, onReloadContext, onNotice };

  // 归档后立刻收起编辑表单：归档期间不允许再保存项目元数据。
  useEffect(() => {
    if (archived) {
      setEditingRevision(null);
      setEditingRoot(false);
      setConfirmDelete(false);
    }
  }, [archived]);

  /** Reading a new root revision never clears an in-progress edit. */
  const loadRootInfo = useCallback(async (id: string, mode: RootRefreshMode) => {
    const seq = ++rootSeq.current;
    const current = () => seq === rootSeq.current && rootHost.current.isCurrentProject();
    setRootInfoError(null);
    setRootInfoLoading(true);
    try {
      const snapshot = await projectHubGetProject(id);
      if (!current()) return;
      if (!snapshot?.project) throw new Error("项目根快照返回为空");
      if (snapshot.project.id !== id) throw new Error("项目根快照与当前项目不一致，请重试");
      if (!Number.isSafeInteger(snapshot.project.revision) || snapshot.project.revision < 1) {
        throw new Error("项目根快照缺少有效版本，请重试");
      }
      if (mode === "committed" && snapshot.project.revision < committedMinimumRevision.current) {
        throw new Error("读回的版本早于已提交版本，请重新读取");
      }
      setRootInfo(snapshot.project);
      if (mode === "committed") {
        await rootHost.current.onReloadContext();
        if (!current()) return;
        rootHost.current.onNotice("ok", "项目目标资料已保存");
      }
      setRootRecovery("read");
    } catch (cause) {
      if (!current()) return;
      const message = errorMessage(cause);
      setRootInfoError(message);
      if (mode === "committed") {
        rootHost.current.onNotice("info", `项目目标资料已保存，但刷新失败：${message}。可重新读取。`);
      }
    } finally {
      if (current()) setRootInfoLoading(false);
    }
  }, []);

  useEffect(() => {
    rootLifetime.current += 1;
    rootWriting.current = false;
    committedMinimumRevision.current = 0;
    setRootBusy(false);
    setEditingRoot(false);
    setRootSaveError(null);
    setRootInfo(null);
    setRootRecovery("read");
    void loadRootInfo(project.id, "read");
    return () => {
      rootSeq.current += 1;
      rootLifetime.current += 1;
    };
  }, [project.id, loadRootInfo]);
  useProjectOperationRefresh(project.id, PROJECT_ROOT_OPERATIONS, () => {
    void loadRootInfo(project.id, "read");
    void onProjectsChanged().catch((cause) => onNotice("error", `刷新项目列表失败：${errorMessage(cause)}`));
  }, editing || editingRoot || busy || rootBusy || rootRecovery !== "read");

  /** 能力卡的真实状态计数（来自声明式能力清单，不写死）。 */
  const capabilityStats = useMemo(() => {
    const counts: { available: number; limited: number; planned: number; unavailable: number } = {
      available: 0,
      limited: 0,
      planned: 0,
      unavailable: 0,
    };
    for (const id of profile.capabilities) {
      const state = WORKSPACE_CAPABILITIES[id]?.state;
      if (state && state in counts) counts[state] += 1;
    }
    const needsAttention = counts.limited + counts.planned + counts.unavailable;
    return { ...counts, total: profile.capabilities.length, needsAttention };
  }, [profile.capabilities]);

  const startEdit = useCallback(() => {
    if (project.status === "archived") return onNotice("error", "项目已归档：请先恢复为进行中，再编辑项目信息");
    const revision = project.revision ?? 0;
    if (!Number.isSafeInteger(revision) || revision < 1) return onNotice("error", "项目缺少有效版本，请重新打开项目设置");
    setEditName(project.name);
    setEditKind(project.kind);
    setEditRoot(project.rootPath);
    setEditDev(project.devProjectId ?? "");
    setEditNote(project.note);
    setEditingRevision(revision);
    setConfirmDelete(false);
  }, [project, onNotice]);

  const devField = useRef<HTMLDivElement>(null);
  const openingDevProject = useRef(initialSection === "devProject" && !archived && profile.kind === "development");
  useEffect(() => {
    if (!openingDevProject.current || archived) return;
    if (!editing) {
      startEdit();
      return;
    }
    openingDevProject.current = false;
    const trigger = devField.current?.querySelector<HTMLElement>('[role="combobox"]');
    trigger?.focus({ preventScroll: true });
    trigger?.scrollIntoView?.({ block: "center" });
  }, [archived, editing, startEdit]);

  const pickEditRoot = useCallback(async () => {
    const result = await pickFolder({
      title: "选择项目工作目录",
      defaultPath: editRoot || project.rootPath || undefined,
    });
    if (result.status === "ok") {
      setEditRoot(result.path);
      return;
    }
    if (result.status === "invalid") {
      const reason =
        result.reason === "notFound"
          ? "目录不存在"
          : result.reason === "notDir"
            ? "选择的不是文件夹"
            : `无法读取目录${result.message ? `：${result.message}` : ""}`;
      onNotice("error", `未选择工作目录：${reason}`);
    }
  }, [editRoot, project, onNotice]);

  const saveEdit = useCallback(async () => {
    if (project.status === "archived") return onNotice("error", "项目已归档：请先恢复为进行中，再编辑项目信息");
    if (editingRevision === null) return;
    setBusy(true);
    try {
      await workspaceProjectSave({
        id: project.id, name: editName.trim() || project.name, kind: editKind,
        rootPath: editRoot.trim() || null, devProjectId: editDev.trim() || null,
        note: editNote.trim() || null, expectedProjectRevision: editingRevision,
      });
      await onProjectsChanged();
      if (!isCurrentProject()) {
        onNotice("info", "上一项目的修改已保存；当前已切换到其他项目");
        return;
      }
      setEditingRevision(null);
      await onReloadContext();
      if (!editingRoot) void loadRootInfo(project.id, "read");
      onNotice("ok", "项目信息已保存");
    } catch (e) {
      const error = normalizeError(e);
      if (error.category !== "conflict") return onNotice("error", `保存项目失败：${error.message}`);
      onNotice("error", "项目已在别处更新，当前填写内容已保留。取消编辑后可重新打开并读取最新版。");
      if (isCurrentProject()) await onProjectsChanged().catch((cause) => onNotice("error", `刷新项目列表失败：${errorMessage(cause)}`));
    } finally {
      setBusy(false);
    }
  }, [project, editName, editKind, editRoot, editDev, editNote, editingRevision, editingRoot, loadRootInfo, onProjectsChanged, isCurrentProject, onReloadContext, onNotice]);

  const startEditRoot = useCallback(() => {
    if (project.status === "archived") {
      onNotice("error", "项目已归档：请先恢复为进行中，再编辑项目目标资料");
      return;
    }
    const base = rootInfo;
    if (!base) {
      onNotice("error", "项目根资料尚未读取完成，请稍后重试");
      return;
    }
    setEditGoal(base.goal);
    setEditDescription(base.description);
    setEditTargetDate(base.targetDate ?? "");
    setRootSaveError(null);
    setEditingRoot(true);
  }, [project.status, rootInfo, onNotice]);

  const saveRoot = useCallback(async () => {
    if (archived || project.status === "archived") {
      onNotice("error", "项目已归档：请先恢复为进行中，再编辑项目目标资料");
      return;
    }
    const base = rootInfo;
    if (rootWriting.current || rootInfoLoading || rootRecovery !== "read") return;
    if (!base || base.id !== project.id) {
      onNotice("error", "项目根资料尚未读取完成，无法保存");
      return;
    }
    const lifetime = rootLifetime.current;
    const current = () => lifetime === rootLifetime.current && rootHost.current.isCurrentProject();
    rootWriting.current = true;
    setRootBusy(true);
    setRootSaveError(null);
    try {
      let outcome: Awaited<ReturnType<typeof planningUpdateProjectRoot>>;
      try {
        outcome = await planningUpdateProjectRoot(project.id, {
          goal: editGoal.trim(),
          description: editDescription.trim(),
          target_date: editTargetDate.trim() || null,
          expected_project_revision: base.revision,
        });
      } catch (cause) {
        if (!current()) return;
        const message = errorMessage(cause);
        setRootSaveError(message);
        setRootRecovery("write-recovery");
        onNotice("error", `保存项目目标资料失败：${message}`);
        // Never retry the write automatically. Read a fresh revision while keeping all draft fields.
        await loadRootInfo(project.id, "write-recovery");
        return;
      }

      if (!current()) {
        onNotice("info", "上一项目的目标资料已保存；当前已切换到其他项目");
        return;
      }

      // A resolved write has committed. Redisplay the returned snapshot even when
      // the independent read-back fails, but require a fresh read before any edit.
      const committed = outcome?.project;
      const validCommitted = committed?.id === project.id && Number.isSafeInteger(committed.revision)
        && committed.revision > base.revision;
      committedMinimumRevision.current = validCommitted ? committed.revision : base.revision + 1;
      setRootInfo(validCommitted ? committed : null);
      setEditingRoot(false);
      setRootRecovery("committed");
      await loadRootInfo(project.id, "committed");
    } finally {
      if (lifetime === rootLifetime.current) {
        rootWriting.current = false;
        if (current()) setRootBusy(false);
      }
    }
  }, [archived, project.id, project.status, rootInfo, rootInfoLoading, rootRecovery,
    editGoal, editDescription, editTargetDate, loadRootInfo, onNotice]);


  const rootEditDirty =
    editingRoot &&
    rootInfo !== null &&
    (editGoal !== rootInfo.goal ||
      editDescription !== rootInfo.description ||
      editTargetDate !== (rootInfo.targetDate ?? ""));

  const discardRootEdit = useCallback(() => {
    if (rootInfo) {
      setEditGoal(rootInfo.goal);
      setEditDescription(rootInfo.description);
      setEditTargetDate(rootInfo.targetDate ?? "");
    }
    setRootSaveError(null);
    setEditingRoot(false);
  }, [rootInfo]);

  const archiveToggle = useCallback(async () => {
    const next = project.status === "archived" ? "active" : "archived";
    try {
      await workspaceProjectSetStatus(project.id, next);
      await onProjectsChanged();
      onNotice("ok", next === "archived" ? "已归档（数据与外部文件不受影响）" : "已恢复为进行中");
    } catch (e) {
      onNotice("error", `${next === "archived" ? "归档" : "恢复"}失败：${errorMessage(e)}`);
    }
  }, [project, onProjectsChanged, onNotice]);

  const openDelete = useCallback(async () => {
    if (deleteOpening.current || !isCurrentProject()) return;
    const lifetime = rootLifetime.current;
    deleteOpening.current = true;
    try {
      const allowed = beforeDelete ? await beforeDelete() : true;
      if (allowed && lifetime === rootLifetime.current && isCurrentProject()) {
        setConfirmDelete(true);
      }
    } catch (error) {
      if (lifetime === rootLifetime.current && isCurrentProject()) {
        onNotice("error", `无法确认未保存修改：${errorMessage(error)}`);
      }
    } finally {
      deleteOpening.current = false;
    }
  }, [beforeDelete, isCurrentProject, onNotice]);

  const deleteProject = useCallback(async () => {
    if (!isCurrentProject()) return;
    setBusy(true);
    try {
      await workspaceProjectDelete(project.id);
      const list = await onProjectsChanged();
      if (!isCurrentProject()) return;
      const switched = await Promise.resolve(onSelectProject(list[0]?.id ?? null));
      if (switched === false) {
        onNotice("error", "项目已删除，但切换被正文保存守卫取消；请保存后重试");
        return;
      }
      setConfirmDelete(false);
      setEditingRevision(null);
      onNotice("ok", "项目已删除；外部文件、全局任务与共享资源未受影响");
    } catch (e) {
      onNotice("error", `删除项目失败：${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }, [project, onProjectsChanged, onSelectProject, onNotice, isCurrentProject]);

  /** 编辑草稿与当前项目基线是否不同：只用于模块级未保存离开保护。 */
  const editDirty =
    (editing &&
      (editName !== project.name ||
        editKind !== project.kind ||
        editRoot !== project.rootPath ||
        editDev !== (project.devProjectId ?? "") ||
        editNote !== project.note)) ||
    rootEditDirty;

  /** 用户明确放弃未保存修改：恢复基线字段并退出编辑态。 */
  function discardEdits() {
    setEditName(project.name);
    setEditKind(project.kind);
    setEditRoot(project.rootPath);
    setEditDev(project.devProjectId ?? "");
    setEditNote(project.note);
    setEditingRevision(null);
    discardRootEdit();
    setConfirmDelete(false);
  }

  useModuleGuard({
    id: `project-settings:${project.id}`,
    label: "编辑项目信息",
    dirty: editDirty,
    discard: discardEdits,
  });

  // ── 开发空间原型布局专属状态与交互（hooks 无条件声明，非开发分支不进入渲染） ──
  const devRootRef = useRef<HTMLDivElement>(null);
  const [activeNavKey, setActiveNavKey] = useState<string>("info");
  const [localModuleOrder, setLocalModuleOrder] = useState<WorkspaceModuleId[]>(() =>
    orderedDevModuleIds(profile, layout?.moduleOrder),
  );
  useEffect(() => {
    setLocalModuleOrder(orderedDevModuleIds(profile, layout?.moduleOrder));
  }, [profile, layout?.moduleOrder]);
  const [moduleLive, setModuleLive] = useState("");

  const buildDevLayoutPayload = (moduleOrder: WorkspaceModuleId[]): WorkspaceLayoutConfig => ({
    version: WORKSPACE_LAYOUT_VERSION,
    moduleOrder,
    hiddenModules: (layout?.hiddenModules ?? []).filter((id) => id !== "overview"),
    activeModule: layout?.activeModule ?? profile.defaultModule,
  });

  const moveDevModule = (id: WorkspaceModuleId, delta: number) => {
    if (!onSaveLayout || archived) return;
    const current = orderedDevModuleIds(profile, localModuleOrder);
    const index = current.indexOf(id);
    if (id === "overview" || index < 1) return;
    const target = index + delta;
    if (target < 1 || target >= current.length) return;
    const next = [...current];
    next.splice(index, 1);
    next.splice(target, 0, id);
    setLocalModuleOrder(next);
    void onSaveLayout(buildDevLayoutPayload(next));
    const label = profile.modules.find((item) => item.id === id)?.label ?? id;
    setModuleLive(`已将「${label}」移到第 ${target + 1} 位`);
  };

  const resetDevModuleOrder = () => {
    if (!onSaveLayout || archived) return;
    const next = orderedDevModuleIds(profile, profile.modules.map((item) => item.id));
    setLocalModuleOrder(next);
    void onSaveLayout(buildDevLayoutPayload(next));
    setModuleLive("已恢复默认页签顺序");
  };

  if (isDevelopment) {
    const linkedDev = devProjects.find((item) => item.id === project.devProjectId);
    const linkedDevLabel = linkedDev?.name || project.devProjectName || project.devProjectId || "";
    const hiddenSet = new Set(layout?.hiddenModules ?? []);
    const moduleById = new Map(profile.modules.map((item) => [item.id, item]));

    return (
      <div className="ws-settings-page ws-settings-page-dev" ref={devRootRef}>
        <DevModuleHead title="设置" />
        <div className="ws-settings-dev-proto" aria-busy={busy}>
          <aside className="ws-card ws-settings-dev-sidenav" aria-label="设置导航">
            <header className="ws-card-head ws-settings-dev-sidenav-head">
              <h3>
                <Settings2 size={15} aria-hidden="true" />
                设置
              </h3>
            </header>
            <div className="ws-settings-dev-nav-list">
              {DEV_SETTINGS_NAV.map((item) => {
                const Icon = item.icon;
                const active = activeNavKey === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className="ws-settings-dev-nav-btn"
                    data-active={active ? "true" : undefined}
                    aria-current={active ? "location" : undefined}
                    onClick={() => {
                      setActiveNavKey(item.key);
                      const target = devRootRef.current?.querySelector<HTMLElement>(`#${item.targetId}`);
                      target?.scrollIntoView?.({ block: "start" });
                    }}
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="set-nav-summary">
              <div className="ws-settings-dev-sns-label">当前工作空间</div>
              <strong className="ws-settings-dev-sns-name">{project.name}</strong>
              <div className="ws-settings-dev-sns-dir">{project.rootPath || "未设置工作目录"}</div>
              <div className="ws-settings-dev-sns-chips">
                <StatusBadge tone={project.status === "archived" ? "warning" : "success"} size="sm">
                  {project.status === "archived" ? "已归档" : "进行中"}
                </StatusBadge>
                {linkedDevLabel ? <span className="ws-settings-dev-chip-outline">{linkedDevLabel}</span> : null}
                <span className="ws-settings-dev-chip-outline">本机存储</span>
              </div>
            </div>
          </aside>

          <div className="ws-settings-dev-stack">
            <section id="dev-settings-info" className="ws-card ws-settings-info ws-settings-dev-anchor">
              <header className="ws-card-head ws-settings-info-head">
                <div className="ws-settings-info-title">
                  <h3>
                    <Info size={16} aria-hidden="true" />
                    <span>项目信息</span>
                  </h3>
                  <span className="ws-meta ws-settings-dev-subtitle">
                    基础信息与关联设置；修改后用于任务、资源与{SETTINGS_COOP_PROCESS[profile.kind]}的协同。
                  </span>
                </div>
                {editing ? (
                  <div className="ws-settings-dev-head-actions">
                    <button
                      type="button"
                      className="ws-btn ws-btn-primary"
                      disabled={busy}
                      onClick={() => void saveEdit()}
                    >
                      <CheckCircle2 size={12} aria-hidden="true" /> 保存
                    </button>
                    {devProjects.length === 0 && (
                      <button type="button" className="ws-btn" onClick={() => void onRefreshDevProjects()}>
                        <RefreshCw size={12} aria-hidden="true" /> 刷新开发项目
                      </button>
                    )}
                    <button type="button" className="btn ghost ws-settings-dev-cancel" onClick={discardEdits}>
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="ws-btn ws-settings-edit"
                    onClick={startEdit}
                    disabled={archived}
                    data-tip={archived ? "项目已归档，恢复后可编辑项目信息" : undefined}
                  >
                    <Pencil size={12} aria-hidden="true" /> 编辑
                  </button>
                )}
              </header>
              {!editing ? (
                <div className="ws-settings-dev-kv">
                  <div className="ws-settings-dev-kv-item">
                    <span className="ws-settings-dev-k">项目名称</span>
                    <strong className="ws-settings-dev-v">{project.name}</strong>
                  </div>
                  <div className="ws-settings-dev-kv-item">
                    <span className="ws-settings-dev-k">项目类型</span>
                    <strong className="ws-settings-dev-v">{profile.label}</strong>
                  </div>
                  <div className="ws-settings-dev-kv-item">
                    <span className="ws-settings-dev-k">项目状态</span>
                    <span className="ws-settings-dev-v">
                      <span className="ws-settings-status" data-status={project.status}>
                        {project.status === "archived" ? "已归档" : "进行中"}
                      </span>
                    </span>
                  </div>
                  <div className="ws-settings-dev-kv-item">
                    <span className="ws-settings-dev-k">工作目录</span>
                    <div className="ws-settings-dev-v ws-settings-dev-dir">
                      {project.rootPath ? (
                        <>
                          <span className="ws-settings-dev-path" data-tip={project.rootPath}>
                            {project.rootPath}
                          </span>
                          {project.rootExists ? (
                            <button
                              type="button"
                              className="btn ghost ws-settings-inline-btn"
                              onClick={() => void openFolder(project.rootPath)}
                            >
                              <FolderOpen size={12} aria-hidden="true" /> 打开目录
                            </button>
                          ) : (
                            <span className="ws-settings-path-invalid" data-tone="warn">
                              目录不存在或不可读
                            </span>
                          )}
                        </>
                      ) : (
                        <strong>未设置</strong>
                      )}
                    </div>
                  </div>
                  <div className="ws-settings-dev-kv-item">
                    <span className="ws-settings-dev-k">关联开发项目</span>
                    <strong className="ws-settings-dev-v">{project.devProjectName ?? "未关联"}</strong>
                  </div>
                  <div className="ws-settings-dev-kv-item">
                    <span className="ws-settings-dev-k">概要</span>
                    {project.note ? (
                      <p className="ws-settings-dev-v ws-settings-dev-note">{project.note}</p>
                    ) : (
                      <span className="ws-settings-dev-v ws-settings-dev-muted">未填写备注。</span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="ws-settings-dev-form-grid">
                  <label className="ws-settings-field">
                    <span className="ws-meta">项目名称</span>
                    <input
                      className="ws-input"
                      value={editName}
                      placeholder="例如：雾河渡口"
                      aria-label="项目名称"
                      onChange={(e) => setEditName(e.target.value)}
                    />
                  </label>
                  <div className="ws-settings-field">
                    <span className="ws-meta">工作空间类型</span>
                    <Select
                      value={editKind}
                      options={KIND_OPTIONS}
                      onChange={(v) => setEditKind(v as WorkspaceKind)}
                      block
                      ariaLabel="工作空间类型"
                    />
                  </div>
                  <div className="ws-settings-field ws-settings-dev-span2">
                    <span className="ws-meta">工作目录</span>
                    <div className="wb-path-picker">
                      <div
                        className="ws-input wb-path-value"
                        data-empty={editRoot ? "false" : "true"}
                        data-tip={editRoot || undefined}
                      >
                        {editRoot || "尚未选择目录"}
                      </div>
                      <button type="button" className="ws-btn" onClick={() => void pickEditRoot()}>
                        <FolderOpen size={12} aria-hidden="true" /> 选择目录
                      </button>
                      {editRoot && (
                        <button
                          type="button"
                          className="ws-btn"
                          aria-label="清除工作目录"
                          onClick={() => setEditRoot("")}
                        >
                          清除
                        </button>
                      )}
                    </div>
                  </div>
                  <div ref={devField} className="ws-settings-field ws-settings-dev-field ws-settings-dev-span2">
                    <span className="ws-meta">关联开发项目</span>
                    <Select
                      value={editDev}
                      options={devProjects.map((d) => ({
                        value: d.id,
                        label: `${d.name}${d.exists ? "" : "（目录失效）"}`,
                        hint: d.rootPath,
                      }))}
                      onChange={(v) => setEditDev(v)}
                      block
                      placeholder="不关联开发项目"
                      ariaLabel="关联开发项目"
                    />
                    {devProjects.length ? (
                      <div className="ws-meta">选择开发项目后保存，Git 和构建记录将从其根目录读取。</div>
                    ) : (
                      <div className="ws-meta">
                        请先在开发工作台中点「新建项目」登记仓库目录，返回这里刷新并选择。
                        {onNavigateWorkbench && (
                          <button type="button" className="ws-btn" onClick={onNavigateWorkbench}>去开发工作台</button>
                        )}
                      </div>
                    )}
                  </div>
                  <label className="ws-settings-field ws-settings-dev-span2">
                    <span className="ws-meta">备注</span>
                    <textarea
                      className="ws-textarea"
                      placeholder="补充说明（可选）"
                      aria-label="项目备注"
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                    />
                  </label>
                </div>
              )}
            </section>

            <section
              id="dev-settings-goal"
              className="ws-card ws-settings-root ws-settings-dev-anchor"
              aria-label="项目目标资料"
            >
              <header className="ws-card-head">
                <div className="ws-settings-info-title">
                  <h3>
                    <Target size={16} aria-hidden="true" />
                    <span>目标资料</span>
                  </h3>
                </div>
                {editingRoot ? (
                  <div className="ws-settings-dev-head-actions">
                    <button
                      type="button"
                      className="ws-btn ws-btn-primary"
                      disabled={archived || rootBusy || rootInfoLoading || rootRecovery !== "read"}
                      onClick={() => void saveRoot()}
                    >
                      <CheckCircle2 size={12} aria-hidden="true" /> 保存目标资料
                    </button>
                    <button type="button" className="btn ghost ws-settings-dev-cancel" disabled={rootBusy} onClick={discardRootEdit}>
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="ws-btn ws-settings-edit"
                    onClick={startEditRoot}
                    disabled={archived || rootBusy || rootInfoLoading || rootRecovery !== "read" || !rootInfo}
                    data-tip={
                      archived
                        ? "项目已归档，恢复后可编辑目标资料"
                        : rootInfoLoading
                          ? "正在读取项目根资料"
                          : undefined
                    }
                  >
                    <Pencil size={12} aria-hidden="true" /> 编辑目标资料
                  </button>
                )}
              </header>

              {rootRecovery === "committed" && rootInfoLoading && (
                <p className="ws-meta" role="status">项目目标资料已保存，正在刷新。</p>
              )}
              {rootInfoError && (
                <WorkspaceState
                  kind={rootRecovery === "committed" ? "stale-error" : "error"}
                  title={rootRecovery === "committed" ? "项目目标资料已保存，但刷新失败" : "项目目标资料读取失败"}
                  hint={rootInfoError}
                  action={
                    <button type="button" className="ws-btn" disabled={rootBusy || rootInfoLoading}
                      onClick={() => void loadRootInfo(project.id, rootRecovery)}>
                      {rootRecovery === "read" ? "重试" : "重新读取"}
                    </button>
                  }
                  testId="settings-root-load-error"
                />
              )}
              {rootInfoLoading && !rootInfo && rootRecovery === "read" ? (
                <WorkspaceState
                  kind="loading"
                  density="inline"
                  title="正在读取项目目标资料"
                  testId="settings-root-loading"
                />
              ) : !rootInfo && !editingRoot ? null : !editingRoot ? (
                <div className="ws-settings-dev-kv">
                  <div className="ws-settings-dev-kv-item">
                    <span className="ws-settings-dev-k">项目目标</span>
                    {rootInfo?.goal ? (
                      <strong className="ws-settings-dev-v">{rootInfo.goal}</strong>
                    ) : (
                      <span className="ws-settings-dev-v ws-settings-dev-muted">未填写项目目标。</span>
                    )}
                  </div>
                  <div className="ws-settings-dev-kv-item">
                    <span className="ws-settings-dev-k">目标日期</span>
                    {rootInfo?.targetDate ? (
                      <strong className="ws-settings-dev-v">{rootInfo.targetDate}</strong>
                    ) : (
                      <span className="ws-settings-dev-v ws-settings-dev-muted">未设置目标日期。</span>
                    )}
                  </div>
                  <div className="ws-settings-dev-kv-item">
                    <span className="ws-settings-dev-k">项目描述</span>
                    {rootInfo?.description ? (
                      <p className="ws-settings-dev-v ws-settings-dev-note">{rootInfo.description}</p>
                    ) : (
                      <span className="ws-settings-dev-v ws-settings-dev-muted">未填写描述。</span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="ws-settings-dev-form-grid">
                  <label className="ws-settings-field ws-settings-dev-span2">
                    <span className="ws-meta">项目目标</span>
                    <textarea
                      className="ws-textarea"
                      placeholder="例如：2026 年 6 月前完成第一卷终稿"
                      aria-label="项目目标"
                      value={editGoal}
                      disabled={rootBusy}
                      onChange={(e) => setEditGoal(e.target.value)}
                    />
                  </label>
                  <label className="ws-settings-field ws-settings-dev-span2">
                    <span className="ws-meta">项目描述</span>
                    <textarea
                      className="ws-textarea"
                      placeholder="补充项目背景、范围与交付边界"
                      aria-label="项目描述"
                      value={editDescription}
                      disabled={rootBusy}
                      onChange={(e) => setEditDescription(e.target.value)}
                    />
                  </label>
                  <div className="ws-settings-field">
                    <span className="ws-meta">目标日期</span>
                    <DatePicker
                      value={editTargetDate}
                      disabled={rootBusy}
                      onChange={setEditTargetDate}
                      ariaLabel="目标日期"
                      placeholder="未设置（YYYY-MM-DD）"
                    />
                  </div>
                  {rootSaveError ? (
                    <p className="ws-settings-form-error ws-settings-dev-span2" role="alert" data-tone="error">
                      保存失败：{rootSaveError}。当前填写内容已保留，请核对最新资料后重试。
                    </p>
                  ) : null}
                  {rootSaveError && rootInfo && rootRecovery === "read" && (
                    <div className="ws-settings-dev-span2">
                      <InlineDisclosure className="ws-meta" title="查看已重新读取的项目目标资料">
                        <dl className="ws-fact-list">
                          <div className="ws-fact"><dt>项目目标</dt><dd>{rootInfo.goal || "未填写"}</dd></div>
                          <div className="ws-fact"><dt>目标日期</dt><dd>{rootInfo.targetDate || "未设置"}</dd></div>
                          <div className="ws-fact"><dt>项目描述</dt><dd>{rootInfo.description || "未填写"}</dd></div>
                        </dl>
                      </InlineDisclosure>
                    </div>
                  )}
                  <div className="ws-meta ws-settings-dev-span2">
                    当前版本 {rootInfo?.revision ?? "—"}。如其他地方已更新，保存会暂停并保留你的草稿。
                  </div>
                </div>
              )}
            </section>

            <section
              id="dev-settings-cap"
              className="ws-card ws-settings-cap ws-settings-dev-anchor"
              aria-label="工作空间能力"
            >
              <header className="ws-card-head">
                <h3>
                  <Layers size={16} aria-hidden="true" />
                  <span>工作空间能力</span>
                </h3>
              </header>
              <div className="ws-settings-dev-cap-grid">
                {profile.capabilities.map((id) => {
                  const cap = WORKSPACE_CAPABILITIES[id];
                  return (
                    <div
                      className="ws-settings-dev-cap-item"
                      key={id}
                      data-state={cap.state}
                      data-tip={`${cap.summary}（${CAPABILITY_STATE_LABEL[cap.state]}）`}
                    >
                      <span className="ws-settings-dev-cap-icon" aria-hidden="true">
                        {cap.state === "available" ? <Check size={14} /> : <Clock3 size={14} />}
                      </span>
                      <span className="ws-settings-dev-cap-name">{cap.label}</span>
                      {cap.state !== "available" && (
                        <span className="ws-settings-dev-cap-tag">{CAPABILITY_STATE_LABEL[cap.state]}</span>
                      )}
                    </div>
                  );
                })}
              </div>
              <CollapsibleSection
                className="ws-cap-section ws-settings-cap-details"
                title="完整能力清单"
                description={`共 ${capabilityStats.total} 项能力，按声明式清单逐项列出。`}
                badge={
                  capabilityStats.needsAttention === 0
                    ? "全部可用"
                    : capabilityStats.needsAttention === capabilityStats.limited
                      ? `${capabilityStats.limited} 项受限`
                      : `${capabilityStats.needsAttention} 项非完全可用`
                }
                defaultExpanded={false}
              >
                <div className="ws-cap-list">
                  {profile.capabilities.map((id) => {
                    const cap = WORKSPACE_CAPABILITIES[id];
                    return (
                      <div className="ws-cap" key={id}>
                        <div className="ws-cap-head">
                          <strong>{cap.label}</strong>
                          <span className={`ws-badge ws-badge-${cap.state}`}>
                            {CAPABILITY_STATE_LABEL[cap.state]}
                          </span>
                        </div>
                        <div className="ws-meta">{cap.summary}</div>
                        <div className="ws-meta">实现：{cap.provider}</div>
                        {cap.condition && <div className="ws-meta">条件：{cap.condition}</div>}
                        {cap.fallback && cap.state !== "available" && (
                          <div className="ws-meta" data-tone="warn">
                            降级：{cap.fallback}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </CollapsibleSection>
            </section>

            <section
              id="dev-settings-repo"
              className="ws-card ws-settings-repos ws-settings-dev-anchor"
              aria-label="仓库与目录配置"
            >
              <header className="ws-card-head">
                <h3>
                  <FolderGit2 size={16} aria-hidden="true" />
                  <span>仓库与目录配置</span>
                </h3>
                {onSwitchModule ? (
                  <button
                    type="button"
                    className="ws-btn ws-settings-dev-btn"
                    onClick={() => onSwitchModule("git")}
                  >
                    <ArrowUpRight size={13} aria-hidden="true" /> 前往仓库与风险
                  </button>
                ) : null}
              </header>
              <p className="ws-meta" data-testid="settings-dev-extra-repos-p2b">
                在「项目信息」中编辑关联的开发项目。此处仅列出已登记的目录。
              </p>
              {devProjects.length === 0 ? (
                <div className="ws-meta">
                  尚无可选项目。请先到开发工作台登记仓库，再回到「项目信息」选择并保存。
                </div>
              ) : (
                <div className="ws-settings-repo-list">
                  {devProjects.map((repo) => (
                    <div className="ws-settings-repo-row" key={repo.id}>
                      <span className="ws-settings-repo-icon" aria-hidden="true">
                        {repo.name.slice(0, 1).toUpperCase()}
                      </span>
                      <div className="ws-settings-repo-copy">
                        <strong>
                          {repo.name}
                          {repo.id === project.devProjectId ? <span className="ws-meta">（已关联）</span> : null}
                        </strong>
                        <span className="ws-path ws-path-clamp" data-tip={repo.rootPath}>
                          {repo.rootPath}
                        </span>
                      </div>
                      <span
                        className="ws-settings-repo-branch"
                        data-tip="分支与 Worktree 状态请在「仓库与风险」查看"
                      >
                        <GitBranch size={12} aria-hidden="true" /> 分支未读取
                      </span>
                      <span className={`ws-badge ${repo.exists ? "ws-badge-available" : "ws-badge-limited"}`}>
                        {repo.exists ? "目录可用" : "目录失效"}
                      </span>
                      <button
                        type="button"
                        className="btn ghost ws-settings-inline-btn"
                        disabled={!repo.exists}
                        onClick={() => void openFolder(repo.rootPath)}
                      >
                        <FolderOpen size={12} aria-hidden="true" /> 打开目录
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="ws-meta ws-settings-dev-repo-foot">
                查看分支和 Worktree 状态，请前往「仓库与风险」。
              </div>
            </section>

            <div className="ws-settings-dev-pair">
              <section
                id="dev-settings-members"
                className="ws-card ws-settings-members ws-settings-dev-anchor"
                aria-label="成员与权限"
                data-mode="readonly"
              >
                <header className="ws-card-head">
                  <h3>
                    <Users size={16} aria-hidden="true" />
                    <span>成员与权限</span>
                  </h3>
                  <span className="ws-badge ws-badge-soft">单用户</span>
                </header>
                <div className="ws-settings-dev-member" data-testid="settings-members-single-user">
                  <span className="ws-settings-dev-avatar" aria-hidden="true">本</span>
                  <div className="ws-settings-dev-member-copy">
                    <strong>本机用户</strong>
                    <span className="ws-meta">所有者 · 本机当前用户</span>
                  </div>
                  <span className="ws-settings-dev-owner-chip">所有者</span>
                </div>
                <p className="ws-meta ws-settings-dev-member-note">
                  暂不支持成员协作；当前无法邀请成员或为其他用户分配角色与权限。
                </p>
              </section>

              <section
                id="dev-settings-security"
                className="ws-card ws-settings-security ws-settings-dev-anchor"
                aria-label="数据与安全"
                data-mode="readonly"
              >
                <header className="ws-card-head">
                  <h3>
                    <Shield size={16} aria-hidden="true" />
                    <span>数据与安全</span>
                  </h3>
                  <span className="ws-badge ws-badge-soft">本机存储</span>
                </header>
                <div className="ws-settings-dev-sec-list">
                  {[
                    ["项目数据", "事项、关联和工作空间布局保存在本机。", "本机"],
                    ["Git 探测", "只读探测，超时即降级；探测快照仅存本机，不跨机同步、不作验收依据。", "只读"],
                    ["敏感信息保护", "剪贴板管线负责排除应用与敏感过滤，日志不记录正文与完整路径。", "全局设置"],
                    ["备份与保留", "在全局设置中调整自动备份、保留天数与构建记录上限。", "全局设置"],
                  ].map(([label, desc, state]) => (
                    <div className="ws-settings-dev-sec-row" key={label}>
                      <div className="ws-settings-dev-sec-head">
                        <span className="ws-settings-dev-sec-label">{label}</span>
                        <span className="ws-badge ws-badge-soft">{state}</span>
                      </div>
                      <span className="ws-meta">{desc}</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            <div className="ws-settings-dev-pair ws-settings-dev-pair-secondary">
              <section className="ws-card ws-settings-workspace" aria-label="工作空间配置" data-mode="readonly">
                <header className="ws-card-head ws-settings-info-head">
                  <div className="ws-settings-info-title">
                    <h3>
                      <Settings2 size={16} aria-hidden="true" />
                      <span>工作空间配置</span>
                    </h3>
                    <span className="ws-meta">查看配置归属与接入状态，本页不可修改。</span>
                  </div>
                  <StatusBadge tone="neutral" size="sm">只读</StatusBadge>
                </header>
                <div className="ws-settings-config-list">
                  {WORKSPACE_CONFIG_ROWS.map(({ icon: Icon, label, description, state }) => (
                    <div className="setting-row ws-settings-config-summary" key={label}>
                      <div className="ws-settings-config-icon" aria-hidden="true"><Icon size={16} /></div>
                      <div className="ws-settings-config-copy">
                        <span className="ws-settings-config-label">{label}</span>
                        <span className="ws-meta">{description}</span>
                      </div>
                      <StatusBadge tone={state === "全局设置" ? "info" : "neutral"} size="sm">{state}</StatusBadge>
                    </div>
                  ))}
                </div>
              </section>
              <ProjectResourcesCard
                projectId={project.id}
                archived={project.status === "archived"}
                onNotice={(message, kind) =>
                  onNotice(kind === "success" ? "ok" : kind === "error" ? "error" : "info", message)
                }
              />
            </div>

            <section id="dev-settings-config" className="ws-card ws-settings-dev-layout ws-settings-dev-anchor" aria-label="界面布局">
              <header className="ws-card-head">
                <h3>
                  <Layout size={16} aria-hidden="true" />
                  <span>界面布局</span>
                </h3>
                {onOpenLayoutEditor ? (
                  <button type="button" className="ws-btn ws-settings-dev-btn" onClick={onOpenLayoutEditor}>
                    调整显隐
                  </button>
                ) : null}
              </header>
              <div className="ws-settings-dev-mini-title">模块页签顺序</div>
              <div className="ws-settings-dev-module-list" role="list" aria-label="模块页签顺序">
                {orderedDevModuleIds(profile, localModuleOrder).map((id, index, list) => {
                  const module = moduleById.get(id);
                  if (!module) return null;
                  const isFixed = id === "overview" || index === 0;
                  const ModuleIcon = DEV_MODULE_ICONS[id] ?? Layers;
                  const isHidden = hiddenSet.has(id) && id !== "overview";
                  return (
                    <div
                      key={id}
                      role="listitem"
                      data-module-id={id}
                      className={`ws-settings-dev-module-row${isFixed ? " is-fixed" : ""}`}
                    >
                      {isFixed ? (
                        <span className="ws-settings-dev-handle is-fixed" title="概览固定首位" aria-hidden="true">
                          <Pin size={14} />
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="ws-settings-dev-handle"
                          aria-label={`调整「${module.label}」顺序，可按上下方向键移动`}
                          title="按上下方向键移动"
                          disabled={!onSaveLayout || archived}
                          onKeyDown={(event) => {
                            if (event.key === "ArrowUp") {
                              event.preventDefault();
                              moveDevModule(id, -1);
                            } else if (event.key === "ArrowDown") {
                              event.preventDefault();
                              moveDevModule(id, 1);
                            }
                          }}
                        >
                          <GripVertical size={15} aria-hidden="true" />
                        </button>
                      )}
                      <span className="ws-settings-dev-mr-name">
                        <ModuleIcon size={15} aria-hidden="true" />
                        <span>{module.label}</span>
                        {isFixed && <span className="ws-settings-dev-fixed-tag">固定</span>}
                        {isHidden && <span className="ws-settings-dev-hidden-tag">已隐藏</span>}
                      </span>
                      {!isFixed && (
                        <span className="ws-settings-dev-row-actions">
                          <button
                            type="button"
                            className="ws-settings-dev-move-btn"
                            aria-label={`上移${module.label}`}
                            disabled={!onSaveLayout || archived || index <= 1}
                            onClick={() => moveDevModule(id, -1)}
                          >
                            <ChevronUp size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="ws-settings-dev-move-btn"
                            aria-label={`下移${module.label}`}
                            disabled={!onSaveLayout || archived || index >= list.length - 1}
                            onClick={() => moveDevModule(id, 1)}
                          >
                            <ChevronDown size={14} aria-hidden="true" />
                          </button>
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="ws-settings-dev-module-foot">
                {!onSaveLayout && <span className="ws-meta">布局保存未接入，当前仅展示模块顺序。</span>}
                <button
                  type="button"
                  className="ws-settings-dev-module-reset"
                  disabled={!onSaveLayout || archived}
                  onClick={resetDevModuleOrder}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  恢复默认顺序
                </button>
              </div>
              <span className="ws-settings-dev-live" role="status" aria-live="polite">{moduleLive}</span>
            </section>

            <section
              id="dev-settings-lifecycle"
              className="ws-card ws-settings-danger ws-settings-dev-anchor"
              aria-label="项目生命周期"
              data-mode="editable"
            >
              <header className="ws-card-head">
                <h3>
                  <Archive size={16} aria-hidden="true" />
                  <span>项目生命周期</span>
                </h3>
                <StatusBadge tone={project.status === "archived" ? "success" : "info"} size="sm">
                  {project.status === "archived" ? "已归档" : "进行中"}
                </StatusBadge>
              </header>
              <div className="ws-settings-dev-lifecycle-row">
                <div className="ws-settings-dev-lifecycle-copy">
                  <strong>{project.status === "archived" ? "取消归档" : "归档项目"}</strong>
                  <p>
                    {project.status === "archived"
                      ? "恢复读写与验收登记；历史记录保留。"
                      : "归档后项目只读；历史记录保留。"}
                  </p>
                </div>
                <button type="button" className="ws-btn" disabled={busy} onClick={() => void archiveToggle()}>
                  <FolderKanban size={12} aria-hidden="true" />
                  {project.status === "archived" ? "恢复为进行中" : "归档项目"}
                </button>
              </div>
              <hr className="ws-settings-dev-hr" />
              <div className="ws-settings-dev-lifecycle-row">
                <div className="ws-settings-dev-lifecycle-copy">
                  <strong className="ws-settings-dev-danger-title">删除项目</strong>
                  <p>永久删除本项目及其数据，不可撤销。</p>
                </div>
                <button
                  type="button"
                  className="ws-btn ws-btn-danger"
                  disabled={busy}
                  onClick={() => void openDelete()}
                >
                  <Trash2 size={12} aria-hidden="true" /> 删除项目
                </button>
              </div>
              <ConfirmDialog
                open={confirmDelete}
                title="永久删除项目？"
                danger
                confirmLabel="永久删除"
                detail="删除后不可恢复：项目下的事项、任务关联与各专业模块数据将一并删除；已关联资源的原始外部文件、全局任务与共享资源不受影响。"
                busy={busy}
                onCancel={() => setConfirmDelete(false)}
                onConfirm={() => void deleteProject()}
              />
            </section>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="ws-settings-page">
      <DevModuleHead title="设置" />
      <div className={isDevelopment ? "ws-settings ws-settings--development" : "ws-settings"} aria-busy={busy}>
      <div className="ws-settings-main">
        <section className="ws-card ws-settings-info">
          <header className="ws-card-head ws-settings-info-head">
            <div className="ws-settings-info-title">
              <h3>项目信息</h3>
              <span className="ws-meta">
                基础信息与关联设置；修改后用于任务、资源与{SETTINGS_COOP_PROCESS[profile.kind]}的协同。
              </span>
            </div>
            {!editing && (
              <button
                type="button"
                className="btn ghost ws-settings-edit"
                onClick={startEdit}
                disabled={archived}
                data-tip={archived ? "项目已归档，恢复后可编辑项目信息" : undefined}
              >
                <Pencil size={12} /> 编辑
              </button>
            )}
          </header>
          {!editing ? (
            <div className="ws-settings-info-body">
              <div className="ws-fact-list ws-settings-facts">
                <div className="ws-fact">
                  <span>名称</span>
                  <strong>{project.name}</strong>
                </div>
                <div className="ws-fact">
                  <span>类型</span>
                  <strong>{profile.label}</strong>
                </div>
                <div className="ws-fact">
                  <span>状态</span>
                  <span className="ws-settings-status" data-status={project.status}>
                    {project.status === "archived" ? "已归档" : "进行中"}
                  </span>
                </div>
                <div className="ws-fact">
                  <span>工作目录</span>
                  <span className="ws-fact-inline">
                    {project.rootPath ? (
                      <>
                        <span className="ws-path ws-path-clamp" data-tip={project.rootPath}>
                          {project.rootPath}
                        </span>
                        {project.rootExists ? (
                          <button
                            type="button"
                            className="btn ghost ws-settings-inline-btn"
                            onClick={() => void openFolder(project.rootPath)}
                          >
                            <FolderOpen size={12} /> 打开目录
                          </button>
                        ) : (
                          <span className="ws-settings-path-invalid" data-tone="warn">
                            目录不存在或不可读
                          </span>
                        )}
                      </>
                    ) : (
                      <strong>未设置</strong>
                    )}
                  </span>
                </div>
                <div className="ws-fact">
                  <span>关联开发项目</span>
                  <strong>{project.devProjectName ?? "未关联"}</strong>
                </div>
                <div className="ws-fact ws-fact-note">
                  <span>概要</span>
                  {project.note ? (
                    <p className="ws-note-text">{project.note}</p>
                  ) : (
                    <span className="ws-meta">未填写备注。</span>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="ws-settings-edit-form">
              <label className="ws-settings-field">
                <span className="ws-meta">项目名称</span>
                <input
                  className="ws-input"
                  value={editName}
                  placeholder="例如：雾河渡口"
                  aria-label="项目名称"
                  onChange={(e) => setEditName(e.target.value)}
                />
              </label>
              <div className="ws-gap" />
              <div className="ws-settings-field">
                <span className="ws-meta">工作空间类型</span>
                <Select
                  value={editKind}
                  options={KIND_OPTIONS}
                  onChange={(v) => setEditKind(v as WorkspaceKind)}
                  block
                  ariaLabel="工作空间类型"
                />
              </div>
              <div className="ws-gap" />
              <div className="ws-settings-field">
                <span className="ws-meta">工作目录</span>
                <div className="wb-path-picker">
                  <div
                    className="ws-input wb-path-value"
                    data-empty={editRoot ? "false" : "true"}
                    data-tip={editRoot || undefined}
                  >
                    {editRoot || "尚未选择目录"}
                  </div>
                  <button type="button" className="ws-btn" onClick={() => void pickEditRoot()}>
                    <FolderOpen size={12} /> 选择目录
                  </button>
                  {editRoot && (
                    <button
                      type="button"
                      className="ws-btn"
                      aria-label="清除工作目录"
                      onClick={() => setEditRoot("")}
                    >
                      清除
                    </button>
                  )}
                </div>
              </div>
              <div className="ws-gap" />
              <div ref={devField} className="ws-settings-field ws-settings-dev-field">
                <span className="ws-meta">关联开发项目</span>
                <Select
                  value={editDev}
                  options={devProjects.map((d) => ({
                    value: d.id,
                    label: `${d.name}${d.exists ? "" : "（目录失效）"}`,
                    hint: d.rootPath,
                  }))}
                  onChange={(v) => setEditDev(v)}
                  block
                  placeholder="不关联开发项目"
                  ariaLabel="关联开发项目"
                />
                {devProjects.length ? <div className="ws-meta">选择开发项目后保存，Git 和构建记录将从其根目录读取。</div> :
                  <div className="ws-meta">
                    请先在开发工作台中点「新建项目」登记仓库目录，返回这里刷新并选择。
                    {onNavigateWorkbench && <button type="button" className="ws-btn" onClick={onNavigateWorkbench}>去开发工作台</button>}
                  </div>}
              </div>
              <div className="ws-gap" />
              <label className="ws-settings-field">
                <span className="ws-meta">备注</span>
                <textarea
                  className="ws-textarea"
                  placeholder="补充说明（可选）"
                  aria-label="项目备注"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                />
              </label>
              <div className="ws-form-actions">
                <button
                  type="button"
                  className="ws-btn ws-btn-primary"
                  disabled={busy}
                  onClick={() => void saveEdit()}
                >
                  <CheckCircle2 size={12} /> 保存
                </button>
                {devProjects.length === 0 && (
                  <button type="button" className="ws-btn" onClick={() => void onRefreshDevProjects()}>
                    <RefreshCw size={12} /> 刷新开发项目
                  </button>
                )}
                <button type="button" className="btn ghost" onClick={discardEdits}>
                  取消
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="ws-card ws-settings-root" aria-label="项目目标资料">
          <header className="ws-card-head">
            <div className="ws-settings-info-title">
              <h3>项目目标资料</h3>
              <span className="ws-meta">
                在这里维护项目目标、描述和目标日期。目标资料和上方的项目信息需分别保存。
              </span>
            </div>
            {!editingRoot && (
              <button
                type="button"
                className="btn ghost ws-settings-edit"
                onClick={startEditRoot}
                disabled={archived || rootBusy || rootInfoLoading || rootRecovery !== "read" || !rootInfo}
                data-tip={
                  archived
                    ? "项目已归档，恢复后可编辑目标资料"
                    : rootInfoLoading
                      ? "正在读取项目根资料"
                      : undefined
                }
              >
                <Pencil size={12} /> 编辑目标资料
              </button>
            )}
          </header>

          {rootRecovery === "committed" && rootInfoLoading && (
            <p className="ws-meta" role="status">项目目标资料已保存，正在刷新。</p>
          )}
          {rootInfoError && (
            <WorkspaceState
              kind={rootRecovery === "committed" ? "stale-error" : "error"}
              title={rootRecovery === "committed" ? "项目目标资料已保存，但刷新失败" : "项目目标资料读取失败"}
              hint={rootInfoError}
              action={
                <button type="button" className="ws-btn" disabled={rootBusy || rootInfoLoading}
                  onClick={() => void loadRootInfo(project.id, rootRecovery)}>
                  {rootRecovery === "read" ? "重试" : "重新读取"}
                </button>
              }
              testId="settings-root-load-error"
            />
          )}
          {rootInfoLoading && !rootInfo && rootRecovery === "read" ? (
            <WorkspaceState
              kind="loading"
              density="inline"
              title="正在读取项目目标资料"
              testId="settings-root-loading"
            />
          ) : !rootInfo && !editingRoot ? null : !editingRoot ? (
            <div className="ws-fact-list ws-settings-facts">
              <div className="ws-fact">
                <span>项目目标</span>
                {rootInfo?.goal ? <strong>{rootInfo.goal}</strong> : <span className="ws-meta">未填写项目目标。</span>}
              </div>
              <div className="ws-fact">
                <span>目标日期</span>
                {rootInfo?.targetDate ? (
                  <strong>{rootInfo.targetDate}</strong>
                ) : (
                  <span className="ws-meta">未设置目标日期。</span>
                )}
              </div>
              <div className="ws-fact ws-fact-note">
                <span>项目描述</span>
                {rootInfo?.description ? (
                  <p className="ws-note-text">{rootInfo.description}</p>
                ) : (
                  <span className="ws-meta">未填写描述。</span>
                )}
              </div>
            </div>
          ) : (
            <div className="ws-settings-edit-form">
              <label className="ws-settings-field">
                <span className="ws-meta">项目目标</span>
                <textarea
                  className="ws-textarea"
                  placeholder="例如：2026 年 6 月前完成第一卷终稿"
                  aria-label="项目目标"
                  value={editGoal}
                  disabled={rootBusy}
                  onChange={(e) => setEditGoal(e.target.value)}
                />
              </label>
              <div className="ws-gap" />
              <label className="ws-settings-field">
                <span className="ws-meta">项目描述</span>
                <textarea
                  className="ws-textarea"
                  placeholder="补充项目背景、范围与交付边界"
                  aria-label="项目描述"
                  value={editDescription}
                  disabled={rootBusy}
                  onChange={(e) => setEditDescription(e.target.value)}
                />
              </label>
              <div className="ws-gap" />
              <div className="ws-fact">
                <span>目标日期</span>
                <DatePicker
                  value={editTargetDate}
                  disabled={rootBusy}
                  onChange={setEditTargetDate}
                  ariaLabel="目标日期"
                  placeholder="未设置（YYYY-MM-DD）"
                />
              </div>
              <div className="ws-form-actions">
                <button
                  type="button"
                  className="ws-btn ws-btn-primary"
                  disabled={archived || rootBusy || rootInfoLoading || rootRecovery !== "read"}
                  onClick={() => void saveRoot()}
                >
                  <CheckCircle2 size={12} /> 保存目标资料
                </button>
                <button type="button" className="btn ghost" disabled={rootBusy} onClick={discardRootEdit}>
                  取消
                </button>
              </div>
              {rootSaveError ? (
                <p className="ws-settings-form-error" role="alert" data-tone="error">
                  保存失败：{rootSaveError}。当前填写内容已保留，请核对最新资料后重试。
                </p>
              ) : null}
              {rootSaveError && rootInfo && rootRecovery === "read" && (
                <InlineDisclosure className="ws-meta" title="查看已重新读取的项目目标资料">
                  <dl className="ws-fact-list">
                    <div className="ws-fact"><dt>项目目标</dt><dd>{rootInfo.goal || "未填写"}</dd></div>
                    <div className="ws-fact"><dt>目标日期</dt><dd>{rootInfo.targetDate || "未设置"}</dd></div>
                    <div className="ws-fact"><dt>项目描述</dt><dd>{rootInfo.description || "未填写"}</dd></div>
                  </dl>
                </InlineDisclosure>
              )}
              <div className="ws-meta">
                当前版本 {rootInfo?.revision ?? "—"}。如其他地方已更新，保存会暂停并保留你的草稿。
              </div>
            </div>
          )}
        </section>

        <section className="ws-card ws-settings-cap" aria-label="工作空间能力">
          <header className="ws-card-head">
            <div className="ws-settings-info-title">
              <h3>工作空间能力（{profile.label}）</h3>
              <span className="ws-meta">
                查看本项目可使用的功能和使用限制。
              </span>
            </div>
            <span className="ws-badge ws-badge-soft">声明式</span>
          </header>
          <div className="ws-settings-cap-grid">
            {profile.capabilities.map((id) => {
              const cap = WORKSPACE_CAPABILITIES[id];
              return (
                <span
                  className="ws-settings-cap-chip"
                  key={id}
                  data-state={cap.state}
                  data-tip={`${cap.summary}（${CAPABILITY_STATE_LABEL[cap.state]}）`}
                >
                  <CheckCircle2 size={13} aria-hidden="true" />
                  {cap.label}
                </span>
              );
            })}
          </div>
          <div className="ws-meta ws-settings-cap-foot">
            可用 {capabilityStats.available} · 受限 {capabilityStats.limited} · 计划中{" "}
            {capabilityStats.planned} · 未接入 {capabilityStats.unavailable}；完整能力与配置入口在「能力中心」。
          </div>
          <CollapsibleSection
            className="ws-cap-section ws-settings-cap-details"
            title="完整能力清单"
            description={`共 ${capabilityStats.total} 项能力，按声明式清单逐项列出。`}
            badge={
              capabilityStats.needsAttention === 0
                ? "全部可用"
                : capabilityStats.needsAttention === capabilityStats.limited
                  ? `${capabilityStats.limited} 项受限`
                  : `${capabilityStats.needsAttention} 项非完全可用`
            }
            defaultExpanded={false}
          >
            <div className="ws-cap-list">
              {profile.capabilities.map((id) => {
                const cap = WORKSPACE_CAPABILITIES[id];
                return (
                  <div className="ws-cap" key={id}>
                    <div className="ws-cap-head">
                      <strong>{cap.label}</strong>
                      <span className={`ws-badge ws-badge-${cap.state}`}>
                        {CAPABILITY_STATE_LABEL[cap.state]}
                      </span>
                    </div>
                    <div className="ws-meta">{cap.summary}</div>
                    <div className="ws-meta">实现：{cap.provider}</div>
                    {cap.condition && <div className="ws-meta">条件：{cap.condition}</div>}
                    {cap.fallback && cap.state !== "available" && (
                      <div className="ws-meta" data-tone="warn">
                        降级：{cap.fallback}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </CollapsibleSection>
        </section>

        {/* 仓库与目录配置：只列已登记开发项目，分支/Worktree 清单未接入就如实说明。 */}
        <section className="ws-card ws-settings-repos" aria-label="仓库与目录配置">
          <header className="ws-card-head">
            <div className="ws-settings-info-title">
              <h3>仓库与目录配置</h3>
              <span className="ws-meta">Git 探测、构建台账与开发工作台都使用这里的根目录。</span>
            </div>
            {profile.kind !== "development" && <div className="ws-settings-repo-actions">
              <button
                type="button"
                className="ws-btn"
                disabled
                data-tip="附加仓库管理尚未接入"
              >
                添加仓库
              </button>
              <button
                type="button"
                className="ws-btn"
                disabled
                data-tip="Worktree 管理尚未接入"
              >
                管理 Worktree
              </button>
            </div>}
          </header>
          {profile.kind === "development" ? (
            <p className="ws-meta" data-testid="settings-dev-extra-repos-p2b">
              在「项目信息」中编辑关联的开发项目。此处仅列出已登记的目录。
            </p>
          ) : null}
          {devProjects.length === 0 ? (
            <div className="ws-meta">
              尚无可选项目。请先到开发工作台登记仓库，再回到「项目信息」选择并保存。
            </div>
          ) : (
            <div className="ws-settings-repo-list">
              {devProjects.map((repo) => (
                <div className="ws-settings-repo-row" key={repo.id}>
                  <span className="ws-settings-repo-icon" aria-hidden="true">
                    {repo.name.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="ws-settings-repo-copy">
                    <strong>
                      {repo.name}
                      {repo.id === project.devProjectId ? <span className="ws-meta">（已关联）</span> : null}
                    </strong>
                    <span className="ws-path ws-path-clamp" data-tip={repo.rootPath}>
                      {repo.rootPath}
                    </span>
                  </div>
                  <span
                    className="ws-settings-repo-branch"
                    data-tip="分支与 Worktree 状态请在「仓库与风险」查看"
                  >
                    <GitBranch size={12} aria-hidden="true" /> 分支未读取
                  </span>
                  <span className={`ws-badge ${repo.exists ? "ws-badge-available" : "ws-badge-limited"}`}>
                    {repo.exists ? "目录可用" : "目录失效"}
                  </span>
                  <button
                    type="button"
                    className="btn ghost ws-settings-inline-btn"
                    disabled={!repo.exists}
                    onClick={() => void openFolder(repo.rootPath)}
                  >
                    <FolderOpen size={12} /> 打开目录
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="ws-meta">
            {profile.kind === "development" ? "查看分支和 Worktree 状态，请前往「仓库与风险」。" : "此处不显示分支同步状态和 Worktree 清单。"}
          </div>
        </section>

        <ProjectResourcesCard
          projectId={project.id}
          archived={project.status === "archived"}
          onNotice={(message, kind) =>
            onNotice(kind === "success" ? "ok" : kind === "error" ? "error" : "info", message)
          }
        />
      </div>

      <aside className="ws-settings-col ws-settings-aside" aria-label="辅助配置">
        {!isDevelopment && (
          <div className="ws-settings-aside-head">
            <span className="ws-settings-aside-label">辅助配置</span>
            <span className="ws-meta">只读说明与项目级写操作分开呈现，避免与左主区配置混淆。</span>
          </div>
        )}

        <section className="ws-card ws-settings-workspace" aria-label="工作空间配置" data-mode="readonly">
          <header className={isDevelopment ? "ws-card-head ws-settings-info-head" : "ws-card-head"}>
            <div className="ws-settings-info-title">
              <h3>工作空间配置</h3>
              <span className="ws-meta">{isDevelopment
                ? "查看配置归属与接入状态，本页不可修改。"
                : "以下选项暂不支持按项目单独设置。"}</span>
            </div>
            {isDevelopment
              ? <StatusBadge tone="neutral" size="sm">只读</StatusBadge>
              : <span className="ws-badge ws-badge-soft">只读</span>}
          </header>
          <div className="ws-settings-config-list">
            {WORKSPACE_CONFIG_ROWS.map(({ icon: Icon, label, description, state }) => isDevelopment ? (
              <div className="setting-row ws-settings-config-summary" key={label}>
                <div className="ws-settings-config-icon" aria-hidden="true"><Icon size={16} /></div>
                <div className="ws-settings-config-copy">
                  <span className="ws-settings-config-label">{label}</span>
                  <span className="ws-meta">{description}</span>
                </div>
                <StatusBadge tone={state === "全局设置" ? "info" : "neutral"} size="sm">{state}</StatusBadge>
              </div>
            ) : (
              <div className="ws-settings-config-row" key={label}>
                <span className="ws-settings-config-label">{label}</span>
                <span className="ws-meta">{description}</span>
                <span className="ws-badge ws-badge-soft">{state}</span>
              </div>
            ))}
          </div>
        </section>

        {/* 辅助配置区统一承接跨模块的只读说明与项目级写操作，与左主区项目资料配合拉平两列高度。
            成员与权限：本机单用户是事实；当前系统没有账号/角色/权限接口，不摆演示成员。 */}
        <section className="ws-card ws-settings-members" aria-label="成员与权限" data-mode="readonly">
          <header className="ws-card-head">
            <div className="ws-settings-info-title">
              <h3>成员与权限</h3>
              <span className="ws-meta">
                当前仅限本机用户管理此项目。
              </span>
            </div>
            <span className="ws-badge ws-badge-soft">单用户</span>
          </header>
          <WorkspaceState
            kind="unavailable"
            title="暂不支持成员协作"
            hint="当前无法邀请成员或为其他用户分配角色与权限。"
            testId="settings-members-single-user"
          />
        </section>

        {/* 数据与安全：写清真实边界与归属，开关仍只在全局设置里，避免两套口径。 */}
        <section className="ws-card ws-settings-security" aria-label="数据与安全" data-mode="readonly">
          <header className="ws-card-head">
            <div className="ws-settings-info-title">
              <h3>数据与安全</h3>
              <span className="ws-meta">
                在全局「设置」中管理备份和剪贴板过滤。
              </span>
            </div>
            <span className="ws-badge ws-badge-soft">本机存储</span>
          </header>
          <div className="ws-settings-security-list">
            {[
              ["项目数据", "事项、关联和工作空间布局保存在本机。", "本机"],
              ["Git 探测", "只读探测，超时即降级；探测快照仅存本机，不跨机同步、不作验收依据。", "只读"],
              ["敏感信息保护", "剪贴板管线负责排除应用与敏感过滤，日志不记录正文与完整路径。", "全局设置"],
              ["备份与保留", "在全局设置中调整自动备份、保留天数与构建记录上限。", "全局设置"],
            ].map(([label, desc, state]) => (
              <div className="ws-settings-security-row" key={label}>
                <span className="ws-settings-security-label">{label}</span>
                <span className="ws-meta">{desc}</span>
                <span className="ws-badge ws-badge-soft">{state}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="ws-card ws-settings-danger" aria-label="项目生命周期" data-mode="editable">
          <header className="ws-card-head">
            <div className="ws-settings-info-title">
              <h3>项目生命周期</h3>
              <span className="ws-meta">归档、恢复或永久删除项目；建议在项目完成或不再维护时使用。</span>
            </div>
            <span className="ws-badge ws-badge-soft">可写</span>
          </header>
          <div className="ws-settings-danger-grid">
            <div className="ws-settings-danger-item">
              <span className="ws-settings-danger-icon" aria-hidden="true">
                <FolderKanban size={17} />
              </span>
              <div className="ws-settings-danger-copy">
                <strong>归档项目</strong>
                <p>将项目标记为已归档，停止日常维护，但保留全部数据，可随时恢复。</p>
              </div>
              <button type="button" className="ws-btn" disabled={busy} onClick={() => void archiveToggle()}>
                <FolderKanban size={12} />
                {project.status === "archived" ? "恢复为进行中" : "归档项目"}
              </button>
            </div>
            <div className="ws-settings-danger-item" data-tone="danger">
              <span className="ws-settings-danger-icon" aria-hidden="true">
                <Trash2 size={17} />
              </span>
              <div className="ws-settings-danger-copy">
                <strong>永久删除项目</strong>
                <p>永久删除项目及其配置；不影响已关联资源的原始文件，但此操作不可恢复。</p>
              </div>
              <button
                type="button"
                className="ws-btn ws-btn-danger"
                disabled={busy}
                onClick={() => void openDelete()}
              >
                <Trash2 size={12} /> 删除项目
              </button>
            </div>
          </div>
          <ConfirmDialog
            open={confirmDelete}
            title="永久删除项目？"
            danger
            confirmLabel="永久删除"
            detail="删除后不可恢复：项目下的事项、任务关联与各专业模块数据将一并删除；已关联资源的原始外部文件、全局任务与共享资源不受影响。"
            busy={busy}
            onCancel={() => setConfirmDelete(false)}
            onConfirm={() => void deleteProject()}
          />
        </section>
      </aside>
      </div>
    </div>
  );
}
