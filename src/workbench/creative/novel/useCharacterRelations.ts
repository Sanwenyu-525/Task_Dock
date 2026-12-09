import { useCallback, useEffect, useRef, useState } from "react";
import type { CreativeModuleProps } from "../types";
import type { NovelCharacterRelation, RelationType } from "./types";
import { novelCharacterRelationList, novelCharacterRelationSave, novelCharacterRelationDelete, novelCharacterRelationDeletePreview } from "./ipc";
import type { RelationDeletionPreview } from "./relationIpc";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { errorText } from "./shared";

const KINDS = ["novel.character_relation", "novel.character", "novel.relation_stage"];
type Props = Pick<CreativeModuleProps, "projectId" | "archived" | "onNotice"> & { characterId: string | null };

/** 关系查询和草稿独立于人物档案；版本来自用户看到的列表，不自动以新版本重试解除。 */
export function useCharacterRelations({ projectId, characterId, archived, onNotice }: Props) {
  const [relations, setRelations] = useState<NovelCharacterRelation[]>([]);
  const [relationError, setRelationError] = useState<string | null>(null);
  const [relationLoading, setRelationLoading] = useState(false);
  const [relationTarget, setRelationTarget] = useState("");
  const [relationType, setRelationType] = useState<RelationType>("friend");
  const [relationDesc, setRelationDesc] = useState("");
  const [relationBusy, setRelationBusy] = useState(false);
  const [removal, setRemoval] = useState<RelationDeletionPreview | null>(null);
  const [stateScope, setStateScope] = useState({ projectId, characterId });
  const scope = useRef({ projectId, characterId, archived });
  scope.current = { projectId, characterId, archived };
  const inScope = stateScope.projectId === projectId && stateScope.characterId === characterId;
  const canMutate = () => mounted.current && inScope && !scope.current.archived && !busy.current && Boolean(characterId) &&
    scope.current.projectId === projectId && scope.current.characterId === characterId;
  const notice = useRef(onNotice); notice.current = onNotice;
  const rows = useRef(relations); rows.current = relations;
  const mounted = useRef(false);
  const query = useRef(0);
  const generation = useRef(0);
  const busy = useRef(false);

  const loadRelations = useCallback(async () => {
    const target = scope.current;
    if (!mounted.current || !target.characterId) return;
    const token = ++query.current;
    const current = () => mounted.current && token === query.current &&
      scope.current.projectId === target.projectId && scope.current.characterId === target.characterId;
    setRelationLoading(true); setRelationError(null);
    try {
      const result = await novelCharacterRelationList(target.projectId, target.characterId);
      if (current()) setRelations(result.relations ?? []);
    } catch (cause) {
      if (!current()) return;
      const message = errorText(cause);
      setRelationError(message);
      notice.current("error", `关系读取失败：${message}`);
    } finally {
      if (current()) setRelationLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; query.current += 1; generation.current += 1; };
  }, []);
  useEffect(() => {
    query.current += 1; generation.current += 1; busy.current = false;
    setRelationBusy(false); setRelations([]); setRelationError(null); setRelationLoading(false);
    setRelationTarget(""); setRelationDesc(""); setRelationType("friend"); setRemoval(null);
    setStateScope({ projectId, characterId });
    if (characterId) void loadRelations();
  }, [projectId, characterId, loadRelations]);
  useProjectOperationRefresh(projectId, KINDS, () => { void loadRelations(); }, relationBusy || relationLoading);

  async function mutate(action: (current: () => boolean) => Promise<unknown>, success: string | null, failure: string, clearDraft: boolean) {
    const target = scope.current;
    if (!canMutate()) return;
    const token = generation.current;
    const current = () => mounted.current && token === generation.current &&
      scope.current.projectId === target.projectId && scope.current.characterId === target.characterId;
    busy.current = true; setRelationBusy(true);
    try {
      await action(current);
      if (!current() || !success) return;
      notice.current("ok", success);
      if (clearDraft) { setRelationTarget(""); setRelationDesc(""); setRelationType("friend"); }
      await loadRelations();
    } catch (cause) {
      if (!current()) return;
      notice.current("error", `${failure}：${errorText(cause)}`);
      await loadRelations();
    } finally {
      if (current()) { busy.current = false; setRelationBusy(false); }
      else if (mounted.current && scope.current.projectId === target.projectId && !busy.current) {
        void loadRelations();
      }
    }
  }
  async function addRelation() {
    if (!canMutate() || !characterId) return;
    if (!relationTarget) { notice.current("error", "请选择关系对象"); return; }
    if (relationTarget === characterId) { notice.current("error", "人物不能与自己建立关系"); return; }
    await mutate(() => novelCharacterRelationSave({ projectId, fromCharacterId: characterId,
      toCharacterId: relationTarget, relationType, description: relationDesc.trim() }),
      "关系已保存", "保存关系失败", true);
  }
  async function previewRemoval(id: string) {
    if (!canMutate()) return;
    const revision = rows.current.find((row) => row.id === id)?.revision;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
      notice.current("error", "关系版本未读取，请刷新后重新解除");
      void loadRelations();
      return;
    }
    await mutate(async (current) => {
      const preview = await novelCharacterRelationDeletePreview(projectId, id);
      if (!current()) return;
      if (preview?.projectId !== projectId || preview.target?.id !== id || preview.target.revision !== revision ||
          !preview.previewHash || !Number.isSafeInteger(preview.impact?.relationStages)) {
        throw new Error("未取得当前关系的解除影响，请重新读取后预览");
      }
      setRemoval(preview);
    }, null, "解除影响读取失败", false);
  }
  async function confirmRemoval() {
    if (!removal || !canMutate()) return;
    const { target, previewHash } = removal;
    setRemoval(null);
    await mutate(() => novelCharacterRelationDelete(projectId, target.id, target.revision, previewHash),
      "关系已解除", "解除关系失败", false);
  }
  return { relations: inScope ? relations : [], relationError: inScope ? relationError : null,
    relationLoading: Boolean(characterId) && (!inScope || relationLoading),
    relationTarget: inScope ? relationTarget : "", setRelationTarget,
    relationType: inScope ? relationType : "friend", setRelationType,
    relationDesc: inScope ? relationDesc : "", setRelationDesc, relationBusy: inScope && relationBusy,
    loadRelations, addRelation, previewRemoval, confirmRemoval, cancelRemoval: () => setRemoval(null),
    removal: inScope && !archived ? removal : null };
}
