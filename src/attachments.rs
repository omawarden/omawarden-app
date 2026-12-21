//! Attachments: previewing, saving, cleaning up, and opening decrypted files.
//!
//! [`AttachmentsEngine`] is the seam. [`InProcess`] talks to the engine's
//! attachment layer and the daemon; [`Mock`] answers from the seeded items.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::diagnostics::{LogLevel, push_log};
use crate::host::{Host, open_with};
use crate::{AttachmentOutcomeView, MockState, daemon, expand_home, load_config, with_mock};

/// The attachment capabilities the bridge exposes.
pub(crate) trait AttachmentsEngine {
    /// Previews or opens an attachment.
    fn open(&self, cipher_id: String, attachment_id: String, mode: String)
    -> AttachmentOutcomeView;

    /// Removes temporary decrypted previews, all of them when no id is given.
    fn clean_previews(&self, cipher_id: Option<String>) -> bool;

    /// Downloads an attachment to `destination`.
    fn save(
        &self,
        cipher_id: String,
        attachment_id: String,
        destination: String,
    ) -> AttachmentOutcomeView;

    /// Opens a decrypted preview in the system viewer.
    fn open_path(&self, path: String) -> bool;
}

/// The real adapter: the engine's attachment layer and the daemon.
pub(crate) struct InProcess;

impl AttachmentsEngine for InProcess {
    fn open(
        &self,
        cipher_id: String,
        attachment_id: String,
        mode: String,
    ) -> AttachmentOutcomeView {
        real_open_attachment(cipher_id, attachment_id, mode)
    }

    fn clean_previews(&self, cipher_id: Option<String>) -> bool {
        real_clean_attachment_previews(cipher_id)
    }

    fn save(
        &self,
        cipher_id: String,
        attachment_id: String,
        destination: String,
    ) -> AttachmentOutcomeView {
        real_save_attachment(cipher_id, attachment_id, destination)
    }

    fn open_path(&self, path: String) -> bool {
        real_open_attachment_path(path)
    }
}

/// The mock adapter: the seeded mock items.
pub(crate) struct Mock;

impl AttachmentsEngine for Mock {
    fn open(
        &self,
        cipher_id: String,
        attachment_id: String,
        mode: String,
    ) -> AttachmentOutcomeView {
        with_mock(|state| mock_open_attachment(state, cipher_id, attachment_id, mode))
    }

    fn clean_previews(&self, cipher_id: Option<String>) -> bool {
        with_mock(|state| mock_clean_attachment_previews(state, cipher_id))
    }

    fn save(
        &self,
        cipher_id: String,
        attachment_id: String,
        destination: String,
    ) -> AttachmentOutcomeView {
        with_mock(|state| mock_save_attachment(state, cipher_id, attachment_id, destination))
    }

    fn open_path(&self, path: String) -> bool {
        with_mock(|state| mock_open_attachment_path(state, path))
    }
}

/// Reads an image attachment into a `data:` URL the image element can show.
///
/// The decrypted file lives outside the app's own assets, so it cannot be
/// referenced as an `asset:` or remote URL; a data URL also needs no network
/// grant.
fn attachment_image_data_url(path: Option<&str>, filename: Option<&str>) -> Option<String> {
    const MAX_PREVIEW_BYTES: u64 = 16 * 1024 * 1024;
    let path = path?;
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_PREVIEW_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let extension = filename
        .and_then(|name| name.rsplit('.').next())
        .unwrap_or_default()
        .to_lowercase();
    let mime = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        _ => "application/octet-stream",
    };
    use base64::Engine as _;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

fn attachment_error(message: impl Into<String>) -> AttachmentOutcomeView {
    AttachmentOutcomeView {
        ok: false,
        path: None,
        filename: None,
        is_image: false,
        is_text: false,
        text_content: None,
        preview_data_url: None,
        size: 0,
        error: Some(message.into()),
    }
}

