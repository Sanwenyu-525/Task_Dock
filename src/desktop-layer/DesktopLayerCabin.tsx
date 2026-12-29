//! 桌面舱页面：可聚焦的普通窗口，三栏玻璃桌面舱（分区文件、暂存托盘、待办、系统状态、
//! 最近文件、专注入口与现有全局搜索）。数据全部读现有模块；系统状态仅在打开时采样。

import { useEffect, useMemo, useRef, useState } from "react";
import { Code2, Layers, PenLine, Search, Sun, Timer, X, type LucideIcon } from "lucide-react";
import { useLocale } from "../hooks/useLocale";
import { useMinuteClock } from "./useMinuteClock";
import { useFocusSession } from "./useFocusSession";
import type { DesktopLayerScene } from "../lib/bridge/desktopLayer";
import { useCabinRuntime } from "./cabin/useCabinRuntime";
import { useCabinData } from "./cabin/useCabinData";
import { useCabinSearch } from "./cabin/useCabinSearch";
import { useCabinActions, type CabinToast } from "./cabin/useCabinActions";
import { useCabinFileOps } from "./cabin/useCabinFileOps";
import { buildCommands } from "./cabin/cabinCommands";
import { useCabinNote } from "./cabin/useCabinNote";
import CabinSearchResults from "./cabin/CabinSearchResults";
import CabinSidebar from "./cabin/CabinSidebar";
import PartitionManager, { canManagePartitions } from "./cabin/PartitionManager";
import { isCustomZone, partitionCatalog, partitionLabel } from "./partitionCatalog";
import CabinMain from "./cabin/CabinMain";
import CabinRight from "./cabin/CabinRight";
import CabinTray from "./cabin/CabinTray";
import CabinNote from "./cabin/CabinNote";
import { zoneItems } from "./iconSurfaceModel";
import {
  pickInitialZone,
  recentFiles,
  resolveSceneZone,
  zoneCounts,
  type CabinZone,
} from "./cabin/cabinModel";
import { previewLine } from "./cabin/cabinNoteModel";

type SceneKey =
  | "desktopLayer.scene.daily"
  | "desktopLayer.scene.coding"
  | "desktopLayer.scene.writing"
  | "desktopLayer.scene.focus";

const SCENE_META: Record<DesktopLayerScene, { icon: LucideIcon; key: SceneKey }> = {
  daily: { icon: Sun, key: "desktopLayer.scene.daily" },
  coding: { icon: Code2, key: "desktopLayer.scene.coding" },
  writing: { icon: PenLine, key: "desktopLayer.scene.writing" },
  focus: { icon: Timer, key: "desktopLayer.scene.focus" },
};

const SCENES: DesktopLayerScene[] = ["daily", "coding", "writing", "focus"];

