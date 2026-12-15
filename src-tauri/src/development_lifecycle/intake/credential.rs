//! Short-lived, process-signed previews. No draft, ID or database receipt is created here.
use std::sync::OnceLock;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::error::{AppError, AppResult};

pub(in crate::development_lifecycle) const TTL_SECONDS: i64 = 600;
static SIGNING_KEY: OnceLock<[u8; 32]> = OnceLock::new();

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::development_lifecycle) struct Claims {
    pub origin: String,
    pub input_digest: String,
    pub candidate_digest: String,
    pub scope_digest: String,
    pub issued_at: i64,
    pub expires_at: i64,
}

pub(super) fn stale() -> AppError {
    AppError::Conflict("预览已失效或内容已改变，请重新查重并确认".into())
}

fn signer() -> Hmac<Sha256> {
    Hmac::<Sha256>::new_from_slice(SIGNING_KEY.get_or_init(rand::random))
        .expect("HMAC accepts a 32-byte key")
}

pub(in crate::development_lifecycle) fn sign(claims: &Claims) -> AppResult<String> {
    let payload = serde_json::to_vec(claims)?;
    let mut mac = signer();
    mac.update(&payload);
    Ok(format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(&payload),
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    ))
}

pub(in crate::development_lifecycle) fn verify(
    token: &str,
    now: DateTime<Utc>,
) -> AppResult<Claims> {
    if token.len() > 2048 {
        return Err(stale());
    }
    let (payload, signature) = token.split_once('.').ok_or_else(stale)?;
    let payload = URL_SAFE_NO_PAD.decode(payload).map_err(|_| stale())?;
    let signature = URL_SAFE_NO_PAD.decode(signature).map_err(|_| stale())?;
    let mut mac = signer();
    mac.update(&payload);
    mac.verify_slice(&signature).map_err(|_| stale())?;
    let claims: Claims = serde_json::from_slice(&payload).map_err(|_| stale())?;
    if claims.issued_at > now.timestamp()
        || claims.expires_at <= now.timestamp()
        || claims.expires_at - claims.issued_at != TTL_SECONDS
    {
        return Err(stale());
    }
    Ok(claims)
}
