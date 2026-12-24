// 远程动作的纯函数单测：URL、请求体校验、响应解析、幂等键规则。
// 不碰网络与 SQLite，只锁死「发出去的形状」和「收进来的严格性」。
import { describe, expect, it } from "vitest";

import { AppError } from "../../../lib/errors";
import {
  ACTION_TYPES,
  actionStatusUrl,
  actionsUrl,
  buildActionBody,
  catalogUrl,
  isTerminalStatus,
  isValidIdempotencyKey,
  isValidTarget,
  newIdempotencyKey,
  parseActionRecord,
  parseCatalog,
  parseStatusResult,
  parseSubmitResult,
} from "../validate";

const ACTION_ID = "0123456789abcdef0123456789abcdef";

describe("URL", () => {
  it("去掉尾斜杠后拼 /v1/actions", () => {
    expect(actionsUrl("https://192.168.1.10:47822/")).toBe(
      "https://192.168.1.10:47822/v1/actions",
    );
  });

  it("拒绝非法 base url（明文、缺端口）", () => {
    expect(() => actionsUrl("http://192.168.1.10:47822")).toThrow(AppError);
    expect(() => actionsUrl("https://192.168.1.10")).toThrow(AppError);
  });

  it("状态地址必须带合法动作 ID", () => {
    expect(actionStatusUrl("https://192.168.1.10:47822", ACTION_ID)).toBe(
      `https://192.168.1.10:47822/v1/actions/${ACTION_ID}`,
    );
    expect(() => actionStatusUrl("https://192.168.1.10:47822", "short")).toThrow(AppError);
  });

  it("目录地址与动作端点同源：/v1/catalog", () => {
    expect(catalogUrl("https://192.168.1.10:47822/")).toBe(
      "https://192.168.1.10:47822/v1/catalog",
    );
    expect(() => catalogUrl("http://192.168.1.10:47822")).toThrow(AppError);
  });
});

describe("幂等键与目标 ID", () => {
  it("幂等键 8–64 位字母数字下划线连字符", () => {
    expect(isValidIdempotencyKey("abcdefgh")).toBe(true);
    expect(isValidIdempotencyKey("run-2_3-x")).toBe(true);
    expect(isValidIdempotencyKey("short")).toBe(false);
    expect(isValidIdempotencyKey("has space")).toBe(false);
    expect(isValidIdempotencyKey("x".repeat(65))).toBe(false);
  });

  it("目标 ID 不能为空/超长/带控制字符", () => {
    expect(isValidTarget("wf-1")).toBe(true);
    expect(isValidTarget("  ")).toBe(false);
    expect(isValidTarget("x".repeat(129))).toBe(false);
    expect(isValidTarget("wf\u0001")).toBe(false);
  });
});

describe("buildActionBody", () => {
  it("workflow.run 带 id、不带 payload", () => {
    expect(buildActionBody({ type: "workflow.run", id: "wf-1" })).toEqual({
      type: "workflow.run",
      id: "wf-1",
    });
  });

  it("workflow.* 缺 id 直接拒绝", () => {
    expect(() => buildActionBody({ type: "workflow.run" })).toThrow(AppError);
    expect(() => buildActionBody({ type: "workflow.cancel", id: "  " })).toThrow(AppError);
  });

  it("非 clipboard 动作不接受 payload", () => {
    expect(() =>
      buildActionBody({ type: "scenario.launch", id: "sc-1", payload: { text: "x" } }),
    ).toThrow(AppError);
  });

  it("clipboard.push 只要 payload.text，且不许带 id", () => {
    expect(buildActionBody({ type: "clipboard.push", payload: { text: "你好" } })).toEqual({
      type: "clipboard.push",
      payload: { text: "你好" },
    });
    expect(() => buildActionBody({ type: "clipboard.push", payload: { text: "" } })).toThrow(
      AppError,
    );
    expect(() =>
      buildActionBody({ type: "clipboard.push", id: "x", payload: { text: "a" } }),
    ).toThrow(AppError);
    expect(() =>
      buildActionBody({ type: "clipboard.push", payload: { text: "x".repeat(100_001) } }),
    ).toThrow(AppError);
  });

  it("带幂等键时原样写进 idempotency_key", () => {
    const body = buildActionBody({ type: "workflow.run", id: "wf-1", idempotencyKey: "abc12345" });
    expect(body).toEqual({ type: "workflow.run", id: "wf-1", idempotency_key: "abc12345" });
    expect(() =>
      buildActionBody({ type: "workflow.run", id: "wf-1", idempotencyKey: "短" }),
    ).toThrow(AppError);
  });

  it("白名单之外的类型拒绝", () => {
    expect(() =>
      buildActionBody({ type: "shell.exec" as unknown as (typeof ACTION_TYPES)[number] }),
    ).toThrow(AppError);
  });
});

