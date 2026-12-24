//! 搜索结果图标：应用走既有 AppIcon 真实图标，其余按分类/子类型取内置线性图标。

import {
  Bot,
  Boxes,
  CalendarDays,
  Code2,
  File,
  FileText,
  FolderKanban,
  Globe,
  History,
  ListTodo,
  NotebookText,
  PanelsTopLeft,
  Receipt,
  ShoppingBag,
  StickyNote,
  Type,
  type LucideIcon,
} from "lucide-react";
import AppIcon from "../../components/ui/AppIcon";
import type { GlobalSearchResult } from "../../lib/globalSearchBridge";

const KIND_ICONS: Record<string, LucideIcon> = {
  task: ListTodo,
  todo: ListTodo,
  idea: StickyNote,
  text: Type,
  html: Code2,
  image: File,
  files: File,
  file: File,
  folder: File,
  directory: File,
  url: Globe,
  link: Globe,
  note: NotebookText,
  capture: StickyNote,
  knowledge: FileText,
  application: Type,
  session: Bot,
  run: History,
  snapshot: PanelsTopLeft,
  project: FolderKanban,
  life_item: ShoppingBag,
  life_event: CalendarDays,
  life_receipt: Receipt,
};

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  tasks: ListTodo,
  clipboard: Type,
  capture: StickyNote,
  shelf: File,
  apps: Type,
  websites: Globe,
  components: Boxes,
  agents: Bot,
  workspace: PanelsTopLeft,
  planning: FolderKanban,
  notes: NotebookText,
  life: ShoppingBag,
  knowledge: FileText,
};

export default function CabinResultIcon({ item }: { item: GlobalSearchResult }) {
  const kind = String(item.kind ?? "");
  const targetId = item.category === "apps" ? (item.target_id ?? item.id) : "";
  if (targetId && kind === "application") {
    return (
      <span className="dlc-row-icon is-app" aria-hidden="true">
        <AppIcon targetId={targetId} name={item.title} size={22} enabled />
      </span>
    );
  }
  const Icon = KIND_ICONS[kind] ?? CATEGORY_ICONS[item.category] ?? FileText;
  return (
    <span className="dlc-row-icon" aria-hidden="true">
      <Icon size={17} />
    </span>
  );
}