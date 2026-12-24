//! 胶囊应用面板 · 网址分区管理视图（面板内联二级页，不开弹窗——胶囊窗口被
//! Win32 区域裁成小面板，Modal 会溢出可见区）。
//!
//! 动作全部走共享内核 `hooks/useBrowserGroupsKernel`（与完整应用中心「网址」页
//! 同一套「调后端 → 重读 store」逻辑）；本组件只负责内联 UI 与胶囊文案/反馈。

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Pencil, Trash2 } from "lucide-react";
import { useBrowserGroupsKernel } from "../../hooks/useBrowserGroupsKernel";
import { useLocale } from "../../hooks/useLocale";
import {
  GROUP_COLOR_KEYS,
  GROUP_ICON_KEYS,
  type GroupColorToken,
  type GroupIconKey,
} from "../../lib/contracts/models/grouping";
import type { AppError } from "../../lib/errors";
import { ANY_GROUP_ORDER, moveGroupByOffset } from "../../grouping/order";
import { groupColorClass, groupIcon } from "../../grouping/visuals";
import { PanelHead } from "./PanelKit";

interface GroupDraft {
  id: string;
  name: string;
  iconKey: GroupIconKey;
  colorToken: GroupColorToken;
}

export interface AppsGitGroupsManagerProps {
  /** 与一级面板共用的底部反馈（同一计时器与显示位置）。 */
  notice: string | null;
  onNotice: (message: string) => void;
  onBack: () => void;
  /** 分区内全部网址数（含隐藏项），用于删除确认文案。 */
  groupUrlCount: (groupId: string) => number;
}

