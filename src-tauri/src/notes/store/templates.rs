//! 快速笔记数据层：templates 领域。
//! 由 `store/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── 模板（内置轻量文本模板，不单独建表）────────────────────

pub fn templates() -> Vec<NoteTemplate> {
    vec![
        NoteTemplate {
            id: "meeting".into(),
            name: "会议记录".into(),
            content: "## 会议记录\n时间：\n参与人：\n议题：\n\n## 结论\n\n## 待办\n- ".into(),
        },
        NoteTemplate {
            id: "reading".into(),
            name: "阅读摘录".into(),
            content: "## 摘录\n来源：\n\n## 要点\n- \n\n## 我的想法\n".into(),
        },
        NoteTemplate {
            id: "weekly".into(),
            name: "本周回顾".into(),
            content:
                "## 本周完成\n- \n\n## 进行中\n- \n\n## 下周计划\n- \n\n## 风险 / 需要支持\n- "
                    .into(),
        },
        NoteTemplate {
            id: "novel-idea".into(),
            name: "小说灵感".into(),
            content: "## 刚想到的一幕或一句话\n\n## 想继续追问什么\n".into(),
        },
        NoteTemplate {
            id: "novel-market-research".into(),
            name: "同类作品与读者观察".into(),
            content: "## 参考作品与来源\n作品名：\n渠道或链接：\n观察日期：\n\n## 我实际看到的读者反应\n\n## 对自己作品的启发\n\n## 还需验证的判断\n".into(),
        },
    ]
}
