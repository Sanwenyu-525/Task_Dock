//! 桌面层快速抽屉：左侧分区胶囊/暂存托盘胶囊悬停 170ms 后弹出的普通置顶预览窗口。
//!
//! 只读：显示分区标题、桌面路径、文件数量与最多 12 个真实图标（暂存托盘显示最近 4 项）；
//! 窗口由后端显示/隐藏并从事件同步；不抢焦点、不接收输入、不挂到壁纸层。

import { useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, FileText, FolderKanban, Inbox, Layers, type LucideIcon } from "lucide-react";
import { useLocale } from "../hooks/useLocale";
import { shelfList } from "../lib/bridge/shelf";
import {
  desktopLayerDesktopFiles,
  onDesktopLayerLayoutChanged,
  type DesktopFiles,
} from "../lib/bridge/desktopLayer";
import {
  desktopLayerDrawerState,
  onDesktopLayerDrawer,
  type DrawerZone,
} from "../lib/bridge/desktopLayerDrawer";
import type { ShelfPage } from "../lib/contracts/models";
import CabinFileIcon from "./cabin/CabinFileIcon";
import { desktopFileDisplayName } from "./desktopFileDisplayName";
import { failedDesktopListing } from "./desktopLayoutContract";
import { hasPartition, isBuiltinZone, isCustomZone, partitionLabelFor } from "./partitionCatalog";
import {
  DRAWER_PREVIEW_LIMIT,
  DRAWER_SHELF_LIMIT,
  normalizeDrawerZone,
  shelfKindKey,
  shelfPreview,
  zonePath,
  zonePreview,
} from "./drawer/drawerModel";

const ZONE_ICONS: Record<"dev" | "docs" | "apps" | "inbox" | "shelf", LucideIcon> = {
  dev: FolderKanban,
  docs: FileText,
  apps: AppWindow,
  inbox: Inbox,
  shelf: Layers,
};

function titleFor(
  t: ReturnType<typeof useLocale>["t"],
  zone: DrawerZone,
  files: DesktopFiles | null,
): string {
  if (zone === "shelf") return t("desktopLayer.cabin.shelf");
  const keys = {
    dev: "desktopLayer.cabin.zone.dev",
    docs: "desktopLayer.cabin.zone.docs",
    apps: "desktopLayer.cabin.zone.apps",
    inbox: "desktopLayer.cabin.zone.inbox",
  } as const;
  return isBuiltinZone(zone) ? t(keys[zone]) : files && hasPartition(files, zone) ? partitionLabelFor(files, zone, t) : t("desktopLayer.drawer.error");
}

