import { beforeEach, expect, expectTypeOf, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import {
  capabilityWikiPageCreate,
  capabilityWikiPageDelete,
  capabilityWikiPageGet,
  capabilityWikiPageList,
  capabilityWikiPageUpdate,
  type KnowledgeWikiPage,
  type KnowledgeWikiPageInput,
  type KnowledgeWikiPageList,
  type KnowledgeWikiPagePatch,
  type KnowledgeWikiPageScope,
} from "./bridge";

beforeEach(() => invoke.mockReset());

it("uses camelCase Wiki IPC envelopes with explicit scope and CAS revisions", async () => {
  const scope = { scope: "project", projectId: "project-a" } as const;
  const input: KnowledgeWikiPageInput = {
    kbId: "kb-a",
    pageType: "concept",
    slug: "build-notes",
    title: "构建笔记",
  };
  const created: KnowledgeWikiPage = {
    ...input,
    id: "page-a",
    summary: "",
    content: "",
    status: "draft",
    revision: 1,
    contentHash: "hash-1",
    createdAt: "2026-12-08T00:00:00Z",
    updatedAt: "2026-12-08T00:00:00Z",
  };
  const patch = { content: "# 构建", status: "published", expectedRevision: 1 } satisfies KnowledgeWikiPagePatch;
  const updated = { ...created, content: patch.content, status: "published", revision: 2, contentHash: "hash-2" };
  const { content, ...summary } = created;
  const list: KnowledgeWikiPageList = { pages: [summary], offset: 0, total: 1, limit: 10, hasMore: false };
  const deleted = { pageId: created.id, kbId: created.kbId, deleted: true, revision: 2 };
  invoke.mockResolvedValueOnce(created).mockResolvedValueOnce(created)
    .mockResolvedValueOnce(list).mockResolvedValueOnce(updated).mockResolvedValueOnce(deleted);

  expect(await capabilityWikiPageCreate(input, scope)).toEqual(created);
  expect((await capabilityWikiPageGet(created.id, scope)).content).toBe(content);
  expect(await capabilityWikiPageList(input.kbId, scope, { offset: 0, limit: 10 })).toEqual(list);
  expect(await capabilityWikiPageUpdate(created.id, patch, scope)).toEqual(updated);
  expect(await capabilityWikiPageDelete(created.id, 2, scope)).toEqual(deleted);
  expect(invoke.mock.calls).toEqual([
    ["capability_wiki_page_create", { ...scope, input }],
    ["capability_wiki_page_get", { ...scope, pageId: created.id }],
    ["capability_wiki_page_list", { ...scope, kbId: input.kbId, offset: 0, limit: 10 }],
    ["capability_wiki_page_update", { ...scope, pageId: created.id, input: patch }],
    ["capability_wiki_page_delete", { ...scope, pageId: created.id, expectedRevision: 2 }],
  ]);
});

it("preserves the NotFound code and message when the bridge normalizes a scope error", async () => {
  const error = {
    code: "NOT_FOUND",
    category: "not_found",
    severity: "warning",
    retryable: false,
    message: "Wiki 页面不存在",
  };
  invoke.mockRejectedValueOnce(error);
  await expect(capabilityWikiPageGet("page-a", { scope: "global" })).rejects.toMatchObject(error);
  expect(invoke).toHaveBeenCalledWith("capability_wiki_page_get", { scope: "global", pageId: "page-a" });
});

it("requires a project identifier and revision in their typed inputs", () => {
  expectTypeOf<{ scope: "project" }>().not.toExtend<KnowledgeWikiPageScope>();
  expectTypeOf<{ title: string }>().not.toExtend<KnowledgeWikiPagePatch>();
  expectTypeOf<KnowledgeWikiPageList["pages"][number]>().not.toHaveProperty("content");
});
