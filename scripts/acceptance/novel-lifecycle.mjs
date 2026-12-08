import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { authorNovel } from "./novel-lifecycle-authoring.mjs";
import { verifyContinuityReviewFlow } from "./novel-continuity-review-flow.mjs";
import { verifyNovelDelivery } from "./novel-lifecycle-delivery.mjs";

const ruleId = "thread.expected_position_reached";
const sha = value => createHash("sha256").update(value).digest("hex");

function invoke(page, command, args) {
  return page.evaluate(async ([name, data]) => {
    try { return await window.__TAURI_INTERNALS__.invoke(name, data); }
    catch (error) { throw new Error(error?.detail || error?.message || String(error)); }
  }, [command, args]);
}

export async function verifyNovelLifecycle(context) {
  const { projectId, check, readDb, until, visible, cli } = context;
  let { workspace } = context;
  const { chapterId, chapterTitle, original, sceneId, nodeId, characterId, placeId } = await authorNovel(context);
  const rpc = (command, args) => invoke(workspace, command, { projectId, ...args });
  let noteRecord, thread;
  const sourceText = "渡口旧钟曾用一对铜扣固定，涨潮后要重新系牢。";
  await check("登记原始资料与明确采用的本章摘录，并在同章安排待回收的伏笔", async () => {
    const note = await rpc("notes_create", { input: { title: "渡口旧钟的调研笔记", content: sourceText } });
    const link = await rpc("workspace_resource_save", { kind: "note", target: note.id, label: "旧钟修缮记录", note: "" });
    noteRecord = await rpc("novel_chapter_research_save", { chapterId, expectedContentSha256: sha(original),
      source: { linkId: link.id, noteId: note.id, noteRevision: note.revision, sourceExcerpts: [sourceText], appliedText: "让铜扣的断口成为认出旧钟的依据。" } });
    assert.equal(noteRecord.chapterId, chapterId);
    assert.deepEqual(noteRecord.sourceExcerpts, [sourceText]);
    thread = await rpc("novel_story_thread_save", { draft: { threadKind: "foreshadow", title: "铜扣的另一半" } });
    await rpc("novel_story_thread_links_set", { threadId: thread.id, expectedRevision: thread.revision,
      links: [{ role: "setup", targetType: "scene", targetId: sceneId }, { role: "expected_payoff", targetType: "chapter", targetId: chapterId }] });
    assert.equal(readDb("SELECT content FROM novel_chapters WHERE id=? AND project_id=?", chapterId, projectId).content, original);
    return { channel: "正式 IPC", noteId: note.id, linkId: link.id, noteRevision: note.revision, researchId: noteRecord.id,
      projectId, chapterId, sceneId, nodeId, characterId, placeId, threadId: thread.id };
  });
  const review = await verifyContinuityReviewFlow({ ...context, chapterId, threadId: thread.id, targetChapter: chapterTitle,
    roundName: "渡口旧钟首轮审校", openSameProject: true });
  workspace = review.workspace;
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const workflow = () => workspace.getByRole("region", { name: "修订与人工复核", exact: true });
  const reviewedBody = original + "\n\n林澄把两半铜扣拼在一起。断口严丝合缝，孩子从旧钟上取走的那一半终于有了来处。";
  await check("从原问题修订本章，复查伏笔的结构记录，再人工核对两份正文", async () => {
    await button(workflow(), "开始修订").click();
    const start = workspace.getByRole("dialog", { name: "开始这条问题的修订", exact: true });
    await start.getByRole("textbox", { name: /处理人/ }).fill("作者");
    await start.getByRole("textbox", { name: /说明|原因/ }).fill("让铜扣的来源在渡口得到交代。");
    await button(start, "确认开始修订").click();
    await button(workflow(), "打开关联正文").click();
    const editor = workspace.getByRole("textbox", { name: chapterTitle + "正文", exact: true });
    assert.equal(await editor.inputValue(), original);
    await editor.fill(reviewedBody);
    await button(workspace, "返回审校问题").click();
    await visible(workflow());
    assert.equal(readDb("SELECT content FROM novel_chapters WHERE id=?", chapterId).content, reviewedBody);
    await rpc("novel_story_thread_save", { id: thread.id, draft: { threadKind: "foreshadow", title: thread.title,
      status: "resolved", statusReason: "作者已在本章交代旧钟的铜扣。", actualPayoff: "两半铜扣的断口相合。" } });
    await rpc("novel_continuity_run", { scopeKind: "chapter", scopeId: chapterId, ruleIds: [ruleId] });
    const observation = readDb("SELECT outcome,run_id FROM novel_continuity_observations WHERE finding_id=? ORDER BY sequence DESC LIMIT 1", review.findingId);
    assert.equal(observation.outcome, "not_matched");
    await button(workflow(), "记录复核").click();
    const form = workspace.getByRole("dialog", { name: "记录人工复核", exact: true });
    await form.getByRole("combobox", { name: "复核结果", exact: true }).click();
    await workspace.getByRole("option", { name: "通过并关闭问题", exact: true }).click();
    await form.getByRole("textbox", { name: "人工复核结论" }).fill("已核对修前修后原文，铜扣的来源已交代。");
    await button(form, "确认通过并关闭").click();
    const event = await until(() => readDb("SELECT workflow_context_json FROM novel_review_issue_history WHERE issue_id=? AND workflow_kind='manual_review_passed'", review.issueId), "人工结论已留存");
    const versions = JSON.parse(event.workflow_context_json);
    assert.equal(versions.before.contentSha256, sha(original));
    assert.equal(versions.after.contentSha256, sha(reviewedBody));
    return { issueId: review.issueId, findingId: review.findingId, ruleRunId: observation.run_id,
      before: versions.before.revisionId, after: versions.after.revisionId, channel: "桌面修订和复核；正式 IPC 登记伏笔状态并运行独立结构检查" };
  });
  const delivery = await verifyNovelDelivery({ ...context, workspace, chapterId, chapterTitle, reviewRoundId: review.reviewRoundId, reviewedBody });
  await check("同一作品重开后核查资料原摘录与两次交付的来源", async () => {
    const { items } = await invoke(delivery.workspace, "novel_chapter_research_list", { projectId, chapterId, limit: 10, offset: 0 });
    assert(items.some(record => record.id === noteRecord.id && record.noteId === noteRecord.noteId && record.sourceExcerpts[0] === sourceText));
    const stored = cli("novel", "chapter", "content", "--project-id", projectId, "--chapter-id", chapterId);
    assert.equal(stored.content, delivery.finalBody);
    assert.notEqual(delivery.firstExportId, delivery.finalExportId);
    assert.equal(readDb("SELECT target_chapter_id FROM novel_outline_nodes WHERE project_id=? AND id=?", projectId, nodeId).target_chapter_id, chapterId);
    const scene = readDb("SELECT chapter_id,pov_character_id,location_id FROM novel_scene_plans WHERE project_id=? AND id=?", projectId, sceneId);
    assert.deepEqual({ ...scene }, { chapter_id: chapterId, pov_character_id: characterId, location_id: placeId });
    for (const [type, target] of [["character", characterId], ["outline_node", nodeId]]) {
      assert(readDb("SELECT id FROM novel_scene_links WHERE project_id=? AND scene_id=? AND entity_type=? AND entity_id=?",
        projectId, sceneId, type, target));
    }
    return { projectId, chapterId, nodeId, sceneId, researchId: noteRecord.id, findingId: review.findingId,
      firstIssueId: review.issueId, feedbackId: delivery.feedbackId, feedbackIssueId: delivery.issueId,
      firstExportId: delivery.firstExportId, finalExportId: delivery.finalExportId };
  });
}
