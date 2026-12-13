/**
 * @vitest-environment jsdom
 */
//! W5a 对象测试用例与运行区测试：空态、创建用例、运行追加、归档只读。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  gameBuildList: vi.fn(),
  gameContentTestCaseList: vi.fn(),
  gameContentTestCaseSave: vi.fn(),
  gameContentTestRunList: vi.fn(),
  gameContentTestRunCreate: vi.fn(),
}));

vi.mock("./ipc", () => api);

const executionApi = vi.hoisted(() => ({
  createTestExecution: vi.fn(),
  listTestExecutions: vi.fn(),
  runTestExecution: vi.fn(),
  setTestCaseAutomation: vi.fn(),
}));
vi.mock("./testExecutionApi", async (importOriginal) => ({
  ...await importOriginal<typeof import("./testExecutionApi")>(),
  ...executionApi,
}));

import GameQualitySection from "./GameQualitySection";
import GameTestExecutionDialog from "./GameTestExecutionDialog";
import type { GameTestExecution } from "./testExecutionApi";
import type {
  GameAsset,
  GameBuild,
  GameContentDesignVersion,
  GameContentTestCase,
  GameContentTestRun,
  GameContentFields,
} from "./types";

function fields(overrides: Partial<GameContentFields> = {}): GameContentFields {
  return {
    goal: "",
    experience: "",
    rules: "",
    dependencies: "",
    purpose: "",
    triggers: "",
    preconditions: "",
    stateRules: "",
    parameters: "",
    failureCases: "",
    objective: "",
    flow: "",
    entryExit: "",
    gates: "",
    rewards: "",
    ...overrides,
  };
}

function designVersion(): GameContentDesignVersion {
  return {
    id: "v1",
    projectId: "p1",
    objectId: "o1",
    versionNo: 1,
    status: "approved",
    parentVersionId: null,
    schemaVersion: 1,
    contentHash: "hash-v1",
    summary: "闪避基线",
    author: "设计",
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T09:30:00+08:00",
    approvedAt: "2026-11-27T09:30:00+08:00",
    content: {
      schemaVersion: 1,
      objectType: "mechanic",
      name: "闪避机制",
      summary: "闪避基线",
      fields: fields(),
      parameters: [],
    },
  };
}

function build(): GameBuild {
  return {
    id: "b1",
    projectId: "p1",
    target: "Windows",
    engine: "unity",
    config: "dev",
    status: "success",
    builtAt: "2026-11-27T10:00:00+08:00",
    logPath: "",
    logSummary: "",
    artifactPath: "",
    source: "manual",
    itemId: null,
    note: "",
    createdAt: "2026-11-27T10:00:00+08:00",
    updatedAt: "2026-11-27T10:00:00+08:00",
    logExists: false,
    artifactExists: false,
    itemExists: false,
  };
}

function testCase(overrides: Partial<GameContentTestCase> = {}): GameContentTestCase {
  return {
    id: "c1",
    projectId: "p1",
    objectId: "o1",
    designVersionId: "v1",
    designVersionNo: 1,
    designVersionStatus: "approved",
    title: "闪避冷却边界",
    precondition: "耐力满",
    steps: "冷却结束前再次闪避",
    expected: "第二次闪避被拒绝",
    platform: "PC / 手柄",
    mandatory: true,
    status: "active",
    revision: 1,
    note: "",
    createdAt: "2026-11-27T09:40:00+08:00",
    updatedAt: "2026-11-27T09:40:00+08:00",
    ...overrides,
  };
}

function run(overrides: Partial<GameContentTestRun> = {}): GameContentTestRun {
  return {
    id: "r1",
    projectId: "p1",
    objectId: "o1",
    caseId: "c1",
    caseTitle: "闪避冷却边界",
    caseRevision: 1,
    caseMandatory: true,
    designVersionId: "v1",
    designVersionNo: 1,
    designVersionStatus: "approved",
    buildId: "b1",
    buildExists: true,
    buildTarget: "Windows",
    buildStatus: "success",
    result: "passed",
    actualResult: "冷却结束前第二次闪避被拒绝",
    evidenceAssetId: null,
    evidenceAssetName: null,
    evidenceAssetPath: null,
    evidenceAssetStatus: null,
    evidenceTimecode: "",
    source: "manual",
    executedBy: "QA",
    executedAt: "2026-11-27T11:00:00+08:00",
    environment: "PC / 手柄 / 60fps",
    itemId: null,
    itemTitle: null,
    itemStatus: null,
    itemExists: false,
    note: "复测通过",
    createdAt: "2026-11-27T11:00:00+08:00",
    ...overrides,
  };
}

