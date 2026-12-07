import { vi } from "vitest";

export const base = {
  projectId: "p1",
  projectName: "最后一种打法",
  kind: "novel" as const,
  rootPath: null,
  rootExists: false,
  devProjectId: null,
  switchModule: vi.fn(),
};

export const chapterA = {
  id: "ch-a",
  projectId: "p1",
  volumeId: "vol-1",
  title: "开学的风",
  wordCount: 12000,
  sortOrder: 0,
  createdAt: "2026-01-12T18:03:00+00:00",
  updatedAt: "2026-01-12T18:03:00+00:00",
};
export const chapterB = {
  ...chapterA,
  id: "ch-b",
  title: "空写的章节",
  wordCount: 0,
  sortOrder: 1,
};
export const chapterC = {
  ...chapterA,
  id: "ch-c",
  title: "加时赛",
  wordCount: 8000,
  sortOrder: 2,
};

export const statsWithGoal = {
  volumes: 1,
  chapters: 3,
  words: 20000,
  characters: 0,
  locations: 0,
  worldviews: 0,
  recentChapters: 2,
  recentWords: 1230,
  lastChapter: {
    chapterId: "ch-c",
    title: "加时赛",
    volumeTitle: "重新集结",
    wordCount: 8000,
    updatedAt: "2026-01-26T19:20:00+00:00",
  },
  targetWords: 300000,
  targetUpdatedAt: "2026-01-01T00:00:00+00:00",
};

export const itemDone = {
  id: "i1",
  projectId: "p1",
  parentId: null,
  title: "整理人物表",
  stage: "writing",
  status: "done" as const,
  sortOrder: 0,
  metadataJson: "{}",
  createdAt: "2026-01-10T00:00:00+00:00",
  updatedAt: "2026-01-11T00:00:00+00:00",
};
export const itemDoing = { ...itemDone, id: "i2", title: "写第三章", status: "doing" as const };
export const itemArchived = { ...itemDone, id: "i3", title: "旧草稿", status: "archived" as const };

export const planFixture = {
  project: {
    id: "p1",
    name: "最后一种打法",
    kind: "novel",
    status: "active",
    description: "",
    goal: "",
    targetDate: null,
    activePlanId: "plan-1",
    createdAt: "2026-01-01T00:00:00+00:00",
    updatedAt: "2026-01-20T00:00:00+00:00",
    revision: 1,
    phaseCount: 1,
    taskCount: 3,
    completedTaskCount: 1,
    capabilityCount: 0,
    capabilityGapCount: 0,
    deliverableCount: 1,
  },
  planId: "plan-1",
  goals: [],
  phases: [
    {
      id: "ph-1",
      name: "构思阶段",
      description: "",
      targetDate: null,
      startDate: null,
      sortOrder: 0,
      taskCount: 3,
      completedTaskCount: 1,
      featureCount: 2,
      completedFeatureCount: 1,
    },
  ],
  milestones: [
    {
      id: "ms-1",
      name: "完成大纲",
      description: "",
      targetDate: "2026-02-01",
      phaseId: "ph-1",
      sortOrder: 0,
      featureCount: 2,
      completedFeatureCount: 1,
    },
  ],
  features: [
    {
      id: "f-1",
      title: "主角设定",
      description: "",
      status: "completed",
      priority: "high",
      milestoneId: "ph-1",
      acceptanceCriteria: "",
      targetDate: null,
      sortOrder: 0,
    },
    {
      id: "f-2",
      title: "主线大纲",
      description: "",
      status: "active",
      priority: "high",
      milestoneId: "ph-1",
      acceptanceCriteria: "",
      targetDate: null,
      sortOrder: 1,
    },
  ],
  capabilities: [],
  tasks: [],
  deliverables: [
    {
      id: "d-1",
      title: "大纲文档",
      kind: "document",
      status: "accepted",
      phaseId: "ph-1",
      targetPath: "",
      externalUrl: "",
      evidence: "",
      producedAt: null,
      acceptedAt: "2026-01-20T00:00:00+00:00",
    },
  ],
  events: [],
  risks: [],
};

export const emptyPlanFixture = {
  ...planFixture,
  planId: null,
  phases: [],
  milestones: [],
  features: [],
  deliverables: [],
};
