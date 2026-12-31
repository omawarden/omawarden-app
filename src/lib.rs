//! The app's Rust code: what `App.tsx` imports from `omawarden-app/native`.
//!
//! The [`OmawardenBridge`] module is the only seam between the TSX UI and the
//! Omawarden Rust engine. It talks to the daemon over its Unix socket for
//! stateful vault operations, calls the stateless `omawarden` library
//! functions in-process, runs authentication through `omawarden::auth` after
//! starting the daemon in this process, and keeps an in-memory mock mode so the
//! headless UI tests never touch the real keyring, config, clipboard or daemon
//! socket.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use nsh_core::prelude::*;
use serde_json::Value;

mod attachments;
mod auth;
mod cipher_mutation;
mod clipboard;
mod config;
mod daemon;
mod daemon_source;
mod diagnostics;
mod engine;
mod fido2;
mod format;
mod generator;
mod host;
mod inspector;
mod keychain;
mod platform;
mod polkit;
mod projection;
mod settings;
mod ssh;
mod system_auth;
mod types;
mod ui_prefs;
mod vault;

pub use daemon_source::{
    DaemonCandidateView, DaemonCapabilitiesView, DaemonSourceMode, DaemonSourceUpdateInput,
    DaemonSourceView,
};
pub use settings::{
    QuickUnlockStatusView, SettingsSnapshotView, SettingsUpdateInput, SettingsView,
};
pub use ui_prefs::{UiPrefsUpdateInput, UiPrefsView};

/// Pins Linux rendering to one lightweight GPU driver before GTK or `wgpu`
/// initializes.
///
/// This block is attribute-gated rather than routed through [`host::Host`], and
/// it is the one exception to the "platform differences are values" rule: it is
/// not a behaviour difference between two hosts but linker plumbing. An
/// `.init_array` entry only exists in an ELF image, and the environment it sets
/// (`GSK_RENDERER`, `WGPU_BACKEND=vulkan`) is actively wrong on a host without
/// Mesa. Keeping the gate means a Mach-O build links no such constructor at
/// all, instead of running a no-op one whose section name only happens to be
/// ignored. Everything that decides *what the app does* per platform lives in
/// [`host::Host`].
///
/// GTK4 defaults to Vulkan, which on hybrid systems loads both `amdvlkpro64.so`
/// and `libvulkan_radeon.so` plus large anonymous GPU arenas. `GSK_RENDERER=ngl`
/// keeps GTK on OpenGL, `WGPU_BACKEND=vulkan` stops `wgpu` from initializing
/// both Vulkan and GL/EGL, and pinning the Vulkan ICD and EGL vendor library to
/// Mesa keeps the proprietary NVIDIA and AMD PRO stacks out of the process. A
/// value the user already set is respected.
#[cfg(target_os = "linux")]
fn configure_linux_renderer() {
    set_env_if_unset("GSK_RENDERER", "ngl");
    set_env_if_unset("WGPU_BACKEND", "vulkan");
    set_env_if_unset("WGPU_POWER_PREFERENCE", "low_power");
    if std::env::var_os("VK_DRIVER_FILES").is_none()
        && std::env::var_os("VK_ICD_FILENAMES").is_none()
    {
        const MESA_ICDS: [&str; 4] = [
            "/usr/share/vulkan/icd.d/radeon_icd.x86_64.json",
            "/usr/share/vulkan/icd.d/radeon_icd.json",
            "/usr/share/vulkan/icd.d/intel_icd.x86_64.json",
            "/usr/share/vulkan/icd.d/intel_icd.json",
        ];
        if let Some(path) = MESA_ICDS
            .iter()
            .find(|path| std::path::Path::new(path).is_file())
        {
            // SAFETY: the constructor runs before GTK starts and before the
            // process creates threads; `boot()` calls it on the UI thread.
            unsafe {
                std::env::set_var("VK_DRIVER_FILES", path);
                std::env::set_var("VK_ICD_FILENAMES", path);
            }
        }
    }
    if std::env::var_os("__EGL_VENDOR_LIBRARY_FILENAMES").is_none() {
        let mesa = "/usr/share/glvnd/egl_vendor.d/50_mesa.json";
        if std::path::Path::new(mesa).is_file() {
            // SAFETY: see above.
            unsafe {
                std::env::set_var("__EGL_VENDOR_LIBRARY_FILENAMES", mesa);
            }
        }
    }
}

/// Sets an environment variable when the process has not already set it.
#[cfg(target_os = "linux")]
fn set_env_if_unset(name: &str, value: &str) {
    if std::env::var_os(name).is_none() {
        // SAFETY: callers run before GTK starts and before the process creates
        // threads, or on the UI thread inside `boot()`.
        unsafe {
            std::env::set_var(name, value);
        }
    }
}

/// C constructor entry point that runs before `nsh_linux_host::main()`.
#[cfg(target_os = "linux")]
extern "C" fn init_linux_renderer() {
    configure_linux_renderer();
}

#[cfg(target_os = "linux")]
#[used]
#[unsafe(link_section = ".init_array")]
static INIT_LINUX_RENDERER: extern "C" fn() = init_linux_renderer;

/// The crate's UI set (`nsh.json` `"rust"`).
#[native_module("omawarden-app/native")]
fn native(registry: &mut Registry) {
    registry.module::<OmawardenBridge>();
}

pub use types::*;

pub(crate) use config::{config_manager, load_config, sanitize_server_url, validate_server_url};
pub(crate) use daemon::daemon;

pub(crate) use format::{
    format_card_number_for, format_expiration, format_size, mask_card_number_for, mask_secret,
};

// ---------------------------------------------------------------------------
// Mock state
// ---------------------------------------------------------------------------

/// A card as seeded by a test.
#[derive(Clone, Debug, Default)]
pub(crate) struct MockCard {
    pub(crate) cardholder_name: String,
    pub(crate) brand: String,
    pub(crate) number: String,
    pub(crate) exp_month: String,
    pub(crate) exp_year: String,
    pub(crate) code: String,
}

/// An identity as seeded by a test.
#[derive(Clone, Debug, Default)]
pub(crate) struct MockIdentity {
    pub(crate) title: String,
    pub(crate) first_name: String,
    pub(crate) middle_name: String,
    pub(crate) last_name: String,
    pub(crate) full_name: String,
    pub(crate) username: String,
    pub(crate) company: String,
    pub(crate) email: String,
    pub(crate) phone: String,
    pub(crate) ssn: String,
    pub(crate) passport_number: String,
    pub(crate) license_number: String,
    pub(crate) address1: String,
    pub(crate) address2: String,
    pub(crate) address3: String,
    pub(crate) city: String,
    pub(crate) state: String,
    pub(crate) postal_code: String,
    pub(crate) country: String,
}

/// An SSH key as seeded by a test.
#[derive(Clone, Debug, Default)]
struct MockSsh {
    key_type: String,
    fingerprint: String,
    public_key: String,
    private_key: String,
}

/// A custom field as seeded by a test.
#[derive(Clone, Debug)]
pub(crate) struct MockField {
    pub(crate) name: String,
    pub(crate) value: String,
    pub(crate) kind: String,
}

/// A cipher as seeded by a test.
///
/// `pub(crate)` so the mutation seam can push items back into the mock vault
/// during headless tests without reaching for the daemon socket.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct MockUri {
    pub(crate) uri: String,
    pub(crate) match_rule: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct MockFolder {
    pub(crate) id: String,
    pub(crate) name: String,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct MockItem {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) category: ItemCategory,
    pub(crate) username: Option<String>,
    pub(crate) password: Option<String>,
    pub(crate) totp: Option<String>,
    pub(crate) notes: Option<String>,
    pub(crate) uris: Vec<MockUri>,
    pub(crate) favorite: bool,
    pub(crate) folder: Option<String>,
    pub(crate) folder_id: Option<String>,
    pub(crate) organization: Option<String>,
    pub(crate) organization_id: Option<String>,
    pub(crate) collection_ids: Vec<String>,
    pub(crate) can_edit: bool,
    pub(crate) can_view_password: bool,
    pub(crate) can_delete: bool,
    pub(crate) can_restore: bool,
    /// When the cipher was moved to the Trash; `None` while it is active.
    pub(crate) deleted_at: Option<String>,
    pub(crate) card: Option<MockCard>,
    pub(crate) identity: Option<MockIdentity>,
    ssh: Option<MockSsh>,
    pub(crate) fields: Vec<MockField>,
    attachments: Vec<AttachmentView>,
    password_history: Vec<PasswordHistoryEntryView>,
    reprompt: u32,
    totp_remaining: Option<u32>,
    totp_period: Option<u32>,
}

impl Default for ItemCategory {
    fn default() -> Self {
        ItemCategory::Login
    }
}

/// The settings a test seeds.
#[derive(Clone, Debug)]
pub(crate) struct MockSettings {
    server_url: String,
    identity_url: String,
    download_dir: String,
    auto_lock_minutes: i64,
    clipboard_clear_seconds: i64,
    email: String,
    remember_email: bool,
    check_updates: bool,
    show_website_icons: bool,
    remember_last_search: bool,
    max_attachment_size_mb: u64,
    ssh_agent_enabled: bool,
    ssh_agent_confirm: SshAgentPolicy,
    quick_unlock: bool,
    client_cert_path: String,
    client_key_path: String,
}

impl Default for MockSettings {
    fn default() -> Self {
        Self {
            server_url: "https://vault.bitwarden.com".to_string(),
            identity_url: String::new(),
            download_dir: "~/Downloads".to_string(),
            auto_lock_minutes: 15,
            clipboard_clear_seconds: 30,
            email: "user@example.com".to_string(),
            remember_email: true,
            check_updates: true,
            show_website_icons: true,
            remember_last_search: false,
            max_attachment_size_mb: 500,
            ssh_agent_enabled: false,
            ssh_agent_confirm: SshAgentPolicy::FirstUse,
            quick_unlock: true,
            client_cert_path: String::new(),
            client_key_path: String::new(),
        }
    }
}

/// The in-memory state of mock mode.
#[derive(Clone, Debug)]
pub(crate) struct MockState {
    enabled: bool,
    phase: AppPhase,
    email: String,
    server_url: String,
    identity_url: Option<String>,
    quick_unlock_ready: bool,
    dependencies_missing: Vec<String>,
    package_installer_available: bool,
    pub(crate) polkit_policy_registered: bool,
    pub(crate) polkit_bundled_policy: bool,
    pub(crate) polkit_register_error: Option<String>,
    pub(crate) macos_system_auth_available: Option<bool>,
    pub(crate) macos_system_auth_reason: Option<String>,
    pub(crate) quick_unlock_outcome: Option<String>,
    pub(crate) quick_unlock_strikes: u32,
    pub(crate) keychain_readiness: Option<KeychainReadinessStateView>,
    pub(crate) keychain_os_status: Option<i32>,
    pub(crate) keychain_detail: Option<String>,
    pub(crate) keychain_unlock_result: Option<KeychainReadinessStateView>,
    two_factor_required: bool,
    two_factor: Option<TwoFactorChallengeView>,
    items: Vec<MockItem>,
    ssh_prompt: Option<SshPromptView>,
    settings: MockSettings,
    ui_prefs: UiPrefsView,
    /// The daemon source the mock reports, and the candidates it lists.
    daemon_source: crate::daemon_source::DaemonSource,
    /// The host the mock pretends to run on.
    ///
    /// Defaults to the host this binary was compiled for, so a mock view is the
    /// real view unless a test says otherwise. Pinning it lets the UI suite
    /// assert one platform's rows on any machine: without it, the dependency
    /// tests described the host they happened to run on, and a macOS build ran
    /// the Linux expectations against macOS rows.
    host: crate::host::Host,
    daemon_candidates: Vec<DaemonCandidateView>,
    update_available: bool,
    last_sync: Option<String>,
    error: Option<String>,
    /// A sync failure the mock reports while keeping the unlocked view.
    sync_error: Option<String>,
    /// Whether the mock daemon answers; `false` exercises the offline branch.
    daemon_online: bool,
    /// How many mock ticks have been answered, so a test can see the timer stop.
    daemon_ticks: u32,
    /// How many Trash reads the mock has served, so a test can see the lazy load.
    trash_queries: u32,
    /// The ciphers the last Trash read carried, keyed by id.
    ///
    /// Mirrors the real adapter's detail map: a trashed cipher is inspectable
    /// only once the Trash has been read this session, because the list reply
    /// is the only channel that carries one.
    trash_details: HashMap<String, MockItem>,
    /// A daemon rejection for a Trash mutation, surfaced verbatim. Tests seed
    /// it through `trashMutationError` to exercise the failure path in the UI.
    trash_mutation_error: Option<String>,
    filter: VaultFilterInput,
    selected_cipher_id: Option<String>,
    master_password: String,
    /// The mock Log Viewer ring, fed by the same Log Pipeline events as the
    /// real in-process ring so headless tests exercise the whole path.
    logs: Vec<String>,
    /// When set, `query` serves this frozen list instead of `items`, modelling
    /// the daemon's `list` cache: a cipher mutation does not invalidate it, and
    /// only a sync refreshes it. Tests that assert the UI updates without a
    /// sync enable it via `staleListCache`.
    list_cache: Option<Vec<MockItem>>,
    /// Whether `configure_mock_state` should seed `list_cache` from the items.
    stale_list_cache: bool,
    /// Items the next successful sync replaces the vault with, modelling a
    /// change that arrived on the server.
    sync_items: Option<Vec<MockItem>>,
    /// Optional reduced daemon capability list for testing older-daemon branches.
    pub(crate) capabilities: Option<Vec<String>>,
    /// Real folders seeded by tests (each carrying an engine folder id).
    pub(crate) folders: Vec<MockFolder>,
    /// Real organizations and collections seeded by tests.
    pub(crate) organizations: Vec<OrganizationView>,
    pub(crate) collections: Vec<CollectionView>,
}

impl MockState {
    /// Records a Log Pipeline line in the mock Log Viewer ring.
    pub(crate) fn record_log(
        &mut self,
        level: crate::diagnostics::LogLevel,
        source: &str,
        message: &str,
    ) {
        self.logs
            .push(crate::diagnostics::format_log_line(level, source, message));
        while self.logs.len() > crate::diagnostics::LOG_RING_CAPACITY {
            self.logs.remove(0);
        }
    }
}

impl Default for VaultFilterInput {
    fn default() -> Self {
        Self {
            search: String::new(),
            category: ItemCategory::All,
            scope_id: None,
            folder_id: None,
        }
    }
}

impl Default for MockState {
    fn default() -> Self {
        Self {
            enabled: false,
            phase: AppPhase::Login,
            email: String::new(),
            server_url: "https://vault.bitwarden.com".to_string(),
            identity_url: None,
            quick_unlock_ready: false,
            dependencies_missing: Vec::new(),
            package_installer_available: true,
            polkit_policy_registered: true,
            polkit_bundled_policy: true,
            polkit_register_error: None,
            macos_system_auth_available: None,
            macos_system_auth_reason: None,
            quick_unlock_outcome: None,
            quick_unlock_strikes: 0,
            keychain_readiness: None,
            keychain_os_status: None,
            keychain_detail: None,
            keychain_unlock_result: None,
            two_factor_required: false,
            two_factor: None,
            items: Vec::new(),
            ssh_prompt: None,
            settings: MockSettings::default(),
            ui_prefs: UiPrefsView::default(),
            daemon_source: crate::daemon_source::DaemonSource::default(),
            host: crate::host::Host::current(),
            daemon_candidates: Vec::new(),
            update_available: false,
            last_sync: None,
            error: None,
            sync_error: None,
            daemon_online: true,
            daemon_ticks: 0,
            trash_queries: 0,
            trash_details: HashMap::new(),
            trash_mutation_error: None,
            filter: VaultFilterInput::default(),
            selected_cipher_id: None,
            master_password: "correct horse battery staple".to_string(),
            logs: Vec::new(),
            list_cache: None,
            stale_list_cache: false,
            sync_items: None,
            capabilities: None,
            folders: Vec::new(),
            organizations: Vec::new(),
            collections: Vec::new(),
        }
    }
}

/// The process-wide mock state.
static MOCK: OnceLock<Mutex<MockState>> = OnceLock::new();

/// The mock state, creating it on first use.
fn mock_state() -> &'static Mutex<MockState> {
    MOCK.get_or_init(|| Mutex::new(MockState::default()))
}

/// Runs `f` with the locked mock state.
pub(crate) fn with_mock<T>(f: impl FnOnce(&mut MockState) -> T) -> T {
    let mut guard = mock_state()
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    f(&mut guard)
}

/// Parses a string field from JSON.
fn json_string(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|field| field.as_str())
        .map(str::to_string)
}

/// Parses a boolean field from JSON with a default.
fn json_bool(value: &Value, key: &str, default: bool) -> bool {
    value
        .get(key)
        .and_then(|field| field.as_bool())
        .unwrap_or(default)
}

/// Parses an integer field from JSON.
fn json_u32(value: &Value, key: &str) -> Option<u32> {
    value
        .get(key)
        .and_then(|field| field.as_u64())
        .map(|number| number as u32)
}

/// Parses an item category.
fn parse_category(raw: &str) -> ItemCategory {
    match raw {
        "card" => ItemCategory::Card,
        "identity" => ItemCategory::Identity,
        "secureNote" | "secure_note" | "note" => ItemCategory::SecureNote,
        "sshKey" | "ssh_key" | "ssh" => ItemCategory::SshKey,
        "all" => ItemCategory::All,
        _ => ItemCategory::Login,
    }
}

impl MockItem {
    /// Whether the cipher is still in the active vault.
    ///
    /// A trashed item is hidden exactly as the daemon's active `list` hides
    /// it: not in the snapshot, not inspectable, not copyable, no TOTP. Only
    /// the Trash view reads `items` directly.
    pub(crate) fn is_active(&self) -> bool {
        self.deleted_at.is_none()
    }

