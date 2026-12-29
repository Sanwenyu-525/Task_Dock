// 手机端受控协议纯函数：签名载荷字段顺序、响应严格校验与取消原因映射。
import { describe, expect, it } from "vitest";

import { AppError } from "../../../lib/errors";
import {
  CONTROL_SCOPES,
  authCancelReason,
  buildControlRequestPayload,
  controlErrorMessage,
  isHex32,
  isTerminalGateState,
  normalizeControlScopes,
  parseControlSessionResponse,
  parseControlTicketResponse,
  sameScopes,
} from "../protocol";

const HEX32_A = "a".repeat(32);
const HEX32_B = "b".repeat(32);
/** 设备身份指纹：SHA-256 截断为 32 位 hex。 */
const IDENTITY_FP = "c".repeat(32);
/** TLS SPKI 指纹：64 位 hex。 */
const PIN = "c".repeat(64);
const TICKET = "0123456789abcdef0123456789abcdef";

function expectCode(fn: () => unknown, code: string) {
  try {
    fn();
    expect.unreachable(`应抛出 AppError(${code})`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
  }
}

describe("buildControlRequestPayload", () => {
  it("与桌面端逐字一致：域|request|uid|nonce|scopes|fingerprint", () => {
    expect(
      buildControlRequestPayload({
        deviceUid: "dev-uid",
        nonce: HEX32_A,
        scopes: ["INPUT_TOUCH", "SCREEN_VIEW"],
        fingerprint: IDENTITY_FP,
      }),
    ).toBe(`taskdock-control-v1|request|dev-uid|${HEX32_A}|SCREEN_VIEW,INPUT_TOUCH|${IDENTITY_FP}`);
  });

  it("非法随机数/指纹/作用域直接拒绝", () => {
    expectCode(
      () => buildControlRequestPayload({ deviceUid: "d", nonce: "xyz", scopes: CONTROL_SCOPES, fingerprint: IDENTITY_FP }),
      "invalid_nonce",
    );
    expectCode(
      () => buildControlRequestPayload({ deviceUid: "d", nonce: HEX32_A, scopes: CONTROL_SCOPES, fingerprint: "abc" }),
      "invalid_identity",
    );
    expectCode(
      () =>
        buildControlRequestPayload({
          deviceUid: "d",
          nonce: HEX32_A,
          scopes: ["SCREEN_VIEW", "INPUT_KEY"],
          fingerprint: IDENTITY_FP,
        }),
      "invalid_scopes",
    );
    expectCode(
      () =>
        buildControlRequestPayload({
          deviceUid: "  ",
          nonce: HEX32_A,
          scopes: CONTROL_SCOPES,
          fingerprint: IDENTITY_FP,
        }),
      "invalid_identity",
    );
  });
});

describe("normalizeControlScopes / sameScopes", () => {
  it("只接受白名单内不重复集合，并按桌面规范顺序排列", () => {
    expect(normalizeControlScopes(["INPUT_TOUCH", "SCREEN_VIEW"])).toEqual(["SCREEN_VIEW", "INPUT_TOUCH"]);
    expect(normalizeControlScopes(["SCREEN_VIEW", "INPUT_TOUCH"])).toEqual(["SCREEN_VIEW", "INPUT_TOUCH"]);
    expect(normalizeControlScopes(["INPUT_TOUCH"])).toEqual(["INPUT_TOUCH"]);
    expect(normalizeControlScopes([])).toBeNull();
    expect(normalizeControlScopes(["SCREEN_VIEW", "SCREEN_VIEW"])).toBeNull();
    expect(normalizeControlScopes(["SCREEN_VIEW", "INPUT_KEY"])).toBeNull();
    expect(normalizeControlScopes("SCREEN_VIEW")).toBeNull();
  });

  it("sameScopes 顺序敏感", () => {
    expect(sameScopes(["SCREEN_VIEW", "INPUT_TOUCH"], ["SCREEN_VIEW", "INPUT_TOUCH"])).toBe(true);
    expect(sameScopes(["INPUT_TOUCH", "SCREEN_VIEW"], ["SCREEN_VIEW", "INPUT_TOUCH"])).toBe(false);
  });

  it("isHex32 只接受 32 位小写 hex", () => {
    expect(isHex32(HEX32_A)).toBe(true);
    expect(isHex32(HEX32_A.toUpperCase())).toBe(false);
    expect(isHex32(`${HEX32_A}0`)).toBe(false);
    expect(isHex32(null)).toBe(false);
  });
});

describe("parseControlSessionResponse", () => {
  const valid = {
    ok: true,
    session_id: HEX32_A,
    nonce: HEX32_B,
    expires_at: 1_800_000_000_000,
    scopes: ["SCREEN_VIEW", "INPUT_TOUCH"],
  };

  it("接受桌面端正常响应", () => {
    expect(parseControlSessionResponse(valid, HEX32_B, CONTROL_SCOPES)).toEqual({
      sessionId: HEX32_A,
      nonce: HEX32_B,
      expiresAt: 1_800_000_000_000,
      scopes: ["SCREEN_VIEW", "INPUT_TOUCH"],
    });
  });

  it("拒绝非对象、ok=false、非法 session、nonce 不一致、作用域不一致与非法有效期", () => {
    expectCode(() => parseControlSessionResponse(null, HEX32_B, CONTROL_SCOPES), "invalid_response");
    expectCode(() => parseControlSessionResponse({ ...valid, ok: false }, HEX32_B, CONTROL_SCOPES), "control_request_rejected");
    expectCode(() => parseControlSessionResponse({ ...valid, session_id: "short" }, HEX32_B, CONTROL_SCOPES), "invalid_response");
    expectCode(() => parseControlSessionResponse({ ...valid, nonce: HEX32_A }, HEX32_B, CONTROL_SCOPES), "nonce_mismatch");
    expectCode(
      () => parseControlSessionResponse({ ...valid, scopes: ["SCREEN_VIEW"] }, HEX32_B, CONTROL_SCOPES),
      "invalid_scopes",
    );
    for (const expires_at of [0, -1, "123", null, Number.NaN]) {
      expectCode(
        () => parseControlSessionResponse({ ...valid, expires_at }, HEX32_B, CONTROL_SCOPES),
        "invalid_response",
      );
    }
  });
});

describe("parseControlTicketResponse", () => {
  const valid = {
    port: 47823,
    ticket: TICKET,
    expires_in: 60,
    fingerprint: PIN,
    max_fps: 10,
    control: { session_id: HEX32_A, scopes: ["SCREEN_VIEW", "INPUT_TOUCH"] },
  };

  it("接受无 ok 字段的受控票据响应", () => {
    const parsed = parseControlTicketResponse(valid, HEX32_A, CONTROL_SCOPES);
    expect(parsed.sessionId).toBe(HEX32_A);
    expect(parsed.scopes).toEqual(["SCREEN_VIEW", "INPUT_TOUCH"]);
    expect(parsed.ticket.port).toBe(47823);
    expect(parsed.ticket.ticket).toBe(TICKET);
  });

  it("拒绝缺少控制绑定、会话不一致与越权作用域", () => {
    expectCode(
      () => parseControlTicketResponse({ ...valid, control: undefined }, HEX32_A, CONTROL_SCOPES),
      "invalid_response",
    );
    expectCode(
      () =>
        parseControlTicketResponse(
          { ...valid, control: { session_id: HEX32_B, scopes: ["SCREEN_VIEW", "INPUT_TOUCH"] } },
          HEX32_A,
          CONTROL_SCOPES,
        ),
      "session_mismatch",
    );
    expectCode(
      () =>
        parseControlTicketResponse(
          { ...valid, control: { session_id: HEX32_A, scopes: ["SCREEN_VIEW", "INPUT_KEY"] } },
          HEX32_A,
          CONTROL_SCOPES,
        ),
      "invalid_scopes",
    );
    expectCode(
      () =>
        parseControlTicketResponse(
          { ...valid, control: { session_id: HEX32_A, scopes: ["SCREEN_VIEW"] } },
          HEX32_A,
          CONTROL_SCOPES,
        ),
      "invalid_scopes",
    );
  });
});

describe("错误与状态辅助", () => {
  it("authCancelReason 映射原生认证错误码", () => {
    expect(authCancelReason({ code: "ERR_LOCAL_AUTH_CANCELLED" })).toBe("auth_cancelled");
    expect(authCancelReason({ code: "ERR_LOCAL_AUTH_TIMEOUT" })).toBe("auth_timeout");
    expect(authCancelReason({ code: "ERR_LOCAL_AUTH_UNSUPPORTED" })).toBe("unsupported");
    expect(authCancelReason({ code: "ERR_LOCAL_AUTH_NO_CREDENTIAL" })).toBe("unsupported");
    expect(authCancelReason({ code: "ERR_SOMETHING_ELSE" })).toBe("auth_failed");
    expect(authCancelReason(null)).toBe("auth_failed");
  });

  it("controlErrorMessage 优先已知错误码，其次兜底，最后带原始码", () => {
    expect(controlErrorMessage("control_busy")).toContain("已有投屏或控制会话");
    expect(controlErrorMessage("weird_code", "服务端说明")).toBe("服务端说明");
    expect(controlErrorMessage("weird_code")).toContain("weird_code");
  });

  it("isTerminalGateState 只认三个终态", () => {
    expect(isTerminalGateState("SESSION_EXPIRED")).toBe(true);
    expect(isTerminalGateState("SESSION_REVOKED")).toBe(true);
    expect(isTerminalGateState("SESSION_FAILED")).toBe(true);
    expect(isTerminalGateState("SESSION_ACTIVE")).toBe(false);
    expect(isTerminalGateState("IDLE")).toBe(false);
    expect(isTerminalGateState(null)).toBe(false);
  });
});