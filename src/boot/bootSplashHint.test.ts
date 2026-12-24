/**
 * @vitest-environment jsdom
 */
//! 启动占位可见区提示：面板矩形跟随停靠边 / 面板宽度 / 相位，读写走 localStorage。

import { afterEach, describe, expect, it } from "vitest";
import {
  BOOT_SPLASH_HINT_KEY,
  bootSplashHintFor,
  readBootSplashHint,
  writeBootSplashHint,
} from "./bootSplashHint";

afterEach(() => {
  localStorage.removeItem(BOOT_SPLASH_HINT_KEY);
});

describe("bootSplashHint 胶囊面板矩形", () => {
  it("右侧停靠展开态：面板落在容器 x=140 / y=48 / 340×440（与 capsuleRegions 同源）", () => {
    const hint = bootSplashHintFor("docked-revealed", "right", 340);
    expect(hint?.expanded).toBe(true);
    expect(hint?.rect).toEqual({ x: 140, y: 48, w: 340, h: 440 });
  });

  it("左侧 / 顶部 / 底部停靠展开态各自给出面板矩形", () => {
    expect(bootSplashHintFor("docked-revealed", "left", 340)?.rect).toEqual({ x: 64, y: 48, w: 340, h: 440 });
    expect(bootSplashHintFor("docked-revealed", "top", 340)?.rect).toEqual({ x: 98, y: 64, w: 340, h: 440 });
    expect(bootSplashHintFor("docked-revealed", "bottom", 340)?.rect).toEqual({ x: 98, y: 0, w: 340, h: 440 });
  });

  it("面板宽度参与矩形计算：右侧停靠 480 宽时贴左，左停靠仍从 64 起", () => {
    expect(bootSplashHintFor("docked-revealed", "right", 480)?.rect).toEqual({ x: 0, y: 48, w: 480, h: 440 });
    expect(bootSplashHintFor("docked-revealed", "left", 480)?.rect).toEqual({ x: 64, y: 48, w: 480, h: 440 });
  });

  it("折叠 / 标签 / 未停靠：不给矩形（启动位留在容器居中，被区域裁掉）", () => {
    expect(bootSplashHintFor("docked-hidden", "right", 340)?.expanded).toBe(false);
    expect(bootSplashHintFor("docked-tab", "right", 340)?.expanded).toBe(false);
    expect(bootSplashHintFor("docked-revealed", "right", 340)?.rect).toBeDefined();
    expect(bootSplashHintFor("boot-free", "right", 340)?.expanded).toBe(false);
    expect(bootSplashHintFor("free", null, 340)).toBeNull();
    expect(bootSplashHintFor("docked-revealed", null, 340)).toBeNull();
  });

  it("只持久化展开态矩形；读回做数值白名单校验", () => {
    writeBootSplashHint(bootSplashHintFor("docked-hidden", "right", 340));
    expect(localStorage.getItem(BOOT_SPLASH_HINT_KEY)).toBeNull();

    writeBootSplashHint(bootSplashHintFor("docked-revealed", "right", 340));
    expect(readBootSplashHint()?.rect).toEqual({ x: 140, y: 48, w: 340, h: 440 });

    localStorage.setItem(BOOT_SPLASH_HINT_KEY, JSON.stringify({ expanded: true, rect: { x: 1, y: 2, w: -1, h: 4 } }));
    expect(readBootSplashHint()).toBeNull();
    localStorage.setItem(BOOT_SPLASH_HINT_KEY, "{not-json");
    expect(readBootSplashHint()).toBeNull();

    writeBootSplashHint(bootSplashHintFor("docked-hidden", "right", 340));
    expect(readBootSplashHint()).toBeNull();
  });
});