//! Cipher mutation: create, edit, and delete vault ciphers through the
//! shared daemon, plus target resolution by name or id.
//!
//! This module is the GUI's single seam over the CLI's `cipher_write.rs`,
//! `main.rs` resolve path, and the daemon's `cipher_*` handlers. It builds
//! the same JSON payloads the CLI sends, dispatches them through
//! [`crate::daemon`], and maps the receipts onto
//! [`CipherMutationOutcomeView`] and [`CipherTargetResolvedView`].

use serde_json::{Value, json};

use crate::MockItem;
use crate::diagnostics::{LogLevel, push_log};
use crate::types::{
    CipherMutationInput, CipherMutationOutcomeView, CipherTargetCandidateView,
    CipherTargetResolvedView,
};

/// The deletion time a mock soft delete stamps, so tests see a stable value.
const MOCK_DELETED_AT: &str = "2026-11-10T00:00:00Z";

/// The mutation capabilities the bridge exposes.
pub(crate) trait CipherEngine {
    /// Create or update a cipher.
    fn mutate(&self, input: CipherMutationInput, id: Option<String>) -> CipherMutationOutcomeView;

    /// Resolve a create/edit/delete target by name or id.
    fn resolve_target(&self, target: String) -> CipherTargetResolvedView;

    /// Delete a cipher, soft or permanent.
    fn delete(&self, id: String, permanent: bool) -> CipherMutationOutcomeView;

    /// Restores a trashed cipher.
    fn restore(&self, id: String) -> CipherMutationOutcomeView;

    /// Permanently deletes a trashed cipher.
    fn delete_trash(&self, id: String) -> CipherMutationOutcomeView;
}

/// The real adapter: the shared daemon socket.
pub(crate) struct InProcess;

impl CipherEngine for InProcess {
    fn mutate(&self, input: CipherMutationInput, id: Option<String>) -> CipherMutationOutcomeView {
        real_mutate(input, id)
    }

    fn resolve_target(&self, target: String) -> CipherTargetResolvedView {
        real_resolve_target(target)
    }

    fn delete(&self, id: String, permanent: bool) -> CipherMutationOutcomeView {
        real_delete(id, permanent)
    }

    fn restore(&self, id: String) -> CipherMutationOutcomeView {
        real_restore(id)
    }

    fn delete_trash(&self, id: String) -> CipherMutationOutcomeView {
        real_delete_trash(id)
    }
}

/// The mock adapter: the seeded mock state.
pub(crate) struct Mock;

impl CipherEngine for Mock {
    fn mutate(&self, input: CipherMutationInput, id: Option<String>) -> CipherMutationOutcomeView {
        mock_mutate(input, id)
    }

    fn resolve_target(&self, target: String) -> CipherTargetResolvedView {
        mock_resolve_target(target)
    }

    fn delete(&self, id: String, permanent: bool) -> CipherMutationOutcomeView {
        mock_delete(id, permanent)
    }

    fn restore(&self, id: String) -> CipherMutationOutcomeView {
        mock_restore(id)
    }

    fn delete_trash(&self, id: String) -> CipherMutationOutcomeView {
        mock_delete_trash(id)
    }
}

/// Builds a `cipher_create` or `cipher_update` payload from the form input.
///
/// Empty strings clear a field (matching the CLI's `--password ""` behaviour);
/// `None` leaves the field untouched on an edit. Values are sent verbatim, so a
/// password keeps its leading and trailing spaces; only the name is trimmed, to
/// reject a whitespace-only one. On a create, the type is resolved from
/// `cipher_type` and the name is required.
///
fn serialize_card_draft(card: &crate::CardMutationInput, is_create: bool) -> Option<Value> {
    let mut map = serde_json::Map::new();
    let pairs: [(&str, &Option<String>); 6] = [
        ("cardholderName", &card.cardholder_name),
        ("brand", &card.brand),
        ("number", &card.number),
        ("expMonth", &card.exp_month),
        ("expYear", &card.exp_year),
        ("code", &card.code),
    ];
    for (key, value) in pairs {
        if let Some(v) = value {
            map.insert(key.to_string(), json!(v));
        } else if is_create {
            map.insert(key.to_string(), json!(""));
        }
    }
    if map.is_empty() {
        None
    } else {
        Some(Value::Object(map))
    }
}

fn serialize_identity_draft(
    identity: &crate::IdentityMutationInput,
    is_create: bool,
) -> Option<Value> {
    let mut map = serde_json::Map::new();
    let pairs: [(&str, &Option<String>); 18] = [
        ("title", &identity.title),
        ("firstName", &identity.first_name),
        ("middleName", &identity.middle_name),
        ("lastName", &identity.last_name),
        ("address1", &identity.address1),
        ("address2", &identity.address2),
        ("address3", &identity.address3),
        ("city", &identity.city),
        ("state", &identity.state),
        ("postalCode", &identity.postal_code),
        ("country", &identity.country),
        ("company", &identity.company),
        ("email", &identity.email),
        ("phone", &identity.phone),
        ("ssn", &identity.ssn),
        ("username", &identity.username),
        ("passportNumber", &identity.passport_number),
        ("licenseNumber", &identity.license_number),
    ];
    for (key, value) in pairs {
        if let Some(v) = value {
            map.insert(key.to_string(), json!(v));
        } else if is_create {
            map.insert(key.to_string(), json!(""));
        }
    }
    if map.is_empty() {
        None
    } else {
        Some(Value::Object(map))
    }
}

fn serialize_custom_fields(rows: &[crate::CustomFieldInput]) -> Vec<Value> {
    rows.iter()
        .filter_map(|row| {
            let name = row.name.trim();
            if name.is_empty() {
                return None;
            }
            let (field_type, value) = match row.kind.trim().to_ascii_lowercase().as_str() {
                "hidden" => (1u32, row.value.clone()),
                "boolean" => {
                    let normalized = if matches!(
                        row.value.trim().to_ascii_lowercase().as_str(),
                        "true" | "1" | "yes"
                    ) {
                        "true".to_string()
                    } else {
                        "false".to_string()
                    };
                    (2u32, normalized)
                }
                "linked" => (3u32, row.value.clone()),
                _ => (0u32, row.value.clone()),
            };
            Some(json!({
                "name": name,
                "value": value,
                "type": field_type,
            }))
        })
        .collect()
}

