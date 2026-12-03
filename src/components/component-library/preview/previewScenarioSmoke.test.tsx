/**
 * @vitest-environment jsdom
 *
 * V3.1 受控预览全场景回归：逐个加载真实组件模块、渲染所有登记场景，
 * 记录场景数量、失败清单和证据 JSON。禁止用缩略图/复制 JSX 冒充。
 */

import { cleanup, render, waitFor } from "@testing-library/react";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { BUILTIN_MANIFEST } from "../../../lib/componentLibrary/builtinManifest.generated";
import PreviewStage from "./PreviewStage";
import { PREVIEW_REGISTRY } from "./registry";

const failures: string[] = [];
let checked = 0;
const perComponent: Record<string, number> = {};

afterEach(() => cleanup());

afterAll(async () => {
  // V3.1.2 起独立证据目录：不再覆盖 evidence-v31 的 V3.1.1 历史结果。
  const out = resolve("docs/component-library/evidence-v312/scenario-smoke.json");
  await mkdir(resolve("docs/component-library/evidence-v312"), { recursive: true });
  await writeFile(out, `${JSON.stringify({
    checked,
    components: Object.keys(perComponent).length,
    perComponent,
    failures,
  }, null, 2)}\n`, "utf8");
});

describe("V3.1 预览全场景回归", () => {
  it("所有登记场景真实加载并可渲染，无错误边界", async () => {
    for (const entry of Object.values(PREVIEW_REGISTRY)) {
      const asset = BUILTIN_MANIFEST.assets.find((item) => item.id === entry.componentId);
      expect(asset, entry.componentId).toBeTruthy();
      perComponent[entry.name] = entry.scenarios.length;
      for (const scenario of entry.scenarios) {
        checked += 1;
        const view = render(
          <PreviewStage
            entry={entry}
            component={asset!}
            scenario={scenario}
            props={scenario.initialProps}
            onPropChange={() => undefined}
            size="auto"
          />,
        );
        try {
          await waitFor(
            () => expect(view.container.querySelector(".cl-preview-loading")).toBeNull(),
            { timeout: 8000 },
          );
          const error = view.container.querySelector(".cl-preview-error")?.textContent;
          if (error) failures.push(`${entry.name}/${scenario.scenarioId}: ${error}`);
        } catch (error) {
          failures.push(`${entry.name}/${scenario.scenarioId}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          view.unmount();
        }
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThanOrEqual(109);
  }, 120000);
});
