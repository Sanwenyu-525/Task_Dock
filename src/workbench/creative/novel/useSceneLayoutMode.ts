//! 场景页三栏布局档位测量（仿 NovelManuscriptPanel 的 root 宽度测量）。
//!
//! 档位由工作区根宽决定（不查视口宽度）：
//! - `wide`：三栏常驻（目录 + 中栏 + 上下文）。
//! - `ctxDrawer`：右栏上下文转为绝对定位抽屉，顶栏按钮开合。
//! - `dualDrawer`：目录与上下文都是抽屉，顶栏左侧按钮开合目录。
//! - `single`：窄屏单列降级。
//!
//! 纯场景模块内自实现；ResizeObserver 不可用（如布局-less 测试）时退回 `wide`。

import { useEffect, useRef, useState } from "react";

export type SceneLayoutMode = "wide" | "ctxDrawer" | "dualDrawer" | "single";

/**
 * 旧项目页框实测 root = 视口 − 242；沉浸场景精修移除共享主区 40px
 * 水平留白后 root = 视口 − 202。仅在新沉浸场景 scope 提升三栏门槛，
 * 对应原型视口 1320，普通页面与更窄的两个档位不变。
 */
const WIDE_MIN = 1078;
const IMMERSIVE_WIDE_MIN = WIDE_MIN + 40;
const CTX_DRAWER_MIN = 858;
const DUAL_DRAWER_MIN = 520;

export function sceneLayoutModeFromWidth(width: number, immersiveScene = false): SceneLayoutMode {
  if (width >= (immersiveScene ? IMMERSIVE_WIDE_MIN : WIDE_MIN)) return "wide";
  if (width >= CTX_DRAWER_MIN) return "ctxDrawer";
  if (width >= DUAL_DRAWER_MIN) return "dualDrawer";
  return "single";
}

export function useSceneLayoutMode<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [mode, setMode] = useState<SceneLayoutMode>("wide");

  useEffect(() => {
    const root = ref.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const width = root.getBoundingClientRect().width;
      if (Number.isFinite(width) && width > 0) {
        const immersiveScene = root.closest(".wb-project-focus-novel-scene") !== null;
        setMode(sceneLayoutModeFromWidth(width, immersiveScene));
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  return { ref, mode };
}