export default function AppsGitGroupsManager({
  notice,
  onNotice,
  onBack,
  groupUrlCount,
}: AppsGitGroupsManagerProps) {
  const { t: tr } = useLocale();
  const {
    browserGroups,
    browserGroupsLoaded,
    browserGroupsError,
    loadBrowserGroups,
    createGroup,
    renameGroup,
    setAppearance,
    deleteGroup,
    reorderGroups,
  } = useBrowserGroupsKernel();

  // 进入管理视图重读一次分区：与完整网址页 / 本面板展开时的按需读取同一口径。
  useEffect(() => {
    void loadBrowserGroups();
  }, [loadBrowserGroups]);

  const groups = useMemo(
    () => [...browserGroups].sort((a, b) => a.sort_order - b.sort_order),
    [browserGroups],
  );

  const [newName, setNewName] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  /** 行内操作在途：save:<id> / move:<id> / delete:<id>，同一时刻只允许一个。 */
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editing, setEditing] = useState<GroupDraft | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);

  // 正在编辑的分区被删除（含其他入口删除）后收起编辑区，避免对不存在分区保存。
  useEffect(() => {
    if (editing && browserGroupsLoaded && !browserGroups.some((g) => g.id === editing.id)) {
      setEditing(null);
      setEditorError(null);
    }
  }, [browserGroups, browserGroupsLoaded, editing]);

  const errorText = (error: AppError) =>
    error.reason || error.message || tr("capsule.apps.unknownError");

  /** 写操作完成后的统一反馈：成功文案；刷新失败追加「列表刷新失败」不谎报全成功。 */
  const announce = (message: string, refresh: string) =>
    onNotice(refresh === "ok" ? message : tr("capsule.apps.groupRefreshStale", { message }));

  const submitCreate = async () => {
    const name = newName.trim();
    if (!name || createBusy) return;
    setCreateBusy(true);
    const outcome = await createGroup(name);
    setCreateBusy(false);
    if (outcome.status === "failed") {
      onNotice(tr("capsule.apps.groupCreateFailed", { error: errorText(outcome.error) }));
      return;
    }
    setNewName("");
    announce(tr("capsule.apps.groupCreated", { name: outcome.group.name }), outcome.refresh);
  };

  const startEdit = (group: (typeof groups)[number]) => {
    if (busyKey) return;
    setPendingDelete(null);
    setEditorError(null);
    setEditing({
      id: group.id,
      name: group.name,
      iconKey: group.icon_key,
      colorToken: group.color_token,
    });
  };

  const submitEdit = async (group: (typeof groups)[number]) => {
    if (!editing || editing.id !== group.id || busyKey) return;
    const name = editing.name.trim();
    if (!name) {
      setEditorError(tr("capsule.apps.groupNameRequired"));
      return;
    }
    const nameChanged = name !== group.name;
    const lookChanged =
      editing.iconKey !== group.icon_key || editing.colorToken !== group.color_token;
    if (!nameChanged && !lookChanged) {
      setEditing(null);
      setEditorError(null);
      return;
    }
    setEditorError(null);
    setBusyKey(`save:${group.id}`);
    let refresh: string = "ok";
    if (nameChanged) {
      const outcome = await renameGroup(group.id, name);
      if (outcome.status === "failed") {
        setEditorError(tr("capsule.apps.groupSaveFailed", { error: errorText(outcome.error) }));
        setBusyKey(null);
        return;
      }
      refresh = outcome.refresh;
    }
    if (lookChanged) {
      // 改名成功后再试新外观时用最新草稿的分区名反馈（草稿 name 已 trim）。
      const outcome = await setAppearance(group.id, editing.iconKey, editing.colorToken);
      if (outcome.status === "failed") {
        setEditorError(tr("capsule.apps.groupSaveFailed", { error: errorText(outcome.error) }));
        setBusyKey(null);
        return;
      }
      if (outcome.refresh !== "ok") refresh = outcome.refresh;
    }
    setBusyKey(null);
    setEditing(null);
    announce(tr("capsule.apps.groupSaved", { name }), refresh);
  };

  const moveGroup = async (group: (typeof groups)[number], delta: -1 | 1) => {
    if (busyKey) return;
    const moved = moveGroupByOffset(groups, group.id, delta, ANY_GROUP_ORDER);
    if (!moved.next) return;
    setPendingDelete(null);
    setBusyKey(`move:${group.id}`);
    const outcome = await reorderGroups(moved.next.map((entry) => entry.id));
    setBusyKey(null);
    if (outcome.status === "failed") {
      onNotice(tr("capsule.apps.groupReorderFailed", { error: errorText(outcome.error) }));
      return;
    }
    announce(tr("capsule.apps.groupReordered"), outcome.refresh);
  };

  const confirmDelete = async () => {
    if (!pendingDelete || busyKey) return;
    const target = pendingDelete;
    setBusyKey(`delete:${target.id}`);
    const outcome = await deleteGroup(target.id);
    setBusyKey(null);
    setPendingDelete(null);
    if (outcome.status === "failed") {
      onNotice(tr("capsule.apps.groupDeleteFailed", { error: errorText(outcome.error) }));
      return;
    }
    if (editing?.id === target.id) setEditing(null);
    announce(tr("capsule.apps.groupDeleted"), outcome.refresh);
  };

  return (
    <>
      <PanelHead
        title={tr("capsule.apps.groupsTitle")}
        sub={tr("capsule.apps.groupsSub")}
        layout="inline"
        actions={
          <button
            type="button"
            className="cap-iconbtn"
            aria-label={tr("capsule.apps.groupsBack")}
            data-tip={tr("capsule.apps.groupsBack")}
            onClick={onBack}
          >
            <ArrowLeft size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        }
      />
      <div
        className="cap-list cap-list--apps cap-app-groups"
        role="region"
        aria-label={tr("capsule.apps.groupsTitle")}
      >
        <div className="cap-gm-create">
          <div className="cap-input cap-gm-field">
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void submitCreate();
                }
              }}
              placeholder={tr("capsule.apps.groupNewPlaceholder")}
              aria-label={tr("capsule.apps.groupNewPlaceholder")}
              maxLength={40}
            />
          </div>
          <button
            type="button"
            className="cap-mini cap-gm-create-btn"
            disabled={createBusy || !newName.trim()}
            onClick={() => void submitCreate()}
          >
            {createBusy ? tr("capsule.apps.groupCreating") : tr("capsule.apps.groupCreate")}
          </button>
        </div>

        {browserGroupsError && (
          <div className="cap-item cap-error-row" role="alert">
            <span className="cap-error-text">
              {tr("capsule.apps.groupsLoadFailed", { error: browserGroupsError })}
            </span>
            <button
              type="button"
              className="cap-mini"
              onClick={() => void loadBrowserGroups()}
            >
              {tr("common.retry")}
            </button>
          </div>
        )}

        {pendingDelete && (
          <div
            className="cap-card cap-confirm"
            role="alertdialog"
            aria-label={tr("capsule.apps.groupDeleteConfirmAria")}
          >
            <p className="cap-confirm-text">
              {tr("capsule.apps.groupDeleteConfirmTitle", { name: pendingDelete.name })}
              <span>
                {tr("capsule.apps.groupDeleteConfirmDetail", {
                  count: groupUrlCount(pendingDelete.id),
                })}
              </span>
            </p>
            <div className="cap-confirm-actions">
              <button
                type="button"
                className="cap-mini"
                disabled={busyKey !== null}
                onClick={() => setPendingDelete(null)}
              >
                {tr("common.cancel")}
              </button>
              <button
                type="button"
                className="cap-mini cap-confirm-danger"
                disabled={busyKey !== null}
                onClick={() => void confirmDelete()}
              >
                {tr("capsule.apps.groupDelete")}
              </button>
            </div>
          </div>
        )}

        {!browserGroupsLoaded && !browserGroupsError && groups.length === 0 ? (
          <p className="cap-gm-empty">{tr("capsule.apps.groupsLoading")}</p>
        ) : groups.length === 0 ? (
          <div className="cap-empty cap-gm-empty" role="status">
            <p className="cap-gm-empty-title">{tr("capsule.apps.groupEmptyList")}</p>
            <p className="cap-gm-empty-hint">{tr("capsule.apps.groupEmptyHint")}</p>
          </div>
        ) : (
          <div className="cap-gm-list">
            {groups.map((group, index) => {
              const GroupIcon = groupIcon(group.icon_key);
              const isEditing = editing?.id === group.id && editing !== null;
              return (
                <div
                  key={group.id}
                  className={`cap-card cap-gm-row${isEditing ? " is-editing" : ""}`}
                  data-browser-group={group.id}
                >
                  {isEditing && editing ? (
                    <div className="cap-gm-editor">
                      <div className="cap-input cap-gm-field">
                        <input
                          value={editing.name}
                          onChange={(event) =>
                            setEditing((current) =>
                              current ? { ...current, name: event.target.value } : current,
                            )
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                              event.preventDefault();
                              void submitEdit(group);
                            }
                          }}
                          placeholder={tr("capsule.apps.groupEditorName")}
                          aria-label={tr("capsule.apps.groupEditorName")}
                          maxLength={40}
                        />
                      </div>
                      <div
                        className="cap-gm-color-row"
                        role="group"
                        aria-label={tr("capsule.apps.groupEditorColor")}
                      >
                        {GROUP_COLOR_KEYS.map((token) => (
                          <button
                            key={token}
                            type="button"
                            className={`cap-gm-color${
                              editing.colorToken === token ? " is-active" : ""
                            }`}
                            aria-label={tr("capsule.apps.groupColorChoice", { color: token })}
                            aria-pressed={editing.colorToken === token}
                            onClick={() =>
                              setEditing((current) =>
                                current ? { ...current, colorToken: token } : current,
                              )
                            }
                          >
                            <span
                              className={`cap-gm-color-dot ${groupColorClass(token)}`}
                              aria-hidden="true"
                            />
                          </button>
                        ))}
                      </div>
                      <div
                        className="cap-gm-icon-grid"
                        role="group"
                        aria-label={tr("capsule.apps.groupEditorIcon")}
                      >
                        {GROUP_ICON_KEYS.map((key) => {
                          const ChoiceIcon = groupIcon(key);
                          return (
                            <button
                              key={key}
                              type="button"
                              className={`cap-gm-icon-choice${
                                editing.iconKey === key ? " is-active" : ""
                              }`}
                              aria-label={tr("capsule.apps.groupIconChoice", { icon: key })}
                              aria-pressed={editing.iconKey === key}
                              onClick={() =>
                                setEditing((current) =>
                                  current ? { ...current, iconKey: key } : current,
                                )
                              }
                            >
                              <ChoiceIcon size={12} strokeWidth={2} aria-hidden="true" />
                            </button>
                          );
                        })}
                      </div>
                      {editorError && (
                        <p className="cap-gm-error" role="alert">
                          {editorError}
                        </p>
                      )}
                      <div className="cap-gm-editor-actions">
                        <button
                          type="button"
                          className="cap-mini"
                          disabled={busyKey !== null}
                          onClick={() => {
                            setEditing(null);
                            setEditorError(null);
                          }}
                        >
                          {tr("common.cancel")}
                        </button>
                        <button
                          type="button"
                          className="cap-mini is-primary"
                          disabled={busyKey !== null}
                          onClick={() => void submitEdit(group)}
                        >
                          {busyKey === `save:${group.id}`
                            ? tr("capsule.apps.groupSaving")
                            : tr("capsule.apps.groupSave")}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <span
                        className={`cap-aux-group-icon ${groupColorClass(group.color_token)}`}
                        aria-hidden="true"
                      >
                        <GroupIcon size={11} strokeWidth={2} />
                      </span>
                      <span className="cap-gm-name" data-tip={group.name}>
                        {group.name}
                      </span>
                      <span className="cap-gm-count" aria-hidden="true">
                        {group.item_count}
                      </span>
                      <span className="cap-gm-actions">
                        <button
                          type="button"
                          className="cap-gm-act"
                          aria-label={tr("capsule.apps.groupEditAria", { name: group.name })}
                          data-tip={tr("capsule.apps.groupEdit")}
                          disabled={busyKey !== null}
                          onClick={() => startEdit(group)}
                        >
                          <Pencil size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="cap-gm-act"
                          aria-label={tr("capsule.apps.groupMoveUpAria", { name: group.name })}
                          data-tip={tr("capsule.apps.groupMoveUpAria", { name: group.name })}
                          disabled={busyKey !== null || index === 0}
                          onClick={() => void moveGroup(group, -1)}
                        >
                          <ArrowUp size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="cap-gm-act"
                          aria-label={tr("capsule.apps.groupMoveDownAria", { name: group.name })}
                          data-tip={tr("capsule.apps.groupMoveDownAria", { name: group.name })}
                          disabled={busyKey !== null || index === groups.length - 1}
                          onClick={() => void moveGroup(group, 1)}
                        >
                          <ArrowDown size={11} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="cap-gm-act cap-gm-act-danger"
                          aria-label={tr("capsule.apps.groupDeleteAria", { name: group.name })}
                          data-tip={tr("capsule.apps.groupDelete")}
                          disabled={busyKey !== null}
                          onClick={() => {
                            setEditing(null);
                            setEditorError(null);
                            setPendingDelete({ id: group.id, name: group.name });
                          }}
                        >
                          <Trash2 size={11} aria-hidden="true" />
                        </button>
                      </span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="cap-foot">
        <span className="cap-foot-note">
          {notice ?? tr("capsule.apps.groupsFootNote")}
        </span>
      </div>
    </>
  );
}