describe("解析响应", () => {
  it("完整记录带 result 与时间", () => {
    const record = parseActionRecord({
      id: ACTION_ID,
      type: "workflow.run",
      status: "succeeded",
      result: { run_id: "r1" },
      created_at: "2026-12-14T10:00:00Z",
      finished_at: "2026-12-14T10:00:05Z",
    });
    expect(record).toEqual({
      id: ACTION_ID,
      type: "workflow.run",
      status: "succeeded",
      result: { run_id: "r1" },
      createdAt: "2026-12-14T10:00:00Z",
      finishedAt: "2026-12-14T10:00:05Z",
    });
  });

  it("失败记录带 error 与 reason", () => {
    const record = parseActionRecord({
      id: ACTION_ID,
      type: "scenario.launch",
      status: "failed",
      error: "action_target_not_found",
      reason: "场景不存在",
      created_at: "2026-12-14T10:00:00Z",
    });
    expect(record.error).toBe("action_target_not_found");
    expect(record.reason).toBe("场景不存在");
  });

  it("ID/类型/状态不合法一律抛错", () => {
    const base = { id: ACTION_ID, type: "workflow.run", status: "running", created_at: "t" };
    expect(() => parseActionRecord({ ...base, id: "nope" })).toThrow(AppError);
    expect(() => parseActionRecord({ ...base, type: "shell.exec" })).toThrow(AppError);
    expect(() => parseActionRecord({ ...base, status: "pending" })).toThrow(AppError);
    expect(() => parseActionRecord(null)).toThrow(AppError);
  });

  it("提交响应读 deduplicated，缺省为 false", () => {
    const action = { id: ACTION_ID, type: "clipboard.push", status: "running", created_at: "t" };
    expect(parseSubmitResult({ action }).deduplicated).toBe(false);
    expect(parseSubmitResult({ action, deduplicated: true }).deduplicated).toBe(true);
  });

  it("状态响应只取 action 字段", () => {
    const record = parseStatusResult({
      action: { id: ACTION_ID, type: "workflow.cancel", status: "succeeded", created_at: "t" },
    });
    expect(record.status).toBe("succeeded");
  });
});

describe("终态判定", () => {
  it("running 不是终态，其余三种是", () => {
    expect(isTerminalStatus("running")).toBe(false);
    expect(isTerminalStatus("succeeded")).toBe(true);
    expect(isTerminalStatus("failed")).toBe(true);
    expect(isTerminalStatus("rejected")).toBe(true);
  });
});

describe("parseCatalog（GET /v1/catalog）", () => {
  const workflow = {
    id: "wf-1",
    name: "早间例行",
    description: "打开工作台",
    enabled: true,
    step_count: 3,
  };
  const scenario = {
    id: "sc-1",
    name: "写代码",
    icon: "scene-icon",
    app_count: 2,
    url_count: 1,
    folder_count: 0,
  };

  it("解析工作流与场景，snake_case 计数转 camelCase", () => {
    const catalog = parseCatalog({ workflows: [workflow], scenarios: [scenario] });
    expect(catalog.workflows).toEqual([
      { id: "wf-1", name: "早间例行", description: "打开工作台", enabled: true, stepCount: 3 },
    ]);
    expect(catalog.scenarios).toEqual([
      { id: "sc-1", name: "写代码", icon: "scene-icon", appCount: 2, urlCount: 1, folderCount: 0 },
    ]);
  });

  it("空目录合法；icon 缺失或空白时省略", () => {
    expect(parseCatalog({ workflows: [], scenarios: [] })).toEqual({ workflows: [], scenarios: [] });
    const catalog = parseCatalog({
      workflows: [{ ...workflow, description: undefined, enabled: false }],
      scenarios: [{ ...scenario, icon: null }],
    });
    expect(catalog.workflows[0]).toEqual({
      id: "wf-1",
      name: "早间例行",
      description: "",
      enabled: false,
      stepCount: 3,
    });
    expect(catalog.scenarios[0]).not.toHaveProperty("icon");
  });

  it("根结构不合法或字段缺失一律拒绝", () => {
    expect(() => parseCatalog(null)).toThrow(AppError);
    expect(() => parseCatalog({ workflows: [] })).toThrow(AppError);
    expect(() => parseCatalog({ workflows: "x", scenarios: [] })).toThrow(AppError);
    expect(() => parseCatalog({ workflows: [{ ...workflow, id: "" }], scenarios: [] })).toThrow(
      AppError,
    );
    expect(() => parseCatalog({ workflows: [{ ...workflow, name: "  " }], scenarios: [] })).toThrow(
      AppError,
    );
    expect(() =>
      parseCatalog({ workflows: [{ ...workflow, enabled: "yes" }], scenarios: [] }),
    ).toThrow(AppError);
    expect(() =>
      parseCatalog({ workflows: [{ ...workflow, step_count: -1 }], scenarios: [] }),
    ).toThrow(AppError);
    expect(() => parseCatalog({ workflows: [], scenarios: [scenario, { ...scenario, id: "bad\u0001" }] })).toThrow(
      AppError,
    );
    expect(() =>
      parseCatalog({ workflows: [], scenarios: [{ ...scenario, url_count: 1.5 }] }),
    ).toThrow(AppError);
  });
});

describe("newIdempotencyKey", () => {
  it("每次调用生成合法且不同的幂等键", () => {
    const keys = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const key = newIdempotencyKey(1_700_000_000_000 + i);
      expect(isValidIdempotencyKey(key), key).toBe(true);
      keys.add(key);
    }
    expect(keys.size).toBe(100);
  });
});