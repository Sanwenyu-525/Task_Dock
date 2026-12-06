import { creativeInvoke } from "../../ipc";

export const requirementKinds = [
  { kind: "design_version", label: "已批准设计版本", action: "选择设计版本", empty: "还没有关联已批准的设计版本。" },
  { kind: "workspace_item", label: "制作事项", action: "选择制作事项", empty: "还没有关联承担这条需求的制作事项。" },
  { kind: "test", label: "实际测试结果", action: "选择测试结果", empty: "还没有关联实际测试结果，暂时无法判断验证情况。" },
  { kind: "release_receipt", label: "最终发行回执", action: "选择发行回执", empty: "还没有关联最终发行回执。" },
] as const;
export type RequirementKind = (typeof requirementKinds)[number]["kind"];
export interface GameRequirement {
  id: string;
  projectId: string;
  title: string;
  problem: string;
  goal: string;
  acceptanceCriteria: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
}
export interface RequirementTarget {
  kind: RequirementKind;
  id: string;
  objectId: string | null;
  title: string;
  status: string;
  valid: boolean;
  invalidReason: string | null;
  details: { label: string; value: string }[];
}
export interface RequirementLink {
  kind: RequirementKind;
  targetId: string;
  createdAt: string;
  target: RequirementTarget;
}
export interface RequirementDetail {
  requirement: GameRequirement;
  readOnly: boolean;
  links: RequirementLink[];
}
export type RequirementDraft = Pick<GameRequirement, "title" | "problem" | "goal" | "acceptanceCriteria">;
export const REQUIREMENT_PAGE_SIZE = 50;
export const listRequirements = (projectId: string, offset = 0) => creativeInvoke<{
  requirements: GameRequirement[]; total: number; readOnly: boolean;
}>("game_requirement_list", { projectId, limit: REQUIREMENT_PAGE_SIZE, offset });
export const getRequirement = (projectId: string, id: string) =>
  creativeInvoke<RequirementDetail>("game_requirement_get", { projectId, id });
export const createRequirement = (projectId: string, draft: RequirementDraft) =>
  creativeInvoke<RequirementDetail>("game_requirement_create", { input: { projectId, ...draft } });
export const updateRequirement = (projectId: string, id: string, expectedRevision: number, draft: RequirementDraft) =>
  creativeInvoke<RequirementDetail>("game_requirement_update", { input: { projectId, id, expectedRevision, ...draft } });
export const linkRequirement = (projectId: string, id: string, kind: RequirementKind, targetId: string) =>
  creativeInvoke<RequirementDetail>("game_requirement_link", { projectId, id, kind, targetId });
export const unlinkRequirement = (projectId: string, id: string, kind: RequirementKind, targetId: string) =>
  creativeInvoke<RequirementDetail>("game_requirement_unlink", { projectId, id, kind, targetId });
export const listRequirementTargets = (projectId: string, kind: RequirementKind, offset = 0) =>
  creativeInvoke<{ targets: RequirementTarget[]; total: number }>("game_requirement_targets", {
    projectId, kind, limit: REQUIREMENT_PAGE_SIZE, offset,
  });

export function requirementStatus(status: string) {
  return ({ approved: "已批准", todo: "待制作", doing: "制作中", in_progress: "制作中", blocked: "阻塞",
    done: "已完成", passed: "测试通过", failed: "测试失败", skipped: "已跳过", unknown: "结果未知",
    missing: "来源已失效", release_receipt: "已登记发行回执", released: "已发行" } as Record<string, string>)[status] ?? status;
}