const props = {
  projectId: "p1",
  objectId: "o1",
  objectName: "闪避机制",
  readonly: false,
  designVersions: [designVersion()],
  items: [],
  assets: [] as GameAsset[],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.gameBuildList.mockResolvedValue({ builds: [build()] });
  api.gameContentTestCaseList.mockResolvedValue({ cases: [], total: 0 });
  api.gameContentTestRunList.mockResolvedValue({ runs: [], total: 0 });
  api.gameContentTestCaseSave.mockResolvedValue(testCase());
  api.gameContentTestRunCreate.mockResolvedValue(run());
});

afterEach(() => {
  cleanup();
});

it("回执重试成功前禁用创建并保留草稿，读取后复用匹配请求", async () => {
  const sha = "a".repeat(64);
  const existing: GameTestExecution = {
    id: "execution-1", projectId: "p1", objectId: "o1", caseId: "c1", caseRevision: 2,
    designVersionId: "v1", buildId: "b1", requestId: "request-1", actor: "local",
    expectedSha256: sha, status: "requested", requestedAt: "2026-11-27T10:05:00+08:00",
  };
  let resolveRetry!: (rows: GameTestExecution[]) => void;
  const retry = new Promise<GameTestExecution[]>((resolve) => { resolveRetry = resolve; });
  executionApi.listTestExecutions
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error("无法读取回执"))
    .mockReturnValueOnce(retry)
    .mockResolvedValue([existing]);
  executionApi.setTestCaseAutomation.mockResolvedValueOnce(testCase({ revision: 2, automationKind: "artifact_sha256" }));

  render(<GameTestExecutionDialog testCase={testCase()} builds={[{ ...build(), artifactPath: "game.exe", artifactExists: true }]}
    readOnly={false} onClose={vi.fn()} onChanged={vi.fn()} />);
  await screen.findByText("此用例还没有受控执行请求。");
  fireEvent.click(screen.getByRole("button", { name: "授权本机校验" }));
  const retryButton = await screen.findByRole("button", { name: "重读回执" });
  fireEvent.click(screen.getByRole("combobox", { name: "待校验构建" }));
  fireEvent.click(screen.getByRole("option", { name: /^Windows/ }));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "预期 SHA-256" });
  fireEvent.change(input, { target: { value: sha } });
  const create = screen.getByRole<HTMLButtonElement>("button", { name: "创建执行请求" });
  expect(create.disabled).toBe(true);

  fireEvent.click(retryButton);
  expect(create.disabled).toBe(true);
  expect(screen.queryByText("此用例还没有受控执行请求。")).toBeNull();
  expect(input.value).toBe(sha);
  expect(executionApi.createTestExecution).not.toHaveBeenCalled();

  await act(async () => resolveRetry([existing]));
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  expect(await screen.findByText("请求已登记，等待本机执行")).toBeTruthy();
  expect(executionApi.createTestExecution).not.toHaveBeenCalled();
});