    /// Builds a mock cipher from a JSON object.
    fn from_json(value: &Value) -> Self {
        let category = parse_category(
            value
                .get("category")
                .and_then(|v| v.as_str())
                .unwrap_or("login"),
        );
        let mut item = Self {
            id: json_string(value, "id").unwrap_or_else(|| "mock-item".to_string()),
            title: json_string(value, "title")
                .or_else(|| json_string(value, "name"))
                .unwrap_or_else(|| "Untitled".to_string()),
            category,
            username: json_string(value, "username"),
            password: json_string(value, "password"),
            totp: json_string(value, "totp"),
            notes: json_string(value, "notes"),
            uris: value
                .get("uris")
                .and_then(|v| v.as_array())
                .map(|array| {
                    array
                        .iter()
                        .filter_map(|entry| {
                            if let Some(raw) = entry.as_str() {
                                Some(MockUri {
                                    uri: raw.to_string(),
                                    match_rule: None,
                                })
                            } else {
                                let uri = json_string(entry, "uri")?;
                                let match_rule = entry
                                    .get("match")
                                    .or_else(|| entry.get("matchRule"))
                                    .and_then(Value::as_u64)
                                    .map(|value| value as u32);
                                Some(MockUri { uri, match_rule })
                            }
                        })
                        .collect()
                })
                .unwrap_or_default(),
            favorite: json_bool(value, "favorite", false),
            folder: json_string(value, "folder"),
            folder_id: json_string(value, "folderId").or_else(|| json_string(value, "folder_id")),
            organization: json_string(value, "organization"),
            organization_id: json_string(value, "organizationId")
                .or_else(|| json_string(value, "organization_id")),
            collection_ids: value
                .get("collectionIds")
                .or_else(|| value.get("collection_ids"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default(),
            can_edit: json_bool(value, "edit", json_bool(value, "canEdit", true)),
            can_view_password: json_bool(
                value,
                "viewPassword",
                json_bool(
                    value,
                    "view_password",
                    json_bool(value, "canViewPassword", true),
                ),
            ),
            can_delete: json_bool(value, "canDelete", json_bool(value, "can_delete", true)),
            can_restore: json_bool(value, "canRestore", json_bool(value, "can_restore", true)),
            deleted_at: json_string(value, "deletedAt"),
            reprompt: value.get("reprompt").and_then(Value::as_u64).unwrap_or(0) as u32,
            totp_remaining: value
                .get("totpRemaining")
                .and_then(Value::as_u64)
                .map(|value| value as u32),
            totp_period: value
                .get("totpPeriod")
                .and_then(Value::as_u64)
                .map(|value| value as u32),
            ..Default::default()
        };
        if let Some(card) = value.get("card") {
            item.card = Some(MockCard {
                cardholder_name: json_string(card, "cardholderName").unwrap_or_default(),
                brand: json_string(card, "brand").unwrap_or_default(),
                number: json_string(card, "number").unwrap_or_default(),
                exp_month: json_string(card, "expMonth").unwrap_or_default(),
                exp_year: json_string(card, "expYear").unwrap_or_default(),
                code: json_string(card, "code").unwrap_or_default(),
            });
        }
        if let Some(identity) = value.get("identity") {
            item.identity = Some(MockIdentity {
                title: json_string(identity, "title").unwrap_or_default(),
                first_name: json_string(identity, "firstName").unwrap_or_default(),
                middle_name: json_string(identity, "middleName").unwrap_or_default(),
                last_name: json_string(identity, "lastName").unwrap_or_default(),
                full_name: json_string(identity, "fullName").unwrap_or_default(),
                username: json_string(identity, "username").unwrap_or_default(),
                company: json_string(identity, "company").unwrap_or_default(),
                email: json_string(identity, "email").unwrap_or_default(),
                phone: json_string(identity, "phone").unwrap_or_default(),
                ssn: json_string(identity, "ssn").unwrap_or_default(),
                passport_number: json_string(identity, "passportNumber").unwrap_or_default(),
                license_number: json_string(identity, "licenseNumber").unwrap_or_default(),
                address1: json_string(identity, "address1").unwrap_or_default(),
                address2: json_string(identity, "address2").unwrap_or_default(),
                address3: json_string(identity, "address3").unwrap_or_default(),
                city: json_string(identity, "city").unwrap_or_default(),
                state: json_string(identity, "state").unwrap_or_default(),
                postal_code: json_string(identity, "postalCode").unwrap_or_default(),
                country: json_string(identity, "country").unwrap_or_default(),
            });
        }
        if let Some(ssh) = value.get("ssh") {
            item.ssh = Some(MockSsh {
                key_type: json_string(ssh, "keyType").unwrap_or_else(|| "ED25519".to_string()),
                fingerprint: json_string(ssh, "fingerprint").unwrap_or_default(),
                public_key: json_string(ssh, "publicKey").unwrap_or_default(),
                private_key: json_string(ssh, "privateKey").unwrap_or_default(),
            });
        }
        if let Some(fields) = value.get("fields").and_then(|v| v.as_array()) {
            item.fields = fields
                .iter()
                .map(|field| MockField {
                    name: json_string(field, "name").unwrap_or_default(),
                    value: json_string(field, "value").unwrap_or_default(),
                    kind: json_string(field, "kind").unwrap_or_else(|| "text".to_string()),
                })
                .collect();
        }
        if let Some(attachments) = value.get("attachments").and_then(|v| v.as_array()) {
            item.attachments = attachments
                .iter()
                .map(|attachment| {
                    let size = attachment.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                    AttachmentView {
                        id: json_string(attachment, "id").unwrap_or_default(),
                        filename: json_string(attachment, "filename").unwrap_or_default(),
                        size,
                        size_label: format_size(size),
                    }
                })
                .collect();
        }
        if let Some(history) = value.get("passwordHistory").and_then(|v| v.as_array()) {
            item.password_history = history
                .iter()
                .map(|entry| PasswordHistoryEntryView {
                    password: json_string(entry, "password").unwrap_or_default(),
                    changed_at: json_string(entry, "changedAt").unwrap_or_default(),
                })
                .collect();
        }
        item
    }

    /// The row for the list.
    fn row(&self) -> CipherRowView {
        let subtitle = match self.category {
            ItemCategory::Login => self.username.clone().unwrap_or_default(),
            ItemCategory::Card => self
                .card
                .as_ref()
                .map(|card| {
                    if card.brand.is_empty() {
                        mask_card_number_for(&card.number, "")
                    } else {
                        card.brand.clone()
                    }
                })
                .unwrap_or_default(),
            ItemCategory::Identity => self
                .identity
                .as_ref()
                .map(|identity| identity.full_name.clone())
                .unwrap_or_default(),
            ItemCategory::SshKey => self
                .ssh
                .as_ref()
                .map(|ssh| ssh.key_type.clone())
                .unwrap_or_else(|| "SSH".to_string()),
            ItemCategory::SecureNote => "Secure Note".to_string(),
            ItemCategory::All => String::new(),
        };
        CipherRowView {
            id: self.id.clone(),
            title: self.title.clone(),
            subtitle,
            category: self.category,
            favorite: self.favorite,
            attachment_count: self.attachments.len() as u32,
            organization: self.organization.clone(),
            organization_id: self.organization_id.clone(),
            collection_ids: if self.collection_ids.is_empty() {
                None
            } else {
                Some(self.collection_ids.clone())
            },
            folder: self.folder.clone(),
            folder_id: self.folder_id.clone(),
            has_totp: self.totp.as_deref().is_some_and(|seed| !seed.is_empty()),
            has_password_history: !self.password_history.is_empty(),
            uris: self.uris.iter().map(|entry| entry.uri.clone()).collect(),
            reprompt: self.reprompt,
            card_brand: self.card.as_ref().map(|card| card.brand.clone()),
            card_mask: self
                .card
                .as_ref()
                .map(|card| mask_card_number_for(&card.number, &card.brand)),
            deleted_at: self.deleted_at.clone(),
        }
    }
}

impl MockState {
    /// The items the active vault can see.
    pub(crate) fn active_items(&self) -> impl Iterator<Item = &MockItem> {
        self.items.iter().filter(|item| item.is_active())
    }

    /// The active item with `id`.
    pub(crate) fn active_item(&self, id: &str) -> Option<&MockItem> {
        self.active_items().find(|item| item.id == id)
    }

    /// The soft-deleted item with `id`, once the Trash has been read.
    ///
    /// The real adapter reads these out of the detail map the list reply fills;
    /// the mock keeps the same map, so "a trashed cipher is inspectable only
    /// after the Trash has been read" holds in both.
    pub(crate) fn trashed_cipher(&self, id: &str) -> Option<&MockItem> {
        self.trash_details.get(id)
    }

    /// Adds a type-5 SSH item to the seeded vault, the way a real save does.
    ///
    /// The headless tests drive create/import → save → inspect, so the saved
    /// item has to be readable back out of the mock vault; without this the
    /// tests would have to seed the item themselves and the save path's effect
    /// on the list would go untested.
    pub(crate) fn push_ssh_item(
        &mut self,
        id: &str,
        title: &str,
        key_type: &str,
        fingerprint: &str,
        public_key: &str,
        private_key: &str,
    ) {
        let mut item = MockItem::default();
        item.id = id.to_string();
        item.title = title.to_string();
        item.category = ItemCategory::SshKey;
        item.ssh = Some(MockSsh {
            key_type: key_type.to_string(),
            fingerprint: fingerprint.to_string(),
            public_key: public_key.to_string(),
            private_key: private_key.to_string(),
        });
        self.items.push(item);
    }

    /// The snapshot `query` returns: the frozen list cache when the stale-list
    /// seam is on, else the live items.
    fn query_snapshot(&self) -> VaultSnapshotView {
        match &self.list_cache {
            Some(cache) => self.snapshot_with_rows(
                cache
                    .iter()
                    .filter(|item| item.is_active())
                    .map(MockItem::row)
                    .collect(),
            ),
            None => self.snapshot(),
        }
    }

    /// The current snapshot.
    fn snapshot(&self) -> VaultSnapshotView {
        self.snapshot_with_rows(self.active_items().map(MockItem::row).collect())
    }

    /// The snapshot for an arbitrary row set, used by the stale-list seam.
    fn snapshot_with_rows(&self, rows: Vec<CipherRowView>) -> VaultSnapshotView {
        projection::build_snapshot(
            self.phase,
            self.email.clone(),
            sanitize_server_url(&self.server_url),
            self.identity_url.as_deref().map(sanitize_server_url),
            self.quick_unlock_ready,
            self.two_factor.clone(),
            self.error.clone(),
            rows,
            &self.filter,
            self.last_sync.clone(),
            self.selected_cipher_id.clone(),
            self.ssh_prompt.clone(),
            Some(env!("CARGO_PKG_VERSION").to_string()),
        )
    }
}

/// Applies a test's JSON state to the mock.
fn configure_mock_from_json(state: &mut MockState, value: &Value) {
    if let Some(phase) = value.get("phase").and_then(|v| v.as_str()) {
        state.phase = match phase {
            "dependencyCheck" | "dependency_check" | "dependencies" => AppPhase::DependencyCheck,
            "login" => AppPhase::Login,
            "twoFactor" | "two_factor" | "2fa" => AppPhase::TwoFactor,
            "locked" => AppPhase::Locked,
            "unlocked" => AppPhase::Unlocked,
            _ => state.phase,
        };
    }
    if let Some(email) = json_string(value, "email") {
        state.email = email;
        state.settings.email = state.email.clone();
    }
    if let Some(server_url) =
        json_string(value, "serverUrl").or_else(|| json_string(value, "server_url"))
    {
        state.server_url = server_url.clone();
        state.settings.server_url = server_url;
    }
    if let Some(identity_url) =
        json_string(value, "identityUrl").or_else(|| json_string(value, "identity_url"))
    {
        state.identity_url = if identity_url.is_empty() {
            None
        } else {
            Some(identity_url.clone())
        };
        state.settings.identity_url = identity_url;
    }
    state.quick_unlock_ready = json_bool(value, "quickUnlockReady", state.quick_unlock_ready);
    state.two_factor_required = json_bool(value, "twoFactorRequired", state.two_factor_required);
    state.update_available = json_bool(value, "updateAvailable", state.update_available);
    state.daemon_online = json_bool(value, "daemonOnline", state.daemon_online);
    state.stale_list_cache = json_bool(value, "staleListCache", state.stale_list_cache);
    if let Some(password) = json_string(value, "masterPassword") {
        state.master_password = password;
    }
    state.last_sync = json_string(value, "lastSync").or(state.last_sync.clone());
    if let Some(caps) = value.get("capabilities").and_then(Value::as_array) {
        state.capabilities = Some(
            caps.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect(),
        );
    } else if value.get("capabilities").is_some_and(Value::is_null) {
        state.capabilities = None;
    }
    if let Some(folders) = value.get("folders").and_then(Value::as_array) {
        state.folders = folders
            .iter()
            .filter_map(|entry| {
                let id = json_string(entry, "id")?;
                let name = json_string(entry, "name")?;
                Some(MockFolder { id, name })
            })
            .collect();
    }
    if let Some(orgs) = value.get("organizations").and_then(Value::as_array) {
        state.organizations = orgs
            .iter()
            .filter_map(|entry| {
                Some(OrganizationView {
                    id: json_string(entry, "id")?,
                    name: json_string(entry, "name")?,
                })
            })
            .collect();
    }
    if let Some(cols) = value.get("collections").and_then(Value::as_array) {
        state.collections = cols
            .iter()
            .filter_map(|entry| {
                Some(CollectionView {
                    id: json_string(entry, "id")?,
                    organization_id: json_string(entry, "organizationId")
                        .or_else(|| json_string(entry, "organization_id"))?,
                    name: json_string(entry, "name")?,
                })
            })
            .collect();
    }
    crate::daemon_source::invalidate_capabilities_cache();
    state.error = json_string(value, "error");
    state.sync_error = json_string(value, "syncError");
    state.trash_mutation_error = json_string(value, "trashMutationError");
    if let Some(logs) = value.get("logs").and_then(|v| v.as_array()) {
        state.logs = logs
            .iter()
            .filter_map(|entry| entry.as_str().map(str::to_string))
            .collect();
    }
    if let Some(host) = json_string(value, "host") {
        state.host = match host.as_str() {
            "macos" => crate::host::Host::MacOs,
            "linux" => crate::host::Host::Linux,
            other => panic!("mock host must be \"linux\" or \"macos\", not {other:?}"),
        };
    }
    if let Some(missing) = value.get("dependenciesMissing").and_then(|v| v.as_array()) {
        state.dependencies_missing = missing
            .iter()
            .filter_map(|entry| entry.as_str().map(str::to_string))
            .collect();
    }
    if let Some(available) = value
        .get("packageInstallerAvailable")
        .and_then(Value::as_bool)
    {
        state.package_installer_available = available;
    }
    if let Some(registered) = value
        .get("polkitPolicyRegistered")
        .and_then(|v| v.as_bool())
    {
        state.polkit_policy_registered = registered;
    }
    if let Some(bundled) = value.get("polkitBundledPolicy").and_then(|v| v.as_bool()) {
        state.polkit_bundled_policy = bundled;
    }
    state.polkit_register_error = json_string(value, "polkitRegisterError");
    if let Some(available) = value
        .get("macosSystemAuthAvailable")
        .and_then(|v| v.as_bool())
    {
        state.macos_system_auth_available = Some(available);
    }
    state.macos_system_auth_reason = json_string(value, "macosSystemAuthReason");
    state.quick_unlock_outcome = json_string(value, "quickUnlockOutcome");
    state.quick_unlock_strikes = 0;
    if let Some(readiness) = json_string(value, "keychainReadiness") {
        state.keychain_readiness = crate::keychain::parse_state(&readiness);
    }
    if let Some(status) = value.get("keychainOsStatus").and_then(|v| v.as_i64()) {
        state.keychain_os_status = i32::try_from(status).ok();
    }
    state.keychain_detail = json_string(value, "keychainDetail");
    if let Some(unlock_result) = json_string(value, "keychainUnlockResult") {
        state.keychain_unlock_result = crate::keychain::parse_state(&unlock_result);
    }
    if let Some(two_factor) = value.get("twoFactor") {
        // Providers go through the same constructor the real path uses, so a
        // host-dependent field cannot be overridden here and derived there.
        // A test may still name which provider ids the server offered.
        let providers = two_factor
            .get("providers")
            .and_then(|v| v.as_array())
            .map(|array| {
                array
                    .iter()
                    .map(|provider| {
                        crate::auth::two_factor_provider_view(
                            json_u32(provider, "id").unwrap_or(0) as i32,
                            state.host,
                        )
                    })
                    .collect()
            })
            .unwrap_or_else(|| default_two_factor_providers_for(state.host));
        state.two_factor = Some(TwoFactorChallengeView {
            email: json_string(two_factor, "email").unwrap_or_else(|| state.email.clone()),
            providers,
            selected_provider: json_u32(two_factor, "selectedProvider").unwrap_or(0),
            fido2_status: json_string(two_factor, "fido2Status"),
            fido2_unsupported: auth::fido2_unsupported(state.host),
            new_device: json_bool(two_factor, "newDevice", false),
        });
    }
    if let Some(prompt) = value.get("sshPrompt") {
        state.ssh_prompt = Some(SshPromptView {
            id: json_u32(prompt, "id").unwrap_or(1),
            title: json_string(prompt, "title").unwrap_or_else(|| "Sign a Git commit?".to_string()),
            action: json_string(prompt, "action")
                .unwrap_or_else(|| "SSH login as git@github.com".to_string()),
            key_name: json_string(prompt, "keyName").unwrap_or_else(|| "GitHub".to_string()),
            fingerprint: json_string(prompt, "fingerprint")
                .unwrap_or_else(|| "SHA256:mock".to_string()),
            client: json_string(prompt, "client").unwrap_or_else(|| "git (ssh)".to_string()),
            command: json_string(prompt, "command").unwrap_or_else(|| "git push".to_string()),
            forwarded: json_bool(prompt, "forwarded", false),
            remembered: json_bool(prompt, "remembered", true),
            remaining: json_u32(prompt, "remaining").unwrap_or(0),
        });
    }
    if let Some(items) = value.get("items").and_then(|v| v.as_array()) {
        state.items = items.iter().map(MockItem::from_json).collect();
    }
    if let Some(items) = value.get("syncItems").and_then(|v| v.as_array()) {
        state.sync_items = Some(items.iter().map(MockItem::from_json).collect());
    }
    if let Some(settings) = value.get("settings") {
        let mock = &mut state.settings;
        if let Some(v) = json_string(settings, "serverUrl") {
            mock.server_url = v;
        }
        if let Some(v) = json_string(settings, "identityUrl") {
            mock.identity_url = v;
        }
        if let Some(v) = json_string(settings, "downloadDir") {
            mock.download_dir = v;
        }
        if let Some(v) = settings.get("autoLockMinutes").and_then(|v| v.as_i64()) {
            mock.auto_lock_minutes = v;
        }
        if let Some(v) = settings
            .get("clipboardClearSeconds")
            .and_then(|v| v.as_i64())
        {
            mock.clipboard_clear_seconds = v;
        }
        if let Some(v) = json_string(settings, "email") {
            mock.email = v;
        }
        if let Some(v) = settings.get("rememberEmail").and_then(|v| v.as_bool()) {
            mock.remember_email = v;
        }
        if let Some(v) = settings.get("checkUpdates").and_then(|v| v.as_bool()) {
            mock.check_updates = v;
        }
        if let Some(v) = settings.get("showWebsiteIcons").and_then(|v| v.as_bool()) {
            mock.show_website_icons = v;
        }
        if let Some(v) = settings.get("rememberLastSearch").and_then(|v| v.as_bool()) {
            mock.remember_last_search = v;
        }
        if let Some(v) = settings.get("maxAttachmentSizeMb").and_then(|v| v.as_u64()) {
            mock.max_attachment_size_mb = v;
        }
        if let Some(v) = settings.get("sshAgentEnabled").and_then(|v| v.as_bool()) {
            mock.ssh_agent_enabled = v;
        }
        if let Some(v) = json_string(settings, "sshAgentConfirm") {
            mock.ssh_agent_confirm = match v.as_str() {
                "always" => SshAgentPolicy::Always,
                "never" => SshAgentPolicy::Never,
                _ => SshAgentPolicy::FirstUse,
            };
        }
        if let Some(v) = settings.get("quickUnlock").and_then(|v| v.as_bool()) {
            mock.quick_unlock = v;
        }
        if let Some(v) = json_string(settings, "clientCertPath") {
            mock.client_cert_path = v;
        }
        if let Some(v) = json_string(settings, "clientKeyPath") {
            mock.client_key_path = v;
        }
    }
    if let Some(ui_prefs) = value.get("uiPrefs") {
        crate::ui_prefs::apply_mock_json(&mut state.ui_prefs, ui_prefs);
    }
    crate::daemon_source::apply_mock_json(
        &mut state.daemon_source,
        &mut state.daemon_candidates,
        &value,
    );
}

/// The default two-factor provider list.
fn default_two_factor_providers() -> Vec<TwoFactorProviderView> {
    default_two_factor_providers_for(crate::host::Host::current())
}

/// The provider list for `host`.
///
/// One constructor, so a host-dependent field cannot be `true` in one place and
/// `false` in `auth::two_factor_provider_view`. The two lists drifted once
/// already, which is how macOS kept offering FIDO2 after the auth path knew
/// better.
fn default_two_factor_providers_for(host: crate::host::Host) -> Vec<TwoFactorProviderView> {
    [0, 1, 3, 7]
        .into_iter()
        .map(|id| crate::auth::two_factor_provider_view(id, host))
        .collect()
}

/// A simple action outcome.
#[derive(Clone, Debug, JsObject)]
pub struct ActionOutcomeView {
    /// Whether the action succeeded.
    pub ok: bool,
    /// A short message.
    pub message: String,
    /// The error, when it failed.
    pub error: Option<String>,
}

// ---------------------------------------------------------------------------
// Real (non-mock) helpers
// ---------------------------------------------------------------------------

/// Ensures an Omawarden daemon answers `ping`, letting the engine start one.
///
/// The daemon is a separate process, never hosted here: hosting it would tie
/// the vault session to the window and let one `stop` take the GUI down with
/// it. The app only ever acts as a client.
///
/// Which executable to launch comes from the `Daemon Source` setting, resolved
/// by [`crate::daemon_source`]: `OMA_DAEMON_BIN`, the stored source, a
/// development fallback, then `PATH`. A `system` or `custom` source that is
/// gone is a hard error — launching a different daemon instead would make the
/// setting a lie.
///
/// A daemon that already answers is kept, whichever build it comes from: the
/// engine pings before it resolves anything, and the protocol handshake judges
/// compatibility. A daemon this process did not start may be serving the
/// Overlay, so the app must never stop it to take the socket.
fn ensure_app_daemon_running() -> Result<(), String> {
    use omawarden::daemon::{
        DaemonClient, DaemonLaunchStrategy, DispatchError, ensure_daemon_running_with_strategy,
    };

    // A daemon that already answers keeps the socket. The source only decides
    // what to launch when it is silent, so the ping comes first: an unresolved
    // source must not turn a working daemon into a boot failure.
    match DaemonClient::new().ping() {
        Ok(_) => return Ok(()),
        Err(error @ DispatchError::IncompatibleProtocol { .. }) => {
            return Err(error.to_string());
        }
        Err(_) => {}
    }

    // An operator who disabled launching still gets to connect to a daemon that
    // is already there, but the app must not spawn one behind their back.
    if daemon_launch_disabled() {
        return ensure_daemon_running_with_strategy(&DaemonLaunchStrategy::Disabled)
            .map_err(|error| error.to_string());
    }

    let resolution = crate::daemon_source::resolve_live().map_err(|error| error.message())?;
    let strategy = DaemonLaunchStrategy::Explicit(resolution.path.clone());

    // `daemon_launch_strategy()` reads the process-global value before it reads
    // `OMA_DAEMON_BIN`. Setting the global while the variable is set would
    // silently beat what the operator asked for.
    if crate::daemon_source::env_daemon_bin().is_none() {
        omawarden::daemon::set_daemon_launch_strategy(strategy.clone());
    }

    ensure_daemon_running_with_strategy(&strategy).map_err(|error| error.to_string())
}

/// Whether `OMA_DAEMON_LAUNCH_STRATEGY` turns daemon launching off.
fn daemon_launch_disabled() -> bool {
    let Ok(value) = std::env::var("OMA_DAEMON_LAUNCH_STRATEGY") else {
        return false;
    };
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "disabled" | "none" | "off" | "false"
    )
}

// ---------------------------------------------------------------------------
// The native module
// ---------------------------------------------------------------------------

/// Builds the lightweight startup snapshot used when macOS Keychain Readiness
/// pauses boot on the Dependency Check gate before touching the daemon or auth.
fn startup_dependency_check_snapshot() -> VaultSnapshotView {
    let config = load_config();
    let filter = VaultFilterInput::default();
    projection::build_snapshot(
        AppPhase::DependencyCheck,
        config.email,
        sanitize_server_url(&config.server_url),
        config.identity_url.as_deref().map(sanitize_server_url),
        false,
        None,
        None,
        Vec::new(),
        &filter,
        None,
        None,
        None,
        None,
    )
}

/// Native bridge connecting the Omawarden NSH frontend to the omawarden Rust engine and daemon.
#[module]
pub struct OmawardenBridge;

#[module]
impl OmawardenBridge {
    /// Enable or disable deterministic in-memory mock mode for headless UI tests.
    pub fn set_mock_mode(enabled: bool) -> bool {
        with_mock(|state| {
            state.enabled = enabled;
            enabled
        })
    }

