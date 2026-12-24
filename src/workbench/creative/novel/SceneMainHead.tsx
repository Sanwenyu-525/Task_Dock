//! 中栏顶栏：目录开关 · 面包屑 · 打开正文 / 移动 / 步进器 · 上下文开关。
//!
//! 一行约 46px，下缘发丝线；既有按钮的禁用条件、提示文案、aria-label 全部
//! 由调用方按既有行为传入，本组件只负责排布与外观。

import { BookOpen, ChevronRight, Move, PanelLeftClose, PanelRightClose, PanelRightOpen } from "lucide-react";
import type { NovelScenePlan } from "./timelineScene";
import { NovelAdjacentStepper } from "./NovelAdjacentStepper";

interface ToggleProps {
  expanded: boolean;
  controls: string;
  label: string;
  onClick: () => void;
}

interface SceneMainHeadProps {
  sourceLabel: string | null;
  sceneTitle: string;
  indexLabel: string | null;
  openVisible: boolean;
  canOpen: boolean;
  openTip?: string;
  onOpen: () => void;
  moveVisible: boolean;
  canMove: boolean;
  moveTip?: string;
  onMove: () => void;
  prevScene: NovelScenePlan | null;
  nextScene: NovelScenePlan | null;
  onSelectStepper: (id: string) => void;
  treeToggle: ToggleProps | null;
  ctxToggle: ToggleProps | null;
}

export function SceneMainHead({
  sourceLabel,
  sceneTitle,
  indexLabel,
  openVisible,
  canOpen,
  openTip,
  onOpen,
  moveVisible,
  canMove,
  moveTip,
  onMove,
  prevScene,
  nextScene,
  onSelectStepper,
  treeToggle,
  ctxToggle,
}: SceneMainHeadProps) {
  return (
    <div className="novel-scb-head">
      {treeToggle && (
        <button
          type="button"
          className="novel-icon-btn novel-scb-head-toggle"
          aria-label={treeToggle.label}
          aria-expanded={treeToggle.expanded}
          aria-controls={treeToggle.controls}
          data-tip={treeToggle.label}
          onClick={treeToggle.onClick}
        >
          {treeToggle.expanded ? <PanelLeftClose size={15} /> : <PanelRightOpen size={15} />}
        </button>
      )}

      <div className="novel-scb-crumb">
        {sourceLabel && (
          <>
            <span className="novel-scb-crumb-chap">{sourceLabel}</span>
            <ChevronRight size={13} className="novel-scb-crumb-sep" aria-hidden="true" />
          </>
        )}
        <span className="novel-scb-crumb-scene">{sceneTitle}</span>
      </div>

      <div className="novel-scb-head-acts">
        {openVisible && (
          <button
            type="button"
            className="novel-btn"
            disabled={!canOpen}
            onClick={onOpen}
            aria-label="打开本章正文"
            data-tip={openTip ?? "打开本章正文"}
          >
            <BookOpen size={14} aria-hidden="true" />
            <span className="btn-label">打开本章正文</span>
          </button>
        )}
        {moveVisible && (
          <button
            type="button"
            className="novel-btn novel-btn-ghost"
            disabled={!canMove}
            onClick={onMove}
            aria-label="移动到其他章节"
            data-tip={moveTip ?? "移动到其他章节"}
          >
            <Move size={14} aria-hidden="true" />
            <span className="btn-label">移动到其他章节</span>
          </button>
        )}
        <NovelAdjacentStepper
          previous={prevScene}
          next={nextScene}
          label="场景切换"
          previousLabel="上一个场景"
          nextLabel="下一个场景"
          firstHint="已经是本章第一个场景"
          lastHint="已经是本章最后一个场景"
          onSelect={onSelectStepper}
        />
        {indexLabel && <span className="novel-scb-step-idx">{indexLabel}</span>}
        {ctxToggle && (
          <button
            type="button"
            className="novel-icon-btn novel-scb-head-toggle"
            aria-label={ctxToggle.label}
            aria-expanded={ctxToggle.expanded}
            aria-controls={ctxToggle.controls}
            data-tip={ctxToggle.label}
            onClick={ctxToggle.onClick}
          >
            {ctxToggle.expanded ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          </button>
        )}
      </div>
    </div>
  );
}
