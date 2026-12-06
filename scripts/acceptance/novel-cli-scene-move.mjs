import assert from "node:assert/strict";

export async function verifySceneMove({ workspace, button, visible, check, cli, scope, saveNovel, chapter, event, sceneDraft, chapterNode, body }) {
  await check("场景移章移动叙事呈现并保留审校与连续性历史", async () => {
    const target = saveNovel("chapter", { title: "场景移入目标章", volumeId: chapter.volumeId });
    const sceneSnapshot = () => cli("novel", "scene", "snapshot", ...scope);
    const draft = { ...sceneDraft, title: "移章后核对历史的场景", locationId: null };
    const scene = saveNovel("scene", { expectedRevision: sceneSnapshot().sceneRevision, draft });
    const timeline = () => cli("novel", "timeline", "snapshot", ...scope);
    const presentation = saveNovel("event-presentation", { expectedRevision: timeline().timelineRevision,
      draft: { eventId: event.id, chapterId: chapter.id, sceneId: scene.id, presentationOrder: 0,
        presentationMode: "flashback", disclosureLevel: "partial", note: "验收呈现文字" } });
    const round = saveNovel("review-round", { draft: { name: "场景移章审校轮次" } });
    const issue = saveNovel("review-issue", { draft: { title: "场景移章前审校定位", roundId: round.id,
      chapterId: chapter.id, sceneId: scene.id, evidence: "场景原章节审校证据" } });
    const continuity = () => cli("novel", "continuity", "snapshot", ...scope);
    const findingTitle = "场景原章节连续性候选";
    cli("novel", "continuity", "ai-import", ...scope, "--payload", JSON.stringify({
      expectedRevision: continuity().revision,
      candidates: [{ title: findingTitle, explanation: "保留场景旧范围", severity: "medium", confidence: 0.7,
        targetType: "scene", targetId: scene.id, scopeSceneId: scene.id, scopeChapterId: chapter.id,
        evidence: [{ refType: "scene", refId: scene.id, role: "support", label: "场景证据", excerpt: "原证据" }] }],
    }));
    const finding = continuity().findings.find((row) => row.title === findingTitle);
    assert.equal(finding?.scopeValid, true);
    const support = finding.evidence.find((row) => row.refType === "scene" && row.refId === scene.id && row.role === "support");
    assert.equal(support?.excerpt, "原证据");

    const mainNav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("修订与审校", mainNav).click();
    const subNav = workspace.getByRole("navigation", { name: "修订与审校子模块", exact: true });
    await button("修订与审校", subNav).click();
    await button(`审校轮次 ${round.name}`).click();
    const issueButton = button(`审校问题 ${issue.title}`);
    await issueButton.click();
    const moved = saveNovel("scene", { id: scene.id, draft: { ...draft, chapterId: target.id },
      expectedRevision: sceneSnapshot().sceneRevision });
    assert.equal(moved.chapterId, target.id);
    await visible(issueButton.getByText("定位失效", { exact: true }));
    const now = cli("novel", "review-issue", "get", ...scope, "--issue-id", issue.id);
    assert.equal(now.chapterId, chapter.id);
    assert.equal(now.sceneId, scene.id);
    assert.equal(now.locationState, "stale");
    assert.equal(now.status, issue.status);
    assert.equal(now.evidence, issue.evidence);

    const entry = cli("novel", "event-presentation", "get", ...scope, "--presentation-id", presentation.id);
    assert.equal(entry.chapterId, target.id);
    assert.equal(entry.sceneId, scene.id);
    assert.equal(entry.note, presentation.note);
    const old = cli("novel", "continuity-finding", "get", ...scope, "--finding-id", finding.id);
    assert.equal(old.scopeValid, false);
    assert.equal(old.scopeChapterId, chapter.id);
    assert.equal(old.scopeSceneId, scene.id);
    assert.equal(old.status, finding.status);
    assert.deepEqual(old.evidence.find((row) => row.id === support.id), support);
    await button("连续性", subNav).click();
    await button(`连续性问题 ${findingTitle}`).click();
    await visible(workspace.getByText("历史范围已失效，请重新检查", { exact: true }).first());
    assert.equal(chapterNode(), body);
    return { presentationMoved: true, reviewLocation: now.locationState, continuityScopeValid: old.scopeValid };
  });
}
