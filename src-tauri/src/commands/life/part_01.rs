use super::*;

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn to_iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// 商品名称归一化：全角 ASCII → 半角、折叠空白、去首尾标点、统一小写。
///
/// 只做「确定等价」的归一，不做同义词/品牌/规格合并——名称相似但实际不同的商品
/// 必须保持独立（任务书 4.1）。跨端（Rust/TypeScript）必须逐字实现同一规则。
pub fn normalize_name(raw: &str) -> String {
    let mut mapped = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let code = ch as u32;
        let half = if (0xFF01..=0xFF5E).contains(&code) {
            char::from_u32(code - 0xFEE0).unwrap_or(ch)
        } else if ch == '\u{3000}' {
            ' '
        } else {
            ch
        };
        mapped.push(half);
    }
    let mut collapsed = String::with_capacity(mapped.len());
    let mut last_space = false;
    for ch in mapped.chars() {
        if ch.is_whitespace() {
            if !last_space && !collapsed.is_empty() {
                collapsed.push(' ');
                last_space = true;
            }
            continue;
        }
        last_space = false;
        collapsed.push(ch);
    }
    let mut trimmed = collapsed.trim().to_string();
    // 仅剥离首尾常见句读，不触碰名称内部（例如「大米（东北）」保持原样）。
    let edge: [char; 10] = ['。', '，', ',', '.', '!', '！', '?', '？', '、', ';'];
    while trimmed
        .chars()
        .last()
        .map(|c| edge.contains(&c))
        .unwrap_or(false)
    {
        trimmed.pop();
    }
    while trimmed
        .chars()
        .next()
        .map(|c| edge.contains(&c))
        .unwrap_or(false)
    {
        trimmed.remove(0);
    }
    trimmed.to_lowercase()
}

/// 金额解析：十进制字符串 → 最小货币单位整数（按该货币的小数位）。
///
/// 跨端统一规则（`docs/life/life-contract-vectors.json` 是唯一事实源）：
/// - 只接受 ASCII 数字与**至多一个**小数点，不接受千分位、空格、科学计数法；
/// - 不接受显式正负号（`-1` 是负数，`+1` 属于非法书写）；
/// - 必须至少有一位整数数字（`.5` 非法），小数点后也必须有数字（`1.` 非法）；
/// - 小数位不得超过 `scale`；`scale` 必须是 0–3；
/// - 结果必须 ≤ [`MAX_AMOUNT_MINOR`]。
///
/// `48`（CNY, scale 2）→ 4800，`48.5` → 4850；JPY（scale 0）只接受整数；
/// KWD（scale 3）接受三位小数。
pub fn parse_minor(raw: &str, scale: i64) -> AppResult<i64> {
    if !(0..=3).contains(&scale) {
        return Err(AppError::Validation("货币精度非法".into()));
    }
    let text = raw.trim();
    if text.is_empty() {
        return Err(AppError::Validation("金额不能为空".into()));
    }
    if text.starts_with('-') {
        return Err(AppError::Validation("金额不能为负数".into()));
    }
    if text.starts_with('+') {
        return Err(AppError::Validation(
            "金额不能带正号，请直接填写数字".into(),
        ));
    }
    let mut dot: Option<usize> = None;
    for (index, byte) in text.bytes().enumerate() {
        match byte {
            b'0'..=b'9' => {}
            b'.' => {
                if dot.is_some() {
                    return Err(AppError::Validation("金额格式非法：小数点过多".into()));
                }
                dot = Some(index);
            }
            _ => {
                return Err(AppError::Validation(
                    "金额只能包含数字和一个小数点（不接受千分位或空格）".into(),
                ))
            }
        }
    }
    let (int_part, frac_part) = match dot {
        Some(index) => (&text[..index], &text[index + 1..]),
        None => (text, ""),
    };
    if int_part.is_empty() {
        return Err(AppError::Validation(
            "金额必须包含整数部分，例如 0.5".into(),
        ));
    }
    if dot.is_some() && frac_part.is_empty() {
        return Err(AppError::Validation("金额小数点后必须有数字".into()));
    }
    let scale_usize = scale as usize;
    if frac_part.len() > scale_usize {
        return Err(AppError::Validation(format!(
            "该货币金额最多支持 {scale} 位小数"
        )));
    }
    let whole: i64 = int_part
        .parse::<i64>()
        .map_err(|_| AppError::Validation("金额超出可用范围".into()))?;
    let factor = 10_i64.pow(scale as u32);
    let frac_scaled = if frac_part.is_empty() {
        0
    } else {
        let frac: i64 = frac_part
            .parse::<i64>()
            .map_err(|_| AppError::Validation("金额超出可用范围".into()))?;
        frac * 10_i64.pow((scale_usize - frac_part.len()) as u32)
    };
    let minor = whole
        .checked_mul(factor)
        .and_then(|value| value.checked_add(frac_scaled))
        .ok_or_else(|| AppError::Validation("金额超出可用范围".into()))?;
    if minor > MAX_AMOUNT_MINOR {
        return Err(AppError::Validation(
            "金额超出可用范围（单笔上限 10000000000）".into(),
        ));
    }
    Ok(minor)
}

