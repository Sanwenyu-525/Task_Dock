/**
 * @vitest-environment node
 *
 * 外部项目扫描器：真实 TypeScript Program/TypeChecker，不导入用户模块。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const prepare = vi.fn();
const commit = vi.fn();
const cancel = vi.fn();
const finish = vi.fn();

vi.mock("./ipc", () => ({
  prepareComponentScan: (...args: unknown[]) => prepare(...args),
  commitComponentScan: (...args: unknown[]) => commit(...args),
  cancelComponentScan: (...args: unknown[]) => cancel(...args),
  finishComponentScan: (...args: unknown[]) => finish(...args),
}));

const workerBehavior = vi.hoisted(() => ({
  mode: "inline" as "inline" | "error" | "pending",
}));

/**
 * 测试专用 Worker 替身：在同一进程内调用真实解析内核。
 * 生产入口没有同步回退；这里只是把 Worker 的消息通道替换为函数调用。
 */
vi.mock("./scanWorkerClient", async () => {
  const { createScanParseCache, parseScanFiles } = await import("./scanParse");
  let cache = createScanParseCache();
  return {
    runParseJob: async (
      files: Parameters<typeof parseScanFiles>[0],
      options: {
        budgetMs: number;
        signal?: AbortSignal;
        onProgress?: (done: number, total: number) => void;
      },
    ) => {
      if (workerBehavior.mode === "error") {
        throw new Error("Cannot find module 'typescript'");
      }
      if (workerBehavior.mode === "pending") {
        return new Promise((_resolve, reject) => {
          const abort = () => {
            const error = new Error("扫描已取消");
            error.name = "AbortError";
            reject(error);
          };
          if (options.signal?.aborted) abort();
          else options.signal?.addEventListener("abort", abort, { once: true });
        });
      }
      if (options.signal?.aborted) {
        const error = new Error("扫描已取消");
        error.name = "AbortError";
        throw error;
      }
      try {
        return await parseScanFiles(files, {
          budgetMs: options.budgetMs,
          signal: options.signal,
          cache,
          onProgress: options.onProgress,
        });
      } catch (error) {
        // 模拟 Worker 终止：取消/异常后缓存丢弃。
        cache = createScanParseCache();
        throw error;
      }
    },
    resetScanWorker: () => {
      cache = createScanParseCache();
    },
  };
});

import { clearScannerCacheForTests, scanLocalProject } from "./scanner";
import type { ScanFilePayload, ScanPrepareResult } from "./ipc";

function file(relativePath: string, content: string): ScanFilePayload {
  return { relativePath, content, contentHash: `${relativePath}:${content.length}` };
}

function prepared(files: ScanFilePayload[]): ScanPrepareResult {
  return {
    scanId: "scan-test",
    sourceId: "src-test",
    rootPath: "C:/demo",
    framework: "react",
    files,
    filesSeen: files.length,
    skipped: 0,
    truncated: false,
    errors: [],
  };
}

const FILES = [
  file(
    "src/types.ts",
    `export interface BaseProps { tone?: "primary" | "danger"; disabled?: boolean }
     export type ButtonProps = BaseProps & { label: string; count?: number };`,
  ),
  file(
    "src/Button.tsx",
    `import type { ButtonProps } from "./types";
     export function Button({ tone = "primary", disabled = false, label }: ButtonProps) {
       return <button disabled={disabled}>{label}{tone}</button>;
     }`,
  ),
  file(
    "src/Icon.tsx",
    `import { memo } from "react";
     export const Icon = memo(({ size = 16 }: { size?: number }) => <svg width={size} />);`,
  ),
  file(
    "src/Avatar.tsx",
    `import { forwardRef } from "react";
     export const Avatar = forwardRef<HTMLSpanElement, { src: string }>(({ src }, ref) => <span ref={ref}>{src}</span>);`,
  ),
  file("src/utils.ts", `export function normalise(value: string): string { return value.trim(); }`),
  file("src/useThing.ts", `export function useThing() { return 1; }`),
  file("src/Multi.tsx", `function Internal() { return <i />; }\nexport function PublicOne() { return <b />; }`),
  file("src/Duplicate.tsx", `export const Panel = () => <div />;`),
  file(
    "src/default.tsx",
    `export default () => <main />;`,
  ),
  file(
    "src/hoc.tsx",
    `const Base = () => <div />;\nexport const Enhanced = withWrapper(Base);`,
    ),
  file(
    "src/Class.tsx",
    `import { Component } from "react";
     export class Legacy extends Component<{ value: string }> {
       render() { return <div>{this.props.value}</div>; }
     }`,
  ),
  file(
    "src/NamedDefault.tsx",
    `const NamedCard = () => <article />;\nexport default NamedCard;`,
  ),
];

