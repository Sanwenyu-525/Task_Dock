//! 工作区目录注册表：查看、登记、打开与移除用户级目录（不是磁盘固定目录设置）。
//!
//! 只操作 `file_workspace_folders` 元数据；移除登记绝不删除磁盘目录。

import { useEffect, useState } from "react";
import { FolderOpen, Trash2 } from "lucide-react";

import { useLocale } from "../../hooks/useLocale";
import { fsStat } from "../../lib/bridge";
import { FOLDER_ROLES, type FolderRole } from "../../lib/filesWorkspace/contracts";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { Dialog } from "../ui/Dialog";
import Select from "../ui/Select";

interface Props {
  open: boolean;
  currentPath: string;
  onClose: () => void;
  onOpenPath: (path: string) => void;
  onNotice: (message: string, kind?: "info" | "success" | "warning" | "error") => void;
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
  const remove = useFilesWorkspaceStore((s) => s.removeWorkspaceFolder);

  const [path, setPath] = useState("");
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<FolderRole>("custom");
  const [busy, setBusy] = useState(false);
  const [availability, setAvailability] = useState<Record<string, "ok" | "missing" | "unknown">>({});

  useEffect(() => {
    if (!open) return;
    setPath(currentPath);
    setLabel("");
    setRole("custom");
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

  const removeFolder = async (id: string, name: string) => {
    if (!window.confirm(t("fw.folders.removeConfirm", { name }))) return;
    const ok = await remove(id);
    onNotice(ok ? t("fw.folders.removed", { name }) : t("fw.folders.loadFailed"), ok ? "info" : "error");
  };

  return (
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
          <span>{t("fw.folders.addCurrent")}</span>
          <input
            value={path}
            placeholder={currentPath || t("fw.folders.noCurrent")}
            onChange={(event) => setPath(event.target.value)}
          />
        </label>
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
          />
        </div>
        <button
          type="button"
          className="btn sm primary"
          disabled={busy || !path.trim()}
          onClick={() => void submit()}
        >
          {t("fw.folders.addCurrent")}
        </button>
      </div>

      {error && <div className="fw-folders-error">{error}</div>}

      <div className="fw-folders-list" role="list">
        {folders.length === 0 && !loading && (
          <div className="fw-folders-empty">{t("fw.folders.empty")}</div>
        )}
        {folders.map((folder) => (
          <div className="fw-folders-row" role="listitem" key={folder.id}>
            <div className="fw-folders-main">
              <span className="fw-folders-name" data-tip={folder.path}>
                {folder.label}
              </span>
              <span className="fw-folders-path">{folder.path}</span>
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
                onClick={() => void removeFolder(folder.id, folder.label)}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
