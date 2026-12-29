//! 桌面层窗口的默认态：场景胶囊、搜索入口、隐身、状态胶囊与分区胶囊；隐身后只留恢复拉手。
//!
//! 输入由插件的鼠标转发到达：桌面层窗口不放文本输入，点击搜索入口或分区胶囊打开普通桌面舱窗口；
//! 桌面舱主入口并入桌面壳层 Dock（`desktop-shell-dock`），底边不再保留悬浮拉手。
//! 桌面不在前台时整页进入暂停态（`data-paused`）：停时钟、停过渡，只留静态一帧。
//! 根节点不挂空白处点击处理：桌面空白处的点击落在这里就什么也不发生，原生行为不变。

import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  Code2,
  EyeOff,
  Folder,
  Inbox,
  LayoutGrid,
  PenLine,
  Search,
  Sun,
  Timer,
  Wand2,
  type LucideIcon,
} from "lucide-react";
import { useLocale } from "../hooks/useLocale";
import {
  desktopLayerOpenCabin,
  desktopLayerOpenInWorkbench,
  desktopLayerSetHidden,
  desktopLayerSetScene,
  desktopLayerSetTakeOverIcons,
  type CabinAgendaTask,
  type DesktopLayerScene,
  type DesktopPartitionId,
} from "../lib/bridge/desktopLayer";
import { desktopLayerDrawerHide, desktopLayerDrawerShow } from "../lib/bridge/desktopLayerDrawer";
import { toggleTask } from "../lib/bridge/tasks";
import { errorMessage } from "../lib/errors";
import { reportError } from "../lib/errorReport";
import DesktopIconSurface from "./DesktopIconSurface";
import StatusPanel from "./StatusPanel";
import { useZoneCapsuleHover } from "./drawer/useZoneCapsuleHover";
import { useDesktopLayer } from "./useDesktopLayer";
import { useDesktopLayerIcons } from "./useDesktopLayerIcons";
import { useFocusSession } from "./useFocusSession";
import { useLayerAgenda } from "./useLayerAgenda";
import { useLayerMetrics } from "./useLayerMetrics";
import { useLayerRail } from "./useLayerRail";
import { useLayerTidy } from "./useLayerTidy";
import { useLayerWheelScroll } from "./layerWheelScroll";
import { partitionLabel, visiblePartitions } from "./partitionCatalog";
import { useMinuteClock } from "./useMinuteClock";
import type { DragState } from "./iconSurfaceModel";
import {
  LAYER_SCENES,
} from "./layerModel";

/** 胶囊与屏幕边缘的基础留白（CSS px），叠在工作区留白之上。 */
const EDGE_GAP = 12;

/** 导航请求序号（复用桌面舱做法：时间戳 + 单调序号，避免回执撞车）。 */
let requestSeq = 0;

const SCENE_META: Record<
  DesktopLayerScene,
  { icon: LucideIcon; key: "desktopLayer.scene.daily" | "desktopLayer.scene.coding" | "desktopLayer.scene.writing" | "desktopLayer.scene.focus" }
> = {
  daily: { icon: Sun, key: "desktopLayer.scene.daily" },
  coding: { icon: Code2, key: "desktopLayer.scene.coding" },
  writing: { icon: PenLine, key: "desktopLayer.scene.writing" },
  focus: { icon: Timer, key: "desktopLayer.scene.focus" },
};


