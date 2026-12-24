//! IPC 旁路登记（2026-12-13 · 全局复用清单 P0-5）。
//!
//! `lib/bridge.ts` 已按域拆到 `lib/bridge/*`（743 个导出、平均 300 行），
//! 但「业务模块绕过 bridge 自己拼命令名」的旁路仍有 33 个文件 / 176 处。
//! 它们直接 `invokeCommand(...)`：命令名散落在业务层，改后端签名时编译器帮不上忙，
//! 也没法按域审阅。
//!
//! 本轮不逐个收敛（176 处跨 33 文件，属独立批次），改为**登记 + 只许减不许增**：
//! 已登记的每个文件带着调用数快照，新增一处就失败；归零后从表里删掉。
//! 归属列写的是该文件应当并入的桥域（`lib/bridge/<domain>.ts`）。
//!
//! 不在统计范围：`lib/bridge.ts` 与 `lib/bridge/*`（桥本体）、`lib/errors.ts`（底层封装）。

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = fileURLToPath(new URL("./", import.meta.url));
const srcRootPosix = srcRoot.replace(/\\/g, "/").replace(/\/$/, "");

/** 登记表：文件 → 允许的 invokeCommand 调用数上限 + 应并入的桥域。 */
const REGISTRY: Record<string, { max: number; owner: string }> = {
  "lib/vault.ts": { max: 38, owner: "capability" },
  "store/useNotesStore.ts": { max: 29, owner: "tasks" },
  "lib/crossTab/transferClient.ts": { max: 20, owner: "mobile" },
  "lib/componentLibrary/ipc.ts": { max: 10, owner: "system" },
  // 2026-12-22：开发生命周期新增事项级验收（item quality / accept item 等）端点，
  // 快照按当前调用数更新；归属仍为 workbench，后续并入 lib/bridge/workbench.ts 后归零删除。
  "lib/developmentLifecycle.ts": { max: 11, owner: "workbench" },
  "lib/developmentLifecycleTrace.ts": { max: 9, owner: "workbench" },
  "lib/developmentLifecycleDelivery.ts": { max: 11, owner: "workbench" },
  "lib/featureTaskLinks.ts": { max: 5, owner: "tasks" },
  "workbench/creative/game/testExecutionApi.ts": { max: 5, owner: "workbench" },
  "store/useFocusStore.ts": { max: 4, owner: "system" },
  "workbench/creative/game/lifecycle/releaseScopeApi.ts": { max: 4, owner: "workbench" },
  "lib/componentLibrary/storybook.ts": { max: 3, owner: "system" },
  "lib/developmentGitReview.ts": { max: 3, owner: "workbench" },
  "lib/edgeTabActions.ts": { max: 3, owner: "system" },
  "store/useHotkeysStore.ts": { max: 3, owner: "system" },
  "workspace/fileResearchNoteApi.ts": { max: 3, owner: "project" },
  "lib/collabGraphRender.ts": { max: 2, owner: "project" },
  "lib/developmentFeatureDesign.ts": { max: 2, owner: "workbench" },
  "lib/developmentTaskExecution.ts": { max: 2, owner: "workbench" },
  "lib/filesWorkspace/editorIo.ts": { max: 2, owner: "files" },
  "workbench/manuscriptStructureDeletion.ts": { max: 2, owner: "novel" },
  "workspace/workspaceItemDeletion.ts": { max: 2, owner: "workbench" },
  "components/agents/stats/api.ts": { max: 1, owner: "agents" },
  "components/inbox/CaptureAppendDialog.tsx": { max: 1, owner: "capture" },
  "components/tasks/analytics/api.ts": { max: 1, owner: "tasks" },
  "hooks/useEdgeTabMenuActions.ts": { max: 1, owner: "system" },
  "lib/componentLibrary/designImportApi.ts": { max: 1, owner: "system" },
  "lib/developmentEvidence.ts": { max: 1, owner: "workbench" },
  "lib/developmentReleaseCandidates.ts": { max: 1, owner: "workbench" },
  "lib/filesWorkspace/systemFileClipboard.ts": { max: 1, owner: "files" },
  "workbench/creative/game/artifactCheck.ts": { max: 1, owner: "workbench" },
  "workbench/creative/game/testFactApi.ts": { max: 1, owner: "workbench" },
  "workspace/ProjectResourceSource.tsx": { max: 1, owner: "project" },
};

function collect(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "__tests__") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collect(full, out);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) continue;
    // 生成的数据文件（builtinDetails 等）不会有 IPC 调用，跳过可省一半扫描时间。
    if (/\.generated\./.test(entry.name)) continue;
    out.push(full);
  }
  return out;
}

function countCalls(absPath: string): number {
  const text = readFileSync(absPath, "utf8");
  return [...text.matchAll(/invokeCommand(?:<[^>\n]*?>)?\(/g)].length;
}

function relOf(absPath: string): string {
  return absPath
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .slice(srcRootPosix.length + 1);
}

describe("IPC 旁路登记", () => {
  it("未登记文件不得直连 invokeCommand，已登记文件只许减不许多", () => {
    const violations: string[] = [];
    for (const file of collect(srcRoot)) {
      const rel = relOf(file);
      if (rel === "lib/bridge.ts" || rel.startsWith("lib/bridge/") || rel === "lib/errors.ts") continue;
      const calls = countCalls(file);
      if (calls === 0) continue;
      const entry = REGISTRY[rel];
      if (!entry) {
        violations.push(`${rel} 直连 invokeCommand ${calls} 处但未登记 → 应并入桥域或登记上限`);
      } else if (calls > entry.max) {
        violations.push(`${rel} 直连 ${calls} 处，超过登记上限 ${entry.max}（只许减不许增）`);
      }
    }
    expect(violations).toEqual([]);
  }, 20_000);

  it("登记表没有指向已消失或已归零的文件", () => {
    const stale: string[] = [];
    for (const [rel, entry] of Object.entries(REGISTRY)) {
      const calls = countCalls(join(srcRoot, rel));
      if (calls === 0) stale.push(`${rel}（登记 ${entry.max}，实际 0）→ 收敛完成后请从表里删除`);
    }
    expect(stale).toEqual([]);
  });
});
