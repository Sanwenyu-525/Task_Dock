import { describe, expect, it } from "vitest";
import type { ClipboardConsentSnapshot } from "../../lib/bridge";
import { prefillScopes } from "./ClipboardConsentDialog";

function snapshot(overrides: Partial<ClipboardConsentSnapshot>): ClipboardConsentSnapshot {
  return {
    state: "pending_new",
    version: 1,
    requiredVersion: 1,
    scopes: { text: false, images: false, html: false, files: false },
    decidedAt: null,
    source: "fresh_default",
    needsDecision: true,
    upgradeReview: false,
    prior: null,
    ...overrides,
  };
}

describe("ClipboardConsentDialog · 范围预填", () => {
  it("全新安装只预填文本（重置后 parse 会清空 scopes）", () => {
    expect(prefillScopes(snapshot({ state: "pending_new" }))).toEqual({
      text: true,
      images: false,
      html: false,
      files: false,
    });
  });

  it("升级确认预填原有偏好，图片保持原样关闭", () => {
    const scopes = prefillScopes(
      snapshot({
        state: "pending_upgrade",
        upgradeReview: true,
        scopes: { text: true, images: false, html: true, files: true },
        prior: {
          enabled: true,
          paused: false,
          scopes: { text: true, images: false, html: true, files: true },
        },
      }),
    );
    expect(scopes).toEqual({ text: true, images: false, html: true, files: true });
  });

  it("文本永远是基础范围，任何状态下都不会被预填为 false", () => {
    expect(prefillScopes(null).text).toBe(true);
    expect(prefillScopes(snapshot({ state: "invalid" })).text).toBe(true);
  });
});
