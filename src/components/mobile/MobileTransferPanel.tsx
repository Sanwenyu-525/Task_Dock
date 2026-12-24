//! 手机互传：桌面端的独立功能页（左侧导航入口）。
//!
//! 2026-11-16 R6 信息架构：页面拆成「文件互传 / 屏幕控制」两个功能区。
//! 2026-12-14 S3：新增「手机投屏」功能区（手机推流 → 本窗口，无需 ADB）。
//! 只挂载当前 pane；投屏 pane 卸载不会停止手机端会话，重新进入会重新
//! 读取真实监听/会话状态。文件互传继续复用 MobileSyncSection。

import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, MonitorSmartphone, Smartphone } from "lucide-react";

import { useLocale } from "../../hooks/useLocale";
import {
  peekMobilePane,
  subscribeMobilePane,
  takeMobilePane,
  type MobileTransferPane,
} from "../../lib/mobilePaneIntent";
import MobileSyncSection from "../settings/MobileSyncSection";
import MobileCastSection from "./MobileCastSection";
import VirtualDisplaySection from "./VirtualDisplaySection";
import WorkbenchPageHeader from "../../workbench/WorkbenchPageHeader";
import "./mobile-page.css";

type MobilePane = MobileTransferPane;

/** Tab 顺序同时决定左右方向键的循环顺序与 Home/End 落点。 */
const PANE_ORDER: readonly MobilePane[] = ["files", "screen", "cast"];

const PANE_IDS: Record<MobilePane, string> = {
  files: "mobile-tab-files",
  screen: "mobile-tab-screen",
  cast: "mobile-tab-cast",
};

const PANEL_IDS: Record<MobilePane, string> = {
  files: "mobile-pane-files",
  screen: "mobile-pane-screen",
  cast: "mobile-pane-cast",
};

export default function MobileTransferPanel() {
  const { t } = useLocale();
  // 跨窗口深链（胶囊「查看投屏画面 / 虚拟屏」）可能在本页挂载前就已写入：
  // 初始值用 peek 读（渲染期不消费，StrictMode 重复初始化也稳定），挂载后再 take。
  const [pane, setPane] = useState<MobilePane>(() => peekMobilePane() ?? "files");
  const bodyRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Partial<Record<MobilePane, HTMLButtonElement | null>>>({});

  useEffect(() => {
    const apply = () => {
      const next = takeMobilePane();
      if (next) setPane(next);
    };
    apply();
    return subscribeMobilePane(apply);
  }, []);

  useEffect(() => {
    // 三个功能区的滚动内容长度差异很大，切换时回到顶部，避免进入空白中段。
    // jsdom 等宿主可能没有 scrollTo，这里做能力判断而不是假定实现存在。
    const body = bodyRef.current;
    if (body && typeof body.scrollTo === "function") body.scrollTo({ top: 0 });
  }, [pane]);

  const focusTab = (next: MobilePane) => {
    setPane(next);
    window.requestAnimationFrame(() => {
      tabRefs.current[next]?.focus();
    });
  };

  const movePane = (delta: 1 | -1) => {
    const index = PANE_ORDER.indexOf(pane);
    const next = PANE_ORDER[(index + delta + PANE_ORDER.length) % PANE_ORDER.length];
    focusTab(next);
  };

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      movePane(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      movePane(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusTab("files");
    } else if (event.key === "End") {
      event.preventDefault();
      focusTab("cast");
    }
  };

  const subtitle =
    pane === "screen"
      ? t("mobileTransfer.screenSubtitle")
      : pane === "cast"
        ? t("mobileTransfer.castSubtitle")
        : t("mobileTransfer.subtitle");

  const tabs: Array<{ key: MobilePane; icon: React.ReactNode; title: string; hint: string }> = [
    {
      key: "files",
      icon: <ArrowLeftRight size={15} />,
      title: t("mobileTransfer.tabFiles"),
      hint: t("mobileTransfer.tabFilesHint"),
    },
    {
      key: "screen",
      icon: <MonitorSmartphone size={15} />,
      title: t("mobileTransfer.tabScreen"),
      hint: t("mobileTransfer.tabScreenHint"),
    },
    {
      key: "cast",
      icon: <Smartphone size={15} />,
      title: t("mobileTransfer.tabCast"),
      hint: t("mobileTransfer.tabCastHint"),
    },
  ];

  return (
    <div className="mobile-transfer-panel page-fill ui-page-frame">
      <WorkbenchPageHeader icon={Smartphone} title={t("mobileTransfer.title")} subtitle={subtitle} />

      <div className="mobile-pane-nav">
        <div
          className="mobile-pane-tabs ui-horizontal-tabs"
          role="tablist"
          aria-label={t("mobileTransfer.tabsLabel")}
        >
          {tabs.map((tab) => {
            const active = pane === tab.key;
            return (
              <button
                key={tab.key}
                ref={(node) => {
                  tabRefs.current[tab.key] = node;
                }}
                type="button"
                role="tab"
                id={PANE_IDS[tab.key]}
                className={`mobile-pane-tab${active ? " is-active" : ""}`}
                aria-selected={active}
                aria-controls={active ? PANEL_IDS[tab.key] : undefined}
                tabIndex={active ? 0 : -1}
                onClick={() => setPane(tab.key)}
                onKeyDown={onTabKeyDown}
              >
                <span className="mobile-pane-tab-icon" aria-hidden="true">
                  {tab.icon}
                </span>
                <span className="mobile-pane-tab-copy">
                  <span className="mobile-pane-tab-title">{tab.title}</span>
                  <span className="mobile-pane-tab-hint">{tab.hint}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div ref={bodyRef} className="page-scroll mobile-body">
        <div
          id={PANEL_IDS[pane]}
          role="tabpanel"
          aria-labelledby={PANE_IDS[pane]}
          className="mobile-pane-panel"
        >
          {pane === "files" ? (
            <MobileSyncSection />
          ) : pane === "screen" ? (
            <VirtualDisplaySection />
          ) : (
            <MobileCastSection />
          )}
        </div>
      </div>
    </div>
  );
}