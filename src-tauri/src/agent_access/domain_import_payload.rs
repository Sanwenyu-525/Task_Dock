//! 文件载荷与信封 revision 的统一映射，保持创建和修订的兼容边界。

use super::*;

pub(super) fn read_payload<T: serde::de::DeserializeOwned>(
    envelope: &ImportEnvelope,
) -> AppResult<T> {
    registry::validate_payload_size(&envelope.kind, envelope.payload.to_string().len())?;
    serde_json::from_value(envelope.payload.clone())
        .map_err(|_| validation("payload 不符合该领域操作的参数契约"))
}

pub(super) fn read_milestone_input(
    envelope: &ImportEnvelope,
) -> AppResult<general::SaveMilestoneInput> {
    let mut input: general::SaveMilestoneInput = read_payload(envelope)?;
    input.expected_revision =
        envelope_revision(envelope, input.id.as_deref(), input.expected_revision)?;
    Ok(input)
}

pub(super) fn read_material_input(
    envelope: &ImportEnvelope,
) -> AppResult<general::SaveMaterialInput> {
    let mut input: general::SaveMaterialInput = read_payload(envelope)?;
    input.expected_revision =
        envelope_revision(envelope, input.id.as_deref(), input.expected_revision)?;
    Ok(input)
}

pub(super) fn read_asset_input(envelope: &ImportEnvelope) -> AppResult<game::SaveAssetInput> {
    let mut input: game::SaveAssetInput = read_payload(envelope)?;
    input.expected_revision =
        envelope_revision(envelope, input.id.as_deref(), input.expected_revision)?;
    Ok(input)
}

pub(super) fn read_facts_input(envelope: &ImportEnvelope) -> AppResult<game::ConfirmFactsInput> {
    let mut input: game::ConfirmFactsInput = read_payload(envelope)?;
    input.expected_revision =
        envelope_revision(envelope, input.id.as_deref(), input.expected_revision)?;
    Ok(input)
}

pub(super) fn envelope_revision(
    envelope: &ImportEnvelope,
    id: Option<&str>,
    payload_revision: Option<i64>,
) -> AppResult<Option<i64>> {
    if payload_revision.is_some() {
        return Err(validation("文件版本只使用信封 base_revision"));
    }
    match (id, envelope.base_revision) {
        (None, None) => Ok(None),
        (Some(id), Some(revision)) if !id.trim().is_empty() && revision >= 0 => Ok(Some(revision)),
        _ => Err(validation(
            "创建时省略 id 与 base_revision，更新需同时提供两者",
        )),
    }
}
