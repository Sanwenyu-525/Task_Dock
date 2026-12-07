import { creativeInvoke } from "../ipc";

export interface WritingActivitySettings {
  enabled: boolean;
  timezone: string;
}

export interface WritingActivityDay {
  date: string;
  netWords: number;
  saveCount: number;
}

export interface WritingActivitySnapshot {
  settings: WritingActivitySettings;
  today: string;
  month: string;
  days: WritingActivityDay[];
  streak: number;
}

export const novelWritingActivityGet = (projectId: string, month?: string) =>
  creativeInvoke<WritingActivitySnapshot>("novel_writing_activity_get", { projectId, month });

export const novelWritingActivitySettingsSave = (projectId: string, settings: WritingActivitySettings) =>
  creativeInvoke<WritingActivitySettings>("novel_writing_activity_settings_save", { projectId, ...settings });

export const novelWritingActivityClear = (projectId: string, date?: string) =>
  creativeInvoke<{ deleted: number }>("novel_writing_activity_clear", { projectId, date });