/// URIs are a list of `{uri, match}` objects, matching the daemon's `login.uris`
/// on create and top-level `uris` on update. Blank rows are dropped. An update
/// with `Some(rows)` replaces the whole list (`Some(vec![])` clears it); `None`
/// omits `uris` so stored websites stay untouched.
fn build_mutation_payload(input: &CipherMutationInput, id: Option<&str>) -> Result<Value, String> {
    let cipher_type = input.cipher_type.trim().to_lowercase();
    let is_login = cipher_type == "login";
    let is_note =
        cipher_type == "note" || cipher_type == "secure_note" || cipher_type == "securenote";
    let is_card = cipher_type == "card";
    let is_identity = cipher_type == "identity";
    if id.is_none() && !is_login && !is_note && !is_card && !is_identity {
        return Err(
            "Unsupported cipher type. Only login, secure note, card, and identity ciphers are supported."
                .to_string(),
        );
    }

    let name = input.name.as_deref().map(str::trim);
    if name.is_some_and(str::is_empty) || (id.is_none() && name.is_none()) {
        return Err("Cipher name is required.".to_string());
    }

    let serialize_uris = |rows: &[crate::LoginUriInput]| -> Vec<Value> {
        rows.iter()
            .filter_map(|row| {
                let uri = row.uri.trim();
                if uri.is_empty() {
                    None
                } else {
                    Some(json!({
                        "uri": uri,
                        "match": row.match_rule,
                    }))
                }
            })
            .collect()
    };

    let mut payload = if let Some(id) = id {
        let mut update = json!({
            "action": "cipher_update",
            "id": id,
            "username": input.username.as_deref(),
            "password": input.password.as_deref(),
            "totp": input.totp.as_deref(),
            "notes": input.notes.as_deref(),
            "folder_id": input.folder_id.as_deref(),
            "favorite": input.favorite,
        });
        if let Some(name) = name {
            update["name"] = json!(name);
        }
        if let Some(uris) = input.uris.as_deref() {
            update["uris"] = Value::Array(serialize_uris(uris));
        }
        if let Some(card) = input
            .card
            .as_ref()
            .and_then(|draft| serialize_card_draft(draft, false))
        {
            update["card"] = card;
        }
        if let Some(identity) = input
            .identity
            .as_ref()
            .and_then(|draft| serialize_identity_draft(draft, false))
        {
            update["identity"] = identity;
        }
        if let Some(fields) = input.fields.as_deref() {
            let list = serialize_custom_fields(fields);
            if !list.is_empty() {
                update["fields"] = Value::Array(list);
            }
        }
        if let Some(remove_fields) = input.remove_fields.as_deref() {
            let names: Vec<Value> = remove_fields
                .iter()
                .map(|n| n.trim())
                .filter(|n| !n.is_empty())
                .map(|n| json!(n))
                .collect();
            if !names.is_empty() {
                update["remove_fields"] = Value::Array(names);
            }
        }
        update
    } else {
        let canonical_type = if is_login {
            "login"
        } else if is_note {
            "note"
        } else if is_card {
            "card"
        } else {
            "identity"
        };
        let mut create = json!({
            "action": "cipher_create",
            "cipher_type": canonical_type,
            "name": name,
            "username": input.username.as_deref(),
            "password": input.password.as_deref(),
            "notes": input.notes.as_deref(),
            "folder_id": input.folder_id.as_deref(),
            "favorite": input.favorite,
        });
        if is_login {
            if let Some(totp) = input.totp.as_deref().filter(|value| !value.is_empty()) {
                create["totp"] = json!(totp);
            }
            if let Some(uris) = input.uris.as_deref() {
                let list = serialize_uris(uris);
                if !list.is_empty() {
                    create["login"] = json!({"uris": list});
                }
            }
        } else if is_card {
            let empty_card = crate::CardMutationInput::default();
            let card_draft = input.card.as_ref().unwrap_or(&empty_card);
            if let Some(card_obj) = serialize_card_draft(card_draft, true) {
                create["card"] = card_obj;
            }
        } else if is_identity {
            let empty_identity = crate::IdentityMutationInput::default();
            let id_draft = input.identity.as_ref().unwrap_or(&empty_identity);
            if let Some(id_obj) = serialize_identity_draft(id_draft, true) {
                create["identity"] = id_obj;
            }
        }
        if let Some(fields) = input.fields.as_deref() {
            let list = serialize_custom_fields(fields);
            if !list.is_empty() {
                create["fields"] = Value::Array(list);
            }
        }
        create
    };

    if id.is_some() {
        if input.username.is_none() {
            payload.as_object_mut().unwrap().remove("username");
        }
        if input.password.is_none() {
            payload.as_object_mut().unwrap().remove("password");
        }
        if input.totp.is_none() {
            payload.as_object_mut().unwrap().remove("totp");
        }
        if input.notes.is_none() {
            payload.as_object_mut().unwrap().remove("notes");
        }
        if input.folder_id.is_none() {
            payload.as_object_mut().unwrap().remove("folder_id");
        }
        if input.favorite.is_none() {
            payload.as_object_mut().unwrap().remove("favorite");
        }
    }

    if !is_login {
        if input.username.is_some()
            || input.password.is_some()
            || input.totp.is_some()
            || input.uris.is_some()
        {
            return Err(
                "Username, password, TOTP, and URIs can only be set on login ciphers.".to_string(),
            );
        }
        payload.as_object_mut().unwrap().remove("username");
        payload.as_object_mut().unwrap().remove("password");
        payload.as_object_mut().unwrap().remove("totp");
        payload.as_object_mut().unwrap().remove("uris");
        payload.as_object_mut().unwrap().remove("login");
    }

    if !is_card && input.card.is_some() {
        return Err("Card fields can only be set on card ciphers.".to_string());
    }
    if !is_identity && input.identity.is_some() {
        return Err("Identity fields can only be set on identity ciphers.".to_string());
    }

    Ok(payload)
}
/// Dispatches a create or update through the shared daemon and maps the
/// receipt. The daemon answers `{"ok": true, "outcome": ..., "item": {...}}`;
/// a non-ok reply carries its own `error`. `None` means no daemon answered.
fn real_mutate(input: CipherMutationInput, id: Option<String>) -> CipherMutationOutcomeView {
    const UNCONFIRMED_SAVE: &str =
        "The save could not be confirmed. Sync the vault and check the item before trying again.";
    let mut payload = match build_mutation_payload(&input, id.as_deref()) {
        Ok(payload) => payload,
        Err(error) => return edit_error(None, "rejected", &error),
    };

    if let Some(id) = id.as_deref() {
        if crate::vault::item_needs_sync(id) {
            return edit_error(Some(id), "rejected", crate::vault::ITEM_NEEDS_SYNC);
        }
        if let Some(revision) = input.expected_revision.as_deref() {
            if revision.is_empty() {
                return edit_error(Some(id), "rejected", crate::vault::ITEM_NEEDS_SYNC);
            }
            let supports_expected_revision =
                crate::daemon(json!({ "action": "ping", "touch": false })).is_some_and(|ping| {
                    ping.get("capabilities")
                        .and_then(Value::as_array)
                        .is_some_and(|caps| {
                            caps.iter().any(|c| c == "cipher_update_expected_revision")
                        })
                });
            if supports_expected_revision {
                // Legacy handlers must reject this request even if the socket
                // owner changes after ping. The envelope has no outer target.
                payload
                    .as_object_mut()
                    .expect("update payload object")
                    .remove("action");
                payload["expected_revision"] = json!(revision);
                payload = json!({ "action": "cipher_update", "mutation": payload });
            } else {
                // Older daemons reject unknown fields. A fresh read catches edits
                // already visible to them, though it cannot guard the write itself.
                let current = crate::vault::read_current_item(id);
                let Some(current) = current.and_then(|item| item.updated_at) else {
                    return edit_error(Some(id), "rejected", crate::vault::ITEM_NEEDS_SYNC);
                };
                if current != revision {
                    return edit_error(
                        Some(id),
                        "conflict",
                        "This item changed since you opened it. Sync and reopen the editor to review the latest changes.",
                    );
                }
            }
        }
    }

    let mut outcome = match crate::daemon(payload) {
        // Confirm an edit against the raw success receipt. The shared mapper
        // can fill in a missing ID for callers that only need a display value.
        Some(response)
            if response["ok"].as_bool() == Some(true)
                && id
                    .as_deref()
                    .is_some_and(|id| response["item"]["id"].as_str() != Some(id)) =>
        {
            edit_error(id.as_deref(), "unknown", UNCONFIRMED_SAVE)
        }
        Some(response) => map_mutation_response(Some(response), id.as_deref()),
        None => edit_error(id.as_deref(), "unknown", UNCONFIRMED_SAVE),
    };
    if outcome.ok
        && let Some(cipher_id) = outcome.id.as_deref()
        && (outcome.outcome == "saved_needs_sync"
            || !outcome
                .revision_date
                .as_deref()
                .is_some_and(|revision| crate::vault::refresh_cached_item(cipher_id, revision)))
    {
        crate::vault::require_item_sync(cipher_id, outcome.revision_date.as_deref());
        outcome.outcome = "saved_needs_sync".to_string();
    } else if outcome.outcome == "unknown"
        && let Some(cipher_id) = id.as_deref()
    {
        crate::vault::require_item_sync(cipher_id, None);
    }
    log_rejection(&outcome);
    outcome
}