    /// Seed mock state (phase, quick unlock, dependencies, SSH prompt, items) for tests.
    pub fn configure_mock_state(state_json: String) -> VaultSnapshotView {
        with_mock(|state| {
            state.enabled = true;
            let mut fresh = MockState::default();
            fresh.enabled = true;
            match serde_json::from_str::<Value>(&state_json) {
                Ok(value) => configure_mock_from_json(&mut fresh, &value),
                Err(error) => fresh.error = Some(format!("Invalid mock state JSON: {error}")),
            }
            *state = fresh;
            if state.stale_list_cache {
                state.list_cache = Some(state.items.clone());
            }
            state.snapshot()
        })
    }

    /// Counts the mock ticks answered so far, so a test can see the timer stop.
    pub fn mock_daemon_ticks() -> u32 {
        with_mock(|state| state.daemon_ticks)
    }

    /// Counts the mock Trash reads, so a test can see the lazy-load rule.
    pub fn mock_trash_queries() -> u32 {
        with_mock(|state| state.trash_queries)
    }

    /// Initialize the app or handle an external summon payload (e.g. `{"view":"ssh-approval","id":1}`).
    pub fn boot(payload_json: Option<String>) -> VaultSnapshotView {
        #[cfg(target_os = "linux")]
        configure_linux_renderer();
        let payload = payload_json
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                if let Some(payload) = &payload {
                    let view = payload.get("view").and_then(|value| value.as_str());
                    if view == Some("ssh-approval") {
                        state.phase = AppPhase::Unlocked;
                        if state.ssh_prompt.is_none() {
                            state.ssh_prompt = Some(SshPromptView {
                                id: payload
                                    .get("id")
                                    .and_then(|value| value.as_u64())
                                    .unwrap_or(1) as u32,
                                title: "Sign a Git commit?".to_string(),
                                action: "SSH login as git@github.com".to_string(),
                                key_name: "GitHub".to_string(),
                                fingerprint: "SHA256:mock".to_string(),
                                client: "git (ssh)".to_string(),
                                command: "git push".to_string(),
                                forwarded: false,
                                remembered: true,
                                remaining: 0,
                            });
                        }
                    }
                }
                let mut snapshot = state.snapshot();
                let readiness = crate::keychain::mock_readiness(state);
                if crate::keychain::should_gate_startup(state.host, &readiness) {
                    snapshot.phase = AppPhase::DependencyCheck;
                }
                snapshot
            });
        }
        let readiness = engine::keychain().readiness();
        if crate::keychain::should_gate_startup(crate::host::Host::current(), &readiness) {
            return startup_dependency_check_snapshot();
        }
        vault::real_snapshot(VaultFilterInput::default())
    }

    /// Re-check this host's system dependencies (the daemon, plus libsecret, wl-clipboard, libfido2 and polkit on Linux).
    pub fn check_dependencies() -> DependencyStatusView {
        engine::diagnostics().dependencies()
    }

    /// Trigger macOS's native login Keychain unlock dialog in an interactive `Aqua` session.
    pub fn unlock_macos_keychain() -> KeychainReadinessView {
        engine::keychain().unlock()
    }

    /// Unlock the macOS login Keychain directly using the user's macOS login password
    /// (for non-interactive `Background` sessions where macOS forbids system prompts).
    pub fn unlock_macos_keychain_with_password(mut password: String) -> KeychainReadinessView {
        let outcome = engine::keychain().unlock_with_password(&password);
        password.clear();
        outcome
    }

    /// Check whether a pacman installer can be launched without running a full diagnostic.
    pub fn package_installer_available() -> bool {
        engine::diagnostics().installer_available()
    }

    /// Return true when a terminal launch request for these packages has been dispatched.
    pub fn install_missing_dependencies(packages: Vec<String>) -> bool {
        engine::diagnostics().install_missing(packages)
    }

    /// Register the bundled Polkit policy via `pkexec` into `/usr/local/share/polkit-1/actions/`.
    pub fn register_polkit_policy() -> ActionOutcomeView {
        engine::polkit().register_policy()
    }

    /// Returns the host-native label for the **Quick Unlock** button on the locked screen.
    pub fn quick_unlock_button_label() -> String {
        let host = if with_mock(|state| state.enabled) {
            with_mock(|state| state.host)
        } else {
            host::Host::current()
        };
        match host {
            host::Host::MacOs => "Unlock with Touch ID or Password".to_string(),
            host::Host::Linux => "Unlock with System Authentication".to_string(),
        }
    }

    /// Authenticate or unlock the vault (password, API key, 2FA, OTP, master password, quick unlock).
    /// Returns no snapshot when discovery is still stopping and no login was attempted.
    pub fn authenticate(mut input: AuthActionInput) -> Option<VaultSnapshotView> {
        // A password retry can initiate WebAuthn when the key is the sole provider.
        let may_assert = input.kind == AuthKind::Password
            || (input.kind == AuthKind::TwoFactor && input.provider == Some(7));
        if may_assert && !fido2::previous_probe_exited() {
            return None;
        }
        // A blank new-device code must reach the engine as `None`; `Some("")`
        // makes it skip the two-factor token and provider entirely, which is
        // what broke FIDO2 assertions after a successful key touch.
        input.new_device_otp = auth::normalize_optional_code(input.new_device_otp);
        Some(engine::auth().authenticate(input))
    }

    /// Asynchronously triggers **Quick Unlock** off the UI thread so macOS
    /// Touch ID / Password or Linux Polkit prompts never freeze AppKit/GTK.
    pub async fn quick_unlock(mut input: AuthActionInput) -> VaultSnapshotView {
        // This asynchronous entry point is exclusively for system authentication.
        input.kind = AuthKind::QuickUnlock;
        if with_mock(|state| state.enabled) {
            return engine::auth().authenticate(input);
        }
        let shared = std::sync::Arc::new(std::sync::Mutex::new((
            None::<VaultSnapshotView>,
            None::<std::task::Waker>,
        )));
        let worker_shared = std::sync::Arc::clone(&shared);
        std::thread::spawn(move || {
            let result = engine::auth().authenticate(input);
            if let Ok(mut guard) = worker_shared.lock() {
                guard.0 = Some(result);
                if let Some(waker) = guard.1.take() {
                    waker.wake();
                }
            }
        });
        struct QuickUnlockFuture {
            shared: std::sync::Arc<
                std::sync::Mutex<(Option<VaultSnapshotView>, Option<std::task::Waker>)>,
            >,
        }
        impl std::future::Future for QuickUnlockFuture {
            type Output = VaultSnapshotView;
            fn poll(
                self: std::pin::Pin<&mut Self>,
                cx: &mut std::task::Context<'_>,
            ) -> std::task::Poll<Self::Output> {
                let mut guard = self
                    .shared
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if let Some(result) = guard.0.take() {
                    std::task::Poll::Ready(result)
                } else {
                    guard.1 = Some(cx.waker().clone());
                    std::task::Poll::Pending
                }
            }
        }
        QuickUnlockFuture { shared }.await
    }

    /// Send two-factor verification email.
    pub fn send_two_factor_email(email: String, password: String) -> ActionOutcomeView {
        engine::auth().send_two_factor_email(&email, &password)
    }

    /// Re-check whether the libfido2 tools and a security key are available.
    ///
    /// The two-factor screen polls this while the security-key provider is
    /// selected, so a key plugged in after the challenge appeared is detected
    /// without restarting the sign-in, as the plugin does.
    pub async fn check_fido2_status() -> String {
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                state
                    .two_factor
                    .as_ref()
                    .and_then(|challenge| challenge.fido2_status.clone())
                    .unwrap_or_else(|| "other_error".to_string())
            });
        }
        background(fido2::check())
            .await
            .unwrap_or(omawarden::webauthn::Fido2Status::OtherError)
            .as_str()
            .to_string()
    }

    /// Lock or log out of the current vault session, purging sensitive state and preview files.
    pub fn lock_or_logout(logout: bool) -> VaultSnapshotView {
        engine::auth().lock_or_logout(logout)
    }

    /// Query, fuzzy-score, and filter the unlocked vault by search text, scope, folder, and category.
    pub fn query_vault(filter: VaultFilterInput) -> VaultSnapshotView {
        engine::vault().query(filter)
    }

    /// Query the Trash: the soft-deleted ciphers, newest deletion first.
    pub fn query_trash(filter: VaultFilterInput) -> VaultSnapshotView {
        engine::vault().query_trash(filter)
    }

    /// Synchronize the vault with the Bitwarden server and return the updated snapshot.
    pub fn sync_vault(filter: VaultFilterInput) -> VaultSnapshotView {
        engine::vault().sync(filter)
    }

    /// Clears the in-process active-vault cache so the next read re-fetches from
    /// the daemon. Called after a Trash restore or purge so the restored item is
    /// visible without a full sync.
    pub fn clear_vault_cache() {
        vault::clear_cached_vault();
    }

    /// Inspect a specific cipher item, computing masked/revealed fields, TOTP state, and actions.
    pub fn inspect_cipher(cipher_id: String, reveal: RevealStateInput) -> InspectorView {
        engine::inspector().inspect(cipher_id, reveal)
    }

    /// Create a login or secure note cipher, or update an existing one by id.
    ///
    /// `id` is `Some` for an edit and `None` for a create. The payload is
    /// validated on the way in (type, name, login-only fields) and the receipt
    /// carries the id the daemon assigned or confirmed.
    pub fn mutate_cipher(
        input: CipherMutationInput,
        id: Option<String>,
    ) -> CipherMutationOutcomeView {
        engine::cipher().mutate(input, id)
    }

    /// Resolve a create/edit/delete target by name or id.
    ///
    /// Returns the single matched cipher, or the ambiguous candidates the UI
    /// shows in a selection menu. The GUI never mutates on an ambiguous reply.
    pub fn resolve_cipher_target(target: String) -> CipherTargetResolvedView {
        engine::cipher().resolve_target(target)
    }

    /// Delete a cipher, soft by default or permanently with `permanent: true`.
    ///
    /// A soft delete keeps the item in the sync queue; a permanent delete
    /// removes it from the vault and the server. The caller confirms both.
    pub fn delete_cipher(id: String, permanent: bool) -> CipherMutationOutcomeView {
        engine::cipher().delete(id, permanent)
    }

    /// Restore a soft-deleted cipher from the Trash.
    ///
    /// The daemon answers with `outcome: "restored"` and the cipher's name; the
    /// store keeps the user in the Trash and re-reads its rows on success.
    pub fn restore_cipher(id: String) -> CipherMutationOutcomeView {
        engine::cipher().restore(id)
    }

    /// Permanently delete a cipher from the Trash.
    ///
    /// The daemon answers with `outcome: "deleted"` and `permanent: true`; the
    /// store keeps the user in the Trash and re-reads its rows on success.
    pub fn delete_trash_cipher(id: String) -> CipherMutationOutcomeView {
        engine::cipher().delete_trash(id)
    }

    /// Compute live TOTP code and remaining TTL for a cipher item.
    pub fn refresh_totp(cipher_id: String) -> TotpLiveView {
        engine::inspector().totp(cipher_id)
    }

    /// Copy a specific field of a cipher item to the platform clipboard with Clipboard Guard TTL.
    pub fn copy_cipher_field(
        cipher_id: String,
        field: String,
        custom_index: Option<u32>,
    ) -> CopyOutcomeView {
        engine::clipboard().copy_cipher_field(cipher_id, field, custom_index)
    }

    /// Copy arbitrary text to the clipboard with optional sensitivity flag.
    pub fn copy_text(text: String, label: String, sensitive: bool) -> CopyOutcomeView {
        engine::clipboard().copy_text(text, label, sensitive)
    }

    /// Preview or download an encrypted attachment (`0600` permissions in `$XDG_RUNTIME_DIR`).
    pub fn open_attachment(
        cipher_id: String,
        attachment_id: String,
        mode: String,
    ) -> AttachmentOutcomeView {
        engine::attachments().open(cipher_id, attachment_id, mode)
    }

    /// Clean up temporary decrypted attachment previews.
    pub fn clean_attachment_previews(cipher_id: Option<String>) -> bool {
        engine::attachments().clean_previews(cipher_id)
    }

    /// Download an attachment to the destination chosen by the user.
    pub fn save_attachment(
        cipher_id: String,
        attachment_id: String,
        destination: String,
    ) -> AttachmentOutcomeView {
        engine::attachments().save(cipher_id, attachment_id, destination)
    }

    /// Open a decrypted attachment preview in the system viewer.
    pub fn open_attachment_path(path: String) -> bool {
        engine::attachments().open_path(path)
    }

    /// Generate a random password with strict range validation (5..=128) and entropy calculation.
    pub fn generate_password(input: PasswordGenInput) -> GeneratedSecretView {
        engine::generator().password(input)
    }

    /// Generate an EFF Diceware passphrase with strict word count validation (3..=20) and entropy.
    pub fn generate_passphrase(input: PassphraseGenInput) -> GeneratedSecretView {
        engine::generator().passphrase(input)
    }

    /// Generate or import an SSH keypair without saving yet (for live preview in SshKeyModal).
    pub fn preview_ssh_key(
        mode: String,
        algorithm: String,
        comment: String,
        private_key_pem: String,
    ) -> SshKeyPreviewView {
        let mode = if mode == "import" { "import" } else { "create" };
        ssh::preview(mode, &algorithm, &comment, &private_key_pem)
    }

    /// Save a generated or imported SSH key to the Bitwarden vault or export it to `~/.ssh`.
    pub fn save_ssh_key(
        input: SshKeySaveInput,
        _filter: VaultFilterInput,
    ) -> SshKeySaveOutcomeView {
        engine::ssh().save(input)
    }

    /// Poll background daemon status (`touch: false`), pending SSH approval prompts, and active TOTP.
    pub fn poll_daemon_tick(active_cipher_id: Option<String>) -> DaemonTickView {
        engine::daemon().tick(active_cipher_id)
    }

    /// Approve or deny a pending SSH agent signing request.
    pub fn resolve_ssh_prompt(prompt_id: u64, approve: bool) -> DaemonTickView {
        engine::daemon().resolve_prompt(prompt_id, approve)
    }

    /// Load current configuration, health status, and diagnostic logs.
    pub fn get_settings() -> SettingsSnapshotView {
        engine::settings().snapshot()
    }

    /// Update configuration settings (validating URL scheme security and refreshing daemon state).
    pub fn update_settings(input: SettingsUpdateInput) -> SettingsSnapshotView {
        engine::settings().update(input)
    }

    /// Load the interface preferences (theme and text size).
    pub fn get_ui_prefs() -> UiPrefsView {
        engine::ui_prefs().get()
    }

    /// Update the interface preferences and return the stored snapshot.
    pub fn update_ui_prefs(input: UiPrefsUpdateInput) -> UiPrefsView {
        engine::ui_prefs().update(input)
    }

    /// Export the personal vault directly to `destination_path` (0600 permissions;
    /// exported content never crosses into TSX, logs, or diagnostic reports).
    pub fn export_vault(
        format: String,
        destination_path: String,
        export_password: Option<String>,
    ) -> VaultExportOutcomeView {
        let fmt = format.trim().to_ascii_lowercase();
        if !matches!(
            fmt.as_str(),
            "encrypted_json" | "account_encrypted_json" | "json" | "csv"
        ) {
            return VaultExportOutcomeView {
                ok: false,
                item_count: 0,
                path: None,
                error: Some(format!("Unsupported export format: {fmt}")),
            };
        }
        if fmt == "encrypted_json"
            && export_password
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
        {
            return VaultExportOutcomeView {
                ok: false,
                item_count: 0,
                path: None,
                error: Some("An export password is required for encrypted JSON.".to_string()),
            };
        }
        let dest = destination_path.trim().to_string();
        if dest.is_empty() {
            return VaultExportOutcomeView {
                ok: false,
                item_count: 0,
                path: None,
                error: Some("Destination path is required.".to_string()),
            };
        }
        if with_mock(|state| state.enabled) {
            let count = with_mock(|state| {
                state
                    .items
                    .iter()
                    .filter(|i| {
                        i.is_active() && i.organization.is_none() && i.organization_id.is_none()
                    })
                    .count() as u32
            });
            return VaultExportOutcomeView {
                ok: true,
                item_count: count,
                path: Some(dest),
                error: None,
            };
        }
        let mut req = serde_json::json!({
            "action": "vault_export",
            "format": fmt,
        });
        if let Some(pw) = export_password.filter(|p| !p.is_empty()) {
            req["export_password"] = serde_json::json!(pw);
        }
        let Some(resp) = daemon(req) else {
            return VaultExportOutcomeView {
                ok: false,
                item_count: 0,
                path: None,
                error: Some("The Omawarden daemon is not running.".to_string()),
            };
        };
        if resp.get("ok").and_then(Value::as_bool) != Some(true) {
            return VaultExportOutcomeView {
                ok: false,
                item_count: 0,
                path: None,
                error: resp
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| Some("Vault export failed.".to_string())),
            };
        }
        let Some(content) = resp.get("content").and_then(Value::as_str) else {
            return VaultExportOutcomeView {
                ok: false,
                item_count: 0,
                path: None,
                error: Some("Daemon returned empty export payload.".to_string()),
            };
        };
        let item_count = resp.get("item_count").and_then(Value::as_u64).unwrap_or(0) as u32;
        #[cfg(unix)]
        let write_result = {
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&dest)
                .and_then(|mut f| f.write_all(content.as_bytes()))
        };
        #[cfg(not(unix))]
        let write_result = std::fs::write(&dest, content.as_bytes());
        if let Err(err) = write_result {
            return VaultExportOutcomeView {
                ok: false,
                item_count: 0,
                path: None,
                error: Some(format!("Could not write export file: {err}")),
            };
        }
        VaultExportOutcomeView {
            ok: true,
            item_count,
            path: Some(dest),
            error: None,
        }
    }

    /// Run a vault import dry-run preview or real import via the daemon.
    pub fn import_vault(
        file_path: String,
        dry_run: bool,
        import_password: Option<String>,
    ) -> VaultImportOutcomeView {
        let trimmed = file_path.trim().to_string();
        if trimmed.is_empty() {
            return VaultImportOutcomeView {
                ok: false,
                dry_run,
                cipher_count: 0,
                folders_created: 0,
                folders_reused: 0,
                skipped_count: 0,
                warnings: Vec::new(),
                error: Some("Import file path is required.".to_string()),
            };
        }
        if with_mock(|state| state.enabled) {
            return VaultImportOutcomeView {
                ok: true,
                dry_run,
                cipher_count: 3,
                folders_created: 1,
                folders_reused: 1,
                skipped_count: 1,
                warnings: vec!["1 unsupported item skipped".to_string()],
                error: None,
            };
        }
        let mut req = serde_json::json!({
            "action": "vault_import",
            "format": "auto",
            "file_path": trimmed,
            "dry_run": dry_run,
        });
        if let Some(pw) = import_password.filter(|p| !p.is_empty()) {
            req["password"] = serde_json::json!(pw);
        }
        let Some(resp) = daemon(req) else {
            return VaultImportOutcomeView {
                ok: false,
                dry_run,
                cipher_count: 0,
                folders_created: 0,
                folders_reused: 0,
                skipped_count: 0,
                warnings: Vec::new(),
                error: Some("The Omawarden daemon is not running.".to_string()),
            };
        };
        if resp.get("ok").and_then(Value::as_bool) != Some(true) {
            return VaultImportOutcomeView {
                ok: false,
                dry_run,
                cipher_count: 0,
                folders_created: 0,
                folders_reused: 0,
                skipped_count: 0,
                warnings: Vec::new(),
                error: resp
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| Some("Vault import failed.".to_string())),
            };
        }
        VaultImportOutcomeView {
            ok: true,
            dry_run,
            cipher_count: resp
                .get("cipher_count")
                .or_else(|| resp.get("imported"))
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
            folders_created: resp
                .get("folders_created")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
            folders_reused: resp
                .get("folders_reused")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
            skipped_count: resp
                .get("skipped_count")
                .or_else(|| resp.get("skipped"))
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
            warnings: resp
                .get("warnings")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default(),
            error: None,
        }
    }

    /// List organizations and collections from the daemon (`org_list`).
    pub fn list_organizations() -> OrgListView {
        if with_mock(|state| state.enabled) {
            return with_mock(|state| OrgListView {
                organizations: state.organizations.clone(),
                collections: state.collections.clone(),
            });
        }
        let Some(resp) = daemon(serde_json::json!({ "action": "org_list" })) else {
            return OrgListView::default();
        };
        let organizations = resp
            .get("organizations")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|entry| {
                        Some(OrganizationView {
                            id: entry.get("id").and_then(Value::as_str)?.to_string(),
                            name: entry.get("name").and_then(Value::as_str)?.to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let collections = resp
            .get("collections")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|entry| {
                        Some(CollectionView {
                            id: entry.get("id").and_then(Value::as_str)?.to_string(),
                            organization_id: entry
                                .get("organizationId")
                                .or_else(|| entry.get("organization_id"))
                                .and_then(Value::as_str)?
                                .to_string(),
                            name: entry.get("name").and_then(Value::as_str)?.to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        OrgListView {
            organizations,
            collections,
        }
    }

    /// Share a personal cipher into an organization and one or more collections.
    pub fn share_cipher(
        cipher_id: String,
        organization_id: String,
        collection_ids: Vec<String>,
    ) -> CipherMutationOutcomeView {
        if organization_id.trim().is_empty() || collection_ids.is_empty() {
            return CipherMutationOutcomeView {
                ok: false,
                outcome: "rejected".to_string(),
                id: Some(cipher_id),
                name: None,
                revision_date: None,
                error: Some("Choose an organization and at least one collection.".to_string()),
            };
        }
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                let org_name = state
                    .organizations
                    .iter()
                    .find(|o| o.id == organization_id)
                    .map(|o| o.name.clone());
                let Some(item) = state.items.iter_mut().find(|i| i.id == cipher_id) else {
                    return CipherMutationOutcomeView {
                        ok: false,
                        outcome: "rejected".to_string(),
                        id: Some(cipher_id),
                        name: None,
                        revision_date: None,
                        error: Some("Cipher not found.".to_string()),
                    };
                };
                item.organization_id = Some(organization_id);
                item.organization = org_name;
                item.collection_ids = collection_ids;
                CipherMutationOutcomeView {
                    ok: true,
                    outcome: "shared".to_string(),
                    id: Some(cipher_id),
                    name: Some(item.title.clone()),
                    revision_date: None,
                    error: None,
                }
            });
        }
        match daemon(serde_json::json!({
            "action": "cipher_share",
            "id": cipher_id,
            "organization_id": organization_id,
            "collection_ids": collection_ids,
        })) {
            Some(resp) if resp.get("ok").and_then(Value::as_bool) == Some(true) => {
                CipherMutationOutcomeView {
                    ok: true,
                    outcome: "shared".to_string(),
                    id: Some(cipher_id),
                    name: None,
                    revision_date: None,
                    error: None,
                }
            }
            Some(resp) => CipherMutationOutcomeView {
                ok: false,
                outcome: "rejected".to_string(),
                id: Some(cipher_id),
                name: None,
                revision_date: None,
                error: resp
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| Some("Could not share cipher.".to_string())),
            },
            None => CipherMutationOutcomeView {
                ok: false,
                outcome: "rejected".to_string(),
                id: Some(cipher_id),
                name: None,
                revision_date: None,
                error: Some("The Omawarden daemon is not running.".to_string()),
            },
        }
    }

    /// Replace collection assignments on an organization cipher.
    pub fn assign_cipher_collections(
        cipher_id: String,
        collection_ids: Vec<String>,
    ) -> CipherMutationOutcomeView {
        if collection_ids.is_empty() {
            return CipherMutationOutcomeView {
                ok: false,
                outcome: "rejected".to_string(),
                id: Some(cipher_id),
                name: None,
                revision_date: None,
                error: Some("Choose at least one collection.".to_string()),
            };
        }
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                let Some(item) = state.items.iter_mut().find(|i| i.id == cipher_id) else {
                    return CipherMutationOutcomeView {
                        ok: false,
                        outcome: "rejected".to_string(),
                        id: Some(cipher_id),
                        name: None,
                        revision_date: None,
                        error: Some("Cipher not found.".to_string()),
                    };
                };
                item.collection_ids = collection_ids;
                CipherMutationOutcomeView {
                    ok: true,
                    outcome: "updated".to_string(),
                    id: Some(cipher_id),
                    name: Some(item.title.clone()),
                    revision_date: None,
                    error: None,
                }
            });
        }
        match daemon(serde_json::json!({
            "action": "cipher_collections",
            "id": cipher_id,
            "collection_ids": collection_ids,
        })) {
            Some(resp) if resp.get("ok").and_then(Value::as_bool) == Some(true) => {
                CipherMutationOutcomeView {
                    ok: true,
                    outcome: "updated".to_string(),
                    id: Some(cipher_id),
                    name: None,
                    revision_date: None,
                    error: None,
                }
            }
            Some(resp) => CipherMutationOutcomeView {
                ok: false,
                outcome: "rejected".to_string(),
                id: Some(cipher_id),
                name: None,
                revision_date: None,
                error: resp
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| Some("Could not update collections.".to_string())),
            },
            None => CipherMutationOutcomeView {
                ok: false,
                outcome: "rejected".to_string(),
                id: Some(cipher_id),
                name: None,
                revision_date: None,
                error: Some("The Omawarden daemon is not running.".to_string()),
            },
        }
    }

    /// Upload a local file as an attachment on `cipher_id` (path only, never file bytes).
    pub fn upload_attachment(cipher_id: String, file_path: String) -> AttachmentOutcomeView {
        let mk =
            |ok: bool, filename: Option<String>, error: Option<String>| AttachmentOutcomeView {
                ok,
                path: None,
                filename,
                is_image: false,
                is_text: false,
                text_content: None,
                preview_data_url: None,
                size: 0,
                error,
            };
        let trimmed = file_path.trim().to_string();
        if trimmed.is_empty() {
            return mk(
                false,
                None,
                Some("Attachment file path is required.".to_string()),
            );
        }
        let filename = std::path::Path::new(&trimmed)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("attachment")
            .to_string();
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                let Some(item) = state.items.iter_mut().find(|item| item.id == cipher_id) else {
                    return mk(false, Some(filename), Some("Cipher not found.".to_string()));
                };
                let att_id = format!("att-{}", item.attachments.len() + 1);
                item.attachments.push(AttachmentView {
                    id: att_id,
                    filename: filename.clone(),
                    size: 128,
                    size_label: "128 B".to_string(),
                });
                mk(true, Some(filename), None)
            });
        }
        match daemon(serde_json::json!({
            "action": "attachment_upload",
            "item_id": cipher_id,
            "file_path": trimmed,
        })) {
            Some(resp) if resp.get("ok").and_then(Value::as_bool) == Some(true) => {
                mk(true, Some(filename), None)
            }
            Some(resp) => mk(
                false,
                Some(filename),
                resp.get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| Some("Could not upload attachment.".to_string())),
            ),
            None => mk(
                false,
                Some(filename),
                Some("The Omawarden daemon is not running.".to_string()),
            ),
        }
    }

    /// Delete an attachment from `cipher_id`.
    pub fn delete_attachment(cipher_id: String, attachment_id: String) -> AttachmentOutcomeView {
        let mk =
            |ok: bool, filename: Option<String>, error: Option<String>| AttachmentOutcomeView {
                ok,
                path: None,
                filename,
                is_image: false,
                is_text: false,
                text_content: None,
                preview_data_url: None,
                size: 0,
                error,
            };
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                let Some(item) = state.items.iter_mut().find(|item| item.id == cipher_id) else {
                    return mk(false, None, Some("Cipher not found.".to_string()));
                };
                let before = item.attachments.len();
                let mut removed_name = String::new();
                item.attachments.retain(|att| {
                    if att.id == attachment_id {
                        removed_name = att.filename.clone();
                        false
                    } else {
                        true
                    }
                });
                if item.attachments.len() == before {
                    return mk(false, None, Some("Attachment not found.".to_string()));
                }
                mk(true, Some(removed_name), None)
            });
        }
        match daemon(serde_json::json!({
            "action": "attachment_delete",
            "item_id": cipher_id,
            "attachment_id": attachment_id,
        })) {
            Some(resp) if resp.get("ok").and_then(Value::as_bool) == Some(true) => {
                mk(true, None, None)
            }
            Some(resp) => mk(
                false,
                None,
                resp.get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| Some("Could not delete attachment.".to_string())),
            ),
            None => mk(
                false,
                None,
                Some("The Omawarden daemon is not running.".to_string()),
            ),
        }
    }

    /// List real folders from the engine with their engine IDs.
    pub fn list_folders() -> Vec<FolderOptionView> {
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                state
                    .folders
                    .iter()
                    .map(|folder| {
                        let count = state
                            .items
                            .iter()
                            .filter(|item| {
                                item.is_active()
                                    && (item.folder_id.as_deref() == Some(folder.id.as_str())
                                        || (item.folder_id.is_none()
                                            && item.folder.as_deref()
                                                == Some(folder.name.as_str())))
                            })
                            .count() as u32;
                        FolderOptionView {
                            id: folder.id.clone(),
                            name: folder.name.clone(),
                            count,
                        }
                    })
                    .collect()
            });
        }
        let Some(resp) = daemon(serde_json::json!({ "action": "folder_list" })) else {
            return Vec::new();
        };
        resp.get("folders")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|entry| {
                        let id = entry.get("id").and_then(Value::as_str)?.to_string();
                        let name = entry.get("name").and_then(Value::as_str)?.to_string();
                        let count = entry.get("count").and_then(Value::as_u64).unwrap_or(0) as u32;
                        Some(FolderOptionView { id, name, count })
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Create a new folder via the daemon.
    pub fn create_folder(name: String) -> FolderMutationOutcomeView {
        let trimmed = name.trim().to_string();
        if trimmed.is_empty() {
            return FolderMutationOutcomeView {
                ok: false,
                id: None,
                name: None,
                error: Some("Folder name is required.".to_string()),
            };
        }
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                let id = format!("folder-id-{}", state.folders.len() + 1);
                state.folders.push(MockFolder {
                    id: id.clone(),
                    name: trimmed.clone(),
                });
                FolderMutationOutcomeView {
                    ok: true,
                    id: Some(id),
                    name: Some(trimmed),
                    error: None,
                }
            });
        }
        match daemon(serde_json::json!({ "action": "folder_create", "name": trimmed })) {
            Some(resp) if resp.get("ok").and_then(Value::as_bool) == Some(true) => {
                let folder = resp.get("folder").unwrap_or(&resp);
                FolderMutationOutcomeView {
                    ok: true,
                    id: folder.get("id").and_then(Value::as_str).map(str::to_string),
                    name: folder
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .or(Some(trimmed)),
                    error: None,
                }
            }
            Some(resp) => FolderMutationOutcomeView {
                ok: false,
                id: None,
                name: None,
                error: resp
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| Some("Could not create folder.".to_string())),
            },
            None => FolderMutationOutcomeView {
                ok: false,
                id: None,
                name: None,
                error: Some("The Omawarden daemon is not running.".to_string()),
            },
        }
    }

    /// Rename an existing folder by its engine ID.
    pub fn rename_folder(id: String, name: String) -> FolderMutationOutcomeView {
        let trimmed = name.trim().to_string();
        if trimmed.is_empty() {
            return FolderMutationOutcomeView {
                ok: false,
                id: Some(id),
                name: None,
                error: Some("Folder name is required.".to_string()),
            };
        }
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                let Some(folder) = state.folders.iter_mut().find(|f| f.id == id) else {
                    return FolderMutationOutcomeView {
                        ok: false,
                        id: Some(id),
                        name: None,
                        error: Some("Folder not found.".to_string()),
                    };
                };
                folder.name = trimmed.clone();
                for item in &mut state.items {
                    if item.folder_id.as_deref() == Some(id.as_str()) {
                        item.folder = Some(trimmed.clone());
                    }
                }
                FolderMutationOutcomeView {
                    ok: true,
                    id: Some(id),
                    name: Some(trimmed),
                    error: None,
                }
            });
        }
        match daemon(serde_json::json!({ "action": "folder_update", "id": id, "name": trimmed })) {
            Some(resp) if resp.get("ok").and_then(Value::as_bool) == Some(true) => {
                FolderMutationOutcomeView {
                    ok: true,
                    id: Some(id),
                    name: Some(trimmed),
                    error: None,
                }
            }
            Some(resp) => FolderMutationOutcomeView {
                ok: false,
                id: Some(id),
                name: None,
                error: resp
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| Some("Could not rename folder.".to_string())),
            },
            None => FolderMutationOutcomeView {
                ok: false,
                id: Some(id),
                name: None,
                error: Some("The Omawarden daemon is not running.".to_string()),
            },
        }
    }

    /// Delete a folder by its engine ID (items inside become unfiled).
    pub fn delete_folder(id: String) -> FolderMutationOutcomeView {
        if with_mock(|state| state.enabled) {
            return with_mock(|state| {
                let before = state.folders.len();
                state.folders.retain(|f| f.id != id);
                if state.folders.len() == before {
                    return FolderMutationOutcomeView {
                        ok: false,
                        id: Some(id),
                        name: None,
                        error: Some("Folder not found.".to_string()),
                    };
                }
                for item in &mut state.items {
                    if item.folder_id.as_deref() == Some(id.as_str()) {
                        item.folder_id = None;
                        item.folder = None;
                    }
                }
                FolderMutationOutcomeView {
                    ok: true,
                    id: Some(id),
                    name: None,
                    error: None,
                }
            });
        }
        match daemon(serde_json::json!({ "action": "folder_delete", "id": id })) {
            Some(resp) if resp.get("ok").and_then(Value::as_bool) == Some(true) => {
                FolderMutationOutcomeView {
                    ok: true,
                    id: Some(id),
                    name: None,
                    error: None,
                }
            }
            Some(resp) => FolderMutationOutcomeView {
                ok: false,
                id: Some(id),
                name: None,
                error: resp
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| Some("Could not delete folder.".to_string())),
            },
            None => FolderMutationOutcomeView {
                ok: false,
                id: Some(id),
                name: None,
                error: Some("The Omawarden daemon is not running.".to_string()),
            },
        }
    }

    /// The daemon source, and the binary it resolves to right now.
    pub fn get_daemon_source() -> DaemonSourceView {
        crate::daemon_source::view()
    }

    /// Store the daemon source. A path that cannot be launched is rejected and
    /// the stored value is left alone; the returned view carries the reason.
    pub fn set_daemon_source(input: DaemonSourceUpdateInput) -> DaemonSourceView {
        crate::daemon_source::set(input)
    }

    /// The daemon binaries the app could launch, bundled first.
    pub fn list_daemon_candidates() -> Vec<DaemonCandidateView> {
        crate::daemon_source::candidates()
    }

    /// Pick a daemon binary with the native file dialog.
    pub fn pick_daemon_binary() -> Option<String> {
        engine::platform().pick_file(Some("Choose omawarden".to_string()), None, None)
    }

    /// Run system health diagnostics.
    pub fn refresh_health() -> HealthSnapshotView {
        engine::diagnostics().health()
    }

    /// Check for engine/plugin updates.
    pub async fn check_updates(force: bool) -> UpdateStatusView {
        engine::diagnostics().updates(force).await
    }

    /// Safely open an `http://` or `https://` URL through the host launcher (`xdg-open` on Linux, `open` on macOS; rejecting all other schemes).
    pub fn launch_url(raw_url: String) -> bool {
        engine::platform().launch_url(raw_url)
    }

    /// Show the desktop's native file picker and return the chosen path.
    pub fn pick_file(
        title: Option<String>,
        filter_name: Option<String>,
        extensions: Option<Vec<String>>,
    ) -> Option<String> {
        engine::platform().pick_file(title, filter_name, extensions)
    }

    /// Show the desktop's native folder picker and return the chosen path.
    pub fn pick_folder(title: Option<String>) -> Option<String> {
        engine::platform().pick_folder(title)
    }

    /// Show the desktop's native save dialog and return the chosen path.
    pub fn save_file(title: Option<String>, default_name: Option<String>) -> Option<String> {
        engine::platform().save_file(title, default_name)
    }

    /// Read a UTF-8 text file (used to import SSH keys from the file picker).
    pub fn read_text_file(path: String) -> Option<String> {
        engine::platform().read_text_file(path)
    }

    /// Verify the master password without unlocking the daemon.
    pub fn verify_master_password(password: String) -> bool {
        engine::auth().verify_master_password(&password)
    }
}