export default function DesktopLayerDrawer() {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [zone, setZone] = useState<DrawerZone | null>(null);
  const [files, setFiles] = useState<DesktopFiles | null>(null);
  const [shelf, setShelf] = useState<ShelfPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    let eventSeen = false;

    const apply = (nextOpen: boolean, nextZone: DrawerZone | null) => {
      eventSeen = true;
      const nextRevision = ++requestRef.current;
      setRevision(nextRevision);
      setOpen(nextOpen && nextZone !== null);
      if (nextOpen) {
        setZone(nextZone);
        setLoading(nextZone !== null);
        setError(null);
        // 预览窗口可能被复用/快速切换：不把旧目录或旧暂存快照显示在新打开的抽屉里。
        setFiles(null);
        setShelf(null);
      } else {
        setLoading(false);
      }
    };

    // 原生状态读取必须在监听安装后，避免状态已读、但下一次打开事件尚无监听器的竞态。
    const syncInitial = () => {
      if (!alive || eventSeen) return;
      void desktopLayerDrawerState()
        .then((state) => {
          if (!alive || eventSeen) return;
          apply(state.open, normalizeDrawerZone(state.zone));
        })
        .catch(() => {});
    };
    void onDesktopLayerDrawer((event) => {
      if (!alive) return;
      apply(event.open, event.zone);
    })
      .then((off) => {
        if (!alive) {
          off();
          return;
        }
        unlisten = off;
        syncInitial();
      })
      .catch(syncInitial);

    return () => {
      alive = false;
      requestRef.current++;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!open || !zone || zone === "shelf") return;
    let alive = true;
    let off: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void Promise.resolve().then(() => onDesktopLayerLayoutChanged(() => {
      if (!alive) return;
      ++requestRef.current;
      if (isCustomZone(zone)) { setFiles(null); setLoading(true); }
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => { if (alive) setRevision(requestRef.current); }, 50);
    })).then((fn) => { if (alive) off = fn; else fn(); }).catch(() => {});
    return () => { alive = false; if (timer !== undefined) clearTimeout(timer); off?.(); };
  }, [open, zone]);

  useEffect(() => {
    if (!open || !zone) return;
    let alive = true;
    setLoading(true);
    setError(null);
    if (zone === "shelf") {
      void shelfList({ sort: "recent", limit: DRAWER_SHELF_LIMIT }).then(
        (next) => {
          if (!alive || requestRef.current !== revision) return;
          setShelf(next);
          setLoading(false);
        },
        () => {
          if (!alive || requestRef.current !== revision) return;
          setError(t("desktopLayer.drawer.error"));
          setLoading(false);
        },
      );
    } else {
      void desktopLayerDesktopFiles().then(
        (next) => {
          if (!alive || requestRef.current !== revision) return;
          if (failedDesktopListing(next) || !hasPartition(next, zone)) {
            // 成功返回的 IPC payload 也可能是失败的空扫描，不能将其解释为真实空目录。
            setFiles(null);
            setError(t("desktopLayer.drawer.error"));
          } else {
            setFiles(next);
          }
          setLoading(false);
        },
        () => {
          if (!alive || requestRef.current !== revision) return;
          if (isCustomZone(zone)) setFiles(null);
          setError(t("desktopLayer.drawer.error"));
          setLoading(false);
        },
      );
    }
    return () => {
      alive = false;
    };
  }, [open, zone, revision, t]);

  const activeZone: DrawerZone = zone ?? "docs";
  const Icon = isCustomZone(activeZone) ? FolderKanban : ZONE_ICONS[activeZone];
  const isShelf = activeZone === "shelf";
  const zoneResult = useMemo(
    () => (isShelf ? null : zonePreview(files?.items ?? [], activeZone, DRAWER_PREVIEW_LIMIT)),
    [files, activeZone, isShelf],
  );
  const shelfResult = useMemo(() => shelfPreview(shelf, DRAWER_SHELF_LIMIT), [shelf]);
  const total = isShelf ? shelfResult.total : (zoneResult?.total ?? 0);
  // 新后端给出枚举范围：仅完整、未截断且零读错误的快照可宣称当前分区已读全。
  // 旧二进制不提供范围字段，保持既有只读预览行为，不将其宣称为新契约完整性证明。
  const hasScope = files !== null && (files.layout_revisions !== undefined ||
    files.listing_complete !== undefined || files.listing_truncated !== undefined || files.listing_read_errors !== undefined);
  const incomplete = !isShelf && hasScope && !(files?.listing_complete === true &&
    files.listing_truncated === false && files.listing_read_errors === 0);
  const path = isShelf ? null : zonePath(files);
  const waiting = loading && (isShelf ? !shelf : !files);

  return (
    <div
      className="dld-root"
      data-testid="desktop-layer-drawer"
      data-open={open ? true : undefined}
      data-zone={zone ?? undefined}
      data-testid-zone={activeZone}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="dld-shell">
        <header className="dld-head">
          <span className="dld-head-icon" aria-hidden="true">
            <Icon size={17} />
          </span>
          <div className="dld-head-text">
            <b>{titleFor(t, activeZone, files)}</b>
            <small title={path ?? undefined}>
              {isShelf
                ? t("desktopLayer.drawer.shelfSubtitle")
                : path || t("desktopLayer.drawer.pathFallback")}
            </small>
          </div>
          <span className="dld-count" data-testid="desktop-layer-drawer-count">
            {waiting || error
              ? "—"
              : isShelf
                ? t("desktopLayer.cabin.trayCount", { count: total })
                : t(incomplete ? "desktopLayer.drawer.partialCount" : "desktopLayer.cabin.filesCount", { count: total })}
          </span>
        </header>

        {waiting ? (
          <div className="dld-empty" data-testid="desktop-layer-drawer-loading">
            {t("desktopLayer.drawer.loading")}
          </div>
        ) : error ? (
          <div className="dld-empty is-error" data-testid="desktop-layer-drawer-error">
            {error}
          </div>
        ) : isShelf ? (
          shelfResult.items.length === 0 ? (
            <div className="dld-empty" data-testid="desktop-layer-drawer-empty">
              {t("desktopLayer.cabin.shelfEmpty")}
            </div>
          ) : (
            <div className="dld-shelf-list" data-testid="desktop-layer-drawer-shelf">
              {shelfResult.items.map((item) => (
                <div key={item.id} className="dld-shelf-row" title={item.display_name}>
                  <span className="dld-shelf-kind" aria-hidden="true">
                    {shelfKindKey(item.kind)}
                  </span>
                  <span className="dld-shelf-name">{item.display_name}</span>
                </div>
              ))}
            </div>
          )
        ) : zoneResult && zoneResult.items.length === 0 ? (
          <div className="dld-empty" data-testid="desktop-layer-drawer-empty">
            {t(incomplete ? "desktopLayer.drawer.partialEmpty" : "desktopLayer.cabin.zoneEmpty")}
          </div>
        ) : (
          <div className="dld-grid" data-testid="desktop-layer-drawer-grid">
            {(zoneResult?.items ?? []).map((item) => (
              <div key={item.id} className="dld-file" title={item.path}>
                <CabinFileIcon item={item} />
                <span className="dld-file-name">{desktopFileDisplayName(item)}</span>
              </div>
            ))}
          </div>
        )}

        <footer className="dld-foot">
          {isShelf && shelfResult.hidden > 0 ? (
            <span>{t("desktopLayer.drawer.shelfMore", { count: shelfResult.hidden })}</span>
          ) : incomplete ? (
            <span>{zoneResult && zoneResult.hidden > 0
              ? t("desktopLayer.drawer.partialMore", { count: zoneResult.hidden })
              : t("desktopLayer.drawer.partialHint")}</span>
          ) : !isShelf && zoneResult && zoneResult.hidden > 0 ? (
            <span>{t("desktopLayer.drawer.more", { count: zoneResult.hidden })}</span>
          ) : (
            <span>{isShelf ? t("desktopLayer.drawer.shelfHint") : t("desktopLayer.drawer.hint")}</span>
          )}
        </footer>
      </div>
    </div>
  );
}