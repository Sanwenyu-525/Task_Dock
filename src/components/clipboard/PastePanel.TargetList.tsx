//! 逐项粘贴面板的目标窗口选择区：区块标题 + 刷新/重试 + 可见窗口单选列表。
//! 从 PastePanel.tsx 拆出，只负责展示与回传「选中 / 跳转」意图；
//! 窗口枚举、身份校验、粘贴编排全部由主面板处理，本组件不自行发起 IPC。
//! 单选组键盘契约（roving tabindex + 方向键）由主面板的 radioGroup hook 提供回调。

import { ArrowUpRight, Check, RefreshCw, TriangleAlert } from "lucide-react";
import type { KeyboardEvent, RefObject } from "react";
import type { PasteTarget } from "../../lib/bridge";
import { fileBaseName } from "../../lib/clipboardUi";
import { radioTabIndex } from "../ui/radioGroup";
import TargetIcon from "./TargetIcon";
import type { BusyKind } from "./PastePanel.helpers";

export interface PastePanelTargetListProps {
  /** 可见窗口；null 表示尚未读取完成 */
  targets: PasteTarget[] | null;
  /** 窗口枚举失败信息：不把失败伪装成空列表 */
  targetsError: string | null;
  /** 已选中目标（HWND + PID 同时记录，防止句柄复用串进程） */
  selected: { hwnd: number; pid: number } | null;
  /** 正在跳转的 HWND（防连点；同一时间只允许一次跳转） */
  jumping: number | null;
  /** 主任务是否在跑：在跑期间禁用选择与跳转 */
  running: boolean;
  busy: BusyKind;
  /** 标题被截断的 HWND 集合：只有真截断才挂 data-tip */
  truncatedTitles: Set<number>;
  /** 列表容器 ref：主面板用它测量标题截断，radioGroup hook 也复用同一 ref */
  listRef: RefObject<HTMLDivElement | null>;
  /** 单选组容器的键盘事件回调（方向键/Home/End 移动焦点并选中） */
  onRadioKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  /** 刷新窗口列表 */
  onRefresh: () => void;
  /** 卡片点击：只选中，不跳转、不粘贴 */
  onSelect: (selection: { hwnd: number; pid: number }) => void;
  /** 右侧箭头：选中 + 校验身份 + 激活窗口，不触发粘贴 */
  onJump: (target: PasteTarget) => void;
}

export default function PastePanelTargetList({
  targets,
  targetsError,
  selected,
  jumping,
  running,
  busy,
  truncatedTitles,
  listRef,
  onRadioKeyDown,
  onRefresh,
  onSelect,
  onJump,
}: PastePanelTargetListProps) {
  return (
    <>
      <div className="clip-block-head">
        <span>目标窗口</span>
        <button className="btn sm" onClick={onRefresh} disabled={busy === "refresh" || running}>
          {busy === "refresh" ? <RefreshCw size={11} className="spin" /> : <RefreshCw size={11} />} 刷新
        </button>
      </div>
      {targetsError && (
        <div className="clip-warn" role="status">
          <TriangleAlert size={12} />
          <span>读取窗口列表失败：{targetsError}</span>
          <button className="btn sm" onClick={() => void onRefresh()} disabled={busy === "refresh"}>
            重试
          </button>
        </div>
      )}
      {targets === null ? (
        <div className="clip-hint">
          {targetsError ? "窗口列表未读取成功，请点击刷新重试。" : "正在读取可见窗口…"}
        </div>
      ) : targets.length === 0 ? (
        <div className="clip-hint">
          未发现其他可见窗口。请先打开目标应用，再点击刷新。本应用自身不能作为粘贴目标。
        </div>
      ) : (
        <div
          ref={listRef}
          className="clip-target-list"
          role="radiogroup"
          aria-label="粘贴目标窗口"
          onKeyDown={onRadioKeyDown}
        >
          {targets.map((t, i) => {
            const isSelected = selected?.hwnd === t.hwnd && selected.pid === t.pid;
            const isJumping = jumping === t.hwnd;
            return (
              <div
                key={t.hwnd}
                data-target-hwnd={t.hwnd}
                className={`clip-target-row ${isSelected ? "active" : ""}`}
              >
                {/* 点击卡片只选中：高亮并更新目标身份，不跳转、不粘贴。 */}
                <button
                  className="clip-target"
                  role="radio"
                  aria-checked={isSelected}
                  tabIndex={radioTabIndex(isSelected, !!selected, i)}
                  disabled={running}
                  onClick={() => onSelect({ hwnd: t.hwnd, pid: t.pid })}
                  data-tip={truncatedTitles.has(t.hwnd) ? t.title : undefined}
                >
                  {/* 真实应用图标：后端按窗口身份解析 exe，失败回退统一通用图标。 */}
                  <TargetIcon hwnd={t.hwnd} pid={t.pid} exePath={t.exe_path} />
                  <span className="clip-target-text">
                    <span className="clip-target-title">{t.title || "（无标题窗口）"}</span>
                    <span className="clip-target-meta">
                      {fileBaseName(t.exe_path)} · PID {t.pid}
                    </span>
                  </span>
                </button>
                <span className="clip-target-state" aria-hidden={!isSelected}>
                  {isSelected && (
                    <>
                      <Check size={11} /> 已选
                    </>
                  )}
                </span>
                {/* 跳转是独立点击区：选中 + 校验身份 + 激活；不触发粘贴。 */}
                <button
                  className="icon-btn sm clip-target-jump"
                  onClick={(e) => {
                    e.stopPropagation();
                    void onJump(t);
                  }}
                  disabled={running || jumping !== null}
                  data-tip="跳转到该窗口"
                  aria-label={`跳转到该窗口：${t.title || "无标题窗口"}`}
                >
                  {isJumping ? (
                    <RefreshCw size={12} className="spin" />
                  ) : (
                    <ArrowUpRight size={12} />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
