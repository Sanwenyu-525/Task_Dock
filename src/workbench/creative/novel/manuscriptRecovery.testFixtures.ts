import { vi } from "vitest";
import type { ManuscriptRecoveryWrite } from "./manuscriptRecoveryIpc";

/** 不涉及恢复内容的旧正文用例仍通过真实组件，只隔离新增的恢复存储边界。 */
export const emptyManuscriptRecoveryApi = {
  listManuscriptRecoveries: vi.fn(async () => ({ items: [] })),
  getManuscriptRecovery: vi.fn(async () => { throw new Error("没有恢复稿"); }),
  writeManuscriptRecovery: vi.fn(async (input: ManuscriptRecoveryWrite) => ({ ...input,
    contentSha256: `recovery-${input.sequence}`, updatedAt: "2026-12-09T10:00:00Z", ownerActive: true })),
  clearManuscriptRecovery: vi.fn(async () => {}),
  clearSavedManuscriptRecovery: vi.fn(async () => {}),
};