export default function DesktopLayer() {
  const { t, locale } = useLocale();
  const layer = useDesktopLayer();
  const active = layer.ready && layer.desktopForeground && !layer.hidden;
  const clock = useMinuteClock(active, locale);
  const focus = useFocusSession({ enabled: layer.ready && !layer.hidden, tick: false });
  const focusActive = Boolean(focus.snapshot?.active);
  const iconsVisible = layer.ready && layer.takeOverIcons && !layer.hidden;
  const icons = useDesktopLayerIcons(iconsVisible && layer.desktopForeground);
  const railRef = useRef<HTMLElement>(null);
  const [railWidth, setRailWidth] = useState(0);
  const [collapsedPartitions, setCollapsedPartitions] = useState<ReadonlySet<string>>(() => new Set());
  // 壁纸层窗口的滚轮由插件以脚本 WheelEvent 派发，不触发浏览器默认滚动，由滚动桥手动滚动。
  useLayerWheelScroll();

  // 接管图标后，分区图标视图要为左侧分区胶囊让出实际宽度，避免胶囊压住首列分区标题与图标。
  useEffect(() => {
    if (!iconsVisible) return;
    const rail = railRef.current;
    if (!rail) return;
    const measure = () => setRailWidth(Math.ceil(rail.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(rail);
    return () => observer.disconnect();
  }, [iconsVisible, locale]);

  // 舱开合 / 隐身 / 可见性变化的信号：变化后让计数与待办重读一次（事件驱动，不轮询）。
  const refreshSignal = JSON.stringify({
    cabin: layer.cabinOpen,
    hidden: layer.hidden,
    fg: layer.desktopForeground,
  });
  const rail = useLayerRail(active, refreshSignal);
  // 顶部「一键整理」：只在默认态可见（非开舱 / 非专注 / 非隐身）时读取并允许确认整理。
  const tidy = useLayerTidy({
    enabled: active && !layer.cabinOpen && layer.scene !== "focus",
    onFilesChanged: () => { rail.reload(); icons.reload(); },
    t,
  });
  const agenda = useLayerAgenda(active, refreshSignal);
  const [panelOpen, setPanelOpen] = useState(false);
  const [takeoverConfirm, setTakeoverConfirm] = useState(false);
  const [takeoverBusy, setTakeoverBusy] = useState(false);
  const [takeoverError, setTakeoverError] = useState<string | null>(null);
  const [iconDrag, setIconDrag] = useState<DragState | null>(null);
  const metrics = useLayerMetrics(panelOpen && active);

  // 左侧分区 / 暂存胶囊悬停 170ms 出只读快速抽屉；隐身、离桌、开舱、专注场景与接管图标时不触发。
  const drawerEnabled =
    active && !layer.cabinOpen && layer.scene !== "focus" && !layer.takeOverIcons;
  const drawerHover = useZoneCapsuleHover({
    enabled: drawerEnabled,
    onShow: (zone) => {
      void desktopLayerDrawerShow(zone).catch(() => {});
    },
    onHide: () => {
      void desktopLayerDrawerHide().catch(() => {});
    },
  });

  // Esc 收起状态面板；面板收起、离开桌面或隐身即不再采样（见 useLayerMetrics）。
  useEffect(() => {
    if (!panelOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPanelOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelOpen]);

  async function setHidden(next: boolean) {
    if (next) drawerHover.cancel();
    try {
      await desktopLayerSetHidden(next);
    } catch (error) {
      reportError(error, {
        operation: next ? t("desktopLayer.hide") : t("desktopLayer.restore"),
      });
    }
  }

  async function openCabin(
    focusSearch: boolean,
    target?: { zone?: string | null; panel?: "note" | "shelf" | null },
  ) {
    drawerHover.cancel();
    tidy.cancel();
    try {
      await desktopLayerOpenCabin(focusSearch, target);
    } catch (error) {
      reportError(error, { operation: t("desktopLayer.handleHint") });
    }
  }

  function openZone(zone: DesktopPartitionId) {
    drawerHover.cancel();
    void openCabin(false, { zone });
  }

  function openShelf() {
    drawerHover.cancel();
    void openCabin(false, { panel: "shelf" });
  }

  function openNote() {
    drawerHover.cancel();
    void openCabin(false, { panel: "note" });
  }

  async function toggleTaskItem(task: CabinAgendaTask) {
    try {
      await toggleTask(task.id);
      agenda.reload();
    } catch (error) {
      reportError(error, { operation: t("desktopLayer.cabin.openError") });
    }
  }

  async function openTask(task: CabinAgendaTask) {
    try {
      requestSeq = (requestSeq + 1) % 1000;
      await desktopLayerOpenInWorkbench(
        {
          tab: "tasks",
          locate: {
            category: "tasks",
            id: task.id,
            kind: "task",
            parentId: null,
            workspaceProjectId: null,
            keyword: task.title,
          },
        },
        Date.now() * 1000 + requestSeq,
      );
    } catch (error) {
      reportError(error, { operation: t("desktopLayer.cabin.workbenchError") });
    }
  }

  async function focusToggle() {
    if (focusActive) {
      await focus.finish();
    } else {
      await focus.start();
    }
  }

  /** 点击面板 / 状态胶囊之外收起面板；空白桌面的原生行为保持不变。 */
  function onRootPointerDown(event: React.PointerEvent) {
    const target = event.target as HTMLElement;
    if (panelOpen) {
      if (!target.closest(".dl-status") && !target.closest(".dl-status-panel")) setPanelOpen(false);
    }
    if (tidy.pending && !target.closest(".dl-tidy") && !target.closest(".dl-tidy-panel")) tidy.cancel();
    if (takeoverConfirm && !target.closest(".dl-takeover") && !target.closest(".dl-takeover-panel")) {
      setTakeoverConfirm(false);
      setTakeoverError(null);
    }
  }

  async function applyTakeOver(next: boolean) {
    if (takeoverBusy) return;
    setTakeoverBusy(true);
    setTakeoverError(null);
    try {
      await desktopLayerSetTakeOverIcons(next);
      setTakeoverConfirm(false);
    } catch (error) {
      setTakeoverError(errorMessage(error));
      reportError(error, { operation: t("desktopLayer.takeOver") });
    } finally {
      setTakeoverBusy(false);
    }
  }

  function onTakeOverClick() {
    if (takeoverBusy) return;
    setTakeoverError(null);
    if (layer.takeOverIcons) {
      void applyTakeOver(false);
    } else {
      setTakeoverConfirm(true);
    }
  }

  async function chooseScene(next: DesktopLayerScene) {
    if (next === layer.scene) return;
    const previous = layer.scene;
    try {
      await desktopLayerSetScene(next);
      if (next === "focus" && !focus.snapshot?.active) {
        const started = await focus.start();
        // 启动既有专注会话失败：场景退回，不呈现「专注中」假状态。
        if (!started) await desktopLayerSetScene(previous);
      }
    } catch (error) {
      reportError(error, { operation: t(SCENE_META[next].key) });
    }
  }

  const style = {
    "--dl-right": `${layer.insets.right + EDGE_GAP}px`,
    "--dl-bottom": `${layer.insets.bottom + EDGE_GAP}px`,
    "--dl-top": `${layer.insets.top + EDGE_GAP}px`,
    ...(railWidth > 0 ? { "--dl-rail-w": `${railWidth}px` } : null),
  } as CSSProperties;

  return (
    <div
      className="dl-root"
      data-testid="desktop-layer"
      data-paused={layer.desktopForeground ? undefined : true}
      data-scene={layer.scene}
      data-cabin-open={layer.cabinOpen ? true : undefined}
      data-takeover-icons={iconsVisible ? true : undefined}
      style={style}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={onRootPointerDown}
    >
      {iconsVisible ? (
        <DesktopIconSurface
          scene={layer.scene}
          files={icons.files}
          loading={icons.loading}
          error={icons.error}
          onRefresh={icons.reload}
          onFiles={icons.applyFiles}
          refreshKey={icons.refreshKey}
          onDragChange={setIconDrag}
          collapsedByScene={collapsedPartitions}
          onTogglePartition={key => setCollapsedPartitions(current => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key); else next.add(key);
            return next;
          })}
        />
      ) : null}
      {layer.hidden ? (
        <button
          type="button"
          className="dl-restore"
          data-testid="desktop-layer-restore"
          aria-label={t("desktopLayer.restore")}
          title={t("desktopLayer.restore")}
          onClick={() => void setHidden(false)}
        >
          <EyeOff size={14} aria-hidden="true" />
        </button>
      ) : (
        <div className="dl-chrome" data-testid="desktop-layer-chrome">
          <nav className="dl-rail" ref={railRef} aria-label={t("desktopLayer.cabin.zones")}>
            {visiblePartitions(layer.scene, rail.catalog.entries).map((entry) => { const zone = entry.key; return (
              <button
                key={zone}
                type="button"
                className={`dl-rail-cap${drawerHover.armingZone === zone ? " is-arming" : ""}`}
                data-testid={`desktop-layer-zone-${zone}`}
                data-drop-role="zone"
                data-zone={zone}
                data-drop-target={
                  iconDrag?.target?.kind === "zone" && iconDrag.target.zone === zone
                    ? true
                    : undefined
                }
                title={partitionLabel(entry, t)}
                {...drawerHover.handlers(zone)}
                onClick={() => {
                  drawerHover.cancel();
                  openZone(zone);
                }}
              >
                <Folder size={13} aria-hidden="true" />
                <span className="dl-rail-name">{partitionLabel(entry, t)}</span>
                <span className="dl-rail-count">{rail.counts[zone] ?? 0}</span>
              </button>
            ); })}
            <span className="dl-rail-sep" aria-hidden="true" />
            <button
              type="button"
              className={`dl-rail-cap dl-rail-shelf${drawerHover.armingZone === "shelf" ? " is-arming" : ""}`}
              data-testid="desktop-layer-rail-shelf"
              data-drop-role="shelf"
              data-drop-target={iconDrag?.target?.kind === "shelf" ? true : undefined}
              title={t("desktopLayer.rail.shelf")}
              {...drawerHover.handlers("shelf")}
              onClick={() => {
                drawerHover.cancel();
                openShelf();
              }}
            >
              <Inbox size={13} aria-hidden="true" />
              <span className="dl-rail-name">{t("desktopLayer.rail.shelf")}</span>
              <span className="dl-rail-count">{rail.shelfTotal}</span>
            </button>
          </nav>
          <div className="dl-top">
            <div className="dl-capsule dl-scenes" role="group" aria-label={t("desktopLayer.cabin.title")}>
              {LAYER_SCENES.map((scene) => {
                const meta = SCENE_META[scene];
                const Icon = meta.icon;
                return (
                  <button
                    key={scene}
                    type="button"
                    className="dl-scene"
                    data-testid={`desktop-layer-scene-${scene}`}
                    aria-pressed={layer.scene === scene}
                    onClick={() => void chooseScene(scene)}
                  >
                    <Icon size={13} aria-hidden="true" />
                    <span>{t(meta.key)}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="dl-capsule dl-search-entry"
              data-testid="desktop-layer-search"
              title={t("desktopLayer.searchEntryHint")}
              onClick={() => void openCabin(true)}
            >
              <Search size={14} aria-hidden="true" />
              <span>{t("desktopLayer.searchEntry")}</span>
            </button>
            <button
              type="button"
              className="dl-capsule dl-tidy"
              data-testid="desktop-layer-tidy"
              aria-label={t("desktopLayer.search.cmdTidy")}
              title={t("desktopLayer.search.cmdTidy")}
              aria-expanded={Boolean(tidy.pending)}
              disabled={tidy.busy}
              onClick={() => {
                if (tidy.pending) tidy.cancel();
                else void tidy.request();
              }}
            >
              <Wand2 size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`dl-capsule dl-takeover${layer.takeOverIcons ? " is-on" : ""}`}
              data-testid="desktop-layer-takeover"
              aria-label={t("desktopLayer.takeOver")}
              aria-pressed={layer.takeOverIcons}
              aria-expanded={takeoverConfirm}
              title={
                layer.takeOverIcons
                  ? t("desktopLayer.takeOverHintOn")
                  : t("desktopLayer.takeOverHintOff")
              }
              disabled={takeoverBusy}
              onClick={onTakeOverClick}
            >
              <LayoutGrid size={14} aria-hidden="true" />
              <span className="dl-takeover-label">{t("desktopLayer.takeOver")}</span>
            </button>
            <button
              type="button"
              className="dl-capsule dl-hide"
              data-testid="desktop-layer-hide"
              aria-label={t("desktopLayer.hide")}
              title={t("desktopLayer.hide")}
              onClick={() => void setHidden(true)}
            >
              <EyeOff size={14} aria-hidden="true" />
            </button>
          </div>

          {takeoverConfirm ? (
            <div
              className="dl-tidy-panel dl-takeover-panel"
              data-testid="desktop-layer-takeover-panel"
              role="dialog"
              aria-label={t("desktopLayer.takeOverConfirmTitle")}
            >
              <div className="dl-tidy-head">
                <LayoutGrid size={14} aria-hidden="true" />
                <b>{t("desktopLayer.takeOverConfirmTitle")}</b>
              </div>
              <p>{t("desktopLayer.takeOverConfirmDesc")}</p>
              {takeoverError ? (
                <small data-testid="desktop-layer-takeover-error">{takeoverError}</small>
              ) : null}
              <div className="dl-tidy-actions">
                <button
                  type="button"
                  className="dl-tidy-btn"
                  data-testid="desktop-layer-takeover-cancel"
                  disabled={takeoverBusy}
                  onClick={() => {
                    setTakeoverConfirm(false);
                    setTakeoverError(null);
                  }}
                >
                  {t("desktopLayer.takeOverCancel")}
                </button>
                <button
                  type="button"
                  className="dl-tidy-btn is-primary"
                  data-testid="desktop-layer-takeover-confirm"
                  disabled={takeoverBusy}
                  onClick={() => void applyTakeOver(true)}
                >
                  {t("desktopLayer.takeOverConfirm")}
                </button>
              </div>
            </div>
          ) : null}

          {tidy.pending ? (
            <div
              className="dl-tidy-panel"
              data-testid="desktop-layer-tidy-panel"
              role="dialog"
              aria-label={t("desktopLayer.search.tidyTitle")}
            >
              <div className="dl-tidy-head">
                <Wand2 size={14} aria-hidden="true" />
                <b>{t("desktopLayer.search.tidyTitle")}</b>
              </div>
              <p>{t("desktopLayer.search.tidyDesc", { count: tidy.pending.entries.length })}</p>
              <small>
                {t("desktopLayer.search.tidyCounts", {
                  dev: tidy.pending.counts.dev,
                  docs: tidy.pending.counts.docs,
                  apps: tidy.pending.counts.apps,
                })}
              </small>
              <div className="dl-tidy-actions">
                <button
                  type="button"
                  className="dl-tidy-btn"
                  data-testid="desktop-layer-tidy-cancel"
                  disabled={tidy.busy}
                  onClick={tidy.cancel}
                >
                  {t("desktopLayer.search.tidyCancel")}
                </button>
                <button
                  type="button"
                  className="dl-tidy-btn is-primary"
                  data-testid="desktop-layer-tidy-confirm"
                  disabled={tidy.busy}
                  onClick={() => void tidy.confirm()}
                >
                  {t("desktopLayer.search.tidyConfirm")}
                </button>
              </div>
            </div>
          ) : null}
          {tidy.toast ? (
            <div className="dl-tidy-toast" data-testid="desktop-layer-tidy-toast" role="status">
              <span>{tidy.toast.text}</span>
              {tidy.toast.actionLabel && tidy.toast.onAction ? (
                <button
                  type="button"
                  className="dl-tidy-toast-action"
                  onClick={() => {
                    const action = tidy.toast?.onAction;
                    tidy.dismissToast();
                    action?.();
                  }}
                >
                  {tidy.toast.actionLabel}
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="dl-status-wrap">
            {panelOpen && active && (
              <StatusPanel
                today={agenda.today}
                metrics={metrics}
                focus={focus}
                onToggleTask={toggleTaskItem}
                onOpenTask={openTask}
                onOpenNote={openNote}
                onFocusToggle={() => void focusToggle()}
              />
            )}
            <button
              type="button"
              className="dl-capsule dl-status"
              data-testid="desktop-layer-status"
              data-focus={focusActive ? true : undefined}
              aria-expanded={panelOpen}
              onClick={() => setPanelOpen((value) => !value)}
            >
              {focusActive && <span className="dl-focus-dot" aria-hidden="true" />}
              {focusActive && (
                <span className="dl-focus-label">{t("desktopLayer.cabin.focusing")}</span>
              )}
              <span className="dl-time">{clock.time}</span>
              <span className="dl-date">{clock.date}</span>
              <span className="dl-status-todo">
                {t("desktopLayer.status.todo", { done: agenda.today.done, total: agenda.today.total })}
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}