/// ISO 4217 常用货币的小数位。未列入的代码明确报错，不假设所有货币都是两位小数。
pub fn currency_scale(currency: &str) -> AppResult<i64> {
    let code = currency.trim().to_uppercase();
    if code.is_empty() {
        return Ok(2);
    }
    let scale = match code.as_str() {
        // 0 位：无辅币单位
        "JPY" | "KRW" | "VND" | "CLP" | "ISK" | "PYG" | "RWF" | "UGX" | "VUV" | "XAF" | "XOF"
        | "XPF" | "KMF" | "DJF" | "GNF" | "BIF" => 0,
        // 3 位：千分之一
        "KWD" | "BHD" | "OMR" | "JOD" | "TND" | "IQD" | "LYD" => 3,
        // 2 位：常用及绝大多数货币
        "CNY" | "USD" | "EUR" | "GBP" | "HKD" | "MOP" | "TWD" | "AUD" | "CAD" | "SGD" | "CHF"
        | "NZD" | "SEK" | "NOK" | "DKK" | "PLN" | "CZK" | "HUF" | "RON" | "BGN" | "HRK" | "RSD"
        | "TRY" | "RUB" | "UAH" | "INR" | "PKR" | "BDT" | "LKR" | "NPR" | "THB" | "MYR" | "IDR"
        | "PHP" | "BRL" | "MXN" | "ARS" | "COP" | "PEN" | "UYU" | "ZAR" | "AED" | "SAR" | "QAR"
        | "ILS" | "EGP" | "NGN" | "KES" | "GHS" | "MAD" | "DZD" => 2,
        _ => {
            return Err(AppError::Validation(format!(
                "暂不支持货币 {code} 的金额精度，请选择已支持货币或配置精度"
            )))
        }
    };
    Ok(scale)
}

/// 数量解析：十进制字符串 → 规范文本（最多 3 位小数，去掉末尾 0）。
///
/// 跨端统一规则（与 [`parse_minor`] 同一套书写约束）：
/// - ASCII 数字 + 至多一个小数点，不接受千分位/空格/正负号；
/// - 必须至少有一位整数数字，小数点后必须有数字；
/// - 小数最多 3 位，整数部分最多 12 位；
/// - **购买数量必须大于 0**（`0`、`0.000` 拒绝）。
///
/// 历史数据里已存在的 `0` 不在写入路径上被改写；同步复制走
/// [`canonical_quantity_for_sync`]，允许 `0` 以便旧记录继续跨端复制。
pub fn canonical_quantity(raw: &str) -> AppResult<Option<String>> {
    canonical_quantity_with(raw, false)
}

/// 同步复制专用：与 [`canonical_quantity`] 格式规则相同，但允许 `0`。
/// 旧版桌面端曾接受数量 0，复制这些既有记录不能让同步卡死。
pub fn canonical_quantity_for_sync(raw: &str) -> AppResult<Option<String>> {
    canonical_quantity_with(raw, true)
}