beforeEach(() => {
  clearScannerCacheForTests();
  prepare.mockReset();
  commit.mockReset();
  cancel.mockReset();
  finish.mockReset();
  workerBehavior.mode = "inline";
  cancel.mockResolvedValue(true);
  finish.mockResolvedValue(true);
  commit.mockResolvedValue({
    scanId: "scan-test",
    status: "succeeded",
    components: 0,
    tokens: 0,
    preservedPreviousIndex: false,
  });
});

describe("scanLocalProject V3", () => {
  it("识别函数/箭头/memo/forwardRef/类组件，跨文件 Props 与 interface 交叉类型", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    const outcome = await scanLocalProject("src-test", undefined, { projectId: "p-1" });
    const names = outcome.report.componentsFound;
    expect(names).toBeGreaterThanOrEqual(6);
    expect(prepare).toHaveBeenCalledWith("src-test", "p-1", expect.any(String));
    expect(commit).toHaveBeenCalledTimes(1);
    const payload = commit.mock.calls[0][0] as {
      projectId: string;
      status: string;
      components: Array<{ name: string; props: Array<{ name: string; required: boolean; values: string[] | null }>; id: string; sourceId: string }>;
    };
    expect(payload.projectId).toBe("p-1");
    const byName = new Map(payload.components.map((component) => [component.name, component]));
    const btn = byName.get("Button");
    expect(btn?.props.map((prop) => prop.name)).toEqual(
      expect.arrayContaining(["tone", "disabled", "label", "count"]),
    );
    expect(btn?.props.find((prop) => prop.name === "tone")?.values).toEqual(["primary", "danger"]);
    expect(btn?.props.find((prop) => prop.name === "label")?.required).toBe(true);
    expect(byName.get("Icon")?.props.find((prop) => prop.name === "size")?.required).toBe(false);
    expect(byName.get("Avatar")?.props.some((prop) => prop.name === "src")).toBe(true);
    expect(payload.components.every((component) => component.sourceId === "src-test")).toBe(true);
  });

  it("普通函数排除，Hook 作为独立资产；同文件多组件与匿名默认导出可追溯", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    const outcome = await scanLocalProject("src-test");
    const payload = commit.mock.calls[0][0] as { components: Array<{ name: string; relativeFilePath: string; exportKind: string; assetType: string }> };
    expect(payload.components.some((component) => component.name === "normalise")).toBe(false);
    expect(payload.components.find((component) => component.name === "useThing")?.assetType).toBe("hook");
    expect(payload.components.filter((component) => component.relativeFilePath === "src/Multi.tsx").map((component) => component.name))
      .toEqual(expect.arrayContaining(["Internal", "PublicOne"]));
    expect(payload.components.some((component) => component.relativeFilePath === "src/default.tsx" && component.exportKind === "default"))
      .toBe(true);
    expect(payload.components.some((component) => component.name === "Legacy" && component.relativeFilePath === "src/Class.tsx"))
      .toBe(true);
    expect(payload.components.some((component) => component.name === "NamedCard" && component.exportKind === "default"))
      .toBe(true);
    expect(outcome.components).toBeGreaterThanOrEqual(9);
  });

  it("同名组件使用声明路径区分的稳定 ID，重复导出不会重复计数", async () => {
    const duplicateA = file("src/a/Panel.tsx", `export function Panel() { return <div />; }`);
    const duplicateB = file("src/b/Panel.tsx", `export function Panel() { return <section />; }`);
    const barrel = file("src/index.ts", `export { Panel } from "./a/Panel"; export * from "./b/Panel";`);
    prepare.mockResolvedValue(prepared([duplicateA, duplicateB, barrel]));
    await scanLocalProject("src-test");
    const payload = commit.mock.calls[0][0] as { components: Array<{ id: string; name: string }> };
    const panels = payload.components.filter((component) => component.name === "Panel");
    expect(panels.length).toBe(2);
    expect(new Set(panels.map((component) => component.id)).size).toBe(2);
  });

  it("Props 默认值按组件声明隔离，同文件不同组件不共享默认值 Map", async () => {
    const componentFile = file(
      "src/Twin.tsx",
      `export function Alpha({ placeholder = "alpha", size = 1 }: { placeholder?: string; size?: number }) {
         return <div>{placeholder}{size}</div>;
       }
       export function Beta({ placeholder = "beta", size = 2 }: { placeholder?: string; size?: number }) {
         return <span>{placeholder}{size}</span>;
       }`,
    );
    prepare.mockResolvedValue(prepared([componentFile]));
    await scanLocalProject("src-test");
    const payload = commit.mock.calls[0][0] as {
      components: Array<{ name: string; props: Array<{ name: string; defaultValue: string | null }> }>;
    };
    const alpha = payload.components.find((component) => component.name === "Alpha");
    const beta = payload.components.find((component) => component.name === "Beta");
    expect(alpha?.props.find((prop) => prop.name === "placeholder")?.defaultValue).toBe("\"alpha\"");
    expect(beta?.props.find((prop) => prop.name === "placeholder")?.defaultValue).toBe("\"beta\"");
    expect(alpha?.props.find((prop) => prop.name === "size")?.defaultValue).toBe("1");
    expect(beta?.props.find((prop) => prop.name === "size")?.defaultValue).toBe("2");
  });

  it("支持取消且不提交索引", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    const controller = new AbortController();
    controller.abort();
    await expect(scanLocalProject("src-test", undefined, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(commit).not.toHaveBeenCalled();
  });

  it("prepare 尚未返回时取消会通知原生任务，且不提交", async () => {
    let resolvePrepare: ((value: ScanPrepareResult) => void) | undefined;
    prepare.mockImplementation(
      () =>
        new Promise<ScanPrepareResult>((resolve) => {
          resolvePrepare = resolve;
        }),
    );
    const controller = new AbortController();
    const pending = scanLocalProject("src-test", undefined, {
      signal: controller.signal,
      scanId: "scan-pending-1",
    });
    await vi.waitFor(() => expect(prepare).toHaveBeenCalled());
    controller.abort();
    resolvePrepare?.(prepared(FILES));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledWith("scan-pending-1");
    expect(commit).not.toHaveBeenCalled();
  });

  it("commit 开始后不再发送取消，已开始的提交允许完成", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    let resolveCommit: ((value: unknown) => void) | undefined;
    commit.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCommit = resolve;
        }),
    );
    const controller = new AbortController();
    const pending = scanLocalProject("src-test", undefined, {
      signal: controller.signal,
      scanId: "scan-commit-1",
    });
    await vi.waitFor(() => expect(commit).toHaveBeenCalled(), { timeout: 5000 });
    controller.abort();
    resolveCommit?.({
      scanId: "scan-commit-1",
      status: "succeeded",
      components: 0,
      tokens: 0,
      preservedPreviousIndex: false,
    });
    const outcome = await pending;
    expect(outcome.result?.scanId).toBe("scan-commit-1");
    expect(cancel).not.toHaveBeenCalled();
  });

  it("内容哈希相同的文件复用 SourceFile，重复扫描报告复用数", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    const first = await scanLocalProject("src-test");
    expect(first.report.reusedFiles).toBe(0);
    const second = await scanLocalProject("src-test");
    expect(second.report.reusedFiles).toBeGreaterThan(0);
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("Worker 解析期间取消：立即 cancel + finish，且绝不提交", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    workerBehavior.mode = "pending";
    const controller = new AbortController();
    const pending = scanLocalProject("src-test", undefined, {
      signal: controller.signal,
      scanId: "scan-worker-cancel",
    });
    await vi.waitFor(() => expect(prepare).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledWith("scan-worker-cancel");
    expect(finish).toHaveBeenCalledWith("scan-worker-cancel");
    expect(commit).not.toHaveBeenCalled();
  });

  it("Worker/TypeScript 加载异常：统一 cancel + finish，不提交半完成结果", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    workerBehavior.mode = "error";
    await expect(
      scanLocalProject("src-test", undefined, { scanId: "scan-worker-error" }),
    ).rejects.toThrow(/typescript/);
    expect(cancel).toHaveBeenCalledWith("scan-worker-error");
    expect(finish).toHaveBeenCalledWith("scan-worker-error");
    expect(commit).not.toHaveBeenCalled();
  });

  it("扫描准备返回非 React 框架时拒绝解析且绝不提交", async () => {
    prepare.mockResolvedValue({ ...prepared(FILES), framework: "vue" });
    await expect(scanLocalProject("src-test")).rejects.toThrow(/UNSUPPORTED_FRAMEWORK/);
    expect(commit).not.toHaveBeenCalled();
  });

  it("预算耗尽按 partial 提交，绝不覆盖上一次完整索引", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    const outcome = await scanLocalProject("src-test", undefined, { budgetMs: 0 });
    const payload = commit.mock.calls[0][0] as { status: string; truncated: boolean };
    expect(payload.status).toBe("partial");
    expect(payload.truncated).toBe(true);
    expect(outcome.warnings.join(" ")).toContain("预算耗尽");
    expect(outcome.report.budgetExceeded).toBe(true);
  });

  it("原生截断即使没有文件错误也给出可见覆盖不足原因", async () => {
    prepare.mockResolvedValue({ ...prepared(FILES), truncated: true, errors: [] });
    const outcome = await scanLocalProject("src-test");
    expect(outcome.warnings.join(" ")).toContain("覆盖不完整");
    expect((commit.mock.calls[0][0] as { status: string }).status).toBe("partial");
  });
});
