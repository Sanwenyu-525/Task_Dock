//! 暂存分区管理：新建 / 重命名 / 删除 / 图标与颜色 / 拖拽排序。
//!
//! 只做分区元数据，不触碰条目内容、文件路径与筛选状态。

import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Plus,
  Trash2,
  Check,
  Send,
  X,
} from "lucide-react";
import { Dialog } from "../ui";
import type { ShelfGroup } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import {
  GROUP_COLOR_KEYS,
  GROUP_ICON_KEYS,
  shelfGroupColorClass,
  shelfGroupIcon,
} from "./shelfGroupVisuals";

export interface ShelfGroupManagerProps {
  open: boolean;
  groups: ShelfGroup[];
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onAppearance: (
    id: string,
    iconKey: ShelfGroup["icon_key"],
    colorToken: ShelfGroup["color_token"],
  ) => Promise<void>;
  onReorder: (ids: string[]) => Promise<void>;
  /** 打开分区投递对话框。 */
  onDeliver: (group: ShelfGroup) => void;
}

export default function ShelfGroupManager({
  open,
  groups,
  onClose,
  onCreate,
  onRename,
  onDelete,
  onAppearance,
  onReorder,
  onDeliver,
}: ShelfGroupManagerProps) {
  const { t } = useLocale();
  const [ordered, setOrdered] = useState<ShelfGroup[]>(groups);
  const [selectedId, setSelectedId] = useState<string | null>(groups[0]?.id ?? null);
  const [nameDraft, setNameDraft] = useState("");
  const [iconKey, setIconKey] = useState<ShelfGroup["icon_key"]>("folder");
  const [colorToken, setColorToken] = useState<ShelfGroup["color_token"]>("neutral");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setOrdered(groups);
    setSelectedId((current) =>
      groups.some((group) => group.id === current) ? current : groups[0]?.id ?? null,
    );
  }, [groups, open]);

  const selected = useMemo(
    () => ordered.find((group) => group.id === selectedId) ?? null,
    [ordered, selectedId],
  );

  useEffect(() => {
    if (!selected) return;
    setNameDraft(selected.name);
    setIconKey(selected.icon_key);
    setColorToken(selected.color_token);
  }, [selected]);

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const persistOrder = async (next: ShelfGroup[]) => {
    setOrdered(next);
    await run(() => onReorder(next.map((group) => group.id)));
  };

  /** 默认分区必须固定在第一位：任何重排结果把它挤离首位都在前端拦截，不发请求。 */
  const guardDefaultFirst = (next: ShelfGroup[]): boolean => {
    if (next[0]?.id !== "shelf-default") {
      setError(t("shelf.group.defaultLocked"));
      return false;
    }
    return true;
  };

  const move = (id: string, delta: number) => {
    const index = ordered.findIndex((group) => group.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= ordered.length) return;
    const next = [...ordered];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    if (!guardDefaultFirst(next)) return;
    void persistOrder(next);
  };

  const dropOn = (targetId: string) => {
    if (!dragging || dragging === targetId) return;
    const from = ordered.findIndex((group) => group.id === dragging);
    const to = ordered.findIndex((group) => group.id === targetId);
    if (from < 0 || to < 0) return;
    const next = [...ordered];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    if (!guardDefaultFirst(next)) {
      setDragging(null);
      return;
    }
    setDragging(null);
    void persistOrder(next);
  };

  const create = () => {
    const name = newName.trim();
    if (!name) {
      setError("请输入分区名称");
      return;
    }
    void run(async () => {
      await onCreate(name);
      setNewName("");
    });
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="分区管理"
      size="lg"
      className="shelf-group-manager-dialog"
      dismissOnScrim={!busy}
    >
      <div className="shelf-group-manager">
        <section className="shelf-group-manager-list" aria-label="分区列表">
          <div className="shelf-group-manager-head">
            <span>分区</span>
            <span className="shelf-group-manager-count">{ordered.length} 个</span>
          </div>
          <div className="shelf-group-manager-rows">
            {ordered.map((group, index) => {
              const Icon = shelfGroupIcon(group.icon_key);
              const active = group.id === selectedId;
              return (
                <div
                  key={group.id}
                  className={`shelf-group-manager-row${active ? " is-active" : ""}${
                    dragging === group.id ? " is-dragging" : ""
                  }`}
                  draggable={!busy}
                  onDragStart={(event) => {
                    setDragging(group.id);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/x-shelf-group", group.id);
                  }}
                  onDragEnd={() => setDragging(null)}
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    dropOn(group.id);
                  }}
                  onClick={() => setSelectedId(group.id)}
                >
                  <GripVertical size={14} className="shelf-group-manager-grip" aria-hidden="true" />
                  <span className={`shelf-group-color-dot ${shelfGroupColorClass(group.color_token)}`}>
                    <Icon size={14} aria-hidden="true" />
                  </span>
                  <span className="shelf-group-manager-name">
                    {group.name}
                    {group.builtin && <span className="shelf-group-builtin">内置</span>}
                  </span>
                  <span className="shelf-group-manager-stat">{group.file_count} 项</span>
                  <div className="shelf-group-manager-move" aria-label="调整排序">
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
              <div className="shelf-group-manager-empty">还没有分区，先新建一个。</div>
            )}
          </div>

          <div className="shelf-group-manager-add">
            <input
              className="input sm"
              value={newName}
              placeholder="新分区名称（1~40 字符）"
              maxLength={40}
              disabled={busy}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") create();
              }}
            />
            <button
              type="button"
              className="btn sm"
              disabled={busy || !newName.trim()}
              onClick={create}
            >
              <Plus size={13} aria-hidden="true" />
              新建
            </button>
          </div>
        </section>

        <section className="shelf-group-manager-editor" aria-label="分区设置">
          {selected ? (
            <>
              <label className="shelf-group-field">
                <span>名称</span>
                <div className="shelf-group-name-edit">
                  <input
                    className="input sm"
                    value={nameDraft}
                    maxLength={40}
                    disabled={busy}
                    onChange={(event) => setNameDraft(event.target.value)}
                  />
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label="保存分区名称"
                    disabled={busy || !nameDraft.trim() || nameDraft.trim() === selected.name}
                    onClick={() =>
                      void run(async () => {
                        await onRename(selected.id, nameDraft.trim());
                      })
                    }
                  >
                    <Check size={13} />
                  </button>
                </div>
              </label>

              <div className="shelf-group-field">
                <span>图标</span>
                <div className="shelf-group-icon-grid">
                  {GROUP_ICON_KEYS.map((key) => {
                    const Icon = shelfGroupIcon(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        className={`shelf-group-icon-choice${iconKey === key ? " is-active" : ""}`}
                        aria-label={`选择图标 ${key}`}
                        aria-pressed={iconKey === key}
                        disabled={busy}
                        onClick={() => setIconKey(key)}
                      >
                        <Icon size={15} />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="shelf-group-field">
                <span>颜色</span>
                <div className="shelf-group-color-grid">
                  {GROUP_COLOR_KEYS.map((token) => (
                    <button
                      key={token}
                      type="button"
                      className={`shelf-group-color-choice ${shelfGroupColorClass(token)}${
                        colorToken === token ? " is-active" : ""
                      }`}
                      aria-label={`选择颜色 ${token}`}
                      aria-pressed={colorToken === token}
                      disabled={busy}
                      onClick={() => setColorToken(token)}
                    >
                      <span className="shelf-group-color-dot">
                        <span className="shelf-group-color-fill" />
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="shelf-group-editor-actions">
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  onClick={() => onDeliver(selected)}
                >
                  <Send size={13} aria-hidden="true" />
                  {t("shelf.group.deliver")}
                </button>
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={
                    busy ||
                    (iconKey === selected.icon_key && colorToken === selected.color_token)
                  }
                  onClick={() =>
                    void run(async () => {
                      await onAppearance(selected.id, iconKey, colorToken);
                    })
                  }
                >
                  保存外观
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={busy || selected.builtin}
                  title={selected.builtin ? "内置分区不可删除" : undefined}
                  onClick={() =>
                    void run(async () => {
                      await onDelete(selected.id);
                    })
                  }
                >
                  <Trash2 size={13} aria-hidden="true" />
                  删除分区
                </button>
              </div>
              <p className="shelf-group-hint">
                文件夹固定显示在「固定文件夹」区，其余条目按分区归档；删除分区会把条目移回默认分区，不删文件。
              </p>
            </>
          ) : (
            <div className="shelf-group-manager-empty">选择左侧分区后可编辑名称与外观。</div>
          )}
          {error && (
            <div className="shelf-group-manager-error" role="alert">
              <X size={13} aria-hidden="true" />
              {error}
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}