fn edit_error(id: Option<&str>, outcome: &str, error: &str) -> CipherMutationOutcomeView {
    CipherMutationOutcomeView {
        ok: false,
        outcome: outcome.to_string(),
        id: id.map(str::to_string),
        name: None,
        revision_date: None,
        error: Some(error.to_string()),
    }
}

/// Records a rejected cipher write (HTTP 422, a locked vault, an offline
/// daemon) as an `error` Log Pipeline event. The error text is sanitized by
/// `push_log`, so a server response can never carry vault content into the
/// Diagnostic Report.
fn log_rejection(outcome: &CipherMutationOutcomeView) {
    if outcome.ok {
        return;
    }
    let reason = outcome
        .error
        .as_deref()
        .filter(|text| !text.is_empty())
        .unwrap_or(outcome.outcome.as_str());
    push_log(
        LogLevel::Error,
        "app:vault",
        &format!("cipher write rejected: {reason}"),
    );
}

/// Dispatches a delete through the shared daemon.
fn real_delete(id: String, permanent: bool) -> CipherMutationOutcomeView {
    let payload = json!({
        "action": "cipher_delete",
        "id": id,
        "permanent": permanent,
    });
    let response = crate::daemon(payload);
    let outcome = map_mutation_response(response, Some(id.as_str()));
    log_rejection(&outcome);
    outcome
}

/// Dispatches a restore through the shared daemon and maps the receipt.
///
/// The daemon answers `{"ok": true, "outcome": "restored", "item": {...}}`;
/// a non-ok reply carries its own `error`, which the store shows verbatim.
fn real_restore(id: String) -> CipherMutationOutcomeView {
    let payload = json!({
        "action": "cipher_restore",
        "id": id,
    });
    let response = crate::daemon(payload);
    let outcome = map_mutation_response(response, Some(id.as_str()));
    log_rejection(&outcome);
    outcome
}

/// Dispatches a permanent delete through the shared daemon and maps the receipt.
///
/// The daemon answers `{"ok": true, "outcome": "deleted", "permanent": true, "item": {...}}`;
/// a non-ok reply carries its own `error`, which the store shows verbatim.
fn real_delete_trash(id: String) -> CipherMutationOutcomeView {
    let payload = json!({
        "action": "cipher_delete_trash",
        "id": id,
    });
    let response = crate::daemon(payload);
    let outcome = map_mutation_response(response, Some(id.as_str()));
    log_rejection(&outcome);
    outcome
}

/// Resolves a target by name or id through the daemon's `cipher_resolve`.
///
/// The daemon returns `{"ok": true, "item": {...}}` for an exact match and
/// `{"ok": false, "ambiguous": true, "candidates": [...]}` for several. The
/// GUI shows the candidates in a selection menu; it never mutates blind.
fn real_resolve_target(target: String) -> CipherTargetResolvedView {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return CipherTargetResolvedView {
            ok: false,
            item: None,
            candidates: Vec::new(),
            error: Some("Target cipher cannot be empty.".to_string()),
        };
    }
    let response = crate::daemon(json!({
        "action": "cipher_resolve",
        "target": trimmed,
    }));
    let Some(response) = response else {
        return CipherTargetResolvedView {
            ok: false,
            item: None,
            candidates: Vec::new(),
            error: Some("The Omawarden daemon is not running.".to_string()),
        };
    };
    if response.get("ok").and_then(|value| value.as_bool()) == Some(true) {
        let item = response.get("item").and_then(candidate_from_value);
        return CipherTargetResolvedView {
            ok: true,
            item,
            candidates: Vec::new(),
            error: None,
        };
    }
    if response.get("ambiguous").and_then(|value| value.as_bool()) == Some(true) {
        let candidates = response
            .get("candidates")
            .and_then(|value| value.as_array())
            .map(|array| array.iter().filter_map(candidate_from_value).collect())
            .unwrap_or_default();
        return CipherTargetResolvedView {
            ok: false,
            item: None,
            candidates,
            error: response
                .get("error")
                .and_then(|value| value.as_str())
                .map(str::to_string),
        };
    }
    CipherTargetResolvedView {
        ok: false,
        item: None,
        candidates: Vec::new(),
        error: response
            .get("error")
            .and_then(|value| value.as_str())
            .map(str::to_string)
            .or_else(|| Some("Cipher not found.".to_string())),
    }
}

/// Maps a daemon mutation reply onto the outcome view.
///
/// The receipt's `item` carries the id the daemon assigned (create) or
/// confirmed (edit/delete). On delete the receipt carries `name` and
/// `permanent`; on create/edit it carries `revisionDate`.
fn map_mutation_response(
    response: Option<Value>,
    fallback_id: Option<&str>,
) -> CipherMutationOutcomeView {
    let Some(response) = response else {
        return CipherMutationOutcomeView {
            ok: false,
            outcome: String::new(),
            id: fallback_id.map(str::to_string),
            name: None,
            revision_date: None,
            error: Some("The Omawarden daemon is not running.".to_string()),
        };
    };
    if response.get("ok").and_then(|value| value.as_bool()) != Some(true) {
        return CipherMutationOutcomeView {
            ok: false,
            outcome: response
                .get("outcome")
                .and_then(|value| value.as_str())
                .unwrap_or("rejected")
                .to_string(),
            id: response
                .get("item")
                .and_then(|item| item.get("id"))
                .and_then(|value| value.as_str())
                .map(str::to_string)
                .or_else(|| fallback_id.map(str::to_string)),
            name: response
                .get("item")
                .and_then(|item| item.get("name"))
                .and_then(|value| value.as_str())
                .map(str::to_string),
            revision_date: response
                .get("item")
                .and_then(|item| item.get("revisionDate"))
                .and_then(|value| value.as_str())
                .map(str::to_string),
            error: response
                .get("error")
                .and_then(|value| value.as_str())
                .map(str::to_string),
        };
    }
    let item = response.get("item");
    CipherMutationOutcomeView {
        ok: true,
        outcome: response
            .get("outcome")
            .and_then(|value| value.as_str())
            .unwrap_or("saved")
            .to_string(),
        id: item
            .and_then(|item| item.get("id"))
            .and_then(|value| value.as_str())
            .map(str::to_string)
            .or_else(|| fallback_id.map(str::to_string)),
        name: item
            .and_then(|item| item.get("name"))
            .and_then(|value| value.as_str())
            .map(str::to_string),
        revision_date: item
            .and_then(|item| item.get("revisionDate"))
            .and_then(|value| value.as_str())
            .map(str::to_string),
        error: None,
    }
}

/// Builds a candidate view from a daemon `cipher_resolve` item value.
fn candidate_from_value(value: &Value) -> Option<CipherTargetCandidateView> {
    let id = value
        .get("id")
        .and_then(|value| value.as_str())?
        .to_string();
    Some(CipherTargetCandidateView {
        id,
        name: value
            .get("name")
            .and_then(|value| value.as_str())
            .unwrap_or("unnamed")
            .to_string(),
        type_name: value
            .get("type")
            .and_then(|value| value.as_str())
            .unwrap_or("login")
            .to_string(),
        sub_title: value
            .get("sub_title")
            .and_then(|value| value.as_str())
            .map(str::to_string),
        organization_id: value
            .get("organization_id")
            .and_then(|value| value.as_str())
            .filter(|value| !value.is_empty())
            .map(str::to_string),
    })
}

// ---------------------------------------------------------------------------
// Mock adapter
// ---------------------------------------------------------------------------

