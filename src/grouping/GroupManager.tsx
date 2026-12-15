//! 通用分区管理核心：列表 / 新建 / 重命名 / 删除 / 图标 / 颜色 / 排序。
//!
//! 业务模块只通过 props 与 footer 插槽接入（暂存架的整组投递、浏览器的批量打开
//! 等专属操作都留在各自适配层），公共组件内部不出现任何 `if (module === ...)`。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, GripVertical, Plus, Trash2, X } from "lucide-react";

import { Dialog } from "../components/ui";
import type {
  GroupColorToken,
  GroupIconKey,
  GroupOrderPolicy,
  GroupPresentation,
} from "../lib/contracts/models/grouping";
import { errorMessage } from "../lib/errors";
import { GROUP_COLOR_KEYS, GROUP_ICON_KEYS, groupColorClass, groupIcon } from "./visuals";
import { moveGroupByOffset, reorderGroupBefore } from "./order";
import { useGroupDragSession } from "./useGroupDragSession";

export interface GroupManagerLabels {
  title: string;
  listLabel: string;
  count: (n: number) => string;
  newPlaceholder: string;
  create: string;
  name: string;
  icon: string;
  color: string;
  saveAppearance: string;
  delete: string;
  emptyList: string;
  emptyEditor: string;
  builtinBadge: string;
  hint?: string;
  createNameRequired: string;
  cancelChanges?: string;
  unsavedHint?: string;
}

export interface GroupManagerProps {
  open: boolean;
  focusNewName?: boolean;
  defaultIconKey?: GroupIconKey;
  groups: GroupPresentation[];
  onClose: () => void;
  /** 返回已创建的分区或 ID；刷新失败时仍可选中它，避免重复创建。 */
  onCreate: (name: string) => Promise<GroupPresentation | string | void>;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onAppearance: (id: string, icon: GroupIconKey, color: GroupColorToken) => Promise<void>;
  onReorder: (ids: string[]) => Promise<void>;
  /** 固定首位等业务排序策略。 */
  policy: GroupOrderPolicy;
  /** 生成 DOM class 前缀，例如 `shelf-group-manager`。 */
  classPrefix: string;
  labels: GroupManagerLabels;
  /** 条目单位文案，如「项」「个网址」。 */
  itemUnit: string;
  /** 图标底色点 / 颜色填充块的 class（各模块沿用既有视觉 token class）。 */
  dotClass?: string;
  fillClass?: string;
  /** 删除前确认；返回 false 时取消。 */
  confirmDelete?: (group: GroupPresentation) => boolean;
  /** 业务适配层专属操作（投递 / 打开分区 / 打开全部）。 */
  footer?: (group: GroupPresentation) => ReactNode;
}

interface GroupEditorDraft {
  id: string | null;
  name: string;
  iconKey: GroupIconKey;
  colorToken: GroupColorToken;
}

