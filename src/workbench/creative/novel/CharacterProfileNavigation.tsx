import { ChevronLeft, ChevronRight } from "lucide-react";
import type { NovelCharacter } from "./types";

export function CharacterProfileNavigation({ characters, selectedId, onSelect }: {
  characters: NovelCharacter[]; selectedId: string | null; onSelect: (character: NovelCharacter) => void;
}) {
  const index = characters.findIndex(character => character.id === selectedId);
  const previous = characters[index - 1];
  const next = index >= 0 ? characters[index + 1] : undefined;
  return <div className="novel-detail-nav">
    <button type="button" className="novel-btn-icon" aria-label="上一个人物" disabled={!previous}
      onClick={() => previous && onSelect(previous)}><ChevronLeft size={14} /></button>
    <button type="button" className="novel-btn-icon" aria-label="下一个人物" disabled={!next}
      onClick={() => next && onSelect(next)}><ChevronRight size={14} /></button>
  </div>;
}
