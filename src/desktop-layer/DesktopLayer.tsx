//! 桌面层窗口的默认态：场景胶囊、搜索入口、隐身、状态胶囊、桌面舱拉手；隐身后只留恢复拉手。
//!
//! 输入由插件的鼠标转发到达：桌面层窗口不放文本输入，点击搜索入口或拉手打开普通桌面舱窗口。
//! 桌面不在前台时整页进入暂停态（`data-paused`）：停时钟、停过渡，只留静态一帧。
//! 根节点不挂空白处点击处理：桌面空白处的点击落在这里就什么也不发生，原生行为不变。

import type { CSSProperties } from "react";
import { Code2, EyeOff, Layers, PenLine, Search, Sun, Timer, type LucideIcon } from "lucide-react";
import { useLocale } from "../hooks/useLocale";
import {
  desktopLayerOpenCabin,
  desktopLayerSetHidden,
  desktopLayerSetScene,
  type DesktopLayerScene,
} from "../lib/bridge/desktopLayer";
import { reportError } from "../lib/errorReport";
import DesktopIconSurface from "./DesktopIconSurface";
import { useDesktopLayer } from "./useDesktopLayer";
import { useDesktopLayerIcons } from "./useDesktopLayerIcons";
import { useFocusSession } from "./useFocusSession";
import { useMinuteClock } from "./useMinuteClock";
import { LAYER_SCENES } from "./layerModel";

/** 胶囊与屏幕边缘的基础留白（CSS px），叠在工作区留白之上。 */
const EDGE_GAP = 12;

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

  async function setHidden(next: boolean) {
    try {
      await desktopLayerSetHidden(next);
    } catch (error) {
      reportError(error, {
        operation: next ? t("desktopLayer.hide") : t("desktopLayer.restore"),
      });
    }
  }

  async function openCabin(focusSearch: boolean) {
    try {
      await desktopLayerOpenCabin(focusSearch);
    } catch (error) {
      reportError(error, { operation: t("desktopLayer.handleHint") });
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
    >
      {iconsVisible ? (
        <DesktopIconSurface
          files={icons.files}
          loading={icons.loading}
          error={icons.error}
          onRefresh={icons.reload}
          onFiles={icons.applyFiles}
          refreshKey={icons.refreshKey}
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
              className="dl-capsule dl-hide"
              data-testid="desktop-layer-hide"
              aria-label={t("desktopLayer.hide")}
              title={t("desktopLayer.hide")}
              onClick={() => void setHidden(true)}
            >
              <EyeOff size={14} aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            className="dl-handle"
            data-testid="desktop-layer-cabin-handle"
            title={t("desktopLayer.handleHint")}
            onClick={() => void openCabin(false)}
          >
            <span className="dl-handle-icon" aria-hidden="true">
              <Layers size={15} />
            </span>
            <span className="dl-handle-label">{t("desktopLayer.handle")}</span>
          </button>

          <div
            className="dl-capsule dl-status"
            data-testid="desktop-layer-status"
            data-focus={focusActive ? true : undefined}
          >
            {focusActive && <span className="dl-focus-dot" aria-hidden="true" />}
            {focusActive && (
              <span className="dl-focus-label">{t("desktopLayer.cabin.focusing")}</span>
            )}
            <span className="dl-time">{clock.time}</span>
            <span className="dl-date">{clock.date}</span>
          </div>
        </div>
      )}
    </div>
  );
}