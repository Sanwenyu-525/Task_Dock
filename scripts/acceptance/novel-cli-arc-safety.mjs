import assert from "node:assert/strict";

export async function verifyArcSafety({ workspace, button, visible, until, check, cli, scope, saveNovel, hero, chapter, chapterNode, body }) {
  const snapshot = () => cli("novel", "arc", "snapshot", ...scope);
  const primaryNav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
  let character;
  let relation;
  let stage;
  await check("弧光旧删除确认拒绝后来加入的节点", async () => {
    saveNovel("arc", { draft: { characterId: hero.id, title: "保留的其他人物弧光" } });
    character = saveNovel("character", { name: "复核弧光归属人物" });
    relation = saveNovel("relation", { fromCharacterId: hero.id, toCharacterId: character.id, relationType: "friend" });
    stage = saveNovel("relation-stage", { relationId: relation.id, draft: { label: "关系阶段删除单项验收", relationType: "friend" } });
    await button("人物与世界观", primaryNav).click();
    await button("弧光").click();
    await workspace.getByRole("tab", { name: "人物弧光", exact: true }).click();
    await workspace.getByLabel("搜索人物", { exact: true }).fill(character.name);
    await button(`选择人物「${character.name}」`).click();
    const arc = saveNovel("arc", { draft: { characterId: character.id, title: "确认后才删除的弧光" } });
    const first = saveNovel("arc-node", { arcId: arc.id, draft: { title: "已有的弧光节点", chapterId: chapter.id } });
    const remove = button(`删除弧光 ${arc.title}`);
    const dialog = workspace.getByRole("dialog", { name: "删除人物弧光？" });
    await remove.click();
    await visible(dialog.getByText(/1 个弧光节点/));
    const second = saveNovel("arc-node", { arcId: arc.id, draft: { title: "CLI 后加入的弧光节点", chapterId: chapter.id } });
    await button("删除弧光", dialog).click();
    const status = await until(async () => {
      if (!snapshot().arcs.some((entry) => entry.id === arc.id)) return "deleted";
      return await workspace.getByText(/对象或子节点已变化，请重新预览并确认/).first().isVisible() ? "rejected" : null;
    }, "弧光旧确认明确拒绝或删除");
    assert.equal(status, "rejected");
    assert.equal(snapshot().nodes.filter((entry) => entry.arcId === arc.id).length, 2);
    await remove.click();
    await visible(dialog.getByText(/2 个弧光节点/));
    await button("删除弧光", dialog).click();
    await remove.waitFor({ state: "hidden" });
    await visible(workspace.getByText("该人物还没有弧光", { exact: true }));
    const remaining = snapshot();
    assert(!remaining.arcs.some((entry) => entry.id === arc.id));
    assert(!remaining.nodes.some((entry) => [first.id, second.id].includes(entry.id)));
    assert.equal(chapterNode(), body);
    return { oldPreview: status, confirmedCascade: 2, retainedSelectedCharacter: true };
  });

  await check("弧光节点与关系阶段删除保留归属对象", async () => {
    const arc = saveNovel("arc", { draft: { characterId: character.id, title: "节点删除后应保留的弧光" } });
    const node = saveNovel("arc-node", { arcId: arc.id, draft: { title: "节点删除单项验收", chapterId: chapter.id } });
    await button(`弧光 ${arc.title}`).click();
    await button(`删除弧光节点 ${node.title}`).click();
    const nodeDialog = workspace.getByRole("dialog", { name: "删除弧光节点？" });
    await button("删除节点", nodeDialog).click();
    await until(() => !snapshot().nodes.some((entry) => entry.id === node.id), "CLI 回读节点已经删除");
    assert(snapshot().arcs.some((entry) => entry.id === arc.id));

    await workspace.getByRole("tab", { name: "关系阶段", exact: true }).click();
    const selector = workspace.getByRole("combobox", { name: "关系阶段所属关系" });
    await visible(selector);
    if (!(await selector.textContent())?.includes(character.name)) {
      await selector.press("ArrowDown");
      await workspace.getByRole("option", { name: new RegExp(character.name) }).click();
    }
    await button(`删除关系阶段 ${stage.label}`).click();
    const stageDialog = workspace.getByRole("dialog", { name: "删除关系阶段？" });
    await button("删除阶段", stageDialog).click();
    await until(() => !snapshot().relationStages.some((entry) => entry.id === stage.id), "CLI 回读关系阶段已经删除");
    const savedRelation = cli("novel", "relation", "get", ...scope, "--relation-id", relation.id);
    assert.equal(savedRelation.id, relation.id);
    assert.equal(chapterNode(), body);
    return { arcPreserved: true, relationshipPreserved: true };
  });
}