pub fn canonical_quantity_with(raw: &str, allow_zero: bool) -> AppResult<Option<String>> {
    let text = raw.trim();
    if text.is_empty() {
        return Ok(None);
    }
    if text.starts_with('-') {
        return Err(AppError::Validation("数量不能为负数".into()));
    }
    if text.starts_with('+') {
        return Err(AppError::Validation(
            "数量不能带正号，请直接填写数字".into(),
        ));
    }
    let mut dot: Option<usize> = None;
    for (index, byte) in text.bytes().enumerate() {
        match byte {
            b'0'..=b'9' => {}
            b'.' => {
                if dot.is_some() {
                    return Err(AppError::Validation("数量格式非法：小数点过多".into()));
                }
                dot = Some(index);
            }
            _ => {
                return Err(AppError::Validation(
                    "数量只能包含数字和一个小数点（不接受千分位或空格）".into(),
                ))
            }
        }
    }
    let (int_raw, frac_raw) = match dot {
        Some(index) => (&text[..index], &text[index + 1..]),
        None => (text, ""),
    };
    if int_raw.is_empty() {
        return Err(AppError::Validation(
            "数量必须包含整数部分，例如 0.5".into(),
        ));
    }
    if dot.is_some() && frac_raw.is_empty() {
        return Err(AppError::Validation("数量小数点后必须有数字".into()));
    }
    if frac_raw.len() > 3 {
        return Err(AppError::Validation("数量最多支持 3 位小数".into()));
    }
    let int_trimmed = int_raw.trim_start_matches('0');
    let int_part = if int_trimmed.is_empty() {
        "0"
    } else {
        int_trimmed
    };
    if int_part.len() > MAX_QUANTITY_INT_DIGITS {
        return Err(AppError::Validation(
            "数量过大（整数部分最多 12 位）".into(),
        ));
    }
    let frac_trimmed = frac_raw.trim_end_matches('0');
    let canonical = if frac_trimmed.is_empty() {
        int_part.to_string()
    } else {
        format!("{}.{}", int_part, frac_trimmed)
    };
    if !allow_zero && canonical == "0" {
        return Err(AppError::Validation("数量必须大于 0".into()));
    }
    Ok(Some(canonical))
}

/// 货币代码：三位 ASCII 字母，统一大写。空值由调用方按默认货币补齐。
pub fn normalize_currency(raw: Option<&str>) -> AppResult<String> {
    let text = raw.unwrap_or("").trim().to_uppercase();
    if text.is_empty() {
        return Ok(String::new());
    }
    if text.len() != 3 || !text.chars().all(|c| c.is_ascii_alphabetic()) {
        return Err(AppError::Validation(
            "货币必须是三位字母代码（如 CNY）".into(),
        ));
    }
    Ok(text)
}

/// 解析该行金额使用的小数位。
///
/// - 未指定：按货币 ISO 精度（CNY/USD=2、JPY=0、KWD=3）；
/// - 已指定：必须是 0–3 的整数，且**不得低于**该货币的 ISO 精度。
///   编辑历史行时允许沿用更细的旧精度（例如旧 JPY 行按 2 位存过），
///   因为把 `100.50` 收紧成 0 位会静默改写金额含义。
pub fn resolve_amount_scale(currency: &str, requested: Option<i64>) -> AppResult<i64> {
    let canonical = currency_scale(currency)?;
    match requested {
        None => Ok(canonical),
        Some(scale) if !(0..=3).contains(&scale) => {
            Err(AppError::Validation("金额小数位必须是 0–3 的整数".into()))
        }
        Some(scale) => {
            let code = currency.trim().to_uppercase();
            if !code.is_empty() && scale < canonical {
                return Err(AppError::Validation(format!(
                    "金额小数位不能低于货币精度（{code} 为 {canonical} 位小数）"
                )));
            }
            Ok(scale)
        }
    }
}

/// 实际发生时间：接受 RFC3339、`YYYY-MM-DD`、`YYYY-MM-DDTHH:MM`。
/// 纯日期按本地零点解释，再转 UTC 存储；排序/比较一律用 UTC 文本。
pub fn parse_occurred_at(raw: &str) -> AppResult<String> {
    let text = raw.trim();
    if text.is_empty() {
        return Ok(now_iso());
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(text) {
        return Ok(to_iso(dt.with_timezone(&Utc)));
    }
    if let Ok(date) = NaiveDate::parse_from_str(text, "%Y-%m-%d") {
        return local_midnight_iso(date);
    }
    if let Ok(dt) = NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M") {
        return local_datetime_iso(dt);
    }
    Err(AppError::Validation(
        "日期格式非法：请使用 YYYY-MM-DD 或 RFC3339".into(),
    ))
}