/// Reports the outcome the UI tests assert on, without touching disk or the
/// daemon. The mock mutates its in-memory items directly and reports the same
/// receipt shape the daemon would.
fn mock_mutate(input: CipherMutationInput, id: Option<String>) -> CipherMutationOutcomeView {
    let payload = match build_mutation_payload(&input, id.as_deref()) {
        Ok(payload) => payload,
        Err(error) => {
            return CipherMutationOutcomeView {
                ok: false,
                outcome: String::new(),
                id: None,
                name: None,
                revision_date: None,
                error: Some(error),
            };
        }
    };
    let action = payload
        .get("action")
        .and_then(|value| value.as_str())
        .unwrap_or("cipher_create");
    let item_id = id.clone().unwrap_or_else(|| {
        crate::with_mock(|state| {
            if !state.items.iter().any(|item| item.id == "mock-cipher") {
                "mock-cipher".to_string()
            } else {
                let mut n = 2usize;
                loop {
                    let candidate = format!("mock-cipher-{n}");
                    if !state.items.iter().any(|item| item.id == candidate) {
                        break candidate;
                    }
                    n += 1;
                }
            }
        })
    });
    let name = payload["name"].as_str();
    let username = payload
        .get("username")
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let password = payload
        .get("password")
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let totp = payload
        .get("totp")
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let notes = payload
        .get("notes")
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let parse_uri_entries = |array: &[Value]| -> Vec<crate::MockUri> {
        array
            .iter()
            .filter_map(|entry| {
                let uri = entry.get("uri").and_then(Value::as_str)?.to_string();
                let match_rule = entry
                    .get("match")
                    .and_then(Value::as_u64)
                    .map(|value| value as u32);
                Some(crate::MockUri { uri, match_rule })
            })
            .collect()
    };
    // A create sends `login.uris`; an update sends top-level `uris` (full replacement).
    let uris_replacement: Option<Vec<crate::MockUri>> = payload
        .get("uris")
        .and_then(Value::as_array)
        .map(|list| parse_uri_entries(list))
        .or_else(|| {
            payload
                .get("login")
                .and_then(|login| login.get("uris"))
                .and_then(Value::as_array)
                .map(|list| parse_uri_entries(list))
        });
    let folder = payload
        .get("folder_id")
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let favorite = payload.get("favorite").and_then(|value| value.as_bool());
    let cipher_type_str = payload
        .get("cipher_type")
        .and_then(|value| value.as_str())
        .unwrap_or("login")
        .to_ascii_lowercase();
    let card_patch = payload.get("card").cloned();
    let identity_patch = payload.get("identity").cloned();
    let remove_fields: Vec<String> = payload
        .get("remove_fields")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let upsert_fields: Vec<crate::MockField> = payload
        .get("fields")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|entry| {
                    let name = entry.get("name").and_then(Value::as_str)?.to_string();
                    let value = entry
                        .get("value")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let kind = match entry.get("type").and_then(Value::as_u64).unwrap_or(0) {
                        1 => "hidden",
                        2 => "boolean",
                        3 => "linked",
                        _ => "text",
                    }
                    .to_string();
                    Some(crate::MockField { name, value, kind })
                })
                .collect()
        })
        .unwrap_or_default();

    let revision = "2026-11-10T00:00:00Z".to_string();
    let outcome = match action {
        "cipher_update" => "saved",
        _ => "saved",
    };

    // The daemon validates non-empty TOTP seeds before writing, so the mock
    // delegates to the same validator and surfaces its refusal verbatim.
    if let Some(raw) = totp.as_deref().filter(|value| !value.is_empty()) {
        if let Err(error) = omawarden::totp::validate_totp_seed(raw) {
            return CipherMutationOutcomeView {
                ok: false,
                outcome: "rejected".to_string(),
                id,
                name: None,
                revision_date: None,
                error: Some(error),
            };
        }
    }

    // A trashed cipher is read-only. The daemon refuses the edit until the item
    // is restored, so the mock must refuse it too; otherwise a UI path that
    // edits a trashed row would pass headless tests and fail in the app.
    if action == "cipher_update"
        && crate::with_mock(|state| {
            state
                .items
                .iter()
                .any(|item| item.id == item_id && !item.is_active())
        })
    {
        let name = name.unwrap_or("unnamed");
        return CipherMutationOutcomeView {
            ok: false,
            outcome: String::new(),
            id: Some(item_id),
            name: None,
            revision_date: None,
            error: Some(format!(
                "Cipher '{name}' is in the trash and cannot be edited. Restore it first with 'omawarden vault restore'."
            )),
        };
    }

    let item_id_for_state = item_id.clone();
    let name = crate::with_mock(|state| {
        if action == "cipher_update" {
            if let Some(item) = state
                .items
                .iter_mut()
                .find(|item| item.id == item_id_for_state)
            {
                if let Some(name) = name {
                    item.title = name.to_string();
                }
                if let Some(value) = username {
                    item.username = Some(value);
                }
                if let Some(value) = password {
                    item.password = Some(value);
                }
                if let Some(value) = totp {
                    item.totp = if value.is_empty() { None } else { Some(value) };
                }
                if let Some(value) = notes {
                    item.notes = Some(value);
                }
                if let Some(next_uris) = uris_replacement {
                    item.uris = next_uris;
                }
                if let Some(value) = folder {
                    if value.is_empty() {
                        item.folder_id = None;
                        item.folder = None;
                    } else {
                        let resolved_name = state
                            .folders
                            .iter()
                            .find(|f| f.id == value)
                            .map(|f| f.name.clone())
                            .unwrap_or_else(|| value.clone());
                        item.folder_id = Some(value);
                        item.folder = Some(resolved_name);
                    }
                }
                if let Some(value) = favorite {
                    item.favorite = value;
                }
                if let Some(card_obj) = card_patch.as_ref().and_then(Value::as_object) {
                    let card = item.card.get_or_insert_with(crate::MockCard::default);
                    if let Some(v) = card_obj.get("cardholderName").and_then(Value::as_str) {
                        card.cardholder_name = v.to_string();
                    }
                    if let Some(v) = card_obj.get("brand").and_then(Value::as_str) {
                        card.brand = v.to_string();
                    }
                    if let Some(v) = card_obj.get("number").and_then(Value::as_str) {
                        card.number = v.to_string();
                    }
                    if let Some(v) = card_obj.get("expMonth").and_then(Value::as_str) {
                        card.exp_month = v.to_string();
                    }
                    if let Some(v) = card_obj.get("expYear").and_then(Value::as_str) {
                        card.exp_year = v.to_string();
                    }
                    if let Some(v) = card_obj.get("code").and_then(Value::as_str) {
                        card.code = v.to_string();
                    }
                }
                if let Some(id_obj) = identity_patch.as_ref().and_then(Value::as_object) {
                    let identity = item
                        .identity
                        .get_or_insert_with(crate::MockIdentity::default);
                    let set_str = |key: &str, slot: &mut String| {
                        if let Some(v) = id_obj.get(key).and_then(Value::as_str) {
                            *slot = v.to_string();
                        }
                    };
                    set_str("title", &mut identity.title);
                    set_str("firstName", &mut identity.first_name);
                    set_str("middleName", &mut identity.middle_name);
                    set_str("lastName", &mut identity.last_name);
                    set_str("address1", &mut identity.address1);
                    set_str("address2", &mut identity.address2);
                    set_str("address3", &mut identity.address3);
                    set_str("city", &mut identity.city);
                    set_str("state", &mut identity.state);
                    set_str("postalCode", &mut identity.postal_code);
                    set_str("country", &mut identity.country);
                    set_str("company", &mut identity.company);
                    set_str("email", &mut identity.email);
                    set_str("phone", &mut identity.phone);
                    set_str("ssn", &mut identity.ssn);
                    set_str("username", &mut identity.username);
                    set_str("passportNumber", &mut identity.passport_number);
                    set_str("licenseNumber", &mut identity.license_number);
                    identity.full_name = [
                        identity.title.trim(),
                        identity.first_name.trim(),
                        identity.middle_name.trim(),
                        identity.last_name.trim(),
                    ]
                    .into_iter()
                    .filter(|p| !p.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ");
                }
                if !remove_fields.is_empty() {
                    item.fields.retain(|existing| {
                        !remove_fields
                            .iter()
                            .any(|rm| existing.name.eq_ignore_ascii_case(rm))
                    });
                }
                for field in upsert_fields {
                    if let Some(existing) = item
                        .fields
                        .iter_mut()
                        .find(|f| f.name.eq_ignore_ascii_case(&field.name))
                    {
                        existing.name = field.name;
                        existing.value = field.value;
                        existing.kind = field.kind;
                    } else {
                        item.fields.push(field);
                    }
                }
                return Some(item.title.clone());
            }
            name.map(str::to_string)
        } else {
            let name = name.unwrap_or("unnamed").to_string();
            let mut item = crate::MockItem::default();
            item.can_edit = true;
            item.can_view_password = true;
            item.can_delete = true;
            item.can_restore = true;
            item.id = item_id_for_state;
            item.title = name.clone();
            item.category = match cipher_type_str.as_str() {
                "note" | "secure_note" | "securenote" => crate::ItemCategory::SecureNote,
                "card" => crate::ItemCategory::Card,
                "identity" => crate::ItemCategory::Identity,
                _ => crate::ItemCategory::Login,
            };
            item.username = username;
            item.password = password;
            item.totp = totp.filter(|value| !value.is_empty());
            item.notes = notes;
            item.uris = uris_replacement.unwrap_or_default();
            if let Some(value) = folder.filter(|v| !v.is_empty()) {
                let resolved_name = state
                    .folders
                    .iter()
                    .find(|f| f.id == value)
                    .map(|f| f.name.clone())
                    .unwrap_or_else(|| value.clone());
                item.folder_id = Some(value);
                item.folder = Some(resolved_name);
            }
            item.favorite = favorite.unwrap_or(false);
            item.fields = upsert_fields;
            if let Some(card_obj) = card_patch.as_ref().and_then(Value::as_object) {
                item.card = Some(crate::MockCard {
                    cardholder_name: card_obj
                        .get("cardholderName")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    brand: card_obj
                        .get("brand")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    number: card_obj
                        .get("number")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    exp_month: card_obj
                        .get("expMonth")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    exp_year: card_obj
                        .get("expYear")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    code: card_obj
                        .get("code")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                });
            }
            if let Some(id_obj) = identity_patch.as_ref().and_then(Value::as_object) {
                let s = |k: &str| {
                    id_obj
                        .get(k)
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string()
                };
                let title = s("title");
                let first_name = s("firstName");
                let middle_name = s("middleName");
                let last_name = s("lastName");
                let full_name = [
                    title.trim(),
                    first_name.trim(),
                    middle_name.trim(),
                    last_name.trim(),
                ]
                .into_iter()
                .filter(|p| !p.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
                item.identity = Some(crate::MockIdentity {
                    title,
                    first_name,
                    middle_name,
                    last_name,
                    full_name,
                    address1: s("address1"),
                    address2: s("address2"),
                    address3: s("address3"),
                    city: s("city"),
                    state: s("state"),
                    postal_code: s("postalCode"),
                    country: s("country"),
                    company: s("company"),
                    email: s("email"),
                    phone: s("phone"),
                    ssn: s("ssn"),
                    username: s("username"),
                    passport_number: s("passportNumber"),
                    license_number: s("licenseNumber"),
                });
            }
            state.items.push(item);
            Some(name)
        }
    });

    let receipt = json!({
        "ok": true,
        "outcome": outcome,
        "item": {
            "id": item_id,
            "name": name,
            "revisionDate": revision,
        }
    });
    map_mutation_response(Some(receipt), id.as_deref())
}

fn mock_delete(id: String, permanent: bool) -> CipherMutationOutcomeView {
    let id_owned = id.clone();
    crate::with_mock(|state| {
        if permanent {
            state.items.retain(|item| item.id != id_owned);
        } else if let Some(item) = state.items.iter_mut().find(|item| item.id == id_owned) {
            // A soft delete keeps the cipher and stamps the deletion time, the
            // way the daemon does: the row leaves the active list and becomes
            // restorable from the Trash.
            item.deleted_at = Some(MOCK_DELETED_AT.to_string());
        }
    });
    let receipt = json!({
        "ok": true,
        "outcome": if permanent { "deleted" } else { "deleted_needs_sync" },
        "item": {
            "id": id,
            "name": "mock-cipher",
            "permanent": permanent,
        }
    });
    map_mutation_response(Some(receipt), Some(id.as_str()))
}

/// Restores a trashed cipher in the seeded mock state.
///
/// The daemon refuses an id that is not trashed, so the mock must refuse it
/// too: a UI path that restores an active row would otherwise pass headless
/// tests and fail in the app. `trash_mutation_error` stands in for a daemon
/// rejection, and is surfaced verbatim.
fn mock_restore(id: String) -> CipherMutationOutcomeView {
    let applied = crate::with_mock(|state| {
        if let Some(error) = state.trash_mutation_error.clone() {
            return Err(error);
        }
        match state
            .items
            .iter_mut()
            .find(|item| item.id == id && !item.is_active())
        {
            Some(item) => {
                item.deleted_at = None;
                let title = item.title.clone();
                // A restored cipher leaves the Trash, so its details go too.
                state.trash_details.remove(&id);
                Ok(title)
            }
            None => Err(format!("Cipher '{id}' not found in trash.")),
        }
    });
    match applied {
        Ok(name) => map_mutation_response(
            Some(json!({
                "ok": true,
                "outcome": "restored",
                "item": {"id": id, "name": name},
            })),
            Some(id.as_str()),
        ),
        Err(error) => CipherMutationOutcomeView {
            ok: false,
            outcome: String::new(),
            id: Some(id),
            name: None,
            revision_date: None,
            error: Some(error),
        },
    }
}

/// Permanently deletes a trashed cipher in the seeded mock state.
///
/// The daemon refuses an id that is not trashed, so the mock must refuse it
/// too. `trash_mutation_error` stands in for a daemon rejection.
fn mock_delete_trash(id: String) -> CipherMutationOutcomeView {
    let applied = crate::with_mock(|state| {
        if let Some(error) = state.trash_mutation_error.clone() {
            return Err(error);
        }
        match state
            .items
            .iter()
            .position(|item| item.id == id && !item.is_active())
        {
            Some(idx) => {
                let name = state.items[idx].title.clone();
                state.items.remove(idx);
                // A purged cipher is gone, so its details go too.
                state.trash_details.remove(&id);
                Ok(name)
            }
            None => Err(format!("Cipher '{id}' not found in trash.")),
        }
    });
    match applied {
        Ok(name) => map_mutation_response(
            Some(json!({
                "ok": true,
                "outcome": "deleted",
                "permanent": true,
                "item": {"id": id, "name": name, "permanent": true},
            })),
            Some(id.as_str()),
        ),
        Err(error) => CipherMutationOutcomeView {
            ok: false,
            outcome: String::new(),
            id: Some(id),
            name: None,
            revision_date: None,
            error: Some(error),
        },
    }
}

fn mock_resolve_target(target: String) -> CipherTargetResolvedView {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return CipherTargetResolvedView {
            ok: false,
            item: None,
            candidates: Vec::new(),
            error: Some("Target cipher cannot be empty.".to_string()),
        };
    }
    crate::with_mock(|state| {
        // An exact id or name always wins, matching the CLI's resolution: only
        // when nothing matches exactly does a partial name open the menu.
        // Resolution is active-only, like the daemon's: a trashed cipher is
        // restorable from the Trash, not reachable by name from the vault.
        let exact: Vec<&MockItem> = state
            .active_items()
            .filter(|item| {
                item.id.eq_ignore_ascii_case(trimmed) || item.title.eq_ignore_ascii_case(trimmed)
            })
            .collect();
        let matches: Vec<&MockItem> = if exact.is_empty() {
            let needle = trimmed.to_lowercase();
            state
                .active_items()
                .filter(|item| item.title.to_lowercase().contains(&needle))
                .collect()
        } else {
            exact
        };
        if matches.len() == 1 {
            let item = matches[0];
            CipherTargetResolvedView {
                ok: true,
                item: Some(CipherTargetCandidateView {
                    id: item.id.clone(),
                    name: item.title.clone(),
                    type_name: match item.category {
                        crate::ItemCategory::SecureNote => "note".to_string(),
                        _ => "login".to_string(),
                    },
                    sub_title: None,
                    organization_id: item.organization.clone(),
                }),
                candidates: Vec::new(),
                error: None,
            }
        } else if matches.len() > 1 {
            CipherTargetResolvedView {
                ok: false,
                item: None,
                candidates: matches
                    .iter()
                    .map(|item| CipherTargetCandidateView {
                        id: item.id.clone(),
                        name: item.title.clone(),
                        type_name: match item.category {
                            crate::ItemCategory::SecureNote => "note".to_string(),
                            _ => "login".to_string(),
                        },
                        sub_title: None,
                        organization_id: item.organization.clone(),
                    })
                    .collect(),
                error: Some(format!(
                    "Multiple ciphers matched '{}'. Specify by ID or narrower name.",
                    trimmed
                )),
            }
        } else {
            CipherTargetResolvedView {
                ok: false,
                item: None,
                candidates: Vec::new(),
                error: Some(format!("Cipher '{}' not found in vault.", trimmed)),
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn uri_row(uri: &str, match_rule: Option<u32>) -> crate::LoginUriInput {
        crate::LoginUriInput {
            uri: uri.to_string(),
            match_rule,
        }
    }

    fn login_input() -> CipherMutationInput {
        CipherMutationInput {
            expected_revision: None,
            cipher_type: "login".to_string(),
            name: Some("GitHub".to_string()),
            username: Some("octocat".to_string()),
            password: Some("s3cret".to_string()),
            totp: None,
            notes: Some("work account".to_string()),
            uris: Some(vec![uri_row("https://github.com", None)]),
            folder_id: Some("folder-1".to_string()),
            favorite: Some(true),
            card: None,
            identity: None,
            fields: None,
            remove_fields: None,
        }
    }

    #[test]
    fn create_payload_carries_login_fields() {
        let payload = build_mutation_payload(&login_input(), None).expect("valid");
        assert_eq!(payload["action"], "cipher_create");
        assert_eq!(payload["cipher_type"], "login");
        assert_eq!(payload["name"], "GitHub");
        assert_eq!(payload["username"], "octocat");
        assert_eq!(payload["password"], "s3cret");
        assert_eq!(payload["login"]["uris"][0]["uri"], "https://github.com");
        assert_eq!(payload["folder_id"], "folder-1");
        assert_eq!(payload["favorite"], true);
    }

    #[test]
    fn create_payload_sends_every_uri_with_explicit_match_rule() {
        let mut input = login_input();
        input.uris = Some(vec![
            uri_row("https://github.com", None),
            uri_row("https://github.com/notifications", Some(3)),
            uri_row("   ", Some(1)),
        ]);
        let payload = build_mutation_payload(&input, None).expect("valid");
        let uris = payload["login"]["uris"].as_array().expect("uris array");
        assert_eq!(uris.len(), 2);
        assert_eq!(uris[0]["uri"], "https://github.com");
        assert!(uris[0]["match"].is_null());
        assert_eq!(uris[1]["uri"], "https://github.com/notifications");
        assert_eq!(uris[1]["match"], 3);
    }

    #[test]
    fn note_create_drops_login_fields() {
        let input = CipherMutationInput {
            expected_revision: None,
            cipher_type: "note".to_string(),
            name: Some("Recovery codes".to_string()),
            username: None,
            password: None,
            totp: None,
            notes: Some("keep these safe".to_string()),
            uris: None,
            folder_id: None,
            favorite: None,
            card: None,
            identity: None,
            fields: None,
            remove_fields: None,
        };
        let payload = build_mutation_payload(&input, None).expect("valid");
        assert_eq!(payload["cipher_type"], "note");
        assert!(payload.get("username").is_none());
        assert!(payload.get("password").is_none());
        assert!(payload.get("uri").is_none());
        assert!(payload.get("login").is_none());
        assert_eq!(payload["notes"], "keep these safe");
    }

    #[test]
    fn note_create_rejects_login_fields() {
        let mut input = login_input();
        input.cipher_type = "note".to_string();
        let error = build_mutation_payload(&input, None).expect_err("rejected");
        assert!(error.contains("login"));
    }

    #[test]
    fn name_is_required() {
        let mut input = login_input();
        input.name = Some("   ".to_string());
        assert!(build_mutation_payload(&input, None).is_err());
        input.name = None;
        assert!(build_mutation_payload(&input, None).is_err());
    }

    #[test]
    fn favorite_update_leaves_the_cipher_name_untouched() {
        let _guard = crate::test_state::lock();
        let created = mock_mutate(login_input(), None);
        let id = created.id.expect("created cipher ID");

        let mut input = CipherMutationInput {
            cipher_type: "login".to_string(),
            expected_revision: None,
            name: Some("   ".to_string()),
            username: None,
            password: None,
            totp: None,
            notes: None,
            uris: None,
            folder_id: None,
            favorite: Some(false),
            card: None,
            identity: None,
            fields: None,
            remove_fields: None,
        };
        assert!(build_mutation_payload(&input, Some(&id)).is_err());
        input.name = None;
        let payload = build_mutation_payload(&input, Some(&id)).expect("favorite update");
        assert!(payload.get("name").is_none());
        assert_eq!(payload["favorite"], false);

        let saved = mock_mutate(input, Some(id.clone()));
        assert!(saved.ok);
        assert_eq!(saved.name, created.name);
        crate::with_mock(|state| {
            let item = state
                .items
                .iter()
                .find(|item| item.id == id)
                .expect("cipher");
            assert_eq!(Some(&item.title), created.name.as_ref());
            assert!(!item.favorite);
        });
    }

    #[test]
    fn unsupported_type_is_rejected() {
        let mut input = login_input();
        input.cipher_type = "ssh".to_string();
        assert!(build_mutation_payload(&input, None).is_err());
    }

    #[test]
    fn card_and_identity_creates_send_full_nested_objects() {
        let card_input = CipherMutationInput {
            expected_revision: None,
            cipher_type: "card".to_string(),
            name: Some("Corp Visa".to_string()),
            username: None,
            password: None,
            totp: None,
            uris: None,
            notes: None,
            folder_id: None,
            favorite: None,
            card: Some(crate::CardMutationInput {
                cardholder_name: Some("Alex Rivera".to_string()),
                brand: Some("Visa".to_string()),
                number: Some("4111111111111111".to_string()),
                exp_month: Some("12".to_string()),
                exp_year: Some("2030".to_string()),
                code: Some("123".to_string()),
            }),
            identity: None,
            fields: None,
            remove_fields: None,
        };
        let card_payload = build_mutation_payload(&card_input, None).expect("card valid");
        assert_eq!(card_payload["cipher_type"], "card");
        assert_eq!(card_payload["card"]["cardholderName"], "Alex Rivera");
        assert_eq!(card_payload["card"]["code"], "123");
        assert!(card_payload.get("identity").is_none());

        let id_input = CipherMutationInput {
            expected_revision: None,
            cipher_type: "identity".to_string(),
            name: Some("Work Profile".to_string()),
            username: None,
            password: None,
            totp: None,
            uris: None,
            notes: None,
            folder_id: None,
            favorite: None,
            card: None,
            identity: Some(crate::IdentityMutationInput {
                title: Some("Dr".to_string()),
                first_name: Some("Alex".to_string()),
                address3: Some("Suite 400".to_string()),
                ..Default::default()
            }),
            fields: None,
            remove_fields: None,
        };
        let id_payload = build_mutation_payload(&id_input, None).expect("identity valid");
        assert_eq!(id_payload["cipher_type"], "identity");
        assert_eq!(id_payload["identity"]["title"], "Dr");
        assert_eq!(id_payload["identity"]["address3"], "Suite 400");
        assert_eq!(id_payload["identity"].as_object().unwrap().len(), 18);
        assert!(id_payload.get("card").is_none());
    }

    /// A favorite-only update must reach the daemon for every type.
    ///
    /// The daemon sets `favorite` before any type guard, so a card, identity or
    /// SSH key can be favorited; only the app's payload builder refused. The
    /// create arm still rejects these types, which
    /// `unsupported_type_is_rejected` keeps asserting.
    #[test]
    fn favorite_only_update_reaches_every_type() {
        for cipher_type in ["card", "identity", "ssh", "secureNote"] {
            let input = CipherMutationInput {
                expected_revision: None,
                cipher_type: cipher_type.to_string(),
                name: Some("Travel Card".to_string()),
                username: None,
                password: None,
                totp: None,
                notes: None,
                uris: None,
                folder_id: None,
                favorite: Some(true),
                card: None,
                identity: None,
                fields: None,
                remove_fields: None,
            };
            let payload = build_mutation_payload(&input, Some("id-1"))
                .unwrap_or_else(|error| panic!("{cipher_type} must accept a favorite: {error}"));
            assert_eq!(payload["action"], "cipher_update");
            assert_eq!(payload["favorite"], true);
            assert!(
                payload.get("cipher_type").is_none(),
                "an update must not declare a type: the daemon reads the stored one"
            );
        }
    }

    #[test]
    fn update_omits_unset_fields() {
        let input = CipherMutationInput {
            expected_revision: None,
            cipher_type: "login".to_string(),
            name: Some("Renamed".to_string()),
            username: None,
            password: None,
            totp: None,
            notes: None,
            uris: None,
            folder_id: None,
            favorite: None,
            card: None,
            identity: None,
            fields: None,
            remove_fields: None,
        };
        let payload = build_mutation_payload(&input, Some("id-1")).expect("valid");
        assert_eq!(payload["action"], "cipher_update");
        assert_eq!(payload["id"], "id-1");
        assert_eq!(payload["name"], "Renamed");
        assert!(payload.get("username").is_none());
        assert!(payload.get("password").is_none());
        assert!(payload.get("uri").is_none());
        assert!(payload.get("favorite").is_none());
    }

    #[test]
    fn update_keeps_cleared_fields() {
        let mut input = login_input();
        input.password = Some(String::new());
        let payload = build_mutation_payload(&input, Some("id-1")).expect("valid");
        assert_eq!(payload["password"], "");
    }

    #[test]
    fn update_replaces_whole_uri_list_with_explicit_match_rules() {
        let mut input = login_input();
        input.uris = Some(vec![
            uri_row("https://github.com", None),
            uri_row("https://github.com/notifications", Some(1)),
        ]);
        let payload = build_mutation_payload(&input, Some("id-1")).expect("valid");
        assert!(payload.get("uri").is_none());
        assert!(payload.get("login").is_none());
        let uris = payload["uris"].as_array().expect("uris array");
        assert_eq!(uris.len(), 2);
        assert_eq!(uris[0]["uri"], "https://github.com");
        assert!(uris[0]["match"].is_null());
        assert_eq!(uris[1]["uri"], "https://github.com/notifications");
        assert_eq!(uris[1]["match"], 1);
    }

    #[test]
    fn update_with_empty_uri_list_sends_empty_array_to_clear_websites() {
        let mut input = login_input();
        input.uris = Some(vec![]);
        let payload = build_mutation_payload(&input, Some("id-1")).expect("valid");
        assert_eq!(payload["uris"], json!([]));
    }

    #[test]
    fn payload_sends_field_values_verbatim() {
        let mut input = login_input();
        input.password = Some("  padded secret  ".to_string());
        input.notes = Some(" line one\nline two ".to_string());
        let payload = build_mutation_payload(&input, None).expect("valid");
        assert_eq!(payload["password"], "  padded secret  ");
        assert_eq!(payload["notes"], " line one\nline two ");
    }

    #[test]
    fn mutation_receipt_maps_the_item() {
        let receipt = json!({
            "ok": true,
            "outcome": "saved",
            "item": {"id": "id-1", "name": "GitHub", "revisionDate": "2026-11-10T00:00:00Z"}
        });
        let outcome = map_mutation_response(Some(receipt), None);
        assert!(outcome.ok);
        assert_eq!(outcome.outcome, "saved");
        assert_eq!(outcome.id.as_deref(), Some("id-1"));
        assert_eq!(outcome.name.as_deref(), Some("GitHub"));
        assert_eq!(
            outcome.revision_date.as_deref(),
            Some("2026-11-10T00:00:00Z")
        );
        assert!(outcome.error.is_none());
    }

    #[test]
    fn mutation_error_maps_the_message() {
        let receipt = json!({
            "ok": false,
            "outcome": "rejected",
            "error": "Unlock the vault before editing a cipher."
        });
        let outcome = map_mutation_response(Some(receipt), Some("id-1"));
        assert!(!outcome.ok);
        assert_eq!(outcome.id.as_deref(), Some("id-1"));
        assert_eq!(
            outcome.error.as_deref(),
            Some("Unlock the vault before editing a cipher.")
        );
    }

    #[test]
    fn missing_daemon_is_reported() {
        let outcome = map_mutation_response(None, Some("id-1"));
        assert!(!outcome.ok);
        assert_eq!(outcome.id.as_deref(), Some("id-1"));
        assert!(outcome.error.is_some());
    }

    #[test]
    fn candidate_view_maps_the_daemon_shape() {
        let value = json!({
            "id": "id-1",
            "name": "GitHub",
            "type": "login",
            "sub_title": "octocat",
            "organization_id": "org-1"
        });
        let candidate = candidate_from_value(&value).expect("candidate");
        assert_eq!(candidate.id, "id-1");
        assert_eq!(candidate.name, "GitHub");
        assert_eq!(candidate.type_name, "login");
        assert_eq!(candidate.sub_title.as_deref(), Some("octocat"));
        assert_eq!(candidate.organization_id.as_deref(), Some("org-1"));
    }

    #[test]
    fn candidate_without_id_is_ignored() {
        assert!(candidate_from_value(&json!({"name": "No id"})).is_none());
    }

    /// A favorite toggle is the one mutation the GUI sends with only a name and
    /// a flag, so it exercises the narrowest update path. Captured here so a
    /// later change to the payload builder cannot silently drop `favorite`.
    #[test]
    fn favorite_toggle_sends_only_name_and_favorite() {
        let input = CipherMutationInput {
            expected_revision: None,
            cipher_type: "login".to_string(),
            name: Some("GitHub".to_string()),
            username: None,
            password: None,
            totp: None,
            notes: None,
            uris: None,
            folder_id: None,
            favorite: Some(true),
            card: None,
            identity: None,
            fields: None,
            remove_fields: None,
        };
        let payload = build_mutation_payload(&input, Some("id-1")).expect("valid");
        assert_eq!(payload["action"], "cipher_update");
        assert_eq!(payload["id"], "id-1");
        assert_eq!(payload["name"], "GitHub");
        assert_eq!(payload["favorite"], true);
        assert!(payload.get("username").is_none());
        assert!(payload.get("password").is_none());
        assert!(payload.get("uri").is_none());
        assert!(payload.get("login").is_none());
        assert!(payload.get("notes").is_none());
        assert!(payload.get("folder_id").is_none());
    }

    #[test]
    fn real_restore_sends_the_daemon_action_and_maps_the_receipt() {
        let _guard = crate::test_state::lock();
        let _seam = crate::daemon::test_seam::set(|action: Value| {
            assert_eq!(
                action.get("action").and_then(Value::as_str),
                Some("cipher_restore"),
                "a restore is its own daemon action, not a permanent flag"
            );
            assert_eq!(action.get("id").and_then(Value::as_str), Some("id-1"));
            assert!(action.get("permanent").is_none());
            Some(json!({
                "ok": true,
                "outcome": "restored",
                "item": {"id": "id-1", "name": "Old GitHub"}
            }))
        });
        let outcome = InProcess.restore("id-1".to_string());
        assert!(outcome.ok);
        assert_eq!(outcome.outcome, "restored");
        assert_eq!(outcome.id.as_deref(), Some("id-1"));
        assert_eq!(outcome.name.as_deref(), Some("Old GitHub"));
    }

    #[test]
    fn real_restore_surfaces_the_daemon_error() {
        let _guard = crate::test_state::lock();
        let _seam = crate::daemon::test_seam::set(|_action: Value| {
            Some(json!({
                "ok": false,
                "outcome": "rejected",
                "error": "Unlock the vault before restoring a cipher."
            }))
        });
        let outcome = InProcess.restore("id-1".to_string());
        assert!(!outcome.ok);
        assert_eq!(
            outcome.error.as_deref(),
            Some("Unlock the vault before restoring a cipher.")
        );
    }

    #[test]
    fn create_payload_carries_totp_verbatim_and_omits_blank() {
        let mut with_seed = login_input();
        with_seed.totp = Some("JBSWY3DPEHPK3PXP".to_string());
        let payload = build_mutation_payload(&with_seed, None).expect("valid");
        assert_eq!(payload["totp"], "JBSWY3DPEHPK3PXP");

        let mut with_uri = login_input();
        let uri = "otpauth://totp/Example:user@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example";
        with_uri.totp = Some(uri.to_string());
        let uri_payload = build_mutation_payload(&with_uri, None).expect("valid");
        assert_eq!(uri_payload["totp"], uri);

        let mut blank = login_input();
        blank.totp = Some(String::new());
        let blank_payload = build_mutation_payload(&blank, None).expect("valid");
        assert!(blank_payload.get("totp").is_none());
    }

    #[test]
    fn note_create_rejects_totp() {
        let input = CipherMutationInput {
            expected_revision: None,
            cipher_type: "note".to_string(),
            name: Some("Recovery codes".to_string()),
            username: None,
            password: None,
            totp: Some("JBSWY3DPEHPK3PXP".to_string()),
            notes: None,
            uris: None,
            folder_id: None,
            favorite: None,
            card: None,
            identity: None,
            fields: None,
            remove_fields: None,
        };
        let error = build_mutation_payload(&input, None).expect_err("rejected");
        assert!(error.contains("login"));
    }

    #[test]
    fn update_payload_handles_totp_keep_replace_and_clear() {
        let mut keep = login_input();
        keep.totp = None;
        let keep_payload = build_mutation_payload(&keep, Some("id-1")).expect("valid");
        assert!(keep_payload.get("totp").is_none());

        let mut replace = login_input();
        replace.totp = Some("JBSWY3DPEHPK3PXP".to_string());
        let replace_payload = build_mutation_payload(&replace, Some("id-1")).expect("valid");
        assert_eq!(replace_payload["totp"], "JBSWY3DPEHPK3PXP");

        let mut clear = login_input();
        clear.totp = Some(String::new());
        let clear_payload = build_mutation_payload(&clear, Some("id-1")).expect("valid");
        assert_eq!(clear_payload["totp"], "");
    }

    #[test]
    fn mock_mutate_validates_replaces_keeps_and_clears_totp() {
        let _guard = crate::test_state::lock();
        crate::with_mock(|state| {
            state.items.clear();
        });

        let mut bad = login_input();
        bad.totp = Some("otpauth-migration://offline?data=abc".to_string());
        let rejected = mock_mutate(bad, None);
        assert!(!rejected.ok);
        let expected_err =
            omawarden::totp::validate_totp_seed("otpauth-migration://offline?data=abc")
                .expect_err("daemon rejects migration uri");
        assert_eq!(rejected.error.as_deref(), Some(expected_err.as_str()));

        let mut created_input = login_input();
        created_input.totp = Some("JBSWY3DPEHPK3PXP".to_string());
        let created = mock_mutate(created_input, None);
        assert!(created.ok);
        let id = created.id.expect("id");
        crate::with_mock(|state| {
            let item = state.items.iter().find(|i| i.id == id).expect("stored");
            assert_eq!(item.totp.as_deref(), Some("JBSWY3DPEHPK3PXP"));
        });

        // Blank/None update keeps stored seed.
        let mut keep_input = login_input();
        keep_input.totp = None;
        assert!(mock_mutate(keep_input, Some(id.clone())).ok);
        crate::with_mock(|state| {
            let item = state.items.iter().find(|i| i.id == id).expect("stored");
            assert_eq!(item.totp.as_deref(), Some("JBSWY3DPEHPK3PXP"));
        });

        // Empty string update clears stored seed.
        let mut clear_input = login_input();
        clear_input.totp = Some(String::new());
        assert!(mock_mutate(clear_input, Some(id.clone())).ok);
        crate::with_mock(|state| {
            let item = state.items.iter().find(|i| i.id == id).expect("stored");
            assert!(item.totp.is_none());
        });
    }

    #[test]
    fn custom_fields_create_rename_and_remove_round_trip() {
        let _guard = crate::test_state::lock();
        crate::with_mock(|state| {
            state.items.clear();
        });

        let mut create_input = login_input();
        create_input.fields = Some(vec![
            crate::CustomFieldInput {
                name: "Region".to_string(),
                value: "us-east-1".to_string(),
                kind: "text".to_string(),
            },
            crate::CustomFieldInput {
                name: "API Key".to_string(),
                value: "secret-123".to_string(),
                kind: "hidden".to_string(),
            },
            crate::CustomFieldInput {
                name: "MFA Enabled".to_string(),
                value: "true".to_string(),
                kind: "boolean".to_string(),
            },
        ]);
        let payload = build_mutation_payload(&create_input, None).expect("create payload");
        assert_eq!(payload["fields"].as_array().unwrap().len(), 3);
        assert_eq!(payload["fields"][0]["type"], 0);
        assert_eq!(payload["fields"][1]["type"], 1);
        assert_eq!(payload["fields"][2]["type"], 2);

        let created = mock_mutate(create_input, None);
        assert!(created.ok);
        let id = created.id.expect("id");

        // Seed a linked field on the stored item to confirm untouched linked fields stay intact.
        crate::with_mock(|state| {
            let item = state.items.iter_mut().find(|i| i.id == id).unwrap();
            item.fields.push(crate::MockField {
                name: "Linked User".to_string(),
                value: "100".to_string(),
                kind: "linked".to_string(),
            });
        });

        // Rename "Region" -> "AWS Region" and delete "API Key".
        let mut update_input = login_input();
        update_input.remove_fields = Some(vec!["Region".to_string(), "API Key".to_string()]);
        update_input.fields = Some(vec![crate::CustomFieldInput {
            name: "AWS Region".to_string(),
            value: "ap-northeast-1".to_string(),
            kind: "text".to_string(),
        }]);
        let update_payload =
            build_mutation_payload(&update_input, Some(&id)).expect("update payload");
        assert_eq!(update_payload["remove_fields"].as_array().unwrap().len(), 2);
        assert_eq!(update_payload["fields"].as_array().unwrap().len(), 1);

        let updated = mock_mutate(update_input, Some(id.clone()));
        assert!(updated.ok);
        crate::with_mock(|state| {
            let item = state.items.iter().find(|i| i.id == id).unwrap();
            let names: Vec<&str> = item.fields.iter().map(|f| f.name.as_str()).collect();
            assert_eq!(names, vec!["MFA Enabled", "Linked User", "AWS Region"]);
            assert_eq!(item.fields[2].value, "ap-northeast-1");
        });
    }
}