export default function GroupManager({
  open,
  focusNewName,
  defaultIconKey = "folder",
  groups,
  onClose,
  onCreate,
  onRename,
  onDelete,
  onAppearance,
  onReorder,
  policy,
  classPrefix,
  labels,
  itemUnit,
  dotClass,
  fillClass,
  confirmDelete,
  footer,
}: GroupManagerProps) {
  const [ordered, setOrdered] = useState<GroupPresentation[]>(groups);
  const [selectedId, setSelectedId] = useState<string | null>(groups[0]?.id ?? null);
  const [draft, setDraft] = useState<GroupEditorDraft | null>(null);
  const [createdGroup, setCreatedGroup] = useState<GroupPresentation | null>(null);
  const createdGroupsSource = useRef(groups);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const drag = useGroupDragSession<string>();
  const cancelDrag = drag.cancel;

  useEffect(() => {
    if (!open) {
      cancelDrag();
      setDraft(null);
      setNewName("");
      setError(null);
    }
  }, [cancelDrag, open]);

  useEffect(() => {
    if (!open) return;
    const keepCreated = createdGroup && groups === createdGroupsSource.current &&
      !groups.some((group) => group.id === createdGroup.id);
    const next = keepCreated
      ? [...groups, createdGroup] : groups;
    setOrdered(next);
    setSelectedId((current) =>
      next.some((group) => group.id === current) ? current : next[0]?.id ?? null,
    );
    if (createdGroup && !keepCreated) setCreatedGroup(null);
  }, [createdGroup, groups, open]);

  const selected = useMemo(
    () => ordered.find((group) => group.id === selectedId) ?? null,
    [ordered, selectedId],
  );

  const currentDraft: GroupEditorDraft = draft && draft.id === selectedId ? draft : {
    id: selectedId,
    name: selected?.name ?? "",
    iconKey: selected?.icon_key ?? defaultIconKey,
    colorToken: selected?.color_token ?? "neutral",
  };
  const { name: nameDraft, iconKey, colorToken } = currentDraft;
  const nameChanged = !!selected && nameDraft.trim() !== selected.name;
  const appearanceChanged = !!selected &&
    (iconKey !== selected.icon_key || colorToken !== selected.color_token);
  const dirty = nameChanged || appearanceChanged;

  const selectGroup = (id: string) => {
    if (busyRef.current || id === selectedId) return;
    setSelectedId(id);
    setDraft(null);
    setError(null);
  };

  const run = async (action: () => Promise<void>): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  /** 提交失败必须恢复成 Store 的权威顺序，不能让弹层长期与后端不一致。 */
  const persistOrder = async (next: GroupPresentation[]) => {
    setOrdered(next);
    await run(async () => {
      try {
        await onReorder(next.map((group) => group.id));
      } catch (e) {
        setOrdered(groups);
        throw e;
      }
    });
  };

  const move = (id: string, delta: number) => {
    const result = moveGroupByOffset(ordered, id, delta, policy);
    if (!result.next) {
      if (result.error) setError(result.error.message);
      return;
    }
    void persistOrder(result.next);
  };

  const dropOn = (sourceId: string, targetId: string) => {
    const result = reorderGroupBefore(ordered, sourceId, targetId, policy);
    if (!result.next) {
      if (result.error) setError(result.error.message);
      return;
    }
    void persistOrder(result.next);
  };

  const create = () => {
    const name = newName.trim();
    if (!name) {
      setError(labels.createNameRequired);
      return;
    }
    void run(async () => {
      const created = await onCreate(name);
      setNewName("");
      if (!created) return;
      const group = typeof created === "string" ? {
        id: created, name, sort_order: ordered.length, item_count: 0,
        icon_key: defaultIconKey, color_token: "neutral" as const,
      } : created;
      createdGroupsSource.current = groups;
      setCreatedGroup(group);
      setSelectedId(group.id);
      const appearance = selected
        ? { iconKey: group.icon_key, colorToken: group.color_token }
        : { iconKey, colorToken };
      setDraft({ id: group.id, name: group.name, ...appearance });
      // 创建已成功：后续外观失败时保留同一分区和草稿，由“保存外观”重试。
      if (!selected && (iconKey !== group.icon_key || colorToken !== group.color_token)) {
        await onAppearance(group.id, iconKey, colorToken);
        setCreatedGroup((current) => current?.id === group.id
          ? { ...current, icon_key: iconKey, color_token: colorToken } : current);
      }
    });
  };

  const remove = (group: GroupPresentation) => {
    if (confirmDelete && !confirmDelete(group)) return;
    void run(async () => {
      await onDelete(group.id);
    });
  };

  const iconChoices = GROUP_ICON_KEYS;
  const dot = dotClass ?? `${classPrefix}-color-dot`;
  const fill = fillClass ?? `${classPrefix}-color-fill`;

  return (
    <Dialog
      open={open}
      onClose={() => { if (!busyRef.current) onClose(); }}
      title={labels.title}
      size="lg"
      className={`${classPrefix}-dialog`}
      dismissOnScrim={!busy}
    >
      <div className={classPrefix}>
        <section className={`${classPrefix}-list`} aria-label={labels.listLabel}>
          <div className={`${classPrefix}-head`}>
            <span>{labels.listLabel}</span>
            <span className={`${classPrefix}-count`}>{labels.count(ordered.length)}</span>
          </div>
          <div className={`${classPrefix}-add`}>
            <input
              className="input sm"
              value={newName}
              aria-label={labels.newPlaceholder}
              data-autofocus={focusNewName || undefined}
              placeholder={labels.newPlaceholder}
              maxLength={40}
              disabled={busy}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                create();
              }}
            />
            <button
              type="button"
              className={`icon-btn sm ${classPrefix}-create`}
              aria-label={labels.create}
              data-tip={labels.create}
              disabled={busy || !newName.trim()}
              onClick={create}
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </div>
          <div className={`${classPrefix}-rows`}>
            {ordered.map((group, index) => {
              const active = group.id === selectedId;
              const Icon = groupIcon(active ? iconKey : group.icon_key);
              return (
                <div
                  key={group.id}
                  className={`${classPrefix}-row${active ? " is-active" : ""}${
                    drag.source === group.id ? " is-dragging" : ""
                  }`}
                  draggable={!busy}
                  onDragStart={(event) => drag.start(event, group.id, "text/x-group-id", group.id)}
                  onDragEnd={cancelDrag}
                  onDragOver={(event) => drag.over(event, group.id)}
                  onDragLeave={(event) => drag.leave(event, group.id)}
                  onDrop={(event) => {
                    const sourceId = drag.take(event);
                    if (sourceId !== null && !busy) dropOn(sourceId, group.id);
                  }}
                  onClick={() => selectGroup(group.id)}
                >
                  <GripVertical size={14} className={`${classPrefix}-grip`} aria-hidden="true" />
                  <span className={`${dot} ${groupColorClass(active ? colorToken : group.color_token)}`}>
                    <Icon size={14} aria-hidden="true" />
                  </span>
                  <span className={`${classPrefix}-name`}>
                    {group.name}
                    {group.builtin && <span className={`${classPrefix}-builtin`}>{labels.builtinBadge}</span>}
                  </span>
                  <span className={`${classPrefix}-stat`}>
                    {group.item_count} {itemUnit}
                  </span>
                  <div className={`${classPrefix}-move`} aria-label="调整排序">
                    <button
                      type="button"
                      className="icon-btn xs"
                      aria-label="上移分区"
                      disabled={busy || index === 0}
                      onClick={(event) => {
                        event.stopPropagation();
                        move(group.id, -1);
                      }}
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn xs"
                      aria-label="下移分区"
                      disabled={busy || index === ordered.length - 1}
                      onClick={(event) => {
                        event.stopPropagation();
                        move(group.id, 1);
                      }}
                    >
                      <ArrowDown size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
            {ordered.length === 0 && (
              <div className={`${classPrefix}-empty`}>{labels.emptyList}</div>
            )}
          </div>
        </section>

        <section className={`${classPrefix}-editor`} aria-label={`${labels.title}设置`}>
          {selected ? (
            <label className={`${classPrefix}-field`}>
              <span>{labels.name}</span>
              <div className={`${classPrefix}-name-edit`}>
                <input
                  className="input sm"
                  value={nameDraft}
                  maxLength={40}
                  disabled={busy}
                  onChange={(event) => setDraft({ ...currentDraft, name: event.target.value })}
                />
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label="保存分区名称"
                  disabled={busy || !nameDraft.trim() || !nameChanged}
                  onClick={() =>
                    void run(async () => {
                      await onRename(selected.id, nameDraft.trim());
                      setCreatedGroup((current) => current?.id === selected.id
                        ? { ...current, name: nameDraft.trim() } : current);
                    })
                  }
                >
                  <Check size={13} />
                </button>
              </div>
            </label>
          ) : <p className={`${classPrefix}-hint`}>{labels.emptyEditor}</p>}

          <div className={`${classPrefix}-field`}>
            <span>{labels.icon}</span>
            <div className={`${classPrefix}-icon-grid ${groupColorClass(colorToken)}`}>
              {iconChoices.map((key) => {
                const Icon = groupIcon(key);
                return (
                  <button
                    key={key}
                    type="button"
                    className={`${classPrefix}-icon-choice${iconKey === key ? " is-active" : ""}`}
                    aria-label={`选择图标 ${key}`}
                    aria-pressed={iconKey === key}
                    disabled={busy}
                    onClick={() => setDraft({ ...currentDraft, iconKey: key })}
                  >
                    <Icon size={15} />
                  </button>
                );
              })}
            </div>
          </div>

          <div className={`${classPrefix}-field`}>
            <span>{labels.color}</span>
            <div className={`${classPrefix}-color-grid`}>
              {GROUP_COLOR_KEYS.map((token) => (
                <button
                  key={token}
                  type="button"
                  className={`${classPrefix}-color-choice${
                    colorToken === token ? " is-active" : ""
                  }`}
                  aria-label={`选择颜色 ${token}`}
                  aria-pressed={colorToken === token}
                  disabled={busy}
                  onClick={() => setDraft({ ...currentDraft, colorToken: token })}
                >
                  <span className={`${dot} ${groupColorClass(token)}`}>
                    <span className={`${fill}`} />
                  </span>
                </button>
              ))}
            </div>
          </div>

          {selected ? (
            <>
              {dirty && labels.unsavedHint && <p className={`${classPrefix}-hint`} role="status">{labels.unsavedHint}</p>}
              <div className={`${classPrefix}-editor-actions`}>
                {footer?.(selected)}
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={
                    busy ||
                    !appearanceChanged
                  }
                  onClick={() =>
                    void run(async () => {
                      await onAppearance(selected.id, iconKey, colorToken);
                      setCreatedGroup((current) => current?.id === selected.id
                        ? { ...current, icon_key: iconKey, color_token: colorToken } : current);
                    })
                  }
                >
                  {labels.saveAppearance}
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy || !dirty}
                  onClick={() => { setDraft(null); setError(null); }}
                >
                  {labels.cancelChanges ?? "取消修改"}
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={busy || selected.builtin}
                  data-tip={selected.builtin ? "内置分区不可删除" : undefined}
                  onClick={() => remove(selected)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  {labels.delete}
                </button>
              </div>
              {labels.hint && <p className={`${classPrefix}-hint`}>{labels.hint}</p>}
            </>
          ) : null}
          {error && (
            <div className={`${classPrefix}-error`} role="alert">
              <X size={13} aria-hidden="true" />
              {error}
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}
