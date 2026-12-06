import assert from "node:assert/strict";

export async function verifyRelationshipConfirmation({ workspace, button, visible, until, check, cli, scope, saveNovel, chapterNode, body }) {
  await check("解除人物关系须确认阶段影响并拒绝过期预览", async () => {
    const first = saveNovel("character", { name: "关系解除验收甲" });
    const second = saveNovel("character", { name: "关系解除验收乙" });
    const relation = saveNovel("relation", { fromCharacterId: first.id, toCharacterId: second.id, relationType: "friend" });
    const previousStage = saveNovel("relation-stage", { relationId: relation.id,
      draft: { label: "预览中的关系阶段", relationType: "friend", isCurrent: true } });
    const currentStages = () => cli("novel", "arc", "snapshot", ...scope).relationStages.filter((row) => row.relationId === relation.id);
    const characters = () => cli("novel", "character", "list", ...scope);
    const mainNav = workspace.getByRole("navigation", { name: "工作空间模块", exact: true });
    await button("人物与世界观", mainNav).click();
    await button("人物", workspace.getByRole("navigation", { name: "人物与世界观子模块", exact: true })).click();
    const panel = workspace.getByRole("region", { name: "人物档案", exact: true });
    await panel.getByRole("button", { name: new RegExp(first.name) }).click();
    const related = panel.getByRole("region", { name: "人物关系", exact: true });
    const remove = button("解除关系", related);
    await remove.click();
    const dialog = workspace.getByRole("dialog", { name: "解除人物关系？" });
    assert.equal(await until(async () => {
      if (await dialog.isVisible()) return "previewed";
      return currentStages().length === 0 ? "deleted" : null;
    }, "解绑打开确认或直接删除"), "previewed");
    await visible(dialog.getByText(/1 个关系阶段/));
    const laterStage = saveNovel("relation-stage", { relationId: relation.id,
      draft: { label: "CLI 预览后新增的关系阶段", relationType: "friend" } });
    await button("确认解除", dialog).click();
    const staleChoice = await until(async () => {
      if (currentStages().length === 0) return "deleted";
      return await workspace.getByText(/关系或阶段已变化，请重新预览并确认/).first().isVisible() ? "rejected" : null;
    }, "过期的人物关系解除确认被拒或执行");
    assert.equal(staleChoice, "rejected");
    assert.deepEqual(new Set(currentStages().map((row) => row.id)), new Set([previousStage.id, laterStage.id]));
    await remove.click();
    await visible(dialog.getByText(/2 个关系阶段/));
    await button("确认解除", dialog).click();
    await remove.waitFor({ state: "hidden" });
    assert.equal(currentStages().length, 0);
    const rows = characters();
    assert(rows.some((row) => row.id === first.id));
    assert(rows.some((row) => row.id === second.id));
    assert.equal(chapterNode(), body);
    return { staleChoice, confirmedStages: 2, preservedCharacters: 2 };
  });
}
