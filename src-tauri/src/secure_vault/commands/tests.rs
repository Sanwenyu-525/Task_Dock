//! commands 单元测试（自 secure_vault/commands.rs 2154–2266 行原样拆出）。

use super::*;

fn meta(id: &str, title: &str) -> RecordMeta {
    RecordMeta {
        id: id.to_string(),
        rev: 1,
        field_count: 2,
        record_type: "password".to_string(),
        title: title.to_string(),
        username: "alice@example.com".to_string(),
        email: "alice@example.com".to_string(),
        url: "https://example.com/login".to_string(),
        platform: "example".to_string(),
        category_id: String::new(),
        tag_ids: Vec::new(),
        favorite: false,
        note: "backup email: alice-backup@example.com".to_string(),
        created_at: "2026-11-18T00:00:00Z".to_string(),
        updated_at: "2026-11-18T00:00:00Z".to_string(),
    }
}

fn secret() -> RecordSecret {
    RecordSecret {
        version: DATA_VERSION,
        fields: vec![
            SecretField {
                id: "username".to_string(),
                label: "用户名".to_string(),
                kind: "text".to_string(),
                encoding: "utf8".to_string(),
                value: Zeroizing::new("alice".to_string()),
            },
            SecretField {
                id: "password".to_string(),
                label: "密码".to_string(),
                kind: "password".to_string(),
                encoding: "utf8".to_string(),
                value: Zeroizing::new("correct horse battery staple".to_string()),
            },
        ],
    }
}

fn seal(dek: &[u8; 32], salt: &[u8; 16], id: &str) -> StoredRecord {
    let (meta_nonce, meta_ct) =
        encrypt_meta(dek, salt, id, 1, &meta(id, "邮箱主账号")).unwrap();
    let (secret_nonce, secret_ct) = encrypt_secret(dek, salt, id, 1, &secret()).unwrap();
    StoredRecord {
        id: id.to_string(),
        rev: 1,
        dek_ver: 1,
        alg_ver: ALG_VERSION,
        data_ver: DATA_VERSION,
        meta_nonce,
        meta_ct,
        secret_nonce,
        secret_ct,
        tombstone: 0,
    }
}

#[test]
fn record_roundtrip_keeps_multiline_and_unicode_secrets() {
    let dek = [9u8; 32];
    let salt = [3u8; 16];
    let rec = seal(&dek, &salt, "rec-1");
    let opened = decrypt_meta(&dek, &salt, &rec).unwrap();
    assert_eq!(opened.title, "邮箱主账号");
    assert_eq!(opened.email, "alice@example.com");
    let opened_secret = decrypt_secret(&dek, &salt, &rec).unwrap();
    assert_eq!(opened_secret.fields.len(), 2);
    assert_eq!(
        opened_secret.fields[1].value.as_str(),
        "correct horse battery staple"
    );
}

#[test]
fn same_plaintext_uses_fresh_nonce_and_ciphertext() {
    let dek = [7u8; 32];
    let salt = [5u8; 16];
    let a = seal(&dek, &salt, "rec-a");
    let b = seal(&dek, &salt, "rec-b");
    assert_ne!(a.secret_nonce, b.secret_nonce);
    assert_ne!(a.secret_ct, b.secret_ct);
}

#[test]
fn tampered_ciphertext_and_cross_record_aad_are_rejected() {
    let dek = [11u8; 32];
    let salt = [13u8; 16];
    let rec = seal(&dek, &salt, "rec-a");
    let mut tampered = rec.clone();
    tampered.secret_ct[0] ^= 0x01;
    assert!(decrypt_secret(&dek, &salt, &tampered).is_err());

    let mut swapped = rec.clone();
    swapped.id = "rec-b".to_string();
    assert!(decrypt_meta(&dek, &salt, &swapped).is_err());
    assert!(decrypt_secret(&dek, &salt, &swapped).is_err());
}

#[test]
fn wrong_key_and_wrong_salt_are_rejected() {
    let dek = [21u8; 32];
    let salt = [23u8; 16];
    let rec = seal(&dek, &salt, "rec-c");
    assert!(decrypt_meta(&[22u8; 32], &salt, &rec).is_err());
    assert!(decrypt_secret(&dek, &[24u8; 16], &rec).is_err());
}
