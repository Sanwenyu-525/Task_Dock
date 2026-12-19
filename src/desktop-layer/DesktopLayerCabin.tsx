//! 桌面舱页面：可聚焦的普通窗口，三栏玻璃桌面舱（分区文件、暂存托盘、待办、系统状态、
//! 最近文件、专注入口与现有全局搜索）。数据全部读现有模块；系统状态仅在打开时采样。

import { useEffect, useMemo, useState } from "react";
import { Code2, Layers, PenLine, Search, Sun, Timer, X, type LucideIcon } from "lucide-react";
import { useLocale } from "../hooks/useLocale";
import { useMinuteClock } from "./useMinuteClock";
import { useFocusSession } from "./useFocusSession";
import type { DesktopFileItem, DesktopLayerScene } from "../lib/bridge/desktopLayer";
import { useCabinRuntime } from "./cabin/useCabinRuntime";
import { useCabinData } from "./cabin/useCabinData";
import { useCabinSearch } from "./cabin/useCabinSearch";
import { useCabinActions } from "./cabin/useCabinActions";
import CabinSearchResults from "./cabin/CabinSearchResults";
import CabinSidebar from "./cabin/CabinSidebar";
import CabinMain from "./cabin/CabinMain";
import CabinRight from "./cabin/CabinRight";
import CabinTray from "./cabin/CabinTray";
import {
  filterZone,
  pickInitialZone,
  recentFiles,
  zoneCounts,
  type CabinZone,
} from "./cabin/cabinModel";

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
  const data = useCabinData(runtime.open);
  const clock = useMinuteClock(runtime.open, locale);
  const [zone, setZone] = useState<CabinZone>("docs");
  const [zoneTouched, setZoneTouched] = useState(false);
  const [trayOpen, setTrayOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  function notify(message: string) {
    setToast(message);
  }

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!runtime.open) return;
    setTrayOpen(false);
    setZoneTouched(false);
  }, [runtime.open]);

  useEffect(() => {
    if (zoneTouched || !data.files) return;
    setZone(pickInitialZone(data.files.items));
  }, [zoneTouched, data.files]);

  const focus = useFocusSession({
    enabled: runtime.open,
    tick: true,
    onFinished: () => {
      if (runtime.scene === "focus") void runtime.changeScene("daily");
    },
  });

  const actions = useCabinActions({ runtime, data, focus, t, notify });
  const search = useCabinSearch({
    open: runtime.open,
    focusNonce: runtime.focusSearchNonce,
    onChoose: (item, keyword) => void actions.chooseResult(item, keyword),
    onEscapeEmpty: () => void runtime.close(),
  });

  useEffect(() => {
    if (!runtime.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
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
  }, [runtime.open, search.query, search.inputRef]);

  const counts = useMemo(() => zoneCounts(data.files?.items ?? []), [data.files]);
  const zoneItems = useMemo(() => filterZone(data.files?.items ?? [], zone), [data.files, zone]);
  const recent = useMemo(() => recentFiles(data.files?.items ?? [], 4), [data.files]);
  const shelfTotal = data.shelf?.total ?? data.shelf?.items.length ?? 0;

  function selectZone(next: CabinZone) {
    setZoneTouched(true);
    setZone(next);
    setTrayOpen(false);
  }

  return (
    <div
      className="dlc-root"
      data-testid="desktop-layer-cabin"
      data-open={runtime.open ? true : undefined}
      data-scene={runtime.scene}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="dlc-shell">
        <header className="dlc-head">
          <div className="dlc-brand">
            <span className="dlc-brand-mark" aria-hidden="true">
              <Layers size={18} />
            </span>
            <div className="dlc-brand-text">
              <b>{t("desktopLayer.cabin.title")}</b>
              <small>{t("desktopLayer.cabin.subtitle")}</small>
            </div>
          </div>
          <div className="dlc-scenes" role="group" aria-label={t("desktopLayer.cabin.title")}>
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
          </div>
          <div className="dlc-search">
            <Search size={15} aria-hidden="true" />
            <input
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

        {search.query.trim() ? (
          <CabinSearchResults
            groups={search.groups}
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
              activeZone={zone}
              shelfTotal={shelfTotal}
              trayOpen={trayOpen}
              t={t}
              onSelect={selectZone}
              onOpenShelf={() => setTrayOpen((value) => !value)}
            />
            <CabinMain
              zone={zone}
              items={zoneItems}
              loading={data.files === null && !data.filesError}
              error={data.filesError}
              shelfTotal={shelfTotal}
              t={t}
              onOpenItem={(item: DesktopFileItem) => void actions.openPath(item.path)}
              onOpenShelf={() => setTrayOpen((value) => !value)}
            />
            <CabinRight
              clock={clock}
              locale={locale}
              focus={focus}
              tasks={data.agenda?.tasks ?? []}
              metrics={data.metrics}
              recent={recent}
              t={t}
              onToggleFocus={() => void actions.toggleFocus()}
              onToggleTask={(task) => void actions.toggleTaskDone(task)}
              onOpenTask={(task) => void actions.openTask(task)}
              onOpenPath={(path) => void actions.openPath(path)}
            />
          </div>
        )}

        {trayOpen && !search.query.trim() && (
          <CabinTray
            shelf={data.shelf}
            locale={locale}
            t={t}
            onClose={() => setTrayOpen(false)}
            onOpenItem={(id) => void actions.openShelfItem(id)}
            onOpenFull={() => void actions.openFullShelf()}
          />
        )}

        {toast && (
          <div className="dlc-toast" role="status">
            {toast}
          </div>
        )}
      </div>
    </div>
  );
}