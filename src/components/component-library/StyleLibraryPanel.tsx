//! 风格库视图：四套视觉风格的卡片选择 + 同一份示例的即时预览。
//!
//! 作用域约定：预览与规则标签只挂在本视图根节点下，`data-style` 限定在
//! `.cl-style-preview` 容器内，不污染组件库其他页签或全局主题。前三套风格
//! 全部走现有语义 Token；纸墨索引自带色板槽位（palette），色块只在预览内
//! 生效；风格注册表见 `src/lib/componentLibrary/styleLibrary.ts`。

import { useState } from "react";

import { t } from "../../i18n";
import { STYLE_LIBRARY, getStyleFamily, type StyleFamilyId } from "../../lib/componentLibrary/styleLibrary";
import "./styles/style-library.css";

/** 三套风格共用的示例内容：标题、说明、标签、示例卡片与指标行。 */
function SamplePreview() {
  return (
    <div className="cl-sample" aria-hidden="true">
      <header className="cl-sample-head">
        <h3 className="cl-sample-title">{t("cl.styleLibrary.sampleTitle")}</h3>
        <p className="cl-sample-sub">{t("cl.styleLibrary.sampleSub")}</p>
        <div className="cl-sample-chips">
          <span className="cl-sample-chip">{t("cl.styleLibrary.sampleNeutral")}</span>
          <span className="cl-sample-chip cl-sample-chip--accent">
            {t("cl.styleLibrary.sampleAccent")}
          </span>
        </div>
      </header>
      <article className="cl-sample-card">
        <h4 className="cl-sample-card-title">{t("cl.styleLibrary.sampleCardTitle")}</h4>
        <p className="cl-sample-card-desc">{t("cl.styleLibrary.sampleCardDesc")}</p>
        <div className="cl-sample-meta">
          <span>{t("cl.styleLibrary.sampleItems", { count: 12 })}</span>
          <span>{t("cl.styleLibrary.sampleMinutes", { minutes: 3 })}</span>
        </div>
        <div className="cl-sample-actions">
          <span className="cl-sample-btn cl-sample-btn--primary">
            {t("cl.styleLibrary.samplePrimary")}
          </span>
          <span className="cl-sample-btn">{t("cl.styleLibrary.sampleSecondary")}</span>
        </div>
      </article>
      <div className="cl-sample-stats">
        <div className="cl-sample-stat">
          <span className="cl-sample-stat-label">{t("cl.styleLibrary.sampleDone")}</span>
          <span className="cl-sample-stat-value">128</span>
        </div>
        <div className="cl-sample-stat">
          <span className="cl-sample-stat-label">{t("cl.styleLibrary.sampleActive")}</span>
          <span className="cl-sample-stat-value">12</span>
        </div>
        <div className="cl-sample-stat">
          <span className="cl-sample-stat-label">{t("cl.styleLibrary.sampleTodo")}</span>
          <span className="cl-sample-stat-value">5</span>
        </div>
      </div>
    </div>
  );
}

export default function StyleLibraryPanel() {
  const [activeId, setActiveId] = useState<StyleFamilyId>(STYLE_LIBRARY[0].id);
  const active = getStyleFamily(activeId) ?? STYLE_LIBRARY[0];

  return (
    <section className="cl-style-library" aria-label={t("cl.styleLibrary.title")}>
      <p className="cl-style-library-intro">{t("cl.styleLibrary.intro")}</p>

      <div className="cl-style-cards" role="group" aria-label={t("cl.styleLibrary.choose")}>
        {STYLE_LIBRARY.map((family) => {
          const selected = family.id === active.id;
          return (
            <button
              key={family.id}
              type="button"
              className={`cl-style-card${selected ? " is-active" : ""}`}
              aria-pressed={selected}
              onClick={() => setActiveId(family.id)}
            >
              <span className="cl-style-card-name">{t(family.nameKey)}</span>
              <span className="cl-style-card-summary">{t(family.summaryKey)}</span>
              <span className="cl-style-card-tags">
                {family.ruleKeys.map((ruleKey) => (
                  <span key={ruleKey} className="cl-style-tag">
                    {t(ruleKey)}
                  </span>
                ))}
              </span>
            </button>
          );
        })}
      </div>

      <div className="cl-style-preview" data-style={active.id}>
        {active.palette ? (
          <div className="cl-style-palette" role="img" aria-label={t("cl.styleLibrary.paletteLabel")}>
            {active.palette.map((swatch) => (
              <span
                key={swatch.slot}
                className="cl-style-swatch"
                data-swatch={swatch.slot}
                title={swatch.token}
              />
            ))}
          </div>
        ) : null}
        <SamplePreview />
      </div>

      <p className="cl-style-library-tokens">
        <span className="cl-style-library-tokens-label">{t("cl.styleLibrary.tokensLabel")}</span>
        {active.tokens.map((token) => (
          <code key={token} className="cl-style-token">
            {token}
          </code>
        ))}
      </p>
    </section>
  );
}