/// Expands a leading `~` to the current user's home directory.
fn expand_home(path: &str) -> PathBuf {
    let trimmed = path.trim();
    if trimmed == "~" || trimmed.starts_with("~/") {
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
        let rest = trimmed
            .strip_prefix('~')
            .unwrap_or(trimmed)
            .trim_start_matches('/');
        if rest.is_empty() {
            return PathBuf::from(home);
        }
        return PathBuf::from(home).join(rest);
    }
    PathBuf::from(trimmed)
}

/// Serializes the tests that touch state the process keeps in one copy.
///
/// The app is a single process with one mock state, one active-vault cache,
/// one Trash-details cache and one log ring, and two tests rewrite process
/// environment variables. `cargo test` runs tests on parallel threads, so a
/// test that reaches any of that state takes this lock; the pure ones still
/// run in parallel. `src/lib.rs`'s test module, `inspector`, `vault`,
/// `cipher_mutation`, `ssh`, `diagnostics` and `ui_prefs` share it.
///
/// Taking the lock also resets that state. The lock alone only orders the
/// tests: a test whose state is a process-wide cache (the Trash details, the
/// active vault, the log ring) would still inherit whatever the test before it
/// wrote, so `inspector`'s two Trash tests passed or failed depending on which
/// ran first. The reset gives every one of them the same empty baseline, which
/// is what makes the suite deterministic instead of merely serial.
#[cfg(test)]
mod test_state {
    use std::sync::{Mutex, MutexGuard};

