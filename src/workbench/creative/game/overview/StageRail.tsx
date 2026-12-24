//! 研发顺序轨道：按生命周期真实阶段列表渲染已完成 / 当前 / 下一 / 未来状态，
//! 点击节点弹出阶段气泡；数据全部来自 `Lifecycle`，不内置演示阶段。

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Check, ChevronRight } from "lucide-react";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { useFocusRestore, useOverlayLayer } from "../../../../components/ui";
import type { Lifecycle, Stage } from "../lifecycle/api";
import "./stage-rail.css";

type RailState = "done" | "current" | "next" | "future";

interface RailEntry {
  id: Stage;
  label: string;
  state: RailState;
  evidenceCount: number;
  activityCount: number;
  dateLabel: string;
}

const STATE_TEXT: Record<RailState, string> = {
  done: "已完成",
  current: "当前阶段",
  next: "下一阶段",
  future: "未开始",
};

function buildEntries(lifecycle: Lifecycle): RailEntry[] {
  const currentIndex = lifecycle.stages.findIndex((stage) => stage.id === lifecycle.stage);
  const nextId = lifecycle.gate.nextStage;
  return lifecycle.stages.map((stage, index) => {
    const state: RailState =
      index < currentIndex ? "done" : index === currentIndex ? "current" : stage.id === nextId ? "next" : "future";
    const evidenceRecords = lifecycle.evidence.filter((record) => record.stage === stage.id);
    const activityRecords = lifecycle.activity.filter(
      (record) => record.fromStage === stage.id || record.toStage === stage.id,
    );
    const evidenceCount = evidenceRecords.length;
    const activityCount = activityRecords.length;
    const latestAt = [
      ...evidenceRecords.map((record) => record.recordedAt || record.occurredAt),
      ...activityRecords.map((record) => record.createdAt),
    ].filter((value): value is string => Boolean(value))
      .sort((a, b) => b.localeCompare(a))[0];
    const dateLabel =
      state === "current"
        ? `第 ${lifecycle.iteration} 轮`
        : latestAt
          ? formatLocalizedDateTime(latestAt)
          : "尚未进入";
    return { id: stage.id, label: stage.label, state, evidenceCount, activityCount, dateLabel };
  });
}

interface StageRailProps {
  lifecycle: Lifecycle;
  onSwitchModule: (id: "gameLifecycle") => void;
}

export default function StageRail({ lifecycle, onSwitchModule }: StageRailProps) {
  const entries = buildEntries(lifecycle);
  const [activeId, setActiveId] = useState<Stage | null>(null);
  const anchorRefs = useRef(new Map<Stage, HTMLButtonElement>());
  const popRef = useRef<HTMLElement | null>(null);
  const activeEntry = entries.find((entry) => entry.id === activeId) ?? null;

  const close = () => setActiveId(null);
  useOverlayLayer("menu", Boolean(activeEntry), close);
  useFocusRestore(Boolean(activeEntry));

  // 点击轨道节点之外的区域关闭气泡；气泡内部点击不关闭。
  useEffect(() => {
    if (!activeEntry) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      const anchor = anchorRefs.current.get(activeEntry.id);
      if (popRef.current?.contains(target) || anchor?.contains(target)) return;
      close();
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [activeEntry]);

  const activeIndex = activeEntry ? entries.findIndex((entry) => entry.id === activeEntry.id) : -1;

  const popoverStyle = ((): CSSProperties => {
    const anchor = activeEntry ? anchorRefs.current.get(activeEntry.id) : undefined;
    if (!anchor) return {};
    const rect = anchor.getBoundingClientRect();
    const width = 300;
    const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12));
    const estimatedHeight = 188;
    const below = rect.bottom + 12;
    const top = below + estimatedHeight > window.innerHeight - 36 ? Math.max(12, rect.top - estimatedHeight - 10) : below;
    return { left, top, width };
  })();

  return (
    <>
      <div className="go-rail" role="group" aria-label="游戏研发阶段顺序">
        {entries.map((entry) => (
          <button
            key={entry.id}
            type="button"
            ref={(node: HTMLButtonElement | null) => {
              if (node) anchorRefs.current.set(entry.id, node);
              else anchorRefs.current.delete(entry.id);
            }}
            className={`go-rail-node go-rail-${entry.state}`}
            aria-label={`${entry.label}，${STATE_TEXT[entry.state]}`}
            aria-expanded={activeEntry?.id === entry.id}
            onClick={() => setActiveId((current) => (current === entry.id ? null : entry.id))}
          >
            <span className="go-rail-dot" aria-hidden="true">
              {entry.state === "done" ? <Check size={11} /> : entry.state === "current" ? <span className="go-rail-core" /> : null}
            </span>
            <span className="go-rail-label">{entry.label}</span>
          </button>
        ))}
      </div>

      {activeEntry && (
        <div
          ref={popRef as RefObject<HTMLDivElement>}
          className="go-stage-pop"
          role="dialog"
          aria-label="研发阶段信息"
          style={popoverStyle}
        >
          <div className="go-stage-pop-top">
            <span className={`go-tag go-tag-${activeEntry.state}`}>{STATE_TEXT[activeEntry.state]}</span>
            <span className="go-stage-pop-index">
              {String(activeIndex + 1).padStart(2, "0")} / {entries.length}
            </span>
          </div>
          <h3 className="go-stage-pop-title">{activeEntry.label}</h3>
          <div className="go-stage-pop-date">{activeEntry.dateLabel}</div>
          <p className="go-stage-pop-evidence">
            阶段证据 {activeEntry.evidenceCount} 项 · 活动记录 {activeEntry.activityCount} 条
          </p>
          <div className="go-stage-pop-foot">
            <button type="button" className="go-link-btn" onClick={() => onSwitchModule("gameLifecycle")}>
              查看研发阶段 <ChevronRight size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
