//! 启动加载画面（公共 UI，2026-12-17）：品牌呼吸。
//!
//! 居中软件图标 + 双层呼吸光晕 + 三点波浪 + 状态文案。用于主窗口（胶囊宿主）
//! 启动阶段与组件库展示；预 React 首帧由 `index.html` + `src/boot/bootSplashCss.css`
//! 用同一套视觉静态镜像（首帧不能等 React 与业务样式加载）。
//!
//! 边界：这是**整屏启动占位**的视觉，不是内容区加载指示；页面/面板/按钮内的加载
//! 仍按 [24 加载状态规范](../../../docs/ui-themes/24-loading-states.md) 使用
//! `LoadingState` / `Spinner`。

import appIconUrl from "../../../assets/branding/icons/01-flat-2d/128x128@2x.png";
import "./boot-splash.css";

/** boot：首启阶段；slow：超过慢启动阈值仍未就绪。 */
export type BootSplashPhase = "boot" | "slow";

const PHASE_LABEL: Record<BootSplashPhase, string> = {
  boot: "正在启动胶囊…",
  slow: "正在加载界面组件，首次启动可能需要稍久…",
};

export interface BootSplashProps {
  /** 当前启动阶段，默认 `boot`。 */
  phase?: BootSplashPhase;
  /** 覆盖状态文案；不传按 `phase` 取默认文案。 */
  label?: string;
  /** 覆盖居中图标；默认 Task Dock 软件图标（128×128@2x）。 */
  iconSrc?: string;
  className?: string;
}

export default function BootSplash({
  phase = "boot",
  label,
  iconSrc = appIconUrl,
  className,
}: BootSplashProps) {
  const text = label ?? PHASE_LABEL[phase];
  return (
    <div
      className={`ui-boot-splash ui-boot-splash--${phase}${className ? ` ${className}` : ""}`}
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-phase={phase}
    >
      <span className="ui-boot-splash__brand" aria-hidden="true">
        <span className="ui-boot-splash__halo" />
        <span className="ui-boot-splash__halo ui-boot-splash__halo--late" />
        <img
          className="ui-boot-splash__logo"
          src={iconSrc}
          alt=""
          width={64}
          height={64}
          draggable={false}
        />
      </span>
      <span className="ui-boot-splash__name">Task Dock</span>
      <span className="ui-boot-splash__dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="ui-boot-splash__label">{text}</span>
    </div>
  );
}