describe("GameQualitySection", () => {
  it("加载空态并展示对象范围与只追加说明", async () => {
    render(<GameQualitySection {...props} />);

    await waitFor(() => expect(api.gameContentTestCaseList).toHaveBeenCalledWith({
      projectId: "p1",
      objectId: "o1",
      limit: 200,
      offset: 0,
    }));
    expect(await screen.findByText("暂无测试用例；先从当前对象的关键验收点建立用例。"))
      .toBeTruthy();
    expect(screen.getByText(/用例绑定「闪避机制」/)).toBeTruthy();
  });

  it("创建用例后保存设计版本、强制标记与正文", async () => {
    api.gameContentTestCaseList
      .mockResolvedValueOnce({ cases: [], total: 0 })
      .mockResolvedValue({ cases: [testCase()], total: 1 });

    render(<GameQualitySection {...props} />);

    fireEvent.click(await screen.findByTestId("quality-new-case"));
    fireEvent.change(screen.getByLabelText("测试用例标题"), {
      target: { value: "闪避冷却边界" },
    });
    fireEvent.change(screen.getByLabelText("测试用例前置条件"), {
      target: { value: "耐力满" },
    });
    fireEvent.change(screen.getByLabelText("测试用例执行步骤"), {
      target: { value: "冷却结束前再次闪避" },
    });
    fireEvent.change(screen.getByLabelText("测试用例预期结果"), {
      target: { value: "第二次闪避被拒绝" },
    });
    fireEvent.change(screen.getByLabelText("测试用例平台环境"), {
      target: { value: "PC / 手柄" },
    });

    fireEvent.click(screen.getByText("创建用例"));

    await waitFor(() => expect(api.gameContentTestCaseSave).toHaveBeenCalledTimes(1));
    expect(api.gameContentTestCaseSave.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectId: "o1",
      designVersionId: "v1",
      title: "闪避冷却边界",
      precondition: "耐力满",
      steps: "冷却结束前再次闪避",
      expected: "第二次闪避被拒绝",
      platform: "PC / 手柄",
      mandatory: true,
      caseId: null,
    });
    expect(await screen.findByTestId("quality-case-c1")).toBeTruthy();
    expect(await screen.findByText("未运行")).toBeTruthy();
  });

  it("记录运行并展示最新结果与历史快照", async () => {
    api.gameContentTestCaseList.mockResolvedValue({ cases: [testCase()], total: 1 });
    api.gameContentTestRunList
      .mockResolvedValueOnce({ runs: [], total: 0 })
      .mockResolvedValue({ runs: [run()], total: 1 });

    render(<GameQualitySection {...props} />);

    fireEvent.click(await screen.findByLabelText("记录用例运行：闪避冷却边界"));
    expect(await screen.findByTestId("quality-run-form")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("测试运行实际结果"), {
      target: { value: "冷却结束前第二次闪避被拒绝" },
    });
    fireEvent.change(screen.getByLabelText("测试运行执行人"), {
      target: { value: "QA" },
    });

    fireEvent.click(screen.getByText("保存运行"));

    await waitFor(() => expect(api.gameContentTestRunCreate).toHaveBeenCalledTimes(1));
    expect(api.gameContentTestRunCreate.mock.calls[0][0]).toMatchObject({
      projectId: "p1",
      objectId: "o1",
      caseId: "c1",
      expectedCaseRevision: 1,
      buildId: "b1",
      result: "passed",
      actualResult: "冷却结束前第二次闪避被拒绝",
      executedBy: "QA",
    });
    expect(await screen.findByText("通过")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("查看测试用例运行历史：闪避冷却边界"));
    expect((await screen.findAllByText(/revision 1/)).length).toBeGreaterThan(0);
    expect((await screen.findAllByText(/构建 Windows/)).length).toBeGreaterThan(0);
  });

  it("失败或阻塞运行缺少实际结果时不提交", async () => {
    api.gameContentTestCaseList.mockResolvedValue({ cases: [testCase()], total: 1 });

    render(<GameQualitySection {...props} />);

    fireEvent.click(await screen.findByLabelText("记录用例运行：闪避冷却边界"));
    fireEvent.click(screen.getByLabelText("测试运行结果"));
    fireEvent.click(await screen.findByRole("option", { name: /失败/ }));
    fireEvent.click(screen.getByText("保存运行"));

    expect(await screen.findByText("失败、阻塞或跳过的运行需填写实际结果和原因")).toBeTruthy();
    expect(api.gameContentTestRunCreate).not.toHaveBeenCalled();
  });

  it("没有已登记构建时禁用记录运行并提示", async () => {
    api.gameBuildList.mockResolvedValue({ builds: [] });
    api.gameContentTestCaseList.mockResolvedValue({ cases: [testCase()], total: 1 });

    render(<GameQualitySection {...props} />);

    const record = await screen.findByLabelText("记录用例运行：闪避冷却边界");
    expect((record as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/先在工作空间登记构建/)).toBeTruthy();
  });

  it("归档只读时隐藏写入口但保留用例文本", async () => {
    api.gameContentTestCaseList.mockResolvedValue({ cases: [testCase()], total: 1 });

    render(<GameQualitySection {...props} readonly />);

    expect(await screen.findByText("闪避冷却边界")).toBeTruthy();
    expect(screen.queryByTestId("quality-new-case")).toBeNull();
    expect(screen.queryByLabelText("记录用例运行：闪避冷却边界")).toBeNull();
    expect(screen.getByText("项目或对象已归档，测试用例与运行只读。")).toBeTruthy();
  });
});
