export const messages = {

  // ── 收集箱文件投递：失败结果条 → 诊断中心 ──
  "capsule.inboxDrop.viewDiagnostics": "查看诊断",
  "capsule.inboxDrop.diagnosticsBlocked": "无法打开诊断中心：当前页面正在保存，请稍后重试。",

  // ── 收集箱文件投递：拖入「最近暂存」（引用模式）──
  "capsule.inboxDrop.shelfDropHint": "可暂存",
  // 读屏版：active 态视觉短词是 aria-hidden，这里给出完整可访问文案
  "capsule.inboxDrop.shelfDropHintSr": "可以暂存拖入内容",
  // 光标真正落在接收区：明确「松手会发生什么」，与目录卡片的「松手即复制/移动」同构
  "capsule.inboxDrop.shelfDropHintOver": "松开即加入",
  // 标题行视觉只留短词（窄面板不挤占标题/计数/按钮）；完整类型化文案放 sr-only
  "capsule.inboxDrop.shelfDropHintShortOver": "松开暂存",
  // 空暂存架在拖入时换成轻量接收态：图标 + 一句话 + 可接收类型
  "capsule.inboxDrop.shelfDropEmptyTitle": "拖入文件即可暂存",
  "capsule.inboxDrop.shelfDropEmptyOverTitle": "松开即暂存到最近",
  "capsule.inboxDrop.shelfDropEmptyDetail":
    "支持文件、文件夹、图片、链接与文本；默认只保存引用，不复制原文件。",
  // 结构化拖入状态行：标题短、详情可展开、诊断码用等宽小字
  "capsule.inboxDrop.noticeReadFailed": "读取文件失败",
  "capsule.inboxDrop.noticeReadFailedDetail":
    "来源提供的文件描述信息不符合要求。",
  "capsule.inboxDrop.noticeUnsupported": "此内容无法暂存",
  "capsule.inboxDrop.noticeTooLarge": "内容超过大小上限",
  "capsule.inboxDrop.noticeTooMany": "文件数量超过单次上限",
  "capsule.inboxDrop.noticeExpired": "这次拖入已结束",
  "capsule.inboxDrop.noticeDropFailed": "投递失败",
  "capsule.inboxDrop.noticeShelfFailed": "暂存失败",
  "capsule.inboxDrop.noticePartial": "部分内容未暂存",
  "capsule.inboxDrop.noticeDetails": "详情",
  "capsule.inboxDrop.noticeHideDetails": "收起详情",
  "capsule.inboxDrop.shelfAdded": "已暂存 {added} 项",
  "capsule.inboxDrop.shelfPartial": "已部分暂存：成功 {added} 项，{failed} 项失败（{reason}）",
  "capsule.inboxDrop.shelfFailed": "有 {failed} 项未能暂存：{reason}",
  "capsule.inboxDrop.shelfNothingToAdd": "没有可添加的文件",
  "capsule.inboxDrop.shelfAddError": "暂存文件失败：{error}",
  // 主动粘贴当前剪贴板：与「从剪贴板历史选择」明确区分
  "capsule.inboxDrop.pasteSuccess": "已暂存 {added} 项",
  "capsule.inboxDrop.pastePartial": "部分内容未暂存",
  "capsule.inboxDrop.pastePartialDetail":
    "成功 {added} 项，失败 {failed} 项，跳过 {skipped} 项。",
  "capsule.inboxDrop.pasteEmpty": "剪贴板没有内容",
  "capsule.inboxDrop.pasteEmptyDetail": "复制文本、图片、文件或链接后再试。",
  "capsule.inboxDrop.pasteBusy": "剪贴板暂时被占用",
  "capsule.inboxDrop.pasteBusyDetail": "其他程序正在使用剪贴板，请稍后重试。",
  "capsule.inboxDrop.pasteTooLarge": "剪贴板内容超过上限",
  "capsule.inboxDrop.pasteTooLargeDetail": "请改用拖入或先保存为文件。",
  "capsule.inboxDrop.pasteUnsupported": "此剪贴板内容无法暂存",
  "capsule.inboxDrop.pasteUnsupportedDetail": "当前格式没有可安全保存的表示。",
  "capsule.inboxDrop.pasteFailed": "粘贴失败",
  "capsule.inboxDrop.pasteFailedDetail": "未能读取或保存当前剪贴板内容。",
  "capsule.inboxDrop.pasteSkipped": "跳过了 {count} 项重复或空路径",
  "capsule.inboxDrop.pasteDuplicates": "已暂存 {added} 项；{count} 项与已有条目重复",
  "capsule.inboxDrop.pasteUnknownItem": "剪贴板内容",
  "capsule.inboxDrop.pasteBusyStatus": "正在粘贴当前剪贴板…",
  "capsule.inboxDrop.pasteBlockedEditing": "编辑框使用系统粘贴，未写入暂存架",

  // ── 通用跨应用拖入：按类型给出「松手会发生什么」的提示（v49）──
  // 只描述已识别的类型；识别不出时退回上面的默认文案，绝不编造类型。
  "capsule.inboxDrop.hintFiles": "松开即可添加文件",
  "capsule.inboxDrop.hintImage": "松开即可暂存图片",
  "capsule.inboxDrop.hintLink": "松开即可保存链接",
  "capsule.inboxDrop.hintText": "松开即可暂存文本",
  "capsule.inboxDrop.hintVirtual": "松开即可读取并暂存附件",
  "capsule.inboxDrop.hintMixed": "松开即可按类型分别暂存",
  "capsule.inboxDrop.hintUnsupported": "此内容无法暂存",
  "capsule.inboxDrop.dirBlocked": "此内容不能直接投递到文件夹",
  "capsule.inboxDrop.dragReading": "正在读取拖入内容…",
  "capsule.inboxDrop.dragUnsupported": "无法识别拖入内容，未暂存任何东西",

  // ── 胶囊 · 收集箱投递结果条 ──
  "capsule.inboxDrop.retryFailed": "重试失败项（{count}）",
  "capsule.inboxDrop.retryFailedAria": "重新投递失败或跳过的 {count} 项",

  // ── 胶囊 · 收集箱文件投递（主体）──
  "capsule.inboxDrop.status.ok": "成功",
  "capsule.inboxDrop.status.skipped": "跳过",
  "capsule.inboxDrop.status.failed": "失败",
  "capsule.inboxDrop.status.partial": "部分完成",
  "capsule.inboxDrop.targetUnavailable": "「{name}」目录不可用，未执行投递",
  "capsule.inboxDrop.flashFailed": "「{name}」{count} 项失败，详情见下方结果",
  "capsule.inboxDrop.flashPartial": "「{name}」{count} 项部分完成，详情见下方结果",
  "capsule.inboxDrop.flashFailedPartial":
    "「{name}」{failed} 项失败、{partial} 项部分完成，详情见下方结果",
  "capsule.inboxDrop.dropFailed": "投递失败：{error}",
  "capsule.inboxDrop.emptyNone": "还没有文件投递目标",
  "capsule.inboxDrop.emptyLoading": "正在读取投递目标",
  "capsule.inboxDrop.addTargetFolder": "添加目标文件夹",
  "capsule.inboxDrop.listAria": "文件投递目标",
  "capsule.inboxDrop.removed": "已移除「{name}」，目录与文件未改动",
  "capsule.inboxDrop.releaseTo": "松开鼠标即投递到「{name}」",
  "capsule.inboxDrop.dragHint": "把文件拖到目标卡片上",
  "capsule.inboxDrop.hiddenTargets":
    "有 {count} 个目标未勾选「在工具面板显示」，可在完整面板里开启。",
  "capsule.inboxDrop.resultSummary": "成功 {success} 项 · 跳过 {skipped} 项 · 失败 {failed} 项",
  "capsule.inboxDrop.resultSummaryPartial":
    "成功 {success} 项 · 跳过 {skipped} 项 · 部分完成 {partial} 项 · 失败 {failed} 项",
  "capsule.inboxDrop.resultSummaryNamed":
    "{name}：成功 {success} 项 · 跳过 {skipped} 项 · 失败 {failed} 项",
  "capsule.inboxDrop.resultSummaryNamedPartial":
    "{name}：成功 {success} 项 · 跳过 {skipped} 项 · 部分完成 {partial} 项 · 失败 {failed} 项",
  "capsule.inboxDrop.residual": "可能残留：{path}",
  "capsule.inboxDrop.allWritten": "全部条目已完整写入目标目录。",
  "capsule.inboxDrop.targetGone":
    "目标入口已移除；本次结果仍保留，失败的条目请到「{path}」手工核对。",
  "capsule.inboxDrop.openTargetFolder": "打开目标文件夹",
  "capsule.inboxDrop.collapse": "收起",
  "capsule.inboxDrop.addTarget": "添加目标",
  "capsule.inboxDrop.save": "保存",
  "capsule.inboxDrop.manage": "管理",
  "capsule.inboxDrop.modeMove": "移动 · 删除源文件",
  "capsule.inboxDrop.modeCopy": "复制 · 保留源文件",
  // 拖入悬停：只回答「松手会发生什么」，与未悬停时的完整模式说明互斥展示
  "capsule.inboxDrop.releaseCopy": "松手即复制",
  "capsule.inboxDrop.releaseMove": "松手即移动",
  "capsule.inboxDrop.openTargetAria": "打开「{name}」目录",
  "capsule.inboxDrop.busyMove": "正在移动 {count} 项",
  "capsule.inboxDrop.busyCopy": "正在复制 {count} 项",
  "capsule.inboxDrop.unavailable": "目录不可用",
  "capsule.inboxDrop.moveTip": "投递完成后删除源文件",
  "capsule.inboxDrop.copyTip": "保留源文件",
  "capsule.inboxDrop.cardMenuAria": "「{name}」操作",
  "capsule.inboxDrop.cardMoreAria": "「{name}」更多操作",
  "capsule.inboxDrop.moreTip": "更多",
  "capsule.inboxDrop.edit": "编辑",
  "capsule.inboxDrop.moveUp": "上移",
  "capsule.inboxDrop.moveDown": "下移",
  "capsule.inboxDrop.remove": "移除入口（不删文件）",
  "capsule.inboxDrop.removeAria": "移除「{name}」",
  "capsule.inboxDrop.removeConfirm": "移除入口？目录与文件不动",
  "capsule.inboxDrop.removeBtn": "移除",
} as const;
