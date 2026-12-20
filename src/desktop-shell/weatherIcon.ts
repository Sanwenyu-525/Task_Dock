//! 天气图标键 → 壳层 SVG 图标名映射（前后端共用同一套 key）。

import type { ShellIconName } from "./shellIcons";

export function weatherIconName(key: string | undefined): ShellIconName {
  switch (key) {
    case "clear":
      return "sun";
    case "cloudSun":
      return "cloudSun";
    case "rain":
      return "rain";
    case "snow":
      return "snow";
    case "fog":
      return "fog";
    case "storm":
      return "storm";
    default:
      return "cloud";
  }
}