    static LOCK: Mutex<()> = Mutex::new(());

    /// Resets the process-wide state and holds it until the guard drops.
    pub(crate) fn lock() -> MutexGuard<'static, ()> {
        let guard = LOCK.lock().unwrap_or_else(|error| error.into_inner());
        super::with_mock(|state| *state = super::MockState::default());
        super::vault::clear_session_state();
        super::vault::clear_pending_item_refreshes();
        super::diagnostics::clear_log_ring();
        guard
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{normalize_optional_code, two_factor_provider_view};
    use crate::cipher_mutation::CipherEngine;
    use crate::format::{MASK, format_card_number, mask_card_number};
    use crate::host::Host;
    use crate::platform::validate_launch_url;
    use crate::projection::fuzzy_score;
    use serde_json::json;
    use std::cell::{Cell, RefCell};
    use std::rc::Rc;

    fn mock_state_json(value: Value) -> String {
        value.to_string()
    }

    fn password_input(length: u32) -> PasswordGenInput {
        PasswordGenInput {
            length,
            uppercase: true,
            lowercase: true,
            numbers: true,
            special: true,
            avoid_ambiguous: false,
            min_numbers: 1,
            min_special: 1,
        }
    }

    fn passphrase_input(words: u32) -> PassphraseGenInput {
        PassphraseGenInput {
            words,
            separator: "|".to_string(),
            capitalize: false,
        }
    }

    fn reveal_none() -> RevealStateInput {
        RevealStateInput {
            reveal_password: false,
            reveal_card_number: false,
            reveal_cvv: false,
            reveal_private_key: false,
            reveal_fields: Vec::new(),
        }
    }

    #[test]
    fn password_length_is_strictly_validated() {
        let _guard = crate::test_state::lock();
        for length in [0, 1, 4, 129, 200] {
            let result = OmawardenBridge::generate_password(password_input(length));
            assert!(!result.ok, "length {length} must be rejected");
            assert_eq!(result.error.as_deref(), Some(ERR_PASSWORD_LENGTH));
            assert!(result.value.is_empty());
        }
        for length in [5, 14, 128] {
            let result = OmawardenBridge::generate_password(password_input(length));
            assert!(
                result.ok,
                "length {length} must be accepted: {:?}",
                result.error
            );
            assert_eq!(result.value.chars().count(), length as usize);
            assert!(result.entropy > 0.0);
        }
    }

    #[test]
    fn passphrase_words_are_strictly_validated() {
        let _guard = crate::test_state::lock();
        for words in [0, 2, 21, 100] {
            let result = OmawardenBridge::generate_passphrase(passphrase_input(words));
            assert!(!result.ok, "words {words} must be rejected");
            assert_eq!(result.error.as_deref(), Some(ERR_PASSPHRASE_WORDS));
        }
        for words in [3, 6, 20] {
            let result = OmawardenBridge::generate_passphrase(passphrase_input(words));
            assert!(
                result.ok,
                "words {words} must be accepted: {:?}",
                result.error
            );
            assert_eq!(result.value.split('|').count(), words as usize);
        }
    }

    #[test]
    fn fuzzy_scoring_prefers_tighter_matches() {
        assert_eq!(fuzzy_score("", "anything"), Some(0));
        assert!(fuzzy_score("gh", "GitHub").is_some());
        assert!(fuzzy_score("zzz", "GitHub").is_none());
        let exact = fuzzy_score("github", "GitHub").unwrap();
        let prefix = fuzzy_score("git", "GitHub").unwrap();
        let contains = fuzzy_score("thu", "GitHub").unwrap();
        assert!(exact > prefix);
        assert!(prefix > contains);
    }

    #[test]
    fn card_masking_and_formatting() {
        assert_eq!(mask_card_number("4111111111111234"), "•••• •••• •••• 1234");
        assert_eq!(mask_card_number("1234"), "••••");
        assert_eq!(mask_card_number(""), "•••• •••• •••• ••••");
        assert_eq!(
            format_card_number("4111111111111234"),
            "4111 1111 1111 1234"
        );
        assert_eq!(
            format_card_number("4111-1111-1111-1234"),
            "4111 1111 1111 1234"
        );
        assert_eq!(
            format_card_number_for("378282246310005", "American Express"),
            "3782 822463 10005"
        );
        assert_eq!(
            mask_card_number_for("378282246310005", "Amex"),
            "•••• •••••• •0005"
        );
        assert_eq!(
            format_card_number_for("36123456789012", "Diners Club"),
            "3612 345678 9012"
        );
        assert_eq!(format_expiration("1", "2030"), "01 / 2030");
        assert_eq!(format_expiration("12", "2030"), "12 / 2030");
        assert_eq!(format_size(512), "512 B");
        assert_eq!(format_size(2048), "2.0 KB");
    }