fn check_attachment_download_ping(ping: Option<&Value>) -> Result<(), AttachmentOutcomeView> {
    let unlocked = ping
        .and_then(|value| value.get("unlocked"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !unlocked {
        return Err(attachment_error(
            "Unlock the vault before opening attachments.",
        ));
    }
    let supports_download = ping.is_some_and(|value| {
        omawarden::daemon::ping_has_capability(
            value,
            omawarden::daemon::CAPABILITY_ATTACHMENT_DOWNLOAD,
        )
    });
    if !supports_download {
        return Err(attachment_error(
            "The connected daemon does not advertise the 'attachment_download' capability. Select an updated daemon in Settings → Engine and restart the running omawarden daemon.",
        ));
    }
    Ok(())
}

fn require_unlocked_attachment_download_daemon() -> Result<(), AttachmentOutcomeView> {
    let ping = daemon(json!({ "action": "ping", "touch": false }));
    check_attachment_download_ping(ping.as_ref())
}

fn real_open_attachment(
    cipher_id: String,
    attachment_id: String,
    mode: String,
) -> AttachmentOutcomeView {
    let config = load_config();
    // `get_attachment` checks capabilities and may attempt to restart a stale
    // standalone daemon. Verify unlocked state and `attachment_download` here
    // first so an external daemon mismatch fails closed cleanly without
    // spawning the nsh host as a daemon.
    if let Err(outcome) = require_unlocked_attachment_download_daemon() {
        return outcome;
    }
    let filename = daemon(json!({ "action": "get_item", "query": cipher_id, "touch": false }))
        .and_then(|value| {
            value
                .get("item")
                .and_then(|item| item.get("attachments"))
                .and_then(|attachments| attachments.as_array())
                .and_then(|attachments| {
                    attachments.iter().find(|attachment| {
                        attachment.get("id").and_then(|value| value.as_str())
                            == Some(attachment_id.as_str())
                    })
                })
                .and_then(|attachment| attachment.get("fileName"))
                .and_then(|value| value.as_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "attachment".to_string());
    // `"open"` and `"preview"` both land in the engine's preview root; only the
    // second shows it inline. The engine stopped spawning an opener in its #437,
    // so opening is this app's step now, below, through the same allow-list
    // `open_path` uses.
    let is_preview = mode == "preview";
    let response = omawarden::attachment::get_attachment(
        &cipher_id,
        &attachment_id,
        &filename,
        Some(&config.download_dir),
        is_preview || mode == "open",
        None,
        None,
    );
    if mode == "open"
        && response.ok
        && let Some(path) = response.path.clone()
    {
        real_open_attachment_path(path);
    }
    let is_image = response.is_image.unwrap_or(false);
    let preview_data_url = if is_preview && is_image {
        attachment_image_data_url(response.path.as_deref(), response.filename.as_deref())
    } else {
        None
    };
    AttachmentOutcomeView {
        ok: response.ok,
        path: response.path,
        filename: response.filename,
        is_image,
        is_text: response.is_text.unwrap_or(false),
        text_content: response.text_content,
        preview_data_url,
        size: response.size.unwrap_or(0),
        error: response.error,
    }
}

fn mock_open_attachment(
    state: &mut MockState,
    cipher_id: String,
    attachment_id: String,
    _mode: String,
) -> AttachmentOutcomeView {
    let attachment = state
        .items
        .iter()
        .find(|item| item.id == cipher_id)
        .and_then(|item| {
            item.attachments
                .iter()
                .find(|attachment| attachment.id == attachment_id)
        });
    match attachment {
        Some(attachment) => {
            let is_image = matches!(
                attachment
                    .filename
                    .rsplit('.')
                    .next()
                    .unwrap_or_default()
                    .to_lowercase()
                    .as_str(),
                "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg"
            );
            let is_text = matches!(
                attachment
                    .filename
                    .rsplit('.')
                    .next()
                    .unwrap_or_default()
                    .to_lowercase()
                    .as_str(),
                "txt" | "md" | "json" | "log" | "csv"
            );
            AttachmentOutcomeView {
                ok: true,
                path: Some(format!("/run/user/1000/omawarden/{}", attachment.filename)),
                filename: Some(attachment.filename.clone()),
                is_image,
                is_text,
                text_content: if is_text {
                    Some("Mock attachment preview".to_string())
                } else {
                    None
                },
                preview_data_url: if is_image {
                    Some(
                        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
                            .to_string(),
                    )
                } else {
                    None
                },
                size: attachment.size,
                error: None,
            }
        }
        None => AttachmentOutcomeView {
            ok: false,
            path: None,
            filename: None,
            is_image: false,
            is_text: false,
            text_content: None,
            preview_data_url: None,
            size: 0,
            error: Some("Attachment not found.".to_string()),
        },
    }
}

fn real_clean_attachment_previews(cipher_id: Option<String>) -> bool {
    omawarden::attachment::clean_previews(cipher_id.as_deref()).is_ok()
}

fn mock_clean_attachment_previews(_state: &mut MockState, _cipher_id: Option<String>) -> bool {
    true
}

fn real_save_attachment(
    cipher_id: String,
    attachment_id: String,
    destination: String,
) -> AttachmentOutcomeView {
    let destination = PathBuf::from(destination.trim());
    if destination.as_os_str().is_empty() || !destination.is_absolute() {
        return AttachmentOutcomeView {
            ok: false,
            path: None,
            filename: None,
            is_image: false,
            is_text: false,
            text_content: None,
            preview_data_url: None,
            size: 0,
            error: Some("Choose an absolute destination path.".to_string()),
        };
    }
    let directory = destination
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    if !directory.is_dir() {
        return AttachmentOutcomeView {
            ok: false,
            path: None,
            filename: None,
            is_image: false,
            is_text: false,
            text_content: None,
            preview_data_url: None,
            size: 0,
            error: Some("The destination folder does not exist.".to_string()),
        };
    }
    if let Err(outcome) = require_unlocked_attachment_download_daemon() {
        return outcome;
    }
    let filename = daemon(json!({ "action": "get_item", "query": cipher_id, "touch": false }))
        .and_then(|value| {
            value
                .get("item")
                .and_then(|item| item.get("attachments"))
                .and_then(|attachments| attachments.as_array())
                .and_then(|attachments| {
                    attachments.iter().find(|attachment| {
                        attachment.get("id").and_then(Value::as_str) == Some(attachment_id.as_str())
                    })
                })
                .and_then(|attachment| attachment.get("fileName"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| "attachment".to_string());
    let response = omawarden::attachment::get_attachment(
        &cipher_id,
        &attachment_id,
        &filename,
        directory.to_str(),
        false,
        None,
        None,
    );
    if !response.ok {
        return AttachmentOutcomeView {
            ok: false,
            path: None,
            filename: response.filename,
            is_image: false,
            is_text: false,
            text_content: None,
            preview_data_url: None,
            size: response.size.unwrap_or(0),
            error: response.error,
        };
    }
    let source = response.path.clone().map(PathBuf::from);
    if let Some(source) = source {
        if source != destination {
            if let Err(error) = std::fs::rename(&source, &destination) {
                return AttachmentOutcomeView {
                    ok: false,
                    path: None,
                    filename: response.filename,
                    is_image: false,
                    is_text: false,
                    text_content: None,
                    preview_data_url: None,
                    size: response.size.unwrap_or(0),
                    error: Some(format!("Could not write the attachment: {error}")),
                };
            }
        }
    }
    // The destination is deliberately not logged: an absolute path is a
    // private detail, and the Diagnostic Report excludes local filenames.
    push_log(LogLevel::Info, "app:attachments", "attachment saved");
    AttachmentOutcomeView {
        ok: true,
        path: Some(destination.display().to_string()),
        filename: response.filename,
        is_image: response.is_image.unwrap_or(false),
        is_text: response.is_text.unwrap_or(false),
        text_content: None,
        preview_data_url: None,
        size: response.size.unwrap_or(0),
        error: None,
    }
}

fn mock_save_attachment(
    state: &mut MockState,
    cipher_id: String,
    attachment_id: String,
    destination: String,
) -> AttachmentOutcomeView {
    let attachment = state
        .items
        .iter()
        .find(|item| item.id == cipher_id)
        .and_then(|item| {
            item.attachments
                .iter()
                .find(|entry| entry.id == attachment_id)
        });
    match attachment {
        Some(attachment) => AttachmentOutcomeView {
            ok: true,
            path: Some(destination.clone()),
            filename: Some(attachment.filename.clone()),
            is_image: false,
            is_text: false,
            text_content: None,
            preview_data_url: None,
            size: attachment.size,
            error: None,
        },
        None => AttachmentOutcomeView {
            ok: false,
            path: None,
            filename: None,
            is_image: false,
            is_text: false,
            text_content: None,
            preview_data_url: None,
            size: 0,
            error: Some("Attachment not found.".to_string()),
        },
    }
}

fn real_open_attachment_path(path: String) -> bool {
    let candidate = Path::new(path.trim());
    let preview_root = engine_preview_root();
    // The engine's default download directory is the literal `~/Downloads`
    // (`config.rs`'s `DEFAULT_DOWNLOAD_DIR`), so it has to be expanded before
    // the allow-list sees it: `Path::starts_with` never matches an absolute
    // candidate against a path whose first component is `~`, which made the
    // download arm refuse every file on a default install.
    let download = expand_home(&load_config().download_dir);
    if !candidate.is_file() || !attachment_openable(candidate, &preview_root, &download) {
        return false;
    }
    open_with(Host::current(), candidate.as_os_str())
}

/// The directory the engine writes decrypted previews into.
///
/// The engine builds this from its own runtime directory and a private
/// `preview_root()`, which it does not export, so the subdirectory is repeated
/// here and moves with it. The runtime directory is the engine's for the same
/// reason: it is what the daemon actually writes under, and re-deriving it from
/// `XDG_RUNTIME_DIR` with a `/tmp` fallback is how the old guard came to name a
/// directory nothing ever wrote to.
fn engine_preview_root() -> PathBuf {
    omawarden::daemon::get_runtime_dir().join("omarchy-bitwarden/scoped-attachments")
}

/// Decides whether `candidate` is a file the app may hand to the opener.
///
/// The allow-list is where the engine really writes decrypted previews plus the
/// user's download directory. Everything else is refused, so a stale path from
/// an older session cannot make the app open an arbitrary file. The decision is
/// a pure function of the three paths, so it is testable without a filesystem.
fn attachment_openable(candidate: &Path, preview_root: &Path, download_dir: &Path) -> bool {
    if !candidate.is_absolute() {
        return false;
    }
    let fits = |root: &Path| !root.as_os_str().is_empty() && candidate.starts_with(root);
    fits(preview_root) || fits(download_dir)
}

fn mock_open_attachment_path(_state: &mut MockState, _path: String) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn preview_root() -> PathBuf {
        PathBuf::from("/run/user/1000/omarchy-bitwarden/scoped-attachments")
    }

    fn download_dir() -> PathBuf {
        PathBuf::from("/home/user/Downloads")
    }

    fn openable(candidate: &str) -> bool {
        attachment_openable(Path::new(candidate), &preview_root(), &download_dir())
    }

    #[test]
    fn a_preview_inside_the_engine_root_is_openable() {
        assert!(openable(
            "/run/user/1000/omarchy-bitwarden/scoped-attachments/slot/item/attachment/report.pdf"
        ));
    }

    #[test]
    fn a_file_in_the_download_directory_is_openable() {
        assert!(openable("/home/user/Downloads/report.pdf"));
    }

    #[test]
    fn a_sibling_directory_that_shares_a_prefix_is_refused() {
        assert!(!openable("/home/user/Downloads-backup/report.pdf"));
        assert!(!openable(
            "/run/user/1000/omarchy-bitwarden/scoped-attachments-old/report.pdf"
        ));
    }

    #[test]
    fn a_relative_path_is_refused() {
        assert!(!openable("report.pdf"));
        assert!(!openable("./report.pdf"));
    }

    #[test]
    fn the_old_wrong_runtime_subdirectory_is_refused() {
        // The guard used to name `<runtime>/omawarden`, which is not where the
        // engine writes; pinning the defect keeps it from coming back.
        assert!(!openable("/run/user/1000/omawarden/report.pdf"));
        assert!(!openable("/tmp/omawarden/report.pdf"));
    }

    #[test]
    fn a_path_outside_every_allowed_root_is_refused() {
        assert!(!openable("/etc/passwd"));
        assert!(!openable("/home/user/Documents/report.pdf"));
    }

    #[test]
    fn an_empty_download_directory_does_not_allow_everything() {
        assert!(!attachment_openable(
            Path::new("/etc/passwd"),
            &preview_root(),
            Path::new("")
        ));
    }

    /// The engine's default is the literal `~/Downloads`, and the wiring has to
    /// expand it before the allow-list sees it.
    ///
    /// The old code passed `PathBuf::from(load_config().download_dir)` straight
    /// through, so on a default install the download root was the *relative*
    /// path `~/Downloads` and `starts_with` could never match an absolute
    /// candidate. Every test here fed an already-expanded `/home/user/Downloads`
    /// and so missed it. This one starts from the string the engine really
    /// returns.
    #[test]
    fn the_engines_tilde_default_is_expanded_before_the_allow_list_sees_it() {
        let raw = "~/Downloads";
        let home = std::env::var("HOME").unwrap_or_else(|_| "/home/user".to_string());
        let candidate = PathBuf::from(&home).join("Downloads").join("report.pdf");

        // Pinned: the unexpanded value refuses the file, which is the defect.
        assert!(!attachment_openable(
            &candidate,
            &preview_root(),
            Path::new(raw)
        ));

        // The wiring expands it first, and then the arm works.
        let expanded = expand_home(raw);
        assert!(expanded.is_absolute());
        assert!(attachment_openable(&candidate, &preview_root(), &expanded));
    }

    #[test]
    fn attachment_download_ping_gate_requires_unlocked_vault_and_capability() {
        let locked = check_attachment_download_ping(Some(&json!({
            "unlocked": false,
            "capabilities": ["attachment_download"]
        })))
        .expect_err("locked vault must fail closed");
        assert!(locked.error.unwrap_or_default().contains("Unlock"));

        let missing_cap = check_attachment_download_ping(Some(&json!({
            "unlocked": true,
            "capabilities": ["shared_lock_epoch", "vault_get"]
        })))
        .expect_err("missing attachment_download capability must fail closed");
        let msg = missing_cap.error.unwrap_or_default();
        assert!(msg.contains("attachment_download"), "{msg}");
        assert!(msg.contains("Settings → Engine"), "{msg}");

        assert!(
            check_attachment_download_ping(Some(&json!({
                "unlocked": true,
                "capabilities": ["shared_lock_epoch", "attachment_download"]
            })))
            .is_ok()
        );
    }
}
