import { describe, expect, it } from "vitest";
import type { ClipboardConsentSnapshot, ClipboardStatus } from "../../lib/bridge";
import { consentNotice, deriveMonitorStatus } from "./ClipboardWorkspace.status";

const scopes = { text: true, images: false, html: false, files: false };

function consent(state: ClipboardConsentSnapshot["state"], extra: Partial<ClipboardConsentSnapshot> = {}): ClipboardConsentSnapshot {
  return {
    state,
    version: 1,
    requiredVersion: 1,
    scopes: state === "granted" ? { ...scopes, images: true } : { text: false, images: false, html: false, files: false },
    decidedAt: state === "granted" ? "2026-11-28T00:00:00Z" : null,
    source: "fresh_default",
    needsDecision: state !== "granted",
    upgradeReview: state === "pending_upgrade",
    prior: null,
    ...extra,
  };
}

function status(extra: Partial<ClipboardStatus> = {}): ClipboardStatus {
  return {
    enabled: false,
    paused: false,
    monitoring: false,
    activeJob: null,
    platform: "windows",
    ...extra,
  } as ClipboardStatus;
}

describe("deriveMonitorStatus · 未授权不是暂停也不是监听中", () => {
  it("全新安装未授权：显示未授权采集，且不借用暂停态", () => {
    const m = deriveMonitorStatus(status({ unauthorized: true, consent: consent("pending_new") }), null, {
      clipboard_enabled: false,
      clipboard_paused: false,
    });
    expect(m.unauthorized).toBe(true);
    expect(m.statusLabel).toBe("未授权采集");
    expect(m.statusTone).toBe("bad");
    expect(m.paused).toBe(false);
    expect(m.consentBanner).toContain("首次使用");
  });

  it("旧版本升级待确认：独立文案，确认前不采集", () => {
    const m = deriveMonitorStatus(
      status({ unauthorized: true, consent: consent("pending_upgrade", { prior: { enabled: true, paused: false, scopes } }) }),
      null,
      { clipboard_enabled: true, clipboard_paused: false },
    );
    expect(m.statusLabel).toBe("待确认升级采集");
    expect(m.consentBanner).toContain("从旧版本升级");
    // 未授权时不得把用户原有 enabled=true 显示为监听中
    expect(m.enabled).toBe(false);
    expect(m.monitoringDown).toBe(true);
  });

  it("撤回授权：显示授权已撤回，历史仍可用", () => {
    const m = deriveMonitorStatus(status({ unauthorized: true, consent: consent("revoked") }), null, {
      clipboard_enabled: false,
      clipboard_paused: false,
    });
    expect(m.statusLabel).toBe("授权已撤回");
    expect(m.statusTone).toBe("off");
    expect(m.consentBanner).toContain("历史查看");
  });

  it("授权记录损坏（consent 错误通道）按未授权处理，不显示配置异常", () => {
    const m = deriveMonitorStatus(
      status({
        configError: { kind: "consent", keys: ["clipboard_consent"], message: "授权记录损坏" },
        consent: {
          ...consent("invalid"),
          state: "invalid",
        },
      }),
      null,
      null,
    );
    expect(m.configError).toBeNull();
    expect(m.unauthorized).toBe(true);
    expect(m.statusLabel).toBe("未授权采集");
    expect(m.consentBanner).toContain("重新确认");
  });

  it("已授权但用户暂停：仍显示已暂停（不误报未授权）", () => {
    const m = deriveMonitorStatus(
      status({ unauthorized: false, consent: consent("granted"), monitoring: false }),
      null,
      { clipboard_enabled: true, clipboard_paused: true },
    );
    expect(m.unauthorized).toBe(false);
    expect(m.statusLabel).toBe("已暂停");
    expect(m.paused).toBe(true);
    expect(m.consentBanner).toBeNull();
  });

  it("已授权且监听中：显示监听中", () => {
    const m = deriveMonitorStatus(
      status({ unauthorized: false, consent: consent("granted"), monitoring: true }),
      null,
      { clipboard_enabled: true, clipboard_paused: false },
    );
    expect(m.statusLabel).toBe("监听中");
    expect(m.statusTone).toBe("ok");
  });

  it("设置损坏（非授权）仍优先显示配置异常", () => {
    const m = deriveMonitorStatus(
      status({
        configError: { kind: "json", keys: ["clipboard_enabled"], message: "损坏" },
        consent: consent("granted"),
      }),
      null,
      null,
    );
    expect(m.unauthorized).toBe(false);
    expect(m.statusLabel).toBe("配置异常，自动记录已暂停");
  });
});

describe("consentNotice", () => {
  it("已授权时不再提示", () => {
    expect(consentNotice(consent("granted"))).toBeNull();
    expect(consentNotice(null)).toBeNull();
  });

  it("拒绝/撤回都明确说明历史未被删除", () => {
    expect(consentNotice(consent("declined"))).toContain("历史");
    expect(consentNotice(consent("revoked"))).toContain("历史");
  });
});
