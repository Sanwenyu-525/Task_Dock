//! 笔记分类管理：新建 / 重命名 / 外观 / 删除 / 排序。
//!
//! 分类是正文之外的元数据：这里所有写操作都不递增笔记 revision，也不触发
//! 正文自动保存；删除分类只把笔记归入未分类。

import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Briefcase,
  Folder,
  Lightbulb,
  Plus,
  Star,
  Tag,
  Trash2,
} from "lucide-react";
import { Dialog } from "../ui";
import type { NoteCategory } from "../../store/useNotesStore";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";

const ICON_KEYS: NoteCategory["icon_key"][] = ["folder", "tag", "book", "star", "idea", "work"];
const COLOR_KEYS: NoteCategory["color_token"][] = [
  "neutral",
  "accent",
  "green",
  "amber",
  "red",
  "blue",
];

function CategoryIcon({ icon }: { icon: NoteCategory["icon_key"] }) {
  const Icon =
    icon === "tag"
      ? Tag
      : icon === "book"
        ? BookOpen
        : icon === "star"
          ? Star
          : icon === "idea"
            ? Lightbulb
            : icon === "work"
              ? Briefcase
              : Folder;
  return <Icon size={12} aria-hidden="true" />;
}

export interface NoteCategoryManagerProps {
  open: boolean;
  categories: NoteCategory[];
  onClose: () => void;
  onCreate: (
    name: string,
    iconKey: NoteCategory["icon_key"],
    colorToken: NoteCategory["color_token"],
  ) => Promise<void>;
  onRename: (
    id: string,
    name: string,
    iconKey: NoteCategory["icon_key"],
    colorToken: NoteCategory["color_token"],
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onReorder: (ids: string[]) => Promise<void>;
}

export default function NoteCategoryManager({
  open,
  categories,
  onClose,
  onCreate,
  onRename,
  onDelete,
  onReorder,
}: NoteCategoryManagerProps) {
  const { t } = useLocale();
  const iconLabel = (key: NoteCategory["icon_key"]) =>
    t(`notes.cat.icon.${key}` as MessageKey);
  const colorLabel = (key: NoteCategory["color_token"]) =>
    t(`notes.cat.color.${key}` as MessageKey);
  const [ordered, setOrdered] = useState(categories);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [icon, setIcon] = useState<NoteCategory["icon_key"]>("folder");
  const [color, setColor] = useState<NoteCategory["color_token"]>("neutral");
  const [newName, setNewName] = useState("");
  const [newIcon, setNewIcon] = useState<NoteCategory["icon_key"]>("folder");
  const [newColor, setNewColor] = useState<NoteCategory["color_token"]>("neutral");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setOrdered(categories);
    setSelectedId((current) =>
      categories.some((category) => category.id === current)
        ? current
        : categories[0]?.id ?? null,
    );
    setError(null);
    setConfirmDeleteId(null);
  }, [categories, open]);

  const selected = useMemo(
    () => ordered.find((category) => category.id === selectedId) ?? null,
    [ordered, selectedId],
  );

  useEffect(() => {
    if (!selected) return;
    setNameDraft(selected.name);
    setIcon(selected.icon_key);
    setColor(selected.color_token);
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

  const saveSelected = () => {
    if (!selected || !nameDraft.trim()) return;
    if (
      nameDraft.trim() === selected.name &&
      icon === selected.icon_key &&
      color === selected.color_token
    ) {
      return;
    }
    return run(() => onRename(selected.id, nameDraft.trim(), icon, color));
  };

  const create = () => {
    if (!newName.trim()) return;
    return run(async () => {
      await onCreate(newName.trim(), newIcon, newColor);
      setNewName("");
    });
  };

  const move = (id: string, delta: number) => {
    const index = ordered.findIndex((category) => category.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= ordered.length) return;
    const previous = ordered;
    const next = [...ordered];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    setOrdered(next);
    void run(async () => {
      try {
        await onReorder(next.map((category) => category.id));
      } catch (error) {
        // 排序失败：恢复原本地顺序，不保留乐观位移。
        setOrdered(previous);
        throw error;
      }
    });
  };

  const remove = (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setConfirmDeleteId(null);
    void run(async () => {
      await onDelete(id);
      setSelectedId(null);
    });
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (busy) return;
        onClose();
      }}
      title={t("notes.catManager.title")}
      size="md"
      dismissOnScrim={!busy}
      footer={
        <button type="button" className="btn sm" disabled={busy} onClick={onClose}>
          {t("notes.catManager.done")}
        </button>
      }
    >
      <div className="note-category-manager">
        <div className="note-category-create">
          <input
            className="input sm"
            value={newName}
            maxLength={40}
            placeholder={t("notes.catManager.newNamePlaceholder")}
            aria-label={t("notes.catManager.newNameAria")}
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void create();
            }}
          />
          <select
            className="input sm"
            value={newIcon}
            aria-label={t("notes.catManager.newIconAria")}
            onChange={(event) => setNewIcon(event.target.value as NoteCategory["icon_key"])}
          >
            {ICON_KEYS.map((key) => (
              <option key={key} value={key}>
                {iconLabel(key)}
              </option>
            ))}
          </select>
          <select
            className="input sm"
            value={newColor}
            aria-label={t("notes.catManager.newColorAria")}
            onChange={(event) => setNewColor(event.target.value as NoteCategory["color_token"])}
          >
            {COLOR_KEYS.map((key) => (
              <option key={key} value={key}>
                {colorLabel(key)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn primary sm"
            disabled={busy || !newName.trim()}
            onClick={() => void create()}
          >
            <Plus size={12} /> {t("notes.catManager.create")}
          </button>
        </div>

        {ordered.length === 0 ? (
          <p className="capture-deliver-empty">{t("notes.catManager.empty")}</p>
        ) : (
          <div className="note-category-list" role="listbox" aria-label={t("notes.catManager.listAria")}>
            {ordered.map((category, index) => (
              <div
                key={category.id}
                className={`note-category-row${selectedId === category.id ? " is-selected" : ""}`}
              >
                <button
                  type="button"
                  className={`note-category-main note-category-color-${category.color_token}`}
                  role="option"
                  aria-selected={selectedId === category.id}
                  onClick={() => setSelectedId(category.id)}
                >
                  <CategoryIcon icon={category.icon_key} />
                  <span>{category.name}</span>
                  <em>{category.note_count}</em>
                </button>
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label={t("notes.catManager.upAria")}
                  disabled={index === 0 || busy}
                  onClick={() => move(category.id, -1)}
                >
                  <ArrowUp size={11} />
                </button>
                <button
                  type="button"
                  className="icon-btn sm"
                  aria-label={t("notes.catManager.downAria")}
                  disabled={index === ordered.length - 1 || busy}
                  onClick={() => move(category.id, 1)}
                >
                  <ArrowDown size={11} />
                </button>
                <button
                  type="button"
                  className={`btn sm${confirmDeleteId === category.id ? " danger" : ""}`}
                  disabled={busy}
                  onClick={() => remove(category.id)}
                >
                  <Trash2 size={11} />{" "}
                  {confirmDeleteId === category.id ? t("notes.catManager.confirmDelete") : ""}
                </button>
              </div>
            ))}
          </div>
        )}

        {selected && (
          <div className="note-category-edit">
            <span className="notes-tags-label">
              {t("notes.catManager.editLabel", { name: selected.name })}
            </span>
            <div className="note-category-edit-row">
              <input
                className="input sm"
                value={nameDraft}
                maxLength={40}
                aria-label={t("notes.catManager.nameAria")}
                onChange={(event) => setNameDraft(event.target.value)}
              />
              <select
                className="input sm"
                value={icon}
                aria-label={t("notes.catManager.iconAria")}
                onChange={(event) => setIcon(event.target.value as NoteCategory["icon_key"])}
              >
                {ICON_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {iconLabel(key)}
                  </option>
                ))}
              </select>
              <select
                className="input sm"
                value={color}
                aria-label={t("notes.catManager.colorAria")}
                onChange={(event) => setColor(event.target.value as NoteCategory["color_token"])}
              >
                {COLOR_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {colorLabel(key)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn sm primary"
                disabled={busy || !nameDraft.trim()}
                onClick={() => void saveSelected()}
              >
                {t("notes.catManager.save")}
              </button>
            </div>
          </div>
        )}

        {error && (
          <p className="capture-deliver-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
