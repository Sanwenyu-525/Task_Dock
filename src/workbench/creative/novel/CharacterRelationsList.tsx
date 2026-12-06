import { BookOpen } from "lucide-react";
import { RELATION_TYPE_LABELS, type NovelCharacterRelation } from "./types";

export function CharacterRelationsList({ relations, projectId, characterId, openingDisabled, removalDisabled, onOpen, onRemove }: {
  relations: NovelCharacterRelation[];
  projectId: string;
  characterId: string | null;
  openingDisabled: boolean;
  removalDisabled: boolean;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  return <ul className="novel-ref-list">
    {relations.map((relation) => {
      const isSource = relation.fromCharacterId === characterId;
      const isTarget = relation.toCharacterId === characterId;
      const otherId = isSource ? relation.toCharacterId : relation.fromCharacterId;
      const otherName = isSource ? relation.toName : relation.fromName;
      const canOpen = relation.projectId === projectId && (isSource || isTarget) && otherId && otherId !== characterId;
      const openLabel = `打开「${otherName}」的人物档案`;

      return <li key={relation.id} className="novel-ref-row">
        <span className="novel-ref-title">{`${relation.fromName} → ${relation.toName}`}</span>
        <span className="novel-ref-note">
          {RELATION_TYPE_LABELS[relation.relationType]}
          {relation.description ? ` · ${relation.description}` : ""}
        </span>
        {canOpen && <button type="button" className="icon-btn sm" disabled={openingDisabled}
          aria-label={openLabel} data-tip={openLabel} onClick={() => onOpen(otherId)}>
          <BookOpen size={14} aria-hidden="true" />
        </button>}
        <button type="button" className="novel-btn-ghost" disabled={removalDisabled}
          onClick={() => onRemove(relation.id)} aria-label="解除关系">解绑</button>
      </li>;
    })}
  </ul>;
}
