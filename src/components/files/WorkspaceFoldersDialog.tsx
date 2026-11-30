//! 工作区目录注册表：查看、登记、编辑、打开与移除用户级目录（不是磁盘固定目录设置）。
//!
//! 只操作 `file_workspace_folders` 元数据：移除登记绝不删除磁盘目录；
//! 名称/角色编辑复用既有 `file_workspace_folder_update` 命令，不新增 Rust 命令或数据表。

import { useEffect, useState } from "react";
import { FolderOpen, Pencil, Trash2 } from "lucide-react";

import { useLocale } from "../../hooks/useLocale";
import { fsStat } from "../../lib/bridge";
import { FOLDER_ROLES, type FolderRole } from "../../lib/filesWorkspace/contracts";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { Dialog, ConfirmDialog } from "../ui/Dialog";
import Select from "../ui/Select";

interface Props {
  open: boolean;
  currentPath: string;
  onClose: () => void;
  onOpenPath: (path: string) => void;
  onNotice: (message: string, kind?: "info" | "success" | "warning" | "error") => void;
}

interface EditState {
  id: string;
  label: string;
  role: FolderRole;
}

export default function WorkspaceFoldersDialog({
  open,
  currentPath,
  onClose,
  onOpenPath,
  onNotice,
}: Props) {
  const { t } = useLocale();
  const folders = useFilesWorkspaceStore((s) => s.workspaceFolders);
  const loading = useFilesWorkspaceStore((s) => s.workspaceFoldersLoading);
  const error = useFilesWorkspaceStore((s) => s.workspaceFoldersError);
  const load = useFilesWorkspaceStore((s) => s.loadWorkspaceFolders);
  const add = useFilesWorkspaceStore((s) => s.addWorkspaceFolder);
  const update = useFilesWorkspaceStore((s) => s.updateWorkspaceFolder);
  const remove = useFilesWorkspaceStore((s) => s.removeWorkspaceFolder);

  const [path, setPath] = useState("");
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<FolderRole>("custom");
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<EditState | null>(null);
  /** 待确认的移除目标：用统一 ConfirmDialog，不再调用 window.confirm。 */
  const [removeTarget, setRemoveTarget] = useState<{ id: string; label: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [availability, setAvailability] = useState<Record<string, "ok" | "missing" | "unknown">>({});

  useEffect(() => {
    if (!open) return;
    setPath(currentPath);
    setLabel("");
    setRole("custom");
    setEditing(null);
    setRemoveTarget(null);
    void load();
  }, [open, currentPath, load]);

  // 状态只做展示：目录失效不自动删除注册项，用户可重新定位或手动移除。
  useEffect(() => {
    if (!open || folders.length === 0) {
      setAvailability({});
      return;
    }
    let alive = true;
    void fsStat(folders.map((folder) => folder.path))
      .then((stats) => {
        if (!alive) return;
        const next: Record<string, "ok" | "missing" | "unknown"> = {};
        folders.forEach((folder, index) => {
          const stat = stats[index];
          next[folder.id] = stat?.exists && stat.kind === "dir" ? "ok" : "missing";
        });
        setAvailability(next);
      })
      .catch(() => {
        if (!alive) return;
        setAvailability(Object.fromEntries(folders.map((folder) => [folder.id, "unknown"])));
      });
    return () => {
      alive = false;
    };
  }, [open, folders]);

  const roleOptions = FOLDER_ROLES.map((value) => ({
    value,
    label: t(`fw.folders.role.${value}`),
  }));

  const browse = async () => {
    if (picking) return;
    setPicking(true);
    try {
      const result = await pickFolder({
        title: t("fw.folders.title"),
        defaultPath: path || currentPath || undefined,
      });
      // 取消不改任何输入；无效目录明确说明原因，绝不写成「已选择」。
      if (result.status === "cancelled") return;
      if (result.status === "invalid") {
        onNotice(
          t("fw.folders.pickInvalid", {
            reason: result.message ?? t(`fw.folders.pickReason.${result.reason}`),
          }),
          "warning",
        );
        return;
      }
      setPath(result.path);
    } finally {
      setPicking(false);
    }
  };

  const submit = async () => {
    if (busy || !path.trim()) return;
    setBusy(true);
    const folder = await add(path.trim(), label.trim() || undefined, role);
    setBusy(false);
    if (!folder) {
      onNotice(
        `${t("fw.folders.addFailed")}: ${useFilesWorkspaceStore.getState().workspaceFoldersError ?? ""}`,
        "error",
      );
      return;
    }
    setLabel("");
    onNotice(t("fw.folders.added", { name: folder.label }), "success");
  };

  const saveEdit = async () => {
    if (!editing || busy) return;
    const name = editing.label.trim();
    if (!name) {
      onNotice(t("fw.folders.labelRequired"), "warning");
      return;
    }
    setBusy(true);
    const updated = await update(editing.id, { label: name, role: editing.role });
    setBusy(false);
    if (!updated) {
      onNotice(
        `${t("fw.folders.updateFailed")}: ${useFilesWorkspaceStore.getState().workspaceFoldersError ?? ""}`,
        "error",
      );
      return;
    }
    setEditing(null);
    onNotice(t("fw.folders.updated", { name: updated.label }), "success");
  };

  const confirmRemove = async () => {
    if (!removeTarget || removing) return;
    const target = removeTarget;
    setRemoving(true);
    const ok = await remove(target.id);
    setRemoving(false);
    if (!ok) {
      // 失败必须给「移除失败」的真实原因，不能复用「加载失败」文案。
      onNotice(
        `${t("fw.folders.removeFailed")}: ${useFilesWorkspaceStore.getState().workspaceFoldersError ?? ""}`,
        "error",
      );
      return;
    }
    setRemoveTarget(null);
    onNotice(t("fw.folders.removed", { name: target.label }), "info");
  };

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title={t("fw.folders.title")}
        size="lg"
        className="fw-folders-dialog"
      >
        <p className="fw-folders-subtitle">{t("fw.folders.subtitle")}</p>

        <div className="fw-folders-add">
          <label className="fw-folders-field fw-folders-field--path">
            <span>{t("fw.folders.pathLabel")}</span>
            <input
              value={path}
              placeholder={currentPath || t("fw.folders.noCurrent")}
              onChange={(event) => setPath(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn sm"
            disabled={picking}
            aria-label={t("fw.folders.browse")}
            onClick={() => void browse()}
          >
            <FolderOpen size={13} aria-hidden="true" />
            {t("fw.folders.browse")}
          </button>
          <label className="fw-folders-field">
            <span>{t("fw.folders.labelPlaceholder")}</span>
            <input
              value={label}
              placeholder={currentPath ? currentPath.split(/[\\/]/).pop() : ""}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <div className="fw-folders-field">
            <span>{t("fw.folders.roleLabel")}</span>
            <Select
              value={role}
              options={roleOptions}
              onChange={(value) => setRole(value as FolderRole)}
              ariaLabel={t("fw.folders.roleLabel")}
              size="sm"
              block
            />
          </div>
          <button
            type="button"
            className="btn sm primary"
            disabled={busy || !path.trim()}
            onClick={() => void submit()}
          >
            {t("fw.folders.register")}
          </button>
        </div>

        {loading && folders.length > 0 && (
          <div className="fw-folders-refreshing" role="status">
            {t("common.loading")}
          </div>
        )}

        <div className="fw-folders-list" role="list">
          {folders.length === 0 && loading ? (
            <div className="fw-folders-empty" role="status">
              {t("common.loading")}
            </div>
          ) : folders.length === 0 && error ? (
            <div className="fw-folders-empty is-error" role="alert">
              <span>{t("fw.folders.loadFailed", { error })}</span>
              <button type="button" className="btn sm" onClick={() => void load()}>
                {t("common.retry")}
              </button>
            </div>
          ) : folders.length === 0 ? (
            <div className="fw-folders-empty">{t("fw.folders.empty")}</div>
          ) : null}
          {error && folders.length > 0 && <div className="fw-folders-error">{error}</div>}
          {folders.map((folder) => (
            <div className="fw-folders-row" role="listitem" key={folder.id}>
              {editing?.id === folder.id ? (
                <>
                  <div className="fw-folders-main">
                    <label className="fw-folders-field">
                      <span>{t("fw.folders.labelPlaceholder")}</span>
                      <input
                        value={editing.label}
                        aria-label={t("fw.folders.editLabel")}
                        onChange={(event) =>
                          setEditing((current) => (current ? { ...current, label: event.target.value } : current))
                        }
                      />
                    </label>
                    <div className="fw-folders-field">
                      <span>{t("fw.folders.roleLabel")}</span>
                      <Select
                        value={editing.role}
                        options={roleOptions}
                        onChange={(value) =>
                          setEditing((current) =>
                            current ? { ...current, role: value as FolderRole } : current,
                          )
                        }
                        ariaLabel={t("fw.folders.editRole")}
                        size="sm"
                        block
                      />
                    </div>
                    <span className="fw-folders-path" data-tip={folder.path}>{folder.path}</span>
                  </div>
                  <div className="fw-folders-actions">
                    <button type="button" className="btn sm primary" disabled={busy} onClick={() => void saveEdit()}>
                      {t("fw.folders.save")}
                    </button>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => setEditing(null)}>
                      {t("common.cancel")}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="fw-folders-main">
                    <span className="fw-folders-name" data-tip={folder.path}>
                      {folder.label}
                    </span>
                    <span className="fw-folders-path" data-tip={folder.path}>{folder.path}</span>
                    <span className="fw-folders-role">{t(`fw.folders.role.${folder.role}`)}</span>
                    <span
                      className={`fw-folders-state is-${availability[folder.id] ?? "unknown"}`}
                    >
                      {t(`fw.folders.state.${availability[folder.id] ?? "unknown"}`)}
                    </span>
                  </div>
                  <div className="fw-folders-actions">
                    <button
                      type="button"
                      className="btn sm"
                      aria-label={`${t("fw.folders.edit")}: ${folder.label}`}
                      data-tip={t("fw.folders.edit")}
                      onClick={() =>
                        setEditing({ id: folder.id, label: folder.label, role: folder.role })
                      }
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        onOpenPath(folder.path);
                        onClose();
                      }}
                    >
                      <FolderOpen size={13} aria-hidden="true" />
                      {t("fw.folders.open")}
                    </button>
                    <button
                      type="button"
                      className="btn sm danger"
                      aria-label={`${t("fw.folders.remove")}: ${folder.label}`}
                      data-tip={t("fw.folders.remove")}
                      onClick={() => setRemoveTarget({ id: folder.id, label: folder.label })}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      </Dialog>

      <ConfirmDialog
        open={removeTarget !== null}
        title={t("fw.folders.remove")}
        detail={t("fw.folders.removeConfirm", { name: removeTarget?.label ?? "" })}
        confirmLabel={t("fw.folders.remove")}
        cancelLabel={t("common.cancel")}
        danger
        busy={removing}
        onCancel={() => {
          if (removing) return;
          setRemoveTarget(null);
        }}
        onConfirm={() => void confirmRemove()}
      />
    </>
  );
}
