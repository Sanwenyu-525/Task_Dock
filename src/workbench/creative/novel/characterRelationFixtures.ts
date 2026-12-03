//! 关系交互测试使用的稳定记录，不由生产入口导入。
export const charA = {
  revision: 1,
  id: "ca",
  projectId: "p1",
  name: "林雷",
  aliases: "雷子",
  intro: "简介",
  appearance: "外貌",
  background: "背景",
  motivation: "动机",
  faction: "阵营",
  status: "active" as const,
  notes: "",
  tags: ["主角"],
  sortOrder: 0,
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};
export const charB = { ...charA, id: "cb", name: "艾米", status: "unknown" as const, tags: [] };

export const relation = {
  revision: 1,
  id: "r1",
  projectId: "p1",
  fromCharacterId: "ca",
  toCharacterId: "cb",
  relationType: "friend" as const,
  description: "挚友",
  fromName: "林雷",
  toName: "艾米",
  createdAt: "2026-11-16T09:00:00+00:00",
  updatedAt: "2026-11-16T09:00:00+00:00",
};