pub fn local_midnight_iso(date: NaiveDate) -> AppResult<String> {
    let naive = date
        .and_hms_opt(0, 0, 0)
        .ok_or_else(|| AppError::Validation("日期非法".into()))?;
    local_datetime_iso(naive)
}

pub fn local_datetime_iso(naive: NaiveDateTime) -> AppResult<String> {
    let local = Local
        .from_local_datetime(&naive)
        .earliest()
        .ok_or_else(|| AppError::Validation("日期非法".into()))?;
    Ok(to_iso(local.with_timezone(&Utc)))
}

pub fn interval_days(latest: &str, previous: &str) -> Option<i64> {
    let a = DateTime::parse_from_rfc3339(latest).ok()?;
    let b = DateTime::parse_from_rfc3339(previous).ok()?;
    Some((a - b).num_days().abs())
}

pub fn validate_text(value: &str, field: &str, max: usize) -> AppResult<()> {
    if value.chars().count() > max {
        return Err(AppError::Validation(format!("{}超过 {} 字符", field, max)));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct LifeItemSummary {
    pub id: String,
    pub name: String,
    pub normalized_name: String,
    pub category: String,
    pub note: String,
    pub aliases: Vec<String>,
    pub purchase_count: i64,
    pub last_purchase_at: Option<String>,
    pub last_quantity_value: Option<String>,
    pub last_quantity_unit: String,
    pub last_unit_price_minor: Option<i64>,
    pub last_total_price_minor: Option<i64>,
    pub last_currency: String,
    /// 最近一条购买金额的小数位；旧数据为 2。
    pub last_amount_scale: i64,
    pub interval_days: Option<i64>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LifeDocumentLink {
    pub id: String,
    pub owner_type: String,
    pub owner_id: String,
    pub document_ref: String,
    pub document_source: String,
    pub document_name: String,
    pub mime: String,
    pub byte_size: Option<i64>,
    /// 原图实际传输到桌面后的稳定引用；未传输时为 None。
    pub remote_ref: Option<String>,
    pub remote_source: Option<String>,
    pub transfer_state: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LifePurchase {
    pub event_id: String,
    pub item_row_id: String,
    pub occurred_at: String,
    pub item_name: String,
    pub quantity_value: Option<String>,
    pub quantity_unit: String,
    pub unit_price_minor: Option<i64>,
    pub total_price_minor: Option<i64>,
    pub currency: String,
    /// 该行金额的小数位（CNY=2、JPY=0、KWD=3；旧行=2）。
    pub amount_scale: i64,
    pub merchant: String,
    pub note: String,
    pub event_note: String,
    pub created_at: String,
    pub links: Vec<LifeDocumentLink>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LifeItemHistory {
    pub item: LifeItemSummary,
    pub purchases: Vec<LifePurchase>,
    pub total_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LifeEvent {
    pub id: String,
    pub event_type: String,
    pub title: String,
    pub description: String,
    pub occurred_at: String,
    pub merchant: String,
    pub source: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LifeEventItem {
    pub id: String,
    pub event_id: String,
    pub item_id: Option<String>,
    pub item_name_snapshot: String,
    pub quantity_value: Option<String>,
    pub quantity_unit: String,
    pub unit_price_minor: Option<i64>,
    pub total_price_minor: Option<i64>,
    pub currency: String,
    pub amount_scale: i64,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LifeEventDetail {
    pub event: LifeEvent,
    pub items: Vec<LifeEventItem>,
    pub links: Vec<LifeDocumentLink>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CurrencyTotal {
    /// 空串 = 原记录没有填写货币，必须单独展示，不能并入任何具体币种。
    pub currency: String,
    pub amount_scale: i64,
    pub total_price_minor: i64,
    pub item_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LifeEventSummary {
    pub id: String,
    pub event_type: String,
    pub title: String,
    pub description: String,
    pub occurred_at: String,
    pub merchant: String,
    pub item_names: Vec<String>,
    /// 单一币种时保留旧字段以兼容既有前端；多币种时为 None，由 `totals` 分行展示。
    pub total_price_minor: Option<i64>,
    pub currency: String,
    pub amount_scale: i64,
    /// 按币种分组的真实汇总；不同货币绝不直接相加。
    pub totals: Vec<CurrencyTotal>,
    pub link_count: i64,
}

pub fn convert_minor_exact(minor: i64, from_scale: i64, to_scale: i64) -> Option<i64> {
    if from_scale == to_scale {
        return Some(minor);
    }
    let diff = (to_scale - from_scale).unsigned_abs() as u32;
    let factor = 10_i64.checked_pow(diff)?;
    if to_scale > from_scale {
        minor.checked_mul(factor)
    } else if minor % factor == 0 {
        Some(minor / factor)
    } else {
        None
    }
}

/// 按币种分组汇总金额。规则与移动端 `groupLifeCurrencyTotals` 完全一致：
/// - 不同货币绝不直接相加，也不做汇率折算；
/// - 同币种优先收敛到 ISO 精度，旧数据无法整除时退到组内最大精度；
/// - 空货币单独一组；金额为空的行不参与累计。
pub fn group_currency_totals(
    entries: &[(Option<i64>, String, i64)],
) -> AppResult<Vec<CurrencyTotal>> {
    use std::collections::BTreeMap;

    let mut groups: BTreeMap<String, Vec<(i64, i64)>> = BTreeMap::new();
    for (total, currency, scale) in entries {
        let Some(total) = total else { continue };
        let code = currency.trim().to_uppercase();
        let safe_scale = if (0..=3).contains(scale) { *scale } else { 2 };
        groups.entry(code).or_default().push((*total, safe_scale));
    }

    let mut totals = Vec::with_capacity(groups.len());
    for (currency, rows) in groups {
        let max_scale = rows.iter().map(|(_, scale)| *scale).max().unwrap_or(2);
        let mut target_scale = max_scale;
        if !currency.is_empty() {
            if let Ok(canonical) = currency_scale(&currency) {
                let convertible = rows
                    .iter()
                    .all(|(total, scale)| convert_minor_exact(*total, *scale, canonical).is_some());
                if convertible {
                    target_scale = canonical;
                }
            }
        }
        let mut sum = 0_i64;
        for (total, scale) in &rows {
            let converted = convert_minor_exact(*total, *scale, target_scale)
                .ok_or_else(|| AppError::Validation("金额累计超出范围".into()))?;
            sum = sum
                .checked_add(converted)
                .ok_or_else(|| AppError::Validation("金额累计超出范围".into()))?;
        }
        totals.push(CurrencyTotal {
            currency,
            amount_scale: target_scale,
            total_price_minor: sum,
            item_count: rows.len() as i64,
        });
    }
    // BTreeMap 会把空串排在最前；界面与其他端统一为「有货币在前，空货币最后」。
    totals.sort_by(
        |left, right| match (left.currency.is_empty(), right.currency.is_empty()) {
            (false, false) => left.currency.cmp(&right.currency),
            (true, true) => std::cmp::Ordering::Equal,
            (true, false) => std::cmp::Ordering::Greater,
            (false, true) => std::cmp::Ordering::Less,
        },
    );
    Ok(totals)
}

#[derive(Debug, Clone, Serialize)]
pub struct LifeOverview {
    pub item_count: i64,
    pub purchase_count: i64,
    pub receipt_count: i64,
    pub purchases_last_30_days: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LifeQuickQueryResult {
    /// `purchase_history` = 命中商品；`none` = 没有可展示记录。
    pub intent: String,
    pub keyword: String,
    pub matched_by: String,
    pub item: Option<LifeItemSummary>,
    pub purchases: Vec<LifePurchase>,
    pub total_count: i64,
    pub last_purchase_at: Option<String>,
    pub interval_days: Option<i64>,
    /// 给界面直接展示的确定性结论；没有记录时固定为「尚无购买记录」。
    pub message: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct LifeItemInput {
    /// 已有商品 ID；为空时按名称归一后复用或新建。
    #[serde(default)]
    pub item_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub aliases: Option<Vec<String>>,
    #[serde(default)]
    pub quantity_value: Option<String>,
    #[serde(default)]
    pub quantity_unit: Option<String>,
    /// 十进制文本（最多 3 位小数，按货币精度校验），不接受浮点数。
    #[serde(default)]
    pub unit_price: Option<String>,
    #[serde(default)]
    pub total_price: Option<String>,
    #[serde(default)]
    pub currency: Option<String>,
    /// 可选：沿用该行已有的金额小数位（编辑历史记录时保持原解释）；
    /// 新建记录不填，由货币精度映射决定。
    #[serde(default)]
    pub amount_scale: Option<i64>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct LifeEventInput {
    /// purchase | maintenance | general；缺省 purchase。
    #[serde(default)]
    pub event_type: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    /// 实际发生日期（YYYY-MM-DD 或 RFC3339）；缺省为当前时间。
    #[serde(default)]
    pub occurred_at: Option<String>,
    #[serde(default)]
    pub merchant: Option<String>,
    /// manual | capture。
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub items: Option<Vec<LifeItemInput>>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct LifeDocumentLinkInput {
    /// event | item。
    pub owner_type: String,
    pub owner_id: String,
    pub document_ref: String,
    /// capture_asset | shelf_item | attachment | file。
    pub document_source: String,
    #[serde(default)]
    pub document_name: String,
    #[serde(default)]
    pub mime: String,
    #[serde(default)]
    pub byte_size: Option<i64>,
    #[serde(default)]
    pub transfer_state: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct LifeItemFilter {
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub limit: Option<u32>,
}

pub fn row_to_item_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<LifeItemSummary> {
    let aliases_raw: String = row.get(5)?;
    let aliases: Vec<String> = serde_json::from_str(&aliases_raw).unwrap_or_default();
    let last_purchase_at: Option<String> = row.get(7)?;
    let prev_at: Option<String> = row.get(15)?;
    let interval = match (last_purchase_at.as_deref(), prev_at.as_deref()) {
        (Some(a), Some(b)) => interval_days(a, b),
        _ => None,
    };
    Ok(LifeItemSummary {
        id: row.get(0)?,
        name: row.get(1)?,
        normalized_name: row.get(2)?,
        category: row.get(3)?,
        note: row.get(4)?,
        aliases,
        updated_at: row.get(6)?,
        purchase_count: row.get::<_, Option<i64>>(14)?.unwrap_or(0),
        last_purchase_at,
        last_quantity_value: row.get(8)?,
        last_quantity_unit: row.get::<_, Option<String>>(9)?.unwrap_or_default(),
        last_unit_price_minor: row.get(10)?,
        last_total_price_minor: row.get(11)?,
        last_currency: row.get::<_, Option<String>>(12)?.unwrap_or_default(),
        last_amount_scale: row.get::<_, Option<i64>>(13)?.unwrap_or(2),
        interval_days: interval,
    })
}

pub fn load_life_item_summary(
    conn: &Connection,
    item_id: &str,
) -> AppResult<Option<LifeItemSummary>> {
    let sql = format!("{} AND i.id = ?1", ITEM_SUMMARY_SQL);
    let mut stmt = conn.prepare(&sql)?;
    let row = stmt
        .query_row(params![item_id], row_to_item_summary)
        .optional()?;
    Ok(row)
}

pub fn list_life_items_inner(
    conn: &Connection,
    filter: &LifeItemFilter,
) -> AppResult<Vec<LifeItemSummary>> {
    let limit = filter.limit.unwrap_or(60).clamp(1, 200) as i64;
    let query = filter
        .query
        .as_deref()
        .map(extract_query_keyword)
        .unwrap_or_default();
    let sql = if query.is_empty() {
        format!(
            "{} ORDER BY (p.occurred_at IS NOT NULL) DESC, p.occurred_at DESC, i.name ASC, i.id ASC LIMIT ?1",
            ITEM_SUMMARY_SQL
        )
    } else {
        format!(
            "{} AND (i.name LIKE ?1 ESCAPE '\\' OR i.normalized_name LIKE ?1 ESCAPE '\\' OR i.aliases LIKE ?1 ESCAPE '\\') \
             ORDER BY (p.occurred_at IS NOT NULL) DESC, p.occurred_at DESC, i.name ASC, i.id ASC LIMIT ?2",
            ITEM_SUMMARY_SQL
        )
    };
    let mut stmt = conn.prepare(&sql)?;
    let rows = if query.is_empty() {
        stmt.query_map(params![limit], row_to_item_summary)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    } else {
        let pattern = like_pattern(&query);
        stmt.query_map(params![pattern, limit], row_to_item_summary)?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    Ok(rows)
}

pub fn like_pattern(raw: &str) -> String {
    let escaped = raw
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{}%", escaped)
}

pub fn load_event_items(conn: &Connection, event_id: &str) -> AppResult<Vec<LifeEventItem>> {
    let mut stmt = conn.prepare(
        "SELECT id, event_id, item_id, item_name_snapshot, quantity_value,
                quantity_unit, unit_price_minor, total_price_minor, currency, amount_scale, note
         FROM life_event_items WHERE event_id = ?1 ORDER BY created_at ASC, id ASC",
    )?;
    let rows = stmt
        .query_map(params![event_id], |row| {
            Ok(LifeEventItem {
                id: row.get(0)?,
                event_id: row.get(1)?,
                item_id: row.get(2)?,
                item_name_snapshot: row.get(3)?,
                quantity_value: row.get(4)?,
                quantity_unit: row.get::<_, Option<String>>(5)?.unwrap_or_default(),
                unit_price_minor: row.get(6)?,
                total_price_minor: row.get(7)?,
                currency: row.get(8)?,
                amount_scale: row.get(9)?,
                note: row.get(10)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn load_links(
    conn: &Connection,
    owner_type: Option<&str>,
    owner_id: Option<&str>,
) -> AppResult<Vec<LifeDocumentLink>> {
    let mut sql = String::from(
        "SELECT id, owner_type, owner_id, document_ref, document_source, document_name,
                mime, byte_size, remote_ref, remote_source, transfer_state, created_at, updated_at
         FROM life_document_links WHERE deleted_at IS NULL",
    );
    if owner_type.is_some() {
        sql.push_str(" AND owner_type = ?1");
    }
    if owner_id.is_some() {
        if owner_type.is_some() {
            sql.push_str(" AND owner_id = ?2");
        } else {
            sql.push_str(" AND owner_id = ?1");
        }
    }
    sql.push_str(" ORDER BY created_at DESC, id DESC LIMIT 200");
    let mut stmt = conn.prepare(&sql)?;
    let rows = match (owner_type, owner_id) {
        (Some(t), Some(i)) => stmt
            .query_map(params![t, i], map_link_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?,
        (Some(t), None) => stmt
            .query_map(params![t], map_link_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?,
        (None, Some(i)) => stmt
            .query_map(params![i], map_link_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?,
        (None, None) => stmt
            .query_map([], map_link_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?,
    };
    Ok(rows)
}

pub fn map_link_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<LifeDocumentLink> {
    Ok(LifeDocumentLink {
        id: row.get(0)?,
        owner_type: row.get(1)?,
        owner_id: row.get(2)?,
        document_ref: row.get(3)?,
        document_source: row.get(4)?,
        document_name: row.get(5)?,
        mime: row.get(6)?,
        byte_size: row.get(7)?,
        remote_ref: row.get(8)?,
        remote_source: row.get(9)?,
        transfer_state: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

pub fn load_event(conn: &Connection, event_id: &str) -> AppResult<Option<LifeEvent>> {
    let mut stmt = conn.prepare(
        "SELECT id, event_type, title, description, occurred_at, merchant, source,
                created_at, updated_at
         FROM life_events WHERE id = ?1 AND deleted_at IS NULL",
    )?;
    let row = stmt
        .query_row(params![event_id], |row| {
            Ok(LifeEvent {
                id: row.get(0)?,
                event_type: row.get(1)?,
                title: row.get(2)?,
                description: row.get(3)?,
                occurred_at: row.get(4)?,
                merchant: row.get(5)?,
                source: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })
        .optional()?;
    Ok(row)
}

pub fn load_link(conn: &Connection, link_id: &str) -> AppResult<Option<LifeDocumentLink>> {
    let link = conn
        .query_row(
            "SELECT id, owner_type, owner_id, document_ref, document_source, document_name,
                    mime, byte_size, remote_ref, remote_source, transfer_state, created_at, updated_at
             FROM life_document_links WHERE id = ?1 AND deleted_at IS NULL",
            params![link_id],
            map_link_row,
        )
        .optional()?;
    Ok(link)
}
