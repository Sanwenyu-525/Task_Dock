/**
 * @vitest-environment node
 *
 * 外部项目扫描器：真实 TypeScript Program/TypeChecker，不导入用户模块。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const prepare = vi.fn();
const commit = vi.fn();

vi.mock("./ipc", () => ({
  prepareComponentScan: (...args: unknown[]) => prepare(...args),
  commitComponentScan: (...args: unknown[]) => commit(...args),
}));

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
    expect(prepare).toHaveBeenCalledWith("src-test", "p-1");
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

  it("不把普通函数和 Hook 计入组件；同文件多组件与匿名默认导出可追溯", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    const outcome = await scanLocalProject("src-test");
    const payload = commit.mock.calls[0][0] as { components: Array<{ name: string; relativeFilePath: string; exportKind: string }> };
    expect(payload.components.some((component) => component.name === "normalise")).toBe(false);
    expect(payload.components.some((component) => component.name === "useThing")).toBe(false);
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

  it("支持取消且不提交索引", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    const controller = new AbortController();
    controller.abort();
    await expect(scanLocalProject("src-test", undefined, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(commit).not.toHaveBeenCalled();
  });

  it("内容哈希相同的文件复用 SourceFile，重复扫描报告复用数", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    const first = await scanLocalProject("src-test");
    expect(first.report.reusedFiles).toBe(0);
    const second = await scanLocalProject("src-test");
    expect(second.report.reusedFiles).toBeGreaterThan(0);
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("预算耗尽按 partial 提交，绝不覆盖上一次完整索引", async () => {
    prepare.mockResolvedValue(prepared(FILES));
    await scanLocalProject("src-test", undefined, { budgetMs: 0 });
    const payload = commit.mock.calls[0][0] as { status: string; truncated: boolean };
    expect(payload.status).toBe("partial");
    expect(payload.truncated).toBe(true);
  });
});