    #[test]
    fn category_counts_follow_search_and_scope() {
        let _guard = crate::test_state::lock();
        let snapshot = OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "GitHub", "category": "login", "username": "octocat", "organization": "Acme"},
                {"id": "2", "title": "Personal Mail", "category": "login", "username": "me"},
                {"id": "3", "title": "Visa", "category": "card", "card": {"number": "4111111111111234"}, "organization": "Acme"}
            ]
        })));
        assert_eq!(snapshot.category_counts.all, 3);

        let searched = OmawardenBridge::query_vault(VaultFilterInput {
            search: "github".to_string(),
            category: ItemCategory::All,
            scope_id: None,
            folder_id: None,
        });
        assert_eq!(searched.category_counts.all, 1);
        assert_eq!(searched.category_counts.logins, 1);
        assert_eq!(searched.category_counts.cards, 0);

        let scoped = OmawardenBridge::query_vault(VaultFilterInput {
            search: String::new(),
            category: ItemCategory::All,
            scope_id: Some("org:Acme".to_string()),
            folder_id: None,
        });
        assert_eq!(scoped.category_counts.all, 2);
        assert_eq!(scoped.category_counts.logins, 1);
        assert_eq!(scoped.category_counts.cards, 1);
    }

    #[test]
    fn url_schemes_are_validated() {
        assert!(validate_launch_url("https://example.com/login").is_ok());
        assert!(validate_launch_url("http://localhost:8080").is_ok());
        assert!(validate_launch_url("javascript:alert(1)").is_err());
        assert!(validate_launch_url("file:///etc/passwd").is_err());
        assert!(validate_launch_url("").is_err());

        assert_eq!(
            validate_server_url("http://localhost:8080", "server URL").unwrap(),
            "http://localhost:8080"
        );
        assert_eq!(
            validate_server_url("http://127.0.0.1", "server URL").unwrap(),
            "http://127.0.0.1"
        );
        assert!(validate_server_url("http://vault.example.com", "server URL").is_err());
        assert!(validate_server_url("ftp://vault.example.com", "server URL").is_err());
        assert_eq!(
            validate_server_url("vault.example.com", "server URL").unwrap(),
            "https://vault.example.com"
        );
    }

    #[test]
    fn mock_auth_and_lock_transitions() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "login",
            "email": "user@example.com",
            "quickUnlockReady": true
        })));
        let input = |kind| AuthActionInput {
            kind,
            email: "user@example.com".to_string(),
            password: "correct horse battery staple".to_string(),
            client_id: String::new(),
            client_secret: String::new(),
            code: String::new(),
            provider: None,
            remember_email: Some(true),
            new_device_otp: None,
        };
        let unlocked = OmawardenBridge::authenticate(input(AuthKind::Password)).unwrap();
        assert_eq!(unlocked.phase, AppPhase::Unlocked);
        assert!(unlocked.error.is_none());

        let locked = OmawardenBridge::lock_or_logout(false);
        assert_eq!(locked.phase, AppPhase::Locked);
        let unlocked = OmawardenBridge::authenticate(input(AuthKind::QuickUnlock)).unwrap();
        assert_eq!(unlocked.phase, AppPhase::Unlocked);

        let logged_out = OmawardenBridge::lock_or_logout(true);
        assert_eq!(logged_out.phase, AppPhase::Login);
        assert!(logged_out.email.is_empty());
    }

    #[test]
    fn mock_two_factor_challenge() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "login",
            "twoFactorRequired": true
        })));
        let mut input = AuthActionInput {
            kind: AuthKind::Password,
            email: "user@example.com".to_string(),
            password: "hunter2hunter2".to_string(),
            client_id: String::new(),
            client_secret: String::new(),
            code: String::new(),
            provider: Some(0),
            remember_email: None,
            new_device_otp: None,
        };
        let challenge = OmawardenBridge::authenticate(input.clone()).unwrap();
        assert_eq!(challenge.phase, AppPhase::TwoFactor);
        assert!(challenge.two_factor.is_some());

        input.kind = AuthKind::TwoFactor;
        input.code = "123456".to_string();
        let unlocked = OmawardenBridge::authenticate(input).unwrap();
        assert_eq!(unlocked.phase, AppPhase::Unlocked);
    }

    #[test]
    fn mock_search_scope_category_and_inspector() {
        let _guard = crate::test_state::lock();
        let snapshot = OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {
                    "id": "1",
                    "title": "GitHub",
                    "category": "login",
                    "username": "octocat",
                    "password": "s3cret",
                    "totp": "JBSWY3DPEHPK3PXP",
                    "folder": "Work",
                    "organization": "Acme",
                    "uris": ["https://github.com/login"],
                    "passwordHistory": [{"password": "old", "changedAt": "2025-01-01"}]
                },
                {
                    "id": "2",
                    "title": "Visa",
                    "category": "card",
                    "card": {"cardholderName": "Ada", "brand": "Visa", "number": "4111111111111234", "expMonth": "12", "expYear": "2030", "code": "123"},
                    "folder": "Personal"
                },
                {
                    "id": "3",
                    "title": "Server key",
                    "category": "sshKey",
                    "ssh": {"keyType": "ED25519", "fingerprint": "SHA256:abc", "publicKey": "ssh-ed25519 AAAA", "privateKey": "-----BEGIN OPENSSH PRIVATE KEY-----"}
                }
            ]
        })));
        assert_eq!(snapshot.phase, AppPhase::Unlocked);
        assert_eq!(snapshot.total_count, 3);
        assert_eq!(snapshot.category_counts.logins, 1);
        assert_eq!(snapshot.category_counts.cards, 1);
        assert_eq!(snapshot.category_counts.ssh_keys, 1);
        assert!(snapshot.scopes.iter().any(|scope| scope.id == "org:Acme"));
        assert!(snapshot.folders.iter().any(|folder| folder.name == "Work"));

        let filtered = OmawardenBridge::query_vault(VaultFilterInput {
            search: "git".to_string(),
            category: ItemCategory::All,
            scope_id: None,
            folder_id: None,
        });
        assert_eq!(filtered.items.len(), 1);
        assert_eq!(filtered.items[0].title, "GitHub");

        let cards = OmawardenBridge::query_vault(VaultFilterInput {
            search: String::new(),
            category: ItemCategory::Card,
            scope_id: Some("personal".to_string()),
            folder_id: None,
        });
        assert_eq!(cards.items.len(), 1);
        assert_eq!(cards.items[0].title, "Visa");

        let hidden = OmawardenBridge::inspect_cipher("1".to_string(), reveal_none());
        assert!(hidden.password.is_none());
        assert_eq!(hidden.password_masked, MASK);
        assert!(hidden.totp.as_ref().is_some_and(|totp| totp.valid));
        assert_eq!(hidden.password_history.len(), 1);
        assert_eq!(hidden.uris[0].host, "github.com");

        let mut reveal = reveal_none();
        reveal.reveal_password = true;
        let shown = OmawardenBridge::inspect_cipher("1".to_string(), reveal);
        assert_eq!(shown.password.as_deref(), Some("s3cret"));

        let card = OmawardenBridge::inspect_cipher("2".to_string(), reveal_none());
        assert_eq!(card.card.as_ref().unwrap().number, "•••• •••• •••• 1234");
        assert_eq!(card.card.as_ref().unwrap().cvv, MASK);

        let missing = OmawardenBridge::inspect_cipher("nope".to_string(), reveal_none());
        assert!(missing.error.is_some());
    }

    #[test]
    fn mock_dependencies_and_settings() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "dependencyCheck",
            "host": "linux",
            "dependenciesMissing": ["libsecret", "libfido2"]
        })));
        let dependencies = OmawardenBridge::check_dependencies();
        assert!(!dependencies.all_required_installed);
        assert_eq!(dependencies.missing_required, vec!["libsecret".to_string()]);
        assert!(OmawardenBridge::install_missing_dependencies(vec![
            "libsecret".to_string()
        ]));

        let settings = OmawardenBridge::update_settings(SettingsUpdateInput {
            server_url: Some("http://example.com".to_string()),
            identity_url: None,
            download_dir: None,
            auto_lock_minutes: None,
            clipboard_clear_seconds: None,
            email: None,
            remember_email: None,
            check_updates: None,
            show_website_icons: None,
            remember_last_search: None,
            max_attachment_size_mb: None,
            ssh_agent_enabled: None,
            ssh_agent_confirm: None,
            quick_unlock: None,
            client_cert_path: None,
            client_key_path: None,
        });
        assert!(
            settings.error.is_some(),
            "plain http to a remote host must be rejected"
        );

        let settings = OmawardenBridge::update_settings(SettingsUpdateInput {
            server_url: Some("http://localhost:8080".to_string()),
            identity_url: None,
            download_dir: None,
            auto_lock_minutes: Some(30),
            clipboard_clear_seconds: Some(45),
            email: None,
            remember_email: None,
            check_updates: None,
            show_website_icons: None,
            remember_last_search: None,
            max_attachment_size_mb: None,
            ssh_agent_enabled: None,
            ssh_agent_confirm: None,
            quick_unlock: None,
            client_cert_path: None,
            client_key_path: None,
        });
        assert!(settings.error.is_none());
        assert_eq!(settings.config.auto_lock_minutes, 30);
        assert_eq!(settings.config.clipboard_clear_seconds, 45);
    }

    #[test]
    fn mock_ui_prefs_round_trip() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "uiPrefs": { "theme": "light", "fontScale": 1.5, "sidebarCollapsed": true }
        })));

        let prefs = OmawardenBridge::get_ui_prefs();
        assert_eq!(prefs.theme, ThemeAppearance::Light);
        assert_eq!(prefs.font_scale, 1.5);
        assert!(prefs.sidebar_collapsed);

        let updated = OmawardenBridge::update_ui_prefs(UiPrefsUpdateInput {
            theme: Some(ThemeAppearance::Dark),
            font_scale: Some(9.0),
            sidebar_collapsed: Some(false),
        });
        assert_eq!(updated.theme, ThemeAppearance::Dark);
        assert_eq!(updated.font_scale, 4.0);
        assert!(!updated.sidebar_collapsed);

        let read_back = OmawardenBridge::get_ui_prefs();
        assert_eq!(read_back.theme, ThemeAppearance::Dark);
        assert_eq!(read_back.font_scale, 4.0);
        assert!(!read_back.sidebar_collapsed);
    }

    /// Polls an immediately-ready future in unit tests without pulling in an executor crate.
    fn poll_ready<F: std::future::Future>(future: F) -> F::Output {
        let waker = std::task::Waker::noop();
        let mut cx = std::task::Context::from_waker(waker);
        let mut pinned = std::pin::pin!(future);
        match pinned.as_mut().poll(&mut cx) {
            std::task::Poll::Ready(value) => value,
            std::task::Poll::Pending => panic!("expected mock future to be immediately ready"),
        }
    }

    #[test]
    fn mock_ssh_prompt_and_update() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "updateAvailable": true,
            "sshPrompt": {"id": 7, "title": "Sign a Git commit?", "remaining": 2}
        })));
        let tick = OmawardenBridge::poll_daemon_tick(None);
        assert!(tick.online);
        assert_eq!(tick.ssh_prompt.as_ref().unwrap().id, 7);
        assert_eq!(tick.ssh_pending_count, 3);

        let resolved = OmawardenBridge::resolve_ssh_prompt(7, true);
        assert!(resolved.ssh_prompt.is_none());

        let update = poll_ready(OmawardenBridge::check_updates(true));
        assert!(update.checked);
        assert!(update.available);
        assert_eq!(update.latest_version.as_deref(), Some("0.6.0"));
        assert!(update.release.is_some());
    }

    #[test]
    fn blank_codes_are_treated_as_absent() {
        assert_eq!(normalize_optional_code(None), None);
        assert_eq!(normalize_optional_code(Some(String::new())), None);
        assert_eq!(normalize_optional_code(Some("   ".to_string())), None);
        assert_eq!(
            normalize_optional_code(Some(" 123456 ".to_string())),
            Some("123456".to_string())
        );
    }

    #[test]
    fn mock_fido2_two_factor_succeeds_without_a_code() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "twoFactor",
            "email": "user@example.com",
            "twoFactorRequired": true,
            "twoFactor": {
                "email": "user@example.com",
                "providers": [
                    {"id": 0, "name": "authenticator", "label": "Authenticator App", "available": true},
                    {"id": 7, "name": "fido2", "label": "FIDO2 Security Key", "available": true}
                ],
                "selectedProvider": 7,
                "fido2Status": "available"
            }
        })));
        let unlocked = OmawardenBridge::authenticate(AuthActionInput {
            kind: AuthKind::TwoFactor,
            email: "user@example.com".to_string(),
            password: "correct horse battery staple".to_string(),
            client_id: String::new(),
            client_secret: String::new(),
            code: String::new(),
            provider: Some(7),
            remember_email: None,
            new_device_otp: Some(String::new()),
        })
        .unwrap();
        assert_eq!(unlocked.phase, AppPhase::Unlocked);
        assert!(unlocked.error.is_none());
    }

    #[test]
    fn launch_url_rejects_unsafe_schemes() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::set_mock_mode(true);
        assert!(!OmawardenBridge::launch_url(
            "javascript:alert(1)".to_string()
        ));
        assert!(!OmawardenBridge::launch_url(
            "file:///etc/passwd".to_string()
        ));
        assert!(OmawardenBridge::launch_url(
            "https://example.com".to_string()
        ));
    }

    #[test]
    fn two_factor_providers_are_labelled_in_process() {
        let fido2 = two_factor_provider_view(7, Host::Linux);
        assert_eq!(fido2.id, 7);
        assert_eq!(fido2.name, "fido2");
        assert_eq!(fido2.label, "FIDO2 Security Key");
        assert!(fido2.available);

        let email = two_factor_provider_view(1, Host::Linux);
        assert_eq!(email.name, "email");
        assert_eq!(email.label, "Email");

        let unknown = two_factor_provider_view(9, Host::Linux);
        assert_eq!(unknown.name, "provider-9");
        assert_eq!(unknown.label, "Provider 9");
    }

    /// FIDO2 is the one provider whose availability depends on the host.
    ///
    /// The engine finds keys through `/dev/hidraw`, so on macOS the row exists
    /// and cannot work. Marking it available there is what made the second
    /// factor a dead end, offering an install that changes nothing.
    #[test]
    fn fido2_is_only_available_where_the_engine_can_find_a_key() {
        assert!(two_factor_provider_view(7, Host::Linux).available);
        assert!(!two_factor_provider_view(7, Host::MacOs).available);
        // Every other provider is host-independent.
        for id in [0, 1, 3] {
            assert!(two_factor_provider_view(id, Host::Linux).available);
            assert!(two_factor_provider_view(id, Host::MacOs).available);
        }
    }

    use std::path::Path;

    /// The commit a daemon built from another checkout reports on `ping`.
    const STALE_COMMIT: &str = "stale-build";

    /// A daemon socket that answers like a build from another commit.
    ///
    /// The accept thread is detached: it ends with the test process, and
    /// joining it would block forever once the socket is replaced.
    struct StaleDaemon;

    impl StaleDaemon {
        fn start(socket: &Path) -> Self {
            use std::io::{BufRead, BufReader, Write};

            let listener = std::os::unix::net::UnixListener::bind(socket)
                .expect("bind the stale daemon socket");
            let _handle = std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let Ok(mut stream) = stream else {
                        continue;
                    };
                    let Ok(clone) = stream.try_clone() else {
                        continue;
                    };
                    let mut line = String::new();
                    if BufReader::new(clone).read_line(&mut line).is_err() {
                        continue;
                    }
                    let request: Value = serde_json::from_str(line.trim()).unwrap_or(Value::Null);
                    let action = request
                        .get("action")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let reply = if action == "stop" {
                        json!({ "ok": true })
                    } else {
                        json!({
                            "ok": true,
                            "pong": true,
                            "version": "0.0.0-stale",
                            "commit": STALE_COMMIT,
                            "unlocked": false,
                        })
                    };
                    let _ = writeln!(stream, "{reply}");
                    if action == "stop" {
                        break;
                    }
                }
            });
            Self
        }
    }

    /// A daemon from another build is kept, not replaced.
    ///
    /// The engine compares protocol versions rather than commit hashes, so a
    /// daemon this process did not start stays in place. Stopping it would
    /// drop the session the Overlay or the CLI is using, and the app would
    /// then have to start a second daemon of its own.
    #[test]
    fn locked_daemon_from_another_build_is_kept() {
        let _guard = crate::test_state::lock();

        // Keep the socket away from the login session's daemon.
        let runtime =
            std::env::temp_dir().join(format!("omawarden-app-daemon-test-{}", std::process::id()));
        std::fs::create_dir_all(&runtime).expect("create the test runtime dir");
        let previous_runtime = std::env::var_os("XDG_RUNTIME_DIR");
        // SAFETY: test_state::lock() serializes the tests that reach the daemon, and the
        // previous value is restored before the guard drops.
        unsafe { std::env::set_var("XDG_RUNTIME_DIR", &runtime) };

        let socket = omawarden::daemon::get_socket_path();
        assert_eq!(socket, runtime.join("omawarden.sock"));
        let _stale = StaleDaemon::start(&socket);

        let running = ensure_app_daemon_running();
        let ping = daemon(json!({ "action": "ping", "touch": false }));

        unsafe {
            match previous_runtime {
                Some(value) => std::env::set_var("XDG_RUNTIME_DIR", value),
                None => std::env::remove_var("XDG_RUNTIME_DIR"),
            }
        }

        assert!(
            running.is_ok(),
            "the app must leave a daemon answering ping"
        );
        let ping = ping.expect("the daemon answers ping");
        assert_eq!(ping.get("ok").and_then(Value::as_bool), Some(true));
        assert_eq!(
            ping.get("commit").and_then(Value::as_str),
            Some(STALE_COMMIT),
            "a daemon from another build must be kept"
        );
    }

    #[test]
    fn mock_cipher_create_edit_delete_round_trip() {
        let _guard = crate::test_state::lock();
        let snapshot = OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "GitHub", "category": "login", "username": "octocat"}
            ]
        })));
        assert_eq!(snapshot.category_counts.logins, 1);

        // Create a login.
        let created = OmawardenBridge::mutate_cipher(
            CipherMutationInput {
                expected_revision: None,
                cipher_type: "login".to_string(),
                name: Some("GitLab".to_string()),
                username: Some("dev".to_string()),
                password: Some("hunter2".to_string()),
                totp: None,
                notes: None,
                uris: Some(vec![LoginUriInput {
                    uri: "https://gitlab.example.com".to_string(),
                    match_rule: None,
                }]),
                folder_id: None,
                favorite: Some(false),
                card: None,
                identity: None,
                fields: None,
                remove_fields: None,
            },
            None,
        );
        assert!(created.ok, "{:?}", created.error);
        assert_eq!(created.name.as_deref(), Some("GitLab"));
        let after_create = OmawardenBridge::query_vault(VaultFilterInput::default());
        assert_eq!(after_create.category_counts.logins, 2);

        // Edit the created cipher by its id.
        let id = created.id.clone().expect("created id");
        let edited = OmawardenBridge::mutate_cipher(
            CipherMutationInput {
                expected_revision: None,
                cipher_type: "login".to_string(),
                name: Some("GitLab Cloud".to_string()),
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
            },
            Some(id.clone()),
        );
        assert!(edited.ok, "{:?}", edited.error);
        let rows = OmawardenBridge::query_vault(VaultFilterInput::default());
        let row = rows
            .items
            .iter()
            .find(|row| row.id == id)
            .expect("edited row");
        assert_eq!(row.title, "GitLab Cloud");
        assert!(row.favorite);

        // Delete it softly.
        let deleted = OmawardenBridge::delete_cipher(id.clone(), false);
        assert!(deleted.ok, "{:?}", deleted.error);
        let after_delete = OmawardenBridge::query_vault(VaultFilterInput::default());
        assert_eq!(after_delete.category_counts.logins, 1);
    }

    #[test]
    fn mock_soft_delete_moves_the_cipher_to_the_trash() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "GitHub", "category": "login", "username": "octocat"}
            ]
        })));

        let deleted = OmawardenBridge::delete_cipher("1".to_string(), false);
        assert!(deleted.ok, "{:?}", deleted.error);

        // The soft delete hides the row from the active vault...
        let active = OmawardenBridge::query_vault(VaultFilterInput::default());
        assert_eq!(active.total_count, 0);
        assert!(
            OmawardenBridge::inspect_cipher("1".to_string(), reveal_none())
                .error
                .is_some(),
            "a trashed cipher is inspectable only once the Trash has been read"
        );

        // ...but keeps the cipher, stamped with a deletion time, so the Trash
        // can list and restore it.
        let stamped = with_mock(|state| {
            state
                .items
                .iter()
                .find(|item| item.id == "1")
                .map(|item| item.deleted_at.clone())
        });
        assert!(
            stamped.flatten().is_some(),
            "a soft delete must stamp deleted_at"
        );

        // A permanent delete is what removes the cipher for good.
        let purged = OmawardenBridge::delete_cipher("1".to_string(), true);
        assert!(purged.ok, "{:?}", purged.error);
        assert!(with_mock(|state| !state
            .items
            .iter()
            .any(|item| item.id == "1")));
    }

    #[test]
    fn mock_restore_returns_the_cipher_to_the_active_vault() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "Old GitHub", "category": "login", "deletedAt": "2026-01-02T03:04:05Z"}
            ]
        })));

        let restored = OmawardenBridge::restore_cipher("1".to_string());
        assert!(restored.ok, "{:?}", restored.error);
        assert_eq!(restored.outcome, "restored");
        assert_eq!(restored.name.as_deref(), Some("Old GitHub"));

        // The cipher is active again, so the Trash is empty.
        let active = OmawardenBridge::query_vault(VaultFilterInput::default());
        assert_eq!(active.total_count, 1);
        assert_eq!(active.all_items[0].title, "Old GitHub");
        assert!(active.all_items[0].deleted_at.is_none());
        let trash = OmawardenBridge::query_trash(VaultFilterInput::default());
        assert!(trash.all_items.is_empty());
    }

    #[test]
    fn mock_restore_rejects_an_id_that_is_not_trashed() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "GitHub", "category": "login"}
            ]
        })));

        let missing = OmawardenBridge::restore_cipher("unknown".to_string());
        assert!(!missing.ok, "an unknown id must not silently succeed");
        let active = OmawardenBridge::restore_cipher("1".to_string());
        assert!(!active.ok, "an active id must not be restorable");
        assert_eq!(
            active.error.as_deref(),
            Some("Cipher '1' not found in trash.")
        );
        assert_eq!(
            OmawardenBridge::query_vault(VaultFilterInput::default()).total_count,
            1
        );
    }

    #[test]
    fn mock_restore_surfaces_the_daemon_error() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "trashMutationError": "Server rejected restore (HTTP 403): denied",
            "items": [
                {"id": "1", "title": "Old GitHub", "category": "login", "deletedAt": "2026-01-02T03:04:05Z"}
            ]
        })));

        let restored = OmawardenBridge::restore_cipher("1".to_string());
        assert!(!restored.ok);
        assert_eq!(
            restored.error.as_deref(),
            Some("Server rejected restore (HTTP 403): denied")
        );
        // A failed restore leaves the row in the Trash.
        assert_eq!(
            OmawardenBridge::query_trash(VaultFilterInput::default())
                .all_items
                .len(),
            1
        );
    }

    #[test]
    fn real_delete_trash_sends_the_daemon_action_and_maps_the_receipt() {
        let _guard = crate::test_state::lock();
        let _seam = crate::daemon::test_seam::set(|action: Value| {
            assert_eq!(
                action.get("action").and_then(Value::as_str),
                Some("cipher_delete_trash"),
                "a permanent trash delete is its own daemon action"
            );
            assert_eq!(action.get("id").and_then(Value::as_str), Some("id-1"));
            assert!(action.get("permanent").is_none());
            Some(json!({
                "ok": true,
                "outcome": "deleted",
                "permanent": true,
                "item": {"id": "id-1", "name": "Old GitHub", "permanent": true}
            }))
        });
        let outcome = crate::cipher_mutation::InProcess.delete_trash("id-1".to_string());
        assert!(outcome.ok);
        assert_eq!(outcome.outcome, "deleted");
        assert_eq!(outcome.id.as_deref(), Some("id-1"));
        assert_eq!(outcome.name.as_deref(), Some("Old GitHub"));
    }

    #[test]
    fn real_delete_trash_surfaces_the_daemon_error() {
        let _guard = crate::test_state::lock();
        let _seam = crate::daemon::test_seam::set(|_action: Value| {
            Some(json!({
                "ok": false,
                "outcome": "rejected",
                "error": "Unlock the vault before permanently deleting a cipher from trash."
            }))
        });
        let outcome = crate::cipher_mutation::InProcess.delete_trash("id-1".to_string());
        assert!(!outcome.ok);
        assert_eq!(
            outcome.error.as_deref(),
            Some("Unlock the vault before permanently deleting a cipher from trash.")
        );
    }

    #[test]
    fn mock_delete_trash_removes_the_cipher_permanently() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "Old GitHub", "category": "login", "deletedAt": "2026-01-02T03:04:05Z"}
            ]
        })));

        let purged = OmawardenBridge::delete_trash_cipher("1".to_string());
        assert!(purged.ok, "{:?}", purged.error);
        assert_eq!(purged.outcome, "deleted");
        assert_eq!(purged.name.as_deref(), Some("Old GitHub"));

        // The cipher is gone entirely.
        let active = OmawardenBridge::query_vault(VaultFilterInput::default());
        assert_eq!(active.total_count, 0);
        let trash = OmawardenBridge::query_trash(VaultFilterInput::default());
        assert!(trash.all_items.is_empty());
    }

    #[test]
    fn mock_delete_trash_rejects_an_id_that_is_not_trashed() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "GitHub", "category": "login"}
            ]
        })));

        let missing = OmawardenBridge::delete_trash_cipher("unknown".to_string());
        assert!(!missing.ok, "an unknown id must not silently succeed");
        let active = OmawardenBridge::delete_trash_cipher("1".to_string());
        assert!(!active.ok, "an active id must not be purged");
        assert_eq!(
            active.error.as_deref(),
            Some("Cipher '1' not found in trash.")
        );
        assert_eq!(
            OmawardenBridge::query_vault(VaultFilterInput::default()).total_count,
            1
        );
    }

    #[test]
    fn mock_delete_trash_surfaces_the_daemon_error() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "trashMutationError": "Server rejected purge (HTTP 403): denied",
            "items": [
                {"id": "1", "title": "Old GitHub", "category": "login", "deletedAt": "2026-01-02T03:04:05Z"}
            ]
        })));

        let purged = OmawardenBridge::delete_trash_cipher("1".to_string());
        assert!(!purged.ok);
        assert_eq!(
            purged.error.as_deref(),
            Some("Server rejected purge (HTTP 403): denied")
        );
        // A failed purge leaves the row in the Trash.
        assert_eq!(
            OmawardenBridge::query_trash(VaultFilterInput::default())
                .all_items
                .len(),
            1
        );
    }

    #[test]
    fn mock_trashed_cipher_cannot_be_edited() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "Old GitHub", "category": "login", "deletedAt": "2026-01-02T03:04:05Z"}
            ]
        })));

        let edit = OmawardenBridge::mutate_cipher(
            CipherMutationInput {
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
            },
            Some("1".to_string()),
        );
        assert!(!edit.ok, "a trashed cipher is read-only");
        assert!(
            edit.error
                .unwrap_or_default()
                .contains("in the trash and cannot be edited")
        );
        assert!(with_mock(|state| state
            .items
            .iter()
            .any(|item| item.id == "1" && item.title == "Old GitHub")));
    }

    const BEFORE_EDIT: &str = "2026-12-27T00:00:00Z";
    const AFTER_EDIT: &str = "2026-12-28T00:00:00Z";
    const SAVE_TEST_SERVER: &str = "https://vault.example.com/primary";
    const SAVE_TEST_SLOT: &str = "0123456789abcdef0123456789abcdef";

    fn versioned_login(revision: &str, uris: &[&str]) -> Value {
        let uris: Vec<_> = uris
            .iter()
            .map(|uri| json!({"uri": uri, "match": null}))
            .collect();
        json!({
            "id": "id-1",
            "name": "Example Login",
            "type": 1,
            "type_name": "Login",
            "sub_title": "user@example.com",
            "favorite": false,
            "search_text": "example login",
            "updated_at": revision,
            "edit": true,
            "view_password": true,
            "login": {"username": "user@example.com", "uris": uris}
        })
    }

    fn add_url_draft() -> CipherMutationInput {
        CipherMutationInput {
            expected_revision: None,
            cipher_type: "login".to_string(),
            name: Some("Example Login".to_string()),
            username: None,
            password: None,
            totp: None,
            notes: None,
            uris: Some(
                ["https://a.example.com", "https://b.example.com"]
                    .into_iter()
                    .map(|uri| LoginUriInput {
                        uri: uri.to_string(),
                        match_rule: None,
                    })
                    .collect(),
            ),
            folder_id: None,
            favorite: None,
            card: None,
            identity: None,
            fields: None,
            remove_fields: None,
        }
    }

    fn save_test_read(action: &Value, current: &Value) -> Option<Value> {
        match action["action"].as_str()? {
            "ping" => Some(json!({"ok": true, "version": "test"})),
            "status" => Some(save_test_status(true, SAVE_TEST_SERVER, SAVE_TEST_SLOT)),
            "list" => Some(json!([current])),
            "ssh_agent_pending" => Some(json!({"prompts": []})),
            _ => None,
        }
    }

    fn save_test_status(unlocked: bool, server: &str, slot: &str) -> Value {
        json!({
            "ok": true,
            "is_unlocked": unlocked,
            "has_session": true,
            "user_email": "user@example.com",
            "server_url": server,
            "credential_id": slot
        })
    }

    fn saved_url_receipt(outcome: &str) -> Value {
        json!({
            "ok": true,
            "outcome": outcome,
            "item": {"id": "id-1", "revisionDate": AFTER_EDIT}
        })
    }

    fn assert_stale_login_is_unavailable() {
        let inspector = OmawardenBridge::inspect_cipher("id-1".to_string(), reveal_none());
        assert!(
            inspector.error.is_some(),
            "a stale login must be visibly unavailable, got {:?}",
            inspector.uris
        );
        assert!(inspector.uris.is_empty() && !inspector.can_edit);
    }

    #[test]
    fn saved_needs_sync_does_not_read_or_expose_the_stale_login() {
        let _guard = crate::test_state::lock();
        let old = versioned_login(BEFORE_EDIT, &["https://a.example.com"]);
        let current = std::rc::Rc::new(std::cell::RefCell::new(old));
        let daemon_item = current.clone();
        let read_count = std::rc::Rc::new(std::cell::Cell::new(0));
        let reads = read_count.clone();
        let write_count = std::rc::Rc::new(std::cell::Cell::new(0));
        let writes = write_count.clone();
        let _seam = crate::daemon::test_seam::set(move |action| match action["action"].as_str() {
            Some("cipher_update") => {
                writes.set(writes.get() + 1);
                Some(saved_url_receipt("saved_needs_sync"))
            }
            Some("get_item") => {
                reads.set(reads.get() + 1);
                Some(json!({"ok": true, "item": *daemon_item.borrow()}))
            }
            _ => save_test_read(&action, &daemon_item.borrow()),
        });

        let snapshot = OmawardenBridge::query_vault(VaultFilterInput::default());
        assert_eq!(snapshot.items[0].uris, vec!["https://a.example.com"]);
        let outcome = OmawardenBridge::mutate_cipher(add_url_draft(), Some("id-1".to_string()));
        assert!(outcome.ok, "the server already saved the write");
        assert_eq!(outcome.outcome, "saved_needs_sync");
        assert_eq!(read_count.get(), 0, "the daemon's item cache is stale");
        assert_stale_login_is_unavailable();

        let second = OmawardenBridge::mutate_cipher(add_url_draft(), Some("id-1".to_string()));
        assert!(!second.ok, "another write needs a refreshed baseline");
        assert_eq!(write_count.get(), 1, "never retry a confirmed save");

        crate::vault::snapshot_after_sync(VaultFilterInput::default());
        assert_stale_login_is_unavailable();

        *current.borrow_mut() = versioned_login(
            AFTER_EDIT,
            &["https://a.example.com", "https://b.example.com"],
        );
        crate::vault::real_snapshot(VaultFilterInput::default());
        assert_stale_login_is_unavailable();

        crate::vault::snapshot_after_sync(VaultFilterInput::default());
        let recovered = OmawardenBridge::inspect_cipher("id-1".to_string(), reveal_none());
        assert!(recovered.error.is_none() && recovered.can_edit);
        assert_eq!(
            recovered
                .uris
                .iter()
                .map(|uri| uri.uri.as_str())
                .collect::<Vec<_>>(),
            ["https://a.example.com", "https://b.example.com"]
        );
    }

    #[test]
    fn invalid_save_receipt_revision_can_be_reconciled_by_sync() {
        for outcome in ["saved", "saved_needs_sync"] {
            for revision in ["", "invalid revision"] {
                let _guard = crate::test_state::lock();
                let current = Rc::new(RefCell::new(versioned_login(
                    BEFORE_EDIT,
                    &["https://a.example.com"],
                )));
                let daemon_item = current.clone();
                let _seam =
                    crate::daemon::test_seam::set(move |action| match action["action"].as_str() {
                        Some("cipher_update") => Some(json!({
                            "ok": true,
                            "outcome": outcome,
                            "item": {"id": "id-1", "revisionDate": revision}
                        })),
                        Some("get_item") => {
                            Some(json!({"ok": true, "item": *daemon_item.borrow()}))
                        }
                        _ => save_test_read(&action, &daemon_item.borrow()),
                    });

                OmawardenBridge::query_vault(VaultFilterInput::default());
                let saved = OmawardenBridge::mutate_cipher(add_url_draft(), Some("id-1".into()));
                assert!(saved.ok);
                assert_eq!(saved.outcome, "saved_needs_sync");
                assert_stale_login_is_unavailable();

                *current.borrow_mut() = versioned_login(
                    AFTER_EDIT,
                    &["https://a.example.com", "https://b.example.com"],
                );
                crate::vault::real_snapshot(VaultFilterInput::default());
                assert_stale_login_is_unavailable();

                crate::vault::snapshot_after_sync(VaultFilterInput::default());
                let recovered = OmawardenBridge::inspect_cipher("id-1".into(), reveal_none());
                assert!(
                    recovered.error.is_none() && recovered.can_edit,
                    "{outcome} with revisionDate {revision:?}: {recovered:?}"
                );
                assert_eq!(recovered.metadata.updated_at, AFTER_EDIT);
                assert_eq!(recovered.uris[1].uri, "https://b.example.com");
            }
        }
    }

    #[test]
    fn pending_save_survives_lock_and_a_missing_daemon_status() {
        let _guard = crate::test_state::lock();
        let filter = VaultFilterInput::default;
        let current = Rc::new(RefCell::new(versioned_login(
            BEFORE_EDIT,
            &["https://a.example.com"],
        )));
        let daemon_item = current.clone();
        let status = Rc::new(RefCell::new(Some(save_test_status(
            true,
            SAVE_TEST_SERVER,
            SAVE_TEST_SLOT,
        ))));
        let daemon_status = status.clone();
        let _seam = crate::daemon::test_seam::set(move |action| match action["action"].as_str() {
            Some("status") => daemon_status.borrow().clone(),
            Some("cipher_update") => Some(saved_url_receipt("saved_needs_sync")),
            Some("get_item") => panic!("a known stale item must not be read from the daemon"),
            _ => save_test_read(&action, &daemon_item.borrow()),
        });

        assert_eq!(
            crate::vault::real_snapshot(filter()).phase,
            AppPhase::Unlocked
        );
        let saved = OmawardenBridge::mutate_cipher(add_url_draft(), Some("id-1".to_string()));
        assert!(saved.ok);
        assert_eq!(saved.outcome, "saved_needs_sync");

        *status.borrow_mut() = Some(save_test_status(false, SAVE_TEST_SERVER, SAVE_TEST_SLOT));
        let locked = crate::vault::real_snapshot(filter());
        assert_eq!(locked.phase, AppPhase::Locked);
        assert!(locked.items.is_empty());
        assert_stale_login_is_unavailable();

        *status.borrow_mut() = None;
        assert_ne!(
            crate::vault::real_snapshot(filter()).phase,
            AppPhase::Unlocked
        );
        assert_stale_login_is_unavailable();

        *status.borrow_mut() = Some(save_test_status(true, SAVE_TEST_SERVER, SAVE_TEST_SLOT));
        assert_eq!(
            crate::vault::real_snapshot(filter()).phase,
            AppPhase::Unlocked
        );
        assert_stale_login_is_unavailable();
        crate::vault::snapshot_after_sync(filter());
        assert_stale_login_is_unavailable();

        *current.borrow_mut() = versioned_login(
            AFTER_EDIT,
            &["https://a.example.com", "https://b.example.com"],
        );
        crate::vault::real_snapshot(filter());
        assert_stale_login_is_unavailable();
        crate::vault::snapshot_after_sync(filter());
        let recovered = OmawardenBridge::inspect_cipher("id-1".to_string(), reveal_none());
        assert!(recovered.error.is_none() && recovered.can_edit);
        assert_eq!(recovered.uris[1].uri, "https://b.example.com");
    }

    #[test]
    fn a_verified_slot_or_server_change_does_not_block_the_new_account_item() {
        for (server, slot) in [
            (SAVE_TEST_SERVER, "abcdef0123456789abcdef0123456789"),
            ("https://vault.example.com/secondary", SAVE_TEST_SLOT),
        ] {
            let _guard = crate::test_state::lock();
            let switched = Rc::new(Cell::new(false));
            let daemon_switched = switched.clone();
            let old = versioned_login(BEFORE_EDIT, &["https://a.example.com"]);
            let new = versioned_login(BEFORE_EDIT, &["https://other-account.example.com"]);
            let _seam =
                crate::daemon::test_seam::set(move |action| match action["action"].as_str() {
                    Some("cipher_update") => Some(saved_url_receipt("saved_needs_sync")),
                    Some("status") if daemon_switched.get() => {
                        Some(save_test_status(true, server, slot))
                    }
                    _ if daemon_switched.get() => save_test_read(&action, &new),
                    _ => save_test_read(&action, &old),
                });

            crate::vault::real_snapshot(VaultFilterInput::default());
            let saved = OmawardenBridge::mutate_cipher(add_url_draft(), Some("id-1".to_string()));
            assert_eq!(saved.outcome, "saved_needs_sync");
            assert_stale_login_is_unavailable();

            switched.set(true);
            let snapshot = crate::vault::real_snapshot(VaultFilterInput::default());
            assert_eq!(snapshot.phase, AppPhase::Unlocked);
            let inspector = OmawardenBridge::inspect_cipher("id-1".to_string(), reveal_none());
            assert!(inspector.error.is_none() && inspector.can_edit);
            assert_eq!(inspector.uris[0].uri, "https://other-account.example.com");
        }
    }

    #[test]
    fn unconfirmed_update_receipt_id_requires_sync_for_the_requested_item_only() {
        for (case, receipt_item) in [
            ("missing item", Value::Null),
            ("missing ID", json!({"revisionDate": BEFORE_EDIT})),
            ("numeric ID", json!({"id": 1, "revisionDate": BEFORE_EDIT})),
            ("empty ID", json!({"id": "", "revisionDate": BEFORE_EDIT})),
            (
                "wrong ID",
                json!({"id": "other-id", "revisionDate": AFTER_EDIT}),
            ),
        ] {
            let _guard = crate::test_state::lock();
            let old = versioned_login(BEFORE_EDIT, &["https://a.example.com"]);
            let mut other = versioned_login(AFTER_EDIT, &["https://other.example.com"]);
            other["id"] = json!("other-id");
            let write_count = Rc::new(Cell::new(0));
            let writes = write_count.clone();
            let read_count = Rc::new(Cell::new(0));
            let reads = read_count.clone();
            let _seam =
                crate::daemon::test_seam::set(move |action| match action["action"].as_str() {
                    Some("ping") => Some(json!({
                        "ok": true,
                        "capabilities": ["cipher_update_expected_revision"]
                    })),
                    Some("cipher_update") => {
                        assert_eq!(action["mutation"]["id"], "id-1");
                        assert_eq!(action["mutation"]["expected_revision"], BEFORE_EDIT);
                        writes.set(writes.get() + 1);
                        Some(json!({"ok": true, "outcome": "saved", "item": receipt_item}))
                    }
                    Some("get_item") => {
                        reads.set(reads.get() + 1);
                        Some(json!({"ok": true, "item": old}))
                    }
                    Some("list") => Some(json!([old, other])),
                    _ => save_test_read(&action, &old),
                });

            crate::vault::real_snapshot(VaultFilterInput::default());
            let mut draft = add_url_draft();
            draft.expected_revision = Some(BEFORE_EDIT.to_string());
            let result = OmawardenBridge::mutate_cipher(draft, Some("id-1".to_string()));
            assert!(!result.ok, "{case}");
            assert_eq!(result.outcome, "unknown", "{case}");
            assert_eq!(result.id.as_deref(), Some("id-1"), "{case}");
            assert_eq!(read_count.get(), 0, "{case}");
            let retry = OmawardenBridge::mutate_cipher(add_url_draft(), Some("id-1".to_string()));
            assert!(!retry.ok, "{case}");
            assert_eq!(write_count.get(), 1, "{case}");
            assert_stale_login_is_unavailable();
            let other = OmawardenBridge::inspect_cipher("other-id".to_string(), reveal_none());
            assert!(other.error.is_none() && other.can_edit, "{case}");
            assert_eq!(other.uris[0].uri, "https://other.example.com", "{case}");

            crate::vault::snapshot_after_sync(VaultFilterInput::default());
            let recovered = OmawardenBridge::inspect_cipher("id-1".to_string(), reveal_none());
            assert!(recovered.error.is_none() && recovered.can_edit, "{case}");
        }
    }

    #[test]
    fn inspector_fallback_rejects_a_different_item_id() {
        let _guard = crate::test_state::lock();
        let mut other = versioned_login(AFTER_EDIT, &["https://other.example.com"]);
        other["id"] = json!("other-id");
        let _seam = crate::daemon::test_seam::set(move |action| {
            assert_eq!(action["action"], "get_item");
            assert_eq!(action["query"], "id-1");
            Some(json!({"ok": true, "item": other}))
        });
        let inspector = OmawardenBridge::inspect_cipher("id-1".to_string(), reveal_none());
        assert_eq!(inspector.id, "id-1");
        assert!(inspector.error.is_some());
        assert!(inspector.uris.is_empty() && !inspector.can_edit);
    }

    #[test]
    fn unconfirmed_read_after_save_leaves_the_edited_login_unavailable() {
        let old = versioned_login(BEFORE_EDIT, &["https://a.example.com"]);
        let wrong_item = {
            let mut item = versioned_login(AFTER_EDIT, &["https://b.example.com"]);
            item["id"] = json!("different-login");
            item
        };
        for (case, reply) in [
            ("disconnected", None),
            (
                "rejected",
                Some(json!({"ok": false, "error": "item not available"})),
            ),
            (
                "malformed",
                Some(json!({"ok": true, "item": {"id": "id-1"}})),
            ),
            ("wrong item", Some(json!({"ok": true, "item": wrong_item}))),
            ("older revision", Some(json!({"ok": true, "item": old}))),
        ] {
            let _guard = crate::test_state::lock();
            let old = old.clone();
            let _seam =
                crate::daemon::test_seam::set(move |action| match action["action"].as_str() {
                    Some("cipher_update") => Some(saved_url_receipt("saved")),
                    Some("get_item") => reply.clone(),
                    _ => save_test_read(&action, &old),
                });
            OmawardenBridge::query_vault(VaultFilterInput::default());
            let outcome = OmawardenBridge::mutate_cipher(add_url_draft(), Some("id-1".to_string()));
            assert!(outcome.ok, "{case}: server save was confirmed");
            assert_eq!(outcome.outcome, "saved_needs_sync", "{case}");
            assert_stale_login_is_unavailable();
        }
    }

    #[test]
    fn rejected_save_preserves_the_current_cached_login() {
        let _guard = crate::test_state::lock();
        let old = versioned_login(BEFORE_EDIT, &["https://a.example.com"]);
        let _seam = crate::daemon::test_seam::set(move |action| match action["action"].as_str() {
            Some("cipher_update") => Some(json!({
                "ok": false,
                "outcome": "rejected",
                "error": "The server rejected the update."
            })),
            Some("get_item") => panic!("rejected saves have no receipt to refresh"),
            _ => save_test_read(&action, &old),
        });
        OmawardenBridge::query_vault(VaultFilterInput::default());
        let outcome = OmawardenBridge::mutate_cipher(add_url_draft(), Some("id-1".to_string()));
        assert!(!outcome.ok);
        let inspector = OmawardenBridge::inspect_cipher("id-1".to_string(), reveal_none());
        assert!(inspector.error.is_none());
        assert_eq!(inspector.uris[0].uri, "https://a.example.com");
    }

    #[test]
    fn legacy_daemon_checks_the_draft_revision_before_replacing_urls() {
        for (current_revision, should_save) in [(BEFORE_EDIT, true), (AFTER_EDIT, false)] {
            let _guard = crate::test_state::lock();
            let old = versioned_login(BEFORE_EDIT, &["https://a.example.com"]);
            let current_uris: &[&str] = if should_save {
                &["https://a.example.com"]
            } else {
                &["https://a.example.com", "https://remote.example.com"]
            };
            let current = versioned_login(current_revision, current_uris);
            let updated = versioned_login(
                AFTER_EDIT,
                &["https://a.example.com", "https://b.example.com"],
            );
            let requests = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
            let received = requests.clone();
            let _seam =
                crate::daemon::test_seam::set(move |action| match action["action"].as_str() {
                    Some("cipher_update") => {
                        received.borrow_mut().push(action);
                        Some(saved_url_receipt("saved"))
                    }
                    Some("get_item") => {
                        assert_eq!(action["touch"], false, "preflight must not reset idle time");
                        let item = if received.borrow().is_empty() {
                            &current
                        } else {
                            &updated
                        };
                        Some(json!({"ok": true, "item": item}))
                    }
                    _ => save_test_read(&action, &old),
                });
            OmawardenBridge::query_vault(VaultFilterInput::default());
            let mut draft = add_url_draft();
            draft.expected_revision = Some(BEFORE_EDIT.to_string());
            let outcome = OmawardenBridge::mutate_cipher(draft, Some("id-1".to_string()));
            assert_eq!(outcome.ok, should_save, "{:?}", outcome.error);
            let requests = requests.borrow();
            if should_save {
                assert_eq!(requests.len(), 1);
                assert!(
                    !requests[0]
                        .as_object()
                        .unwrap()
                        .contains_key("expected_revision")
                );
                assert_eq!(outcome.outcome, "saved");
            } else {
                assert!(requests.is_empty(), "an outdated draft must never be sent");
                assert_eq!(outcome.outcome, "conflict");
            }
        }
    }

    #[test]
    fn capable_daemon_receives_the_revision_the_editor_started_from() {
        let _guard = crate::test_state::lock();
        let current = versioned_login(
            AFTER_EDIT,
            &["https://a.example.com", "https://remote.example.com"],
        );
        let requests = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let received = requests.clone();
        let _seam = crate::daemon::test_seam::set(move |action| match action["action"].as_str() {
            Some("ping") => Some(json!({
                "ok": true,
                "version": "test",
                "capabilities": ["cipher_update_expected_revision"]
            })),
            Some("cipher_update") => {
                received.borrow_mut().push(action);
                Some(json!({
                    "ok": false,
                    "outcome": "conflict",
                    "error": "This item changed since editing began."
                }))
            }
            Some("get_item") => panic!("with a capable daemon the write checks the revision"),
            _ => save_test_read(&action, &current),
        });
        OmawardenBridge::query_vault(VaultFilterInput::default());
        let mut draft = add_url_draft();
        draft.expected_revision = Some(BEFORE_EDIT.to_string());
        let outcome = OmawardenBridge::mutate_cipher(draft, Some("id-1".to_string()));
        assert!(!outcome.ok);
        assert_eq!(outcome.outcome, "conflict");
        let requests = requests.borrow();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0]["mutation"]["expected_revision"], BEFORE_EDIT);
        assert_eq!(requests[0]["mutation"]["id"], "id-1");
        assert!(requests[0].get("id").is_none());
    }

    #[test]
    fn real_mutation_refreshes_the_cached_inspector_for_consecutive_edits() {
        let _guard = crate::test_state::lock();
        let item = json!({
            "id": "id-1",
            "name": "GitHub",
            "type": 1,
            "type_name": "Login",
            "sub_title": "octocat",
            "favorite": false,
            "search_text": "github",
            "updated_at": BEFORE_EDIT,
            "login": {
                "username": "octocat",
                "password": "hunter2",
                "uris": [{"uri": "https://a.example.com", "match": null}]
            }
        });
        let current = std::rc::Rc::new(std::cell::RefCell::new(item));
        let updates = std::rc::Rc::new(std::cell::RefCell::new(Vec::<Value>::new()));
        let seam_current = current.clone();
        let seam_updates = updates.clone();
        let _seam = crate::daemon::test_seam::set(move |action: Value| {
            let name = action
                .get("action")
                .and_then(Value::as_str)
                .unwrap_or_default();
            match name {
                "ping" => Some(json!({
                    "ok": true,
                    "version": "test",
                    "quick_unlock": false
                })),
                "status" => Some(json!({
                    "is_unlocked": true,
                    "has_session": true,
                    "user_email": "user@example.com",
                    "server_url": "https://vault.example.com"
                })),
                "list" => Some(json!([seam_current.borrow().clone()])),
                "ssh_agent_pending" => Some(json!({"prompts": []})),
                "cipher_update" => {
                    seam_updates.borrow_mut().push(action.clone());
                    let uris = action.get("uris").cloned().unwrap_or_else(|| json!([]));
                    let mut item = seam_current.borrow_mut();
                    item["updated_at"] = json!(AFTER_EDIT);
                    if let Some(login) = item.get_mut("login").and_then(Value::as_object_mut) {
                        login.insert("uris".to_string(), uris);
                    }
                    Some(json!({
                        "ok": true,
                        "outcome": "saved",
                        "item": {
                            "id": "id-1",
                            "name": action.get("name").and_then(Value::as_str).unwrap_or("GitHub"),
                            "revisionDate": AFTER_EDIT
                        }
                    }))
                }
                "get_item" => Some(json!({"ok": true, "item": seam_current.borrow().clone()})),
                _ => None,
            }
        });

        // Populate the in-process cache from the daemon's list, as boot does.
        let snapshot = OmawardenBridge::query_vault(VaultFilterInput::default());
        assert_eq!(snapshot.items[0].uris, vec!["https://a.example.com"]);

        let uri = |value: &str| LoginUriInput {
            uri: value.to_string(),
            match_rule: None,
        };
        let first = OmawardenBridge::mutate_cipher(
            CipherMutationInput {
                expected_revision: None,
                cipher_type: "login".to_string(),
                name: Some("GitHub".to_string()),
                username: None,
                password: None,
                totp: None,
                notes: None,
                uris: Some(vec![
                    uri("https://a.example.com"),
                    uri("https://b.example.com"),
                ]),
                folder_id: None,
                favorite: None,
                card: None,
                identity: None,
                fields: None,
                remove_fields: None,
            },
            Some("id-1".to_string()),
        );
        assert!(first.ok, "{:?}", first.error);

        // Reopening the editor without a sync reads the inspector from the
        // cache; it must already show the URL that was just saved.
        let inspected = OmawardenBridge::inspect_cipher("id-1".to_string(), reveal_none());
        let shown: Vec<&str> = inspected
            .uris
            .iter()
            .map(|entry| entry.uri.as_str())
            .collect();
        assert_eq!(
            shown,
            vec!["https://a.example.com", "https://b.example.com"],
            "the editor must reopen with the URL that was just saved"
        );

        // A second edit starts from that list, so the payload keeps every URL.
        let second_uris: Vec<LoginUriInput> = inspected
            .uris
            .iter()
            .map(|entry| LoginUriInput {
                uri: entry.uri.clone(),
                match_rule: entry.match_rule,
            })
            .chain(std::iter::once(uri("https://c.example.com")))
            .collect();
        let second = OmawardenBridge::mutate_cipher(
            CipherMutationInput {
                expected_revision: None,
                cipher_type: "login".to_string(),
                name: Some("GitHub".to_string()),
                username: None,
                password: None,
                totp: None,
                notes: None,
                uris: Some(second_uris),
                folder_id: None,
                favorite: None,
                card: None,
                identity: None,
                fields: None,
                remove_fields: None,
            },
            Some("id-1".to_string()),
        );
        assert!(second.ok, "{:?}", second.error);
        let sent: Vec<String> = updates
            .borrow()
            .last()
            .expect("second cipher_update")
            .get("uris")
            .and_then(Value::as_array)
            .expect("uris array")
            .iter()
            .filter_map(|entry| entry.get("uri").and_then(Value::as_str))
            .map(str::to_string)
            .collect();
        assert_eq!(
            sent,
            vec![
                "https://a.example.com".to_string(),
                "https://b.example.com".to_string(),
                "https://c.example.com".to_string(),
            ],
            "a consecutive edit must preserve every previously saved URL"
        );
    }

    #[test]
    fn mock_stale_list_cache_serves_the_pre_mutation_rows_until_sync() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "staleListCache": true,
            "items": [
                {"id": "1", "title": "GitHub", "category": "login", "favorite": true}
            ]
        })));

        // A create lands in the live items, but `query` still serves the cache.
        let created = OmawardenBridge::mutate_cipher(
            CipherMutationInput {
                expected_revision: None,
                cipher_type: "login".to_string(),
                name: Some("GitLab".to_string()),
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
            },
            None,
        );
        assert!(created.ok, "{:?}", created.error);
        let stale = OmawardenBridge::query_vault(VaultFilterInput::default());
        assert_eq!(stale.category_counts.logins, 1);
        assert!(stale.items.iter().all(|row| row.title != "GitLab"));

        // A favorite flip is hidden until a sync refreshes the cache too.
        OmawardenBridge::mutate_cipher(
            CipherMutationInput {
                expected_revision: None,
                cipher_type: "login".to_string(),
                name: Some("GitHub".to_string()),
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
            },
            Some("1".to_string()),
        );
        let still_stale = OmawardenBridge::query_vault(VaultFilterInput::default());
        let github = still_stale
            .items
            .iter()
            .find(|row| row.id == "1")
            .expect("cached row");
        assert!(github.favorite);

        // A sync re-reads the vault, so both changes become visible.
        let synced = OmawardenBridge::sync_vault(VaultFilterInput::default());
        assert_eq!(synced.category_counts.logins, 2);
        let github = synced
            .items
            .iter()
            .find(|row| row.id == "1")
            .expect("synced row");
        assert!(!github.favorite);
    }

    #[test]
    fn mock_cipher_create_rejects_bad_input() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": []
        })));
        let outcome = OmawardenBridge::mutate_cipher(
            CipherMutationInput {
                expected_revision: None,
                cipher_type: "login".to_string(),
                name: Some("  ".to_string()),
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
            },
            None,
        );
        assert!(!outcome.ok);
        assert!(outcome.error.is_some());
    }

    #[test]
    fn mock_cipher_resolve_targets() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "GitHub", "category": "login", "username": "octocat"},
                {"id": "2", "title": "GitHub Work", "category": "login", "username": "work"}
            ]
        })));
        let exact = OmawardenBridge::resolve_cipher_target("GitHub".to_string());
        assert!(exact.ok);
        assert_eq!(exact.item.as_ref().map(|item| item.id.as_str()), Some("1"));

        let by_id = OmawardenBridge::resolve_cipher_target("2".to_string());
        assert!(by_id.ok);
        assert_eq!(
            by_id.item.as_ref().map(|item| item.name.as_str()),
            Some("GitHub Work")
        );

        let ambiguous = OmawardenBridge::resolve_cipher_target("GitHub".to_string());
        assert!(ambiguous.ok, "an exact match is not ambiguous");

        let missing = OmawardenBridge::resolve_cipher_target("Nope".to_string());
        assert!(!missing.ok);
        assert!(missing.error.is_some());
    }

    #[test]
    fn mock_cipher_resolve_is_ambiguous_for_partial_names() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "Mail Personal", "category": "login"},
                {"id": "2", "title": "Mail Work", "category": "login"}
            ]
        })));
        let ambiguous = OmawardenBridge::resolve_cipher_target("Mail".to_string());
        assert!(!ambiguous.ok);
        assert_eq!(ambiguous.candidates.len(), 2);
        assert!(ambiguous.error.is_some());
    }

    #[test]
    fn mock_trashed_items_stay_out_of_the_active_vault() {
        let _guard = crate::test_state::lock();
        let snapshot = OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {
                    "id": "1",
                    "title": "GitHub",
                    "category": "login",
                    "username": "octocat",
                    "password": "s3cret",
                    "totp": "JBSWY3DPEHPK3PXP"
                },
                {
                    "id": "2",
                    "title": "Old GitHub",
                    "category": "login",
                    "username": "octocat",
                    "password": "hunter2",
                    "totp": "JBSWY3DPEHPK3PXP",
                    "deletedAt": "2026-01-02T03:04:05Z"
                }
            ]
        })));

        // The active snapshot is the daemon's active `list`: the trashed item
        // is not in it, in the filtered rows or in `allItems`.
        assert_eq!(snapshot.total_count, 1);
        assert_eq!(snapshot.items.len(), 1);
        assert_eq!(snapshot.items[0].id, "1");
        assert_eq!(snapshot.all_items.len(), 1);
        assert!(snapshot.items.iter().all(|row| row.deleted_at.is_none()));

        // Nor does an active-vault path reach it: the per-item reads resolve
        // the active cache and the daemon, both of which are active-only.
        let inspected = OmawardenBridge::inspect_cipher("2".to_string(), reveal_none());
        assert!(inspected.password.is_none());
        assert!(
            inspected.error.is_some(),
            "a trashed item is inspectable only once the Trash has been read"
        );

        let totp = OmawardenBridge::refresh_totp("2".to_string());
        assert!(!totp.valid);
        assert!(totp.error.is_some());

        let copied =
            OmawardenBridge::copy_cipher_field("2".to_string(), "password".to_string(), None);
        assert!(!copied.ok);
        assert_eq!(copied.error.as_deref(), Some("Item not found."));

        let tick = OmawardenBridge::poll_daemon_tick(Some("2".to_string()));
        assert!(tick.totp.is_none(), "a trashed item has no live TOTP");

        // And active target resolution does not offer it either.
        let resolved = OmawardenBridge::resolve_cipher_target("Old GitHub".to_string());
        assert!(!resolved.ok);

        // The active item still answers on every one of those paths.
        assert!(
            OmawardenBridge::inspect_cipher("1".to_string(), reveal_none())
                .error
                .is_none()
        );
        assert!(OmawardenBridge::refresh_totp("1".to_string()).valid);
        assert!(
            OmawardenBridge::poll_daemon_tick(Some("1".to_string()))
                .totp
                .is_some()
        );
        assert!(
            OmawardenBridge::resolve_cipher_target("GitHub".to_string())
                .item
                .is_some()
        );
    }

    #[test]
    fn mock_trash_lists_deleted_items_newest_first() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "Active", "category": "login"},
                {"id": "2", "title": "Older", "category": "login", "deletedAt": "2026-01-01T00:00:00Z"},
                {"id": "3", "title": "Newer", "category": "login", "deletedAt": "2026-02-01T00:00:00Z"}
            ]
        })));

        assert_eq!(OmawardenBridge::mock_trash_queries(), 0);
        let trash = OmawardenBridge::query_trash(VaultFilterInput::default());
        assert_eq!(OmawardenBridge::mock_trash_queries(), 1);

        let ids: Vec<&str> = trash.all_items.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(ids, vec!["3", "2"]);
        assert!(trash.all_items.iter().all(|row| row.deleted_at.is_some()));
        assert!(
            trash
                .all_items
                .iter()
                .all(|row| row.category == ItemCategory::Login)
        );

        // The active snapshot still holds only the active item, so reading the
        // Trash did not leak into the cache.
        let active = OmawardenBridge::query_vault(VaultFilterInput::default());
        assert_eq!(active.all_items.len(), 1);
        assert_eq!(active.all_items[0].id, "1");
    }

    #[test]
    fn mock_trash_ignores_the_active_scope_and_folder() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {
                    "id": "1",
                    "title": "Old Work Login",
                    "category": "login",
                    "organization": "Acme",
                    "folder": "Work",
                    "deletedAt": "2026-02-01T00:00:00Z"
                }
            ]
        })));

        let trash = OmawardenBridge::query_trash(VaultFilterInput {
            search: String::new(),
            category: ItemCategory::All,
            scope_id: Some("personal".to_string()),
            folder_id: Some("folder:Work".to_string()),
        });
        assert_eq!(
            trash.all_items.len(),
            1,
            "the Trash is server-wide, so a stale scope or folder cannot narrow it"
        );
    }

    #[test]
    fn mock_trash_details_become_inspectable_after_the_read() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {"id": "1", "title": "GitHub", "category": "login", "username": "octocat"},
                {
                    "id": "2",
                    "title": "Old GitHub",
                    "category": "login",
                    "username": "octocat",
                    "password": "hunter2",
                    "totp": "JBSWY3DPEHPK3PXP",
                    "notes": "recover me",
                    "reprompt": 1,
                    "deletedAt": "2026-01-02T03:04:05Z"
                }
            ]
        })));

        assert!(
            OmawardenBridge::inspect_cipher("2".to_string(), reveal_none())
                .error
                .is_some(),
            "the list reply is the only channel, so nothing is readable before it"
        );

        OmawardenBridge::query_trash(VaultFilterInput::default());

        let masked = OmawardenBridge::inspect_cipher("2".to_string(), reveal_none());
        assert!(masked.error.is_none(), "{:?}", masked.error);
        assert_eq!(masked.title, "Old GitHub");
        assert_eq!(masked.username.as_deref(), Some("octocat"));
        assert_eq!(masked.notes.as_deref(), Some("recover me"));
        assert!(
            masked.password.is_none(),
            "a trashed password starts masked, exactly as an active one"
        );
        assert_eq!(
            masked.reprompt, 1,
            "the cipher's re-prompt flag survives the Trash read"
        );
        assert!(
            masked.totp.as_ref().is_some_and(|totp| totp.valid),
            "the live code comes from the seed the read carried"
        );

        let mut reveal = reveal_none();
        reveal.reveal_password = true;
        let revealed = OmawardenBridge::inspect_cipher("2".to_string(), reveal);
        assert_eq!(revealed.password.as_deref(), Some("hunter2"));

        assert!(
            OmawardenBridge::refresh_totp("2".to_string()).valid,
            "the ticker refreshes a trashed code without a per-item read"
        );
    }

    #[test]
    fn mock_purging_a_cipher_drops_its_trash_details() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {
                    "id": "2",
                    "title": "Old GitHub",
                    "category": "login",
                    "username": "octocat",
                    "totp": "JBSWY3DPEHPK3PXP",
                    "deletedAt": "2026-01-02T03:04:05Z"
                }
            ]
        })));
        OmawardenBridge::query_trash(VaultFilterInput::default());
        assert!(
            OmawardenBridge::inspect_cipher("2".to_string(), reveal_none())
                .error
                .is_none()
        );

        let purged = OmawardenBridge::delete_trash_cipher("2".to_string());
        assert!(purged.ok, "{:?}", purged.error);

        assert!(
            OmawardenBridge::inspect_cipher("2".to_string(), reveal_none())
                .error
                .is_some(),
            "a purged cipher leaves nothing to inspect"
        );
        assert!(!OmawardenBridge::refresh_totp("2".to_string()).valid);
    }

    #[test]
    fn mock_lock_clears_the_trash_details() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "unlocked",
            "items": [
                {
                    "id": "2",
                    "title": "Old GitHub",
                    "category": "login",
                    "username": "octocat",
                    "deletedAt": "2026-01-02T03:04:05Z"
                }
            ]
        })));
        OmawardenBridge::query_trash(VaultFilterInput::default());
        assert!(
            OmawardenBridge::inspect_cipher("2".to_string(), reveal_none())
                .error
                .is_none()
        );

        OmawardenBridge::lock_or_logout(false);

        assert!(
            OmawardenBridge::inspect_cipher("2".to_string(), reveal_none())
                .error
                .is_some(),
            "a lock drops the decrypted Trash details with the session"
        );
    }

    #[test]
    fn blank_codes_are_omitted_from_the_in_process_call() {
        assert_eq!(normalize_optional_code(Some("   ".to_string())), None);
        assert_eq!(
            normalize_optional_code(Some(" 123456 ".to_string())),
            Some("123456".to_string())
        );
        let code = " 123456 ";
        let code = code.trim();
        assert_eq!(
            if code.is_empty() { None } else { Some(code) },
            Some("123456")
        );
    }

    #[test]
    fn log_pipeline_records_state_transitions_and_failures() {
        let _guard = crate::test_state::lock();
        OmawardenBridge::configure_mock_state(mock_state_json(json!({
            "phase": "locked",
            "logs": [],
        })));

        // An empty master password is a failed authentication state.
        let failed = OmawardenBridge::authenticate(AuthActionInput {
            kind: AuthKind::Unlock,
            email: String::new(),
            password: String::new(),
            client_id: String::new(),
            client_secret: String::new(),
            code: String::new(),
            provider: None,
            remember_email: None,
            new_device_otp: None,
        })
        .unwrap();
        assert_eq!(failed.phase, AppPhase::Locked);

        OmawardenBridge::authenticate(AuthActionInput {
            kind: AuthKind::Unlock,
            email: String::new(),
            password: "correct horse battery staple".to_string(),
            client_id: String::new(),
            client_secret: String::new(),
            code: String::new(),
            provider: None,
            remember_email: None,
            new_device_otp: None,
        })
        .unwrap();
        OmawardenBridge::lock_or_logout(false);

        let logs = OmawardenBridge::get_settings().diagnostics.logs;
        assert!(
            logs.iter()
                .any(|line| line.contains("[ERROR] [app:auth]") && line.contains("failed")),
            "no error line for the failed authentication: {logs:?}"
        );
        assert!(
            logs.iter()
                .any(|line| line.contains("[INFO] [app:auth]") && line.contains("unlocked")),
            "no info line for the unlock: {logs:?}"
        );
        assert!(
            logs.iter()
                .any(|line| line.contains("[INFO] [app:auth]") && line.contains("locked")),
            "no info line for the lock: {logs:?}"
        );
    }

    #[test]
    fn macos_keychain_readiness_gates_startup_and_advances_after_unlock() {
        let _guard = test_state::lock();

        // 1. macOS `ready`: boot skips DependencyCheck directly to Login.
        OmawardenBridge::configure_mock_state(
            serde_json::json!({
                "host": "macos",
                "phase": "login",
                "keychainReadiness": "ready"
            })
            .to_string(),
        );
        let ready_boot = OmawardenBridge::boot(None);
        assert_eq!(ready_boot.phase, AppPhase::Login);
        let ready_deps = OmawardenBridge::check_dependencies();
        assert_eq!(
            ready_deps.keychain_readiness.state,
            KeychainReadinessStateView::Ready
        );
        assert_eq!(ready_deps.keychain_readiness.unlock_command, None);

        // 2. macOS `locked`: boot pauses on DependencyCheck, unlock transitions to Ready,
        //    and re-booting advances to Login.
        OmawardenBridge::configure_mock_state(
            serde_json::json!({
                "host": "macos",
                "phase": "login",
                "keychainReadiness": "locked"
            })
            .to_string(),
        );
        let locked_boot = OmawardenBridge::boot(None);
        assert_eq!(locked_boot.phase, AppPhase::DependencyCheck);
        let locked_deps = OmawardenBridge::check_dependencies();
        assert_eq!(
            locked_deps.keychain_readiness.state,
            KeychainReadinessStateView::Locked
        );
        assert_eq!(
            locked_deps.keychain_readiness.unlock_command.as_deref(),
            Some(omawarden::keyring::MACOS_KEYCHAIN_UNLOCK_COMMAND)
        );

        let unlocked = OmawardenBridge::unlock_macos_keychain();
        assert_eq!(unlocked.state, KeychainReadinessStateView::Ready);
        let post_unlock_boot = OmawardenBridge::boot(None);
        assert_eq!(post_unlock_boot.phase, AppPhase::Login);

        // 3. macOS `interactionNotAllowed`: boot pauses on DependencyCheck with OSStatus -25308
        //    and copyable unlock command; unlock_macos_keychain stays blocked without prompting.
        OmawardenBridge::configure_mock_state(
            serde_json::json!({
                "host": "macos",
                "phase": "login",
                "keychainReadiness": "interactionNotAllowed"
            })
            .to_string(),
        );
        let blocked_boot = OmawardenBridge::boot(None);
        assert_eq!(blocked_boot.phase, AppPhase::DependencyCheck);
        let blocked_deps = OmawardenBridge::check_dependencies();
        assert_eq!(
            blocked_deps.keychain_readiness.state,
            KeychainReadinessStateView::InteractionNotAllowed
        );
        assert_eq!(
            blocked_deps.keychain_readiness.os_status,
            Some(omawarden::keyring::ERR_SEC_INTERACTION_NOT_ALLOWED)
        );
        assert_eq!(
            blocked_deps.keychain_readiness.unlock_command.as_deref(),
            Some(omawarden::keyring::MACOS_KEYCHAIN_UNLOCK_COMMAND)
        );
        assert_eq!(
            OmawardenBridge::unlock_macos_keychain().state,
            KeychainReadinessStateView::InteractionNotAllowed
        );

        // 4. Linux always reports `unsupported` and never gates startup on macOS Keychain.
        OmawardenBridge::configure_mock_state(
            serde_json::json!({
                "host": "linux",
                "phase": "login",
                "keychainReadiness": "locked"
            })
            .to_string(),
        );
        let linux_boot = OmawardenBridge::boot(None);
        assert_eq!(linux_boot.phase, AppPhase::Login);
        let linux_deps = OmawardenBridge::check_dependencies();
        assert_eq!(
            linux_deps.keychain_readiness.state,
            KeychainReadinessStateView::Unsupported
        );
        assert_eq!(linux_deps.keychain_readiness.os_status, None);
        assert_eq!(linux_deps.keychain_readiness.unlock_command, None);
    }
}
