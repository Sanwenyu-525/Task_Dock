//! 笔记引用暂存条目：搜索 Shelf 条目并建立弱引用（支持多选与分页）。
//!
//! 引用不复制文件、不保存磁盘路径；被引用条目被清理后，后端返回
//! `state=missing`，由笔记侧只展示失效状态与解除入口。缺失（exists_state=
//! missing）条目不可作为有效引用选择；界面只显示安全名称，不回显 original_path。

import { useEffect, useMemo, useState } from "react";
import { FolderSearch, Loader2, Link2 } from "lucide-react";
import { Dialog, SearchField } from "../ui";
import { shelfList, type ShelfItem } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";

const SHELF_PAGE_SIZE = 50;

export interface NoteShelfLinkDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (shelfItemIds: string[]) => Promise<void>;
}

function itemInvalid(item: ShelfItem): boolean {
  return item.exists_state === "missing";
}

export default function NoteShelfLinkDialog({
  open,
  onClose,
  onConfirm,
}: NoteShelfLinkDialogProps) {
  const { t } = useLocale();
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<ShelfItem[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setSelectedIds(new Set());
    setOffset(0);
    setError(null);
    setBusy(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    const timer = window.setTimeout(
      () => {
        void shelfList({ search: search.trim(), limit: SHELF_PAGE_SIZE, offset })
          .then((page) => {
            if (!alive) return;
            setItems((prev) => (offset === 0 ? page.items : [...prev, ...page.items]));
            setHasMore(page.items.length === SHELF_PAGE_SIZE);
            setLoading(false);
          })
          .catch((e) => {
            if (!alive) return;
            setItems([]);
            setLoading(false);
            setError(errorMessage(e));
          });
      },
      search ? 220 : 0,
    );
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, search, offset]);

  const toggle = (item: ShelfItem) => {
    if (itemInvalid(item)) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        next.add(item.id);
      }
      return next;
    });
  };

  const confirm = async () => {
    if (busy || selectedIds.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm([...selectedIds]);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const selectedCount = useMemo(() => selectedIds.size, [selectedIds]);

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (busy) return;
        onClose();
      }}
      title={t("notes.shelfDialog.title")}
      size="md"
      dismissOnScrim={!busy}
      footer={
        <>
          <button
            type="button"
            className="btn primary sm"
            disabled={busy || selectedCount === 0}
            onClick={() => void confirm()}
          >
            {busy ? <Loader2 size={12} className="notes-spin" /> : <Link2 size={12} />}
            {t("notes.shelfDialog.confirm", { count: selectedCount })}
          </button>
          <button type="button" className="btn sm" disabled={busy} onClick={onClose}>
            {t("notes.shelfDialog.cancel")}
          </button>
        </>
      }
    >
      <div className="notes-shelf-link-dialog">
        <p className="capture-deliver-hint">{t("notes.shelfDialog.hint")}</p>
        <SearchField
          value={search}
          onChange={setSearch}
          ariaLabel={t("notes.shelfDialog.searchAria")}
          placeholder={t("notes.shelfDialog.searchPlaceholder")}
          clearLabel={t("notes.shelfDialog.clearSearch")}
          size="compact"
        />
        <div className="notes-shelf-link-list" role="listbox" aria-label={t("notes.shelfDialog.listAria")}>
          {loading ? (
            <p className="capture-deliver-empty">
              <Loader2 size={12} className="notes-spin" /> {t("notes.shelfDialog.loading")}
            </p>
          ) : items.length === 0 ? (
            <p className="capture-deliver-empty">
              <FolderSearch size={12} /> {t("notes.shelfDialog.empty")}
            </p>
          ) : (
            items.map((item) => {
              const invalid = itemInvalid(item);
              const selected = selectedIds.has(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-disabled={invalid}
                  className={`notes-shelf-link-candidate${selected ? " is-selected" : ""}${invalid ? " is-missing" : ""}`}
                  disabled={invalid}
                  onClick={() => toggle(item)}
                >
                  <span>{item.display_name || item.id}</span>
                  <em>{item.kind}</em>
                  {invalid && <em>{t("notes.shelfDialog.missing")}</em>}
                </button>
              );
            })
          )}
        </div>
        {hasMore && !loading && (
          <button
            type="button"
            className="btn sm"
            onClick={() => setOffset((current) => current + SHELF_PAGE_SIZE)}
          >
            {t("transfer.loadMore")}
          </button>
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
