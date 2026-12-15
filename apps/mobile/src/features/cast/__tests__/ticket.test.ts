// 投屏票据解析的契约测试：这些字段直接决定原生层能否连上、连哪个端口。
// 桌面端 `cast::protocol::is_valid_ticket` 与 `parseCastTicket` 必须同规则，
// 任何一边放宽都会变成「票据看着拿到了、投屏永远连不上」。
import { describe, expect, it } from "vitest";

import { AppError } from "../../../lib/errors";
import { castTicketUrl, parseCastTicket, resolveCastPin } from "../ticket";

const VALID_PIN = "a".repeat(64);
const VALID_TICKET = "0123456789abcdef0123456789abcdef";

function payload(overrides: Record<string, unknown> = {}) {
  return {
    port: 47823,
    ticket: VALID_TICKET,
    expires_in: 60,
    fingerprint: VALID_PIN,
    max_fps: 10,
    ...overrides,
  };
}

describe("castTicketUrl", () => {
  it("拼出票据端点并去掉尾斜杠", () => {
    expect(castTicketUrl("https://192.168.1.10:47822")).toBe(
      "https://192.168.1.10:47822/v1/cast/ticket",
    );
    expect(castTicketUrl("https://192.168.1.10:47822/")).toBe(
      "https://192.168.1.10:47822/v1/cast/ticket",
    );
  });

  it("拒绝非 https 与无端口地址", () => {
    expect(() => castTicketUrl("http://192.168.1.10:47822")).toThrow(AppError);
    expect(() => castTicketUrl("https://192.168.1.10")).toThrow(AppError);
  });
});

describe("parseCastTicket", () => {
  it("接受桌面端的正常响应", () => {
    expect(parseCastTicket(payload())).toEqual({
      port: 47823,
      ticket: VALID_TICKET,
      expiresIn: 60,
      fingerprint: VALID_PIN,
      maxFps: 10,
    });
  });

  it("端口必须是 1–65535 的整数", () => {
    for (const port of [0, 65536, 47823.5, "47823", null, undefined]) {
      expect(() => parseCastTicket(payload({ port })), `port=${String(port)}`).toThrow(AppError);
    }
  });

  it("票据必须是 32 位小写 hex", () => {
    const candidates: unknown[] = [
      "",
      "0123",
      VALID_TICKET.toUpperCase(),
      `${VALID_TICKET}0`,
      `${VALID_TICKET.slice(0, 30)}zz`,
      123,
    ];
    for (const ticket of candidates) {
      expect(() => parseCastTicket(payload({ ticket })), `ticket=${String(ticket)}`).toThrow(AppError);
    }
  });

  it("有效期必须为正数", () => {
    for (const expires_in of [0, -1, Number.NaN, "60"]) {
      expect(() => parseCastTicket(payload({ expires_in }))).toThrow(AppError);
    }
  });

  it("指纹可以缺省（旧连接），但给了就必须是 64 位 hex", () => {
    expect(parseCastTicket(payload({ fingerprint: "" })).fingerprint).toBe("");
    expect(parseCastTicket(payload({ fingerprint: undefined })).fingerprint).toBe("");
    expect(() => parseCastTicket(payload({ fingerprint: "abc" }))).toThrow(AppError);
  });

  it("max_fps 缺省或异常时回落到 5，且不超过 10", () => {
    expect(parseCastTicket(payload({ max_fps: undefined })).maxFps).toBe(5);
    expect(parseCastTicket(payload({ max_fps: 0 })).maxFps).toBe(5);
    expect(parseCastTicket(payload({ max_fps: 30 })).maxFps).toBe(10);
    expect(parseCastTicket(payload({ max_fps: 7.8 })).maxFps).toBe(7);
  });

  it("非对象响应直接拒绝", () => {
    for (const value of [null, undefined, "ok", 42, []]) {
      expect(() => parseCastTicket(value)).toThrow(AppError);
    }
  });
});

describe("resolveCastPin", () => {
  it("优先用配对时钉住的指纹", () => {
    expect(resolveCastPin(VALID_PIN, "b".repeat(64))).toBe(VALID_PIN);
  });

  it("配对记录没有指纹时退回桌面端本次响应", () => {
    expect(resolveCastPin("", "c".repeat(64))).toBe("c".repeat(64));
  });

  it("两边都没有指纹就拒绝投屏（不接受不校验）", () => {
    expect(() => resolveCastPin("", "")).toThrow(AppError);
    expect(() => resolveCastPin("bad", "")).toThrow(AppError);
  });
});