export default function DesktopLayerCabin() {
  const { t, locale } = useLocale();
  const runtime = useCabinRuntime();
  const quickSearch = runtime.mode === "search";
  const externalCustom = isCustomZone(runtime.zone) && runtime.externalCustomVersion === runtime.zoneIntentVersion;
  const intentSignal = externalCustom ? runtime.openGeneration + ":" + runtime.externalCustomVersion : "";
  const data = useCabinData(runtime.open, intentSignal);
  const clock = useMinuteClock(runtime.open, locale);
  const [trayOpen, setTrayOpen] = useState(false);
  const [partitionOpen, setPartitionOpen] = useState(false);
  const [toast, setToast] = useState<CabinToast | null>(null);
  const lastShelfNonce = useRef(0);
  const catalog = useMemo(() => partitionCatalog(data.files), [data.files]);

  function notify(message: CabinToast) {
    setToast(message);
  }

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.durationMs ?? 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setPartitionOpen(false);
    if (!runtime.open) return;
    setTrayOpen(false);
  }, [runtime.open]);

  // 从桌面层暂存托盘胶囊点击开舱时直奔托盘；只消费新的 shelf 事件，普通重开不自动展开。
  useEffect(() => {
    if (!runtime.open || runtime.shelfNonce <= lastShelfNonce.current) return;
    lastShelfNonce.current = runtime.shelfNonce;
    setTrayOpen(true);
  }, [runtime.open, runtime.shelfNonce]);

  // 即使本次文件读取/初始化 effect 延迟运行，也只能更新当前开舱代际中
  // 尚未被用户点击或明确开舱目标占用的自动分区。
  useEffect(() => {
    if (!runtime.open || !data.files) return;
    runtime.assignDefaultZone(runtime.openGeneration, pickInitialZone(data.files.items, catalog.entries));
  }, [runtime.open, runtime.openGeneration, runtime.assignDefaultZone, data.files, catalog]);

  const focus = useFocusSession({
    enabled: runtime.open,
    tick: true,
    onFinished: () => {
      if (runtime.scene === "focus") void runtime.changeScene("daily");
    },
  });

  const note = useCabinNote({ cabinOpen: runtime.open, noteNonce: runtime.noteNonce });
  useEffect(() => {
    if (!quickSearch) return;
    setPartitionOpen(false);
    setTrayOpen(false);
    if (note.open) note.closeNote();
  }, [quickSearch, note.open, note.closeNote]);

  const zoneLabels = useMemo<Record<CabinZone, string>>(() => {
    const labels: Record<CabinZone, string> = {
      dev: t("desktopLayer.cabin.zone.dev"), docs: t("desktopLayer.cabin.zone.docs"),
      apps: t("desktopLayer.cabin.zone.apps"), inbox: t("desktopLayer.cabin.zone.inbox"),
    };
    for (const entry of catalog.entries) labels[entry.key] = partitionLabel(entry, t);
    return labels;
  }, [catalog, t]);
  const commands = useMemo(
    () =>
      buildCommands({
        t,
        focusActive: Boolean(focus.snapshot?.active),
        scene: runtime.scene,
        openNote: note.openNote,
      }),
    [t, focus.snapshot?.active, runtime.scene, note.openNote],
  );

  const actions = useCabinActions({
    runtime,
    data,
    focus,
    t,
    notify,
    onToggleShelf: () => {
      runtime.showCabin();
      setTrayOpen((value) => !value);
      search.setQuery("");
    },
    onOpenNote: () => { runtime.showCabin(); search.setQuery(""); note.openNote(); },
  });
  const counts = useMemo(() => zoneCounts(data.files?.items ?? [], catalog.entries), [data.files, catalog]);
  // 场景决定可见分区（原型：编码隐藏文档资料、写作隐藏开发项目、专注不显示分区）。
  const pendingCustom = externalCustom && !data.filesReadSignal?.toString().startsWith(intentSignal + ":");
  const activeZone = pendingCustom ? null : resolveSceneZone(runtime.scene, runtime.zone, counts, catalog.entries);

  useEffect(() => {
    if (activeZone && activeZone !== runtime.zone) {
      runtime.adaptZone(runtime.openGeneration, runtime.zoneIntentVersion, runtime.zone, activeZone);
    }
  }, [activeZone, runtime.zone, runtime.openGeneration, runtime.zoneIntentVersion, runtime.adaptZone]);

  const search = useCabinSearch({
    open: runtime.open,
    focusNonce: runtime.focusSearchNonce,
    scopeKey: runtime.searchScope,
    commands,
    files: data.files?.items ?? [],
    zoneLabels,
    shelfItems: data.shelf?.items ?? [],
    onChooseCommand: (id) => void actions.runCommand(id),
    onChooseFile: (item) => void actions.openPath(item.path),
    onChooseShelf: (id) => void actions.openShelfItem(id),
    onChooseResult: (item, keyword) => void actions.chooseResult(item, keyword),
    onEscapeEmpty: () => void runtime.close(),
  });

  const zoneItemsView = useMemo(
    () => (activeZone ? zoneItems(data.files, activeZone) : []),
    [data.files, activeZone],
  );
  const ops = useCabinFileOps({
    open: runtime.open,
    searchActive: quickSearch || Boolean(search.query.trim()) || partitionOpen,
    files: data.files,
    items: zoneItemsView,
    onFiles: data.applyFiles,
    onRefresh: data.reloadFiles,
    openPath: (path) => void actions.openPath(path),
    onShelfChanged: data.reloadShelf,
    t,
    notify,
  });

  useEffect(() => {
    if (!runtime.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // 输入框（重命名 / 便签 / 搜索）已自行处理 Esc 时不再触发全局层级（清选区 / 下次清搜索 / 收舱）。
      if (event.defaultPrevented || partitionOpen) return;
      if (event.key === "Escape") {
        // 便签展开且焦点不在搜索框时，Esc 优先收起便签；搜索框聚焦时仍先清搜索。
        const focusInNote = note.open && document.activeElement !== search.inputRef.current;
        if (focusInNote) {
          event.preventDefault();
          note.closeNote();
          return;
        }
        // 菜单层级由桌面舱统一处理，避免子菜单与全局监听顺序竞争导致 Esc 连带收舱。
        if (ops.newMenu) {
          event.preventDefault();
          ops.closeNewMenu();
          return;
        }
        if (ops.ctxMenu) {
          event.preventDefault();
          ops.closeContextMenu();
          ops.clearSelection();
          return;
        }
        // 存在文件选区时 Esc 先清空选区（与菜单同级关闭），第二次才交给舱统一收起。
        if (ops.hasSelection) {
          event.preventDefault();
          ops.clearSelection();
          return;
        }
        event.preventDefault();
        if (search.query.trim()) search.setQuery("");
        else void runtime.close();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        search.inputRef.current?.focus();
        search.inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    runtime.open,
    runtime.close,
    partitionOpen,
    search.query,
    search.inputRef,
    note.open,
    note.closeNote,
    ops.hasSelection,
    ops.clearSelection,
    ops.newMenu,
    ops.ctxMenu,
    ops.closeNewMenu,
    ops.closeContextMenu,
  ]);

  const recent = useMemo(() => recentFiles(data.files?.items ?? [], 4), [data.files]);
  const shelfTotal = data.shelf?.total ?? data.shelf?.items.length ?? 0;

  function selectZone(next: CabinZone) {
    runtime.selectZone(next);
    setTrayOpen(false);
  }

  return (
    <div
      className="dlc-root"
      data-testid="desktop-layer-cabin"
      data-open={runtime.open ? true : undefined}
      data-scene={runtime.scene}
      data-mode={runtime.mode}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="dlc-shell">
        <header className="dlc-head">
          <div className="dlc-brand">
            <span className="dlc-brand-mark" aria-hidden="true">
              {quickSearch ? <Search size={18} /> : <Layers size={18} />}
            </span>
            <div className="dlc-brand-text">
              <b>{t(quickSearch ? "desktopShell.searchPanelTitle" : "desktopLayer.cabin.title")}</b>
              {!quickSearch && <small>{t("desktopLayer.cabin.subtitle")}</small>}
            </div>
          </div>
          {!quickSearch && <div className="dlc-scenes" role="group" aria-label={t("desktopLayer.cabin.title")}>
            {SCENES.map((scene) => {
              const meta = SCENE_META[scene];
              const Icon = meta.icon;
              return (
                <button
                  key={scene}
                  type="button"
                  className="dlc-scene"
                  data-testid={`desktop-layer-cabin-scene-${scene}`}
                  aria-pressed={runtime.scene === scene}
                  onClick={() => void actions.changeScene(scene)}
                >
                  <Icon size={12} aria-hidden="true" />
                  <span>{t(meta.key)}</span>
                </button>
              );
            })}
          </div>}
          <div className="dlc-search">
            <Search size={15} aria-hidden="true" />
            <input
              className="input-embedded"
              ref={search.inputRef}
              type="search"
              data-testid="desktop-layer-cabin-search"
              value={search.query}
              placeholder={t("desktopLayer.cabin.searchPlaceholder")}
              aria-label={t("desktopLayer.cabin.searchPlaceholder")}
              onChange={(event) => search.setQuery(event.target.value)}
              onKeyDown={search.onKeyDown}
              autoComplete="off"
              spellCheck={false}
            />
            {search.loading && <span className="dlc-search-loading" aria-hidden="true" />}
          </div>
          {quickSearch && <button
            type="button" className="dlc-icon-btn"
            data-testid="desktop-layer-cabin-show-management"
            aria-label={t("desktopLayer.cabin.title")} title={t("desktopLayer.cabin.title")}
            onClick={() => { search.setQuery(""); runtime.showCabin(); }}
          ><Layers size={15} aria-hidden="true" /></button>}
          <button
            type="button"
            className="dlc-icon-btn dlc-close"
            data-testid="desktop-layer-cabin-close"
            aria-label={t("desktopLayer.cabin.close")}
            title={t("desktopLayer.cabin.close")}
            onClick={() => void runtime.close()}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        {quickSearch || search.query.trim() ? (
          <CabinSearchResults
            sections={search.sections}
            resultCount={search.rows.length}
            activeIndex={search.activeIndex}
            loading={search.loading}
            error={search.error}
            query={search.query}
            t={t}
            onHover={search.setActiveIndex}
            onChoose={search.chooseIndex}
          />
        ) : (
          <div className="dlc-body">
            <CabinSidebar
              counts={counts}
              catalog={catalog.entries}
              canManage={canManagePartitions(data.files)}
              onManage={() => { ops.closeContextMenu(); ops.closeNewMenu(); setPartitionOpen(true); }}
              activeZone={activeZone}
              scene={runtime.scene}
              shelfTotal={shelfTotal}
              trayOpen={trayOpen}
              dragOverZone={ops.drag?.overZone ?? null}
              dragOverShelf={ops.drag?.overShelf ?? false}
              tidyBusy={ops.busy}
              t={t}
              onSelect={selectZone}
              onOpenShelf={() => setTrayOpen((value) => !value)}
              onTidy={() => void actions.runTidy()}
            />
            <CabinMain
              zone={activeZone}
              catalog={catalog.entries}
              items={zoneItemsView}
              loading={(pendingCustom || data.files === null) && !data.filesError}
              error={data.filesError}
              shelfTotal={shelfTotal}
              noDesktop={!data.files?.user_desktop}
              t={t}
              ops={ops}
              onOpenShelf={() => setTrayOpen((value) => !value)}
            />
            <CabinRight
              clock={clock}
              locale={locale}
              focus={focus}
              tasks={data.agenda?.tasks ?? []}
              metrics={data.metrics}
              recent={recent}
              noteSummary={previewLine(note.text)}
              t={t}
              onToggleFocus={() => void actions.toggleFocus()}
              onToggleTask={(task) => void actions.toggleTaskDone(task)}
              onOpenTask={(task) => void actions.openTask(task)}
              onOpenPath={(path) => void actions.openPath(path)}
              onOpenNote={note.openNote}
            />
          </div>
        )}

        {!quickSearch && trayOpen && !search.query.trim() && (
          <CabinTray
            shelf={data.shelf}
            locale={locale}
            t={t}
            onClose={() => setTrayOpen(false)}
            onOpenItem={(id) => void actions.openShelfItem(id)}
            onRemoveItem={(id) => void actions.removeShelfItem(id)}
            onOpenFull={() => void actions.openFullShelf()}
          />
        )}

        <CabinNote note={note} locale={locale} t={t} />
        {partitionOpen && runtime.open ? <PartitionManager files={data.files}
          onFiles={data.applyFiles} onRefresh={data.reloadFiles} onClose={() => setPartitionOpen(false)} /> : null}

        {toast && (
          <div className="dlc-toast" role="status">
            <span>{toast.text}</span>
            {toast.actionLabel && toast.onAction && (
              <button type="button" className="dlc-toast-action" onClick={toast.onAction}>
                {toast.actionLabel}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}