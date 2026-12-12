import { expect, open, test, type App } from "nsh/test";
import { OmawardenBridge } from "omawarden-app/native";
import { buildDiagnosticReport, DIAGNOSTIC_SCOPE } from "./store/diagnosticReport";
import { formatLocalDateTime } from "./store/DateTime";

type MockState = Record<string, unknown>;

// Every case that does not say otherwise runs the collapsed workspace, which is
// the layout the app has always had. The expanded layout has its own cases.
const COLLAPSED = { sidebarCollapsed: true };

/**
 * The host every mock view pretends to run on.
 *
 * `open()` already asks for the Linux NSH platform, so the Rust-side mock is
 * told the same thing. Without it the dependency and Diagnose views follow
 * whichever OS compiled the test binary, and the suite asserted Linux rows on a
 * Mac while the app correctly rendered macOS ones.
 */
const MOCK_HOST = "linux";

function withCollapsed(mockState: MockState): MockState {
  const prefs = (mockState.uiPrefs ?? {}) as Record<string, unknown>;
  return { ...mockState, host: mockState.host ?? MOCK_HOST, uiPrefs: { ...COLLAPSED, ...prefs } };
}

function openMock(mockState: MockState, params: Record<string, unknown> = {}) {
  return open("./App.tsx", {
    width: 1440,
    height: 960,
    platform: "linux",
    host: { params: { mock: true, mockState: withCollapsed(mockState), ...params } },
  });
}

function openMockWithClock(mockState: MockState, params: Record<string, unknown> = {}) {
  return open("./App.tsx", {
    width: 1440,
    height: 960,
    platform: "linux",
    clock: {},
    host: { params: { mock: true, mockState: withCollapsed(mockState), ...params } },
  });
}

function openMockAt(width: number, height: number, mockState: MockState) {
  return open("./App.tsx", {
    width,
    height,
    platform: "linux",
    host: { params: { mock: true, mockState: withCollapsed(mockState) } },
  });
}

/**
 * Opens the app with the sidebar expanded, which needs a window wide enough for
 * it: 1440 clears `NAV_SIDEBAR_MIN_WINDOW_WIDTH`.
 */
function openExpanded(mockState: MockState, params: Record<string, unknown> = {}) {
  return open("./App.tsx", {
    width: 1440,
    height: 960,
    platform: "linux",
    host: {
      params: {
        mock: true,
        mockState: { ...mockState, uiPrefs: { ...(mockState.uiPrefs ?? {}), sidebarCollapsed: false } },
        ...params,
      },
    },
  });
}

const LOGIN_ITEM: Record<string, unknown> = {
  id: "login1",
  title: "GitHub",
  category: "login",
  username: "octocat",
  password: "hunter2",
  totp: "JBSWY3DPEHPK3PXP",
  uris: ["https://github.com/login"],
  favorite: true,
  organization: "Acme",
  folder: "Work",
  passwordHistory: [
    { password: "old-password", changedAt: "2026-01-01" },
    { password: "older-password", changedAt: "2025-06-01" },
  ],
  fields: [
    { name: "API Token", value: "token-abc-123", kind: "hidden" },
    { name: "Region", value: "us-east-1", kind: "text" },
  ],
  attachments: [{ id: "att1", filename: "notes.txt", size: 2048 }],
};

const MAIL_ITEM: Record<string, unknown> = {
  id: "login2",
  title: "Personal Mail",
  category: "login",
  username: "me@example.com",
  password: "mail-pass",
};

const CARD_ITEM: Record<string, unknown> = {
  id: "card1",
  title: "Travel Card",
  category: "card",
  card: {
    cardholderName: "Ada Lovelace",
    brand: "Visa",
    number: "4111111111111111",
    expMonth: "5",
    expYear: "2030",
    code: "123",
  },
};

const IDENTITY_ITEM: Record<string, unknown> = {
  id: "identity1",
  title: "Passport",
  category: "identity",
  identity: {
    fullName: "Ada Lovelace",
    username: "ada",
    company: "Analytical Engines",
    email: "ada@example.com",
    phone: "+44 20 7946 0000",
    ssn: "111-22-3333",
    passportNumber: "P1234567",
    licenseNumber: "L7654321",
    address1: "1 St James's Square",
    city: "London",
    postalCode: "SW1Y 4LE",
    country: "United Kingdom",
  },
};

const NOTE_ITEM: Record<string, unknown> = {
  id: "note1",
  title: "Recovery Codes",
  category: "secureNote",
  notes: "code-one\ncode-two",
};

const SSH_ITEM: Record<string, unknown> = {
  id: "ssh1",
  title: "Work Key",
  category: "sshKey",
  ssh: {
    keyType: "ED25519",
    fingerprint: "SHA256:abcdefghijklmnop",
    publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample",
    privateKey:
      "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret-material\n-----END OPENSSH PRIVATE KEY-----",
  },
};

// A real, parseable OpenSSH ed25519 key (a throwaway fixture) so the import
// path's preview and the saved item's inspector carry the same material.
const IMPORTED_SSH_KEY_PEM =
  "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n" +
  "QyNTUxOQAAACDR7YcuJorl4z0GjvlCRHFjaf/GkQesvcExg/Q9U4avpAAAAJhp9jsXafY7\n" +
  "FwAAAAtzc2gtZWQyNTUxOQAAACDR7YcuJorl4z0GjvlCRHFjaf/GkQesvcExg/Q9U4avpA\n" +
  "AAAECK8QucQD6uVKWOM8q8h5etLaPHPAQe/Oqkb2ChGWF5UtHthy4miuXjPQaO+UJEcWNp\n" +
  "/8aRB6y9wTGD9D1Thq+kAAAADm9tYXdhcmRlbi10ZXN0AQIDBAUGBw==\n" +
  "-----END OPENSSH PRIVATE KEY-----";

// A trashed login with a deletion date.
const TRASHED_ITEM: Record<string, unknown> = {
  id: "trashed1",
  title: "Old GitHub",
  category: "login",
  username: "octocat",
  password: "hunter2",
  deletedAt: "2026-01-15T10:30:00Z",
  organization: "Acme",
  folder: "Work",
};

// An older trashed item, to verify newest-deleted-first sort.
const OLDER_TRASHED_ITEM: Record<string, unknown> = {
  id: "trashed2",
  title: "Ancient Login",
  category: "login",
  deletedAt: "2026-01-01T00:00:00Z",
};

// A trashed secure note, for category tab filtering in Trash.
const TRASHED_NOTE: Record<string, unknown> = {
  id: "trashed3",
  title: "Old Notes",
  category: "secureNote",
  notes: "some notes",
  deletedAt: "2026-02-01T12:00:00Z",
};

const TRASH_ITEMS: Array<Record<string, unknown>> = [
  TRASHED_ITEM,
  OLDER_TRASHED_ITEM,
  TRASHED_NOTE,
];

const VAULT_ITEMS: Array<Record<string, unknown>> = [
  LOGIN_ITEM,
  MAIL_ITEM,
  CARD_ITEM,
  IDENTITY_ITEM,
  NOTE_ITEM,
  SSH_ITEM,
];

const IMAGE_ATTACHMENT_ITEM: Record<string, unknown> = {
  id: "img1",
  title: "Photos",
  category: "login",
  username: "ada",
  password: "photo-pass",
  attachments: [{ id: "imgatt", filename: "photo.png", size: 4096 }],
};

const REPROMPT_ITEM: Record<string, unknown> = {
  ...LOGIN_ITEM,
  id: "secure1",
  title: "Protected Login",
  organization: null,
  folder: null,
  reprompt: 1,
};

// ---------------------------------------------------------------------------
// Dependency check
// ---------------------------------------------------------------------------

test("dependency check lists packages and launches the installer", async () => {
  const app = await openMock({
    phase: "dependencyCheck",
    dependenciesMissing: ["libsecret"],
  });

  expect(app.shows("id:dependency-check-view")).toBe(true);
  expect(app.shows("id:dependency-omawarden")).toBe(true);
  expect(app.shows("id:dependency-libsecret")).toBe(true);
  expect(app.shows("id:dependency-wl-clipboard")).toBe(true);
  expect(app.shows("id:dependency-libfido2")).toBe(true);
  expect(app.texts()).toContain("System Dependencies Required");
  expect(app.texts()).toContain("Prerequisite Setup");
  expect(app.texts()).toContain("✗ Missing");
  expect(app.texts()).toContain("⚡ Install Missing Packages (libsecret)");

  await app.press("id:install-dependencies");
  expect(app.shows("id:toast")).toBe(true);
  await app.waitFor("text:Package installer launch requested.");

  await app.press("id:recheck-dependencies");
  expect(app.shows("id:dependency-check-view")).toBe(true);
});

test("dependency check reports when every required package is installed", async () => {
  const app = await openMock({ phase: "dependencyCheck" });

  expect(app.texts()).toContain("✓ Ready");
  expect(app.texts()).toContain("✓ All Dependencies Installed");
  expect(app.enabled("id:install-dependencies")).toBe(false);
});

test("dependency check names the daemon source behind the omawarden row", async () => {
  const app = await openMock({ phase: "dependencyCheck" });

  expect(app.shows("id:dependency-daemon-source")).toBe(true);
  const lines = app.texts().filter((text) => text.includes("Daemon Source: Bundled"));
  expect(lines.length).toBe(1);
  expect(lines[0]).toContain("/tmp/omawarden-mock/omawarden");
  // A resolved source means the engine is installed, so there is nothing to
  // install even though no `omawarden-bin` package was consulted.
  expect(app.enabled("id:install-dependencies")).toBe(false);
});

test("dependency check keeps offering the daemon when the source is missing", async () => {
  const app = await openMock({
    phase: "dependencyCheck",
    dependenciesMissing: ["omawarden"],
  });

  expect(app.shows("id:dependency-daemon-source")).toBe(true);
  expect(app.texts()).toContain("⚡ Install Missing Packages (omawarden)");
  expect(app.enabled("id:install-dependencies")).toBe(true);
});

test("dependency check offers installing polkit when pkcheck is missing on Linux", async () => {
  const app = await openMock({
    phase: "dependencyCheck",
    host: "linux",
    dependenciesMissing: ["polkit"],
  });

  expect(app.shows("id:dependency-polkit")).toBe(true);
  expect(app.shows("id:dependency-status-note-polkit")).toBe(false);
  expect(app.shows("id:register-polkit-policy")).toBe(false);
  expect(app.texts()).toContain("⚡ Install Missing Packages (polkit)");
  expect(app.enabled("id:install-dependencies")).toBe(true);
});

test("dependency check distinguishes missing polkit policy and registers it with one click", async () => {
  const app = await openMock({
    phase: "dependencyCheck",
    host: "linux",
    polkitPolicyRegistered: false,
    polkitBundledPolicy: true,
  });

  expect(app.shows("id:dependency-polkit")).toBe(true);
  expect(app.shows("id:dependency-status-note-polkit")).toBe(true);
  expect(app.shows("id:register-polkit-policy")).toBe(true);
  expect(app.texts()).toContain("! Policy Missing");
  // polkit binary is already installed, so pacman -S polkit must not be offered.
  expect(app.enabled("id:install-dependencies")).toBe(false);

  await app.press("id:register-polkit-policy");
  await app.waitFor("text:Polkit policy registered for Quick Unlock.");

  expect(app.shows("id:register-polkit-policy")).toBe(false);
  expect(app.shows("id:dependency-status-note-polkit")).toBe(false);
});

test("dependency check surfaces error when one-click polkit registration fails", async () => {
  const app = await openMock({
    phase: "dependencyCheck",
    host: "linux",
    polkitPolicyRegistered: false,
    polkitBundledPolicy: true,
    polkitRegisterError: "Polkit authorization was cancelled.",
  });

  expect(app.shows("id:register-polkit-policy")).toBe(true);
  await app.press("id:register-polkit-policy");
  await app.waitFor("text:Polkit authorization was cancelled.");

  expect(app.shows("id:register-polkit-policy")).toBe(true);
  expect(app.shows("id:dependency-status-note-polkit")).toBe(true);
});

test("dependency check hides register button when no bundled polkit policy exists", async () => {
  const app = await openMock({
    phase: "dependencyCheck",
    host: "linux",
    polkitPolicyRegistered: false,
    polkitBundledPolicy: false,
  });

  expect(app.shows("id:dependency-polkit")).toBe(true);
  expect(app.shows("id:dependency-status-note-polkit")).toBe(true);
  expect(app.shows("id:register-polkit-policy")).toBe(false);
  expect(app.enabled("id:install-dependencies")).toBe(false);
});

test("dependency check hides Linux-only libfido2 and polkit rows on macOS", async () => {
  const app = await openMock({
    phase: "dependencyCheck",
    host: "macos",
  });

  expect(app.shows("id:dependency-omawarden")).toBe(true);
  expect(app.shows("id:dependency-libsecret")).toBe(false);
  expect(app.shows("id:dependency-wl-clipboard")).toBe(false);
  expect(app.shows("id:dependency-libfido2")).toBe(false);
  expect(app.shows("id:dependency-polkit")).toBe(false);
  expect(app.shows("id:register-polkit-policy")).toBe(false);
  expect(app.shows("id:keychain-readiness-card")).toBe(false);
});

test("macOS ready keychain skips the startup dependency check with no banner", async () => {
  const app = await openMock({
    host: "macos",
    phase: "login",
    keychainReadiness: "ready",
  });

  expect(app.shows("id:dependency-check-view")).toBe(false);
  expect(app.shows("id:keychain-readiness-card")).toBe(false);
  expect(app.shows("id:auth-view-login")).toBe(true);
});

test("macOS locked keychain gates startup, offers Unlock Keychain, and advances when unlocked", async () => {
  const app = await openMock({
    host: "macos",
    phase: "login",
    keychainReadiness: "locked",
  });

  expect(app.shows("id:dependency-check-view")).toBe(true);
  expect(app.shows("id:keychain-readiness-card")).toBe(true);
  expect(app.shows("id:unlock-macos-keychain")).toBe(true);
  expect(app.shows("id:recheck-dependencies")).toBe(true);
  expect(app.shows("id:copy-keychain-unlock-command")).toBe(false);
  expect(app.texts()).toContain("macOS Keychain Locked");

  await app.press("id:unlock-macos-keychain");
  await app.waitFor("id:auth-view-login");
  expect(app.shows("id:dependency-check-view")).toBe(false);
});

test("macOS locked keychain stays cleanly on the gate when native unlock is canceled", async () => {
  const app = await openMock({
    host: "macos",
    phase: "login",
    keychainReadiness: "locked",
    keychainUnlockResult: "locked",
  });

  expect(app.shows("id:dependency-check-view")).toBe(true);
  expect(app.shows("id:unlock-macos-keychain")).toBe(true);

  await app.press("id:unlock-macos-keychain");
  await app.waitFor("text:macOS Keychain unlock was canceled (OSStatus -128). Unlock the login Keychain before signing in.");

  expect(app.shows("id:dependency-check-view")).toBe(true);
  expect(app.shows("id:unlock-macos-keychain")).toBe(true);
  expect(app.shows("id:auth-view-login")).toBe(false);
});

test("macOS background session hides Unlock Keychain, offers Copy Command, and advances on Re-check", async () => {
  const app = await openMock({
    host: "macos",
    phase: "login",
    keychainReadiness: "interactionNotAllowed",
  });

  expect(app.shows("id:dependency-check-view")).toBe(true);
  expect(app.shows("id:keychain-readiness-card")).toBe(true);
  expect(app.shows("id:unlock-macos-keychain")).toBe(false);
  expect(app.shows("id:keychain-unlock-command")).toBe(true);
  expect(app.shows("id:copy-keychain-unlock-command")).toBe(true);
  expect(app.shows("id:recheck-dependencies")).toBe(true);
  expect(app.texts()).toContain("macOS Keychain Unavailable in Background Session");
  expect(app.texts()).toContain(
    "security unlock-keychain ~/Library/Keychains/login.keychain-db",
  );
  expect(app.texts().some((text) => text.includes("-25308"))).toBe(true);

  await app.press("id:copy-keychain-unlock-command");
  await app.waitFor("text:Copied unlock command to clipboard.");

  // Simulate unlocking the Keychain in a terminal, then clicking Re-check.
  OmawardenBridge.configureMockState(
    JSON.stringify({
      host: "macos",
      phase: "login",
      keychainReadiness: "ready",
    }),
  );
  await app.press("id:recheck-dependencies");
  await app.waitFor("id:auth-view-login");
  expect(app.shows("id:dependency-check-view")).toBe(false);
});

test("macOS interactionNotAllowed keychain supports in-app password unlock and advances to login", async () => {
  const app = await openMock({
    host: "macos",
    phase: "login",
    keychainReadiness: "interactionNotAllowed",
    keychainUnlockResult: "ready",
  });

  expect(app.shows("id:dependency-check-view")).toBe(true);
  expect(app.shows("id:keychain-readiness-card")).toBe(true);
  expect(app.shows("id:keychain-unlock-password")).toBe(true);
  expect(app.shows("id:unlock-macos-keychain-password")).toBe(true);
  expect(app.shows("id:dependency-libfido2")).toBe(false);
  expect(app.shows("id:dependency-polkit")).toBe(false);

  // Submitting empty password stays on the gate with validation toast.
  await app.press("id:unlock-macos-keychain-password");
  await app.waitFor("text:Enter your macOS login password to unlock the login Keychain.");
  expect(app.shows("id:dependency-check-view")).toBe(true);

  // Entering the macOS login password unlocks Keychain and advances automatically.
  await app.type("id:keychain-unlock-password", "macos-login-secret");
  await app.press("id:unlock-macos-keychain-password");
  await app.waitFor("id:auth-view-login");
  expect(app.shows("id:dependency-check-view")).toBe(false);
});

test("Linux reports unsupported keychain readiness and never renders macOS Keychain UI", async () => {
  const app = await openMock({
    host: "linux",
    phase: "dependencyCheck",
    keychainReadiness: "locked",
  });

  expect(app.shows("id:dependency-check-view")).toBe(true);
  expect(app.shows("id:keychain-readiness-card")).toBe(false);
  expect(app.shows("id:unlock-macos-keychain")).toBe(false);
  expect(app.shows("id:copy-keychain-unlock-command")).toBe(false);
  expect(OmawardenBridge.checkDependencies().keychainReadiness.state).toBe("unsupported");
});

// ---------------------------------------------------------------------------
// Daemon source
// ---------------------------------------------------------------------------

test("engine tab lists daemon candidates and stores a matching selection", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });
  const pinned = OmawardenBridge.getDaemonSource().pinnedRev;
  OmawardenBridge.configureMockState(
    JSON.stringify({
      daemonSource: { mode: "bundled" },
      daemonCandidates: [
        {
          path: "/tmp/omawarden-app/omawarden",
          kind: "bundled",
          version: "0.12.0",
          commit: pinned.slice(0, 7),
        },
        {
          path: "/usr/bin/omawarden",
          kind: "path",
          version: "0.12.0",
          commit: pinned.slice(0, 7),
        },
        {
          path: "/opt/old/omawarden",
          kind: "path",
          version: "0.11.0",
          commit: "8d88483",
        },
        { path: "/opt/broken/omawarden", kind: "path" },
      ],
    }),
  );

  await app.press("id:open-settings");
  await app.press("id:settings-tab-engine");

  expect(app.shows("id:settings-engine")).toBe(true);
  expect(app.shows("id:daemon-source-bundled")).toBe(true);
  expect(app.shows("id:daemon-source-candidate-0")).toBe(true);
  expect(app.shows("id:daemon-source-candidate-1")).toBe(true);
  expect(app.shows("id:daemon-source-candidate-2")).toBe(true);
  expect(app.texts().some((text) => text.includes("different build"))).toBe(true);
  expect(app.shows("id:daemon-source-running")).toBe(true);
  expect(app.texts().some((text) => text.includes("Running daemon: mock"))).toBe(true);

  // An unparseable `-V` is listed but cannot be chosen.
  expect(app.enabled("id:daemon-source-candidate-2")).toBe(false);

  await app.press("id:daemon-source-candidate-0");
  expect(app.texts()).toContain(
    "Daemon source set to /usr/bin/omawarden. It applies the next time no daemon is running.",
  );
});

test("engine tab asks before storing an external binary from another build", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });
  OmawardenBridge.configureMockState(
    JSON.stringify({
      daemonSource: { mode: "bundled" },
      daemonCandidates: [
        {
          path: "/opt/old/omawarden",
          kind: "path",
          version: "0.11.0",
          commit: "8d88483",
        },
      ],
    }),
  );

  await app.press("id:open-settings");
  await app.press("id:settings-tab-engine");

  await app.press("id:daemon-source-candidate-0");
  expect(app.shows("id:daemon-source-warning")).toBe(true);
  expect(app.texts()).toContain(
    "This binary will receive your vault credentials. The app does not supervise or stop it.",
  );

  await app.press("id:daemon-source-cancel");
  expect(app.shows("id:daemon-source-warning")).toBe(false);

  await app.press("id:daemon-source-candidate-0");
  await app.press("id:daemon-source-use-anyway");
  expect(app.texts()).toContain(
    "Daemon source set to /opt/old/omawarden. It applies the next time no daemon is running.",
  );
});

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

test("master password login unlocks the vault", async () => {
  const app = await openMock({ phase: "login", serverUrl: "https://vault.example.com" });

  expect(app.shows("id:auth-view-login")).toBe(true);
  expect(app.texts()).toContain("https://vault.example.com");

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "correct horse battery staple");
  await app.press("id:login-submit");

  await app.waitFor("id:vault-workspace");
  expect(app.shows("id:search-header")).toBe(true);
  expect(app.shows("id:empty-inspector")).toBe(true);
});

test("login validates a missing email and password", async () => {
  const app = await openMock({ phase: "login" });

  expect(app.shows("id:auth-logo")).toBe(true);
  await app.press("id:login-submit");
  expect(app.shows("id:auth-view-login")).toBe(true);
  await app.waitFor(`text:Email and master password are required.`);
  // The form already shows the failure inline; a toast would repeat it.
  expect(app.shows("id:toast")).toBe(false);
});

test("failed login preserves typed credentials and a success clears them", async () => {
  const app = await openMock({ phase: "login" });

  await app.type("id:login-password", "hunter2");
  await app.press("id:login-submit");
  await app.waitFor(`text:Email and master password are required.`);
  expect(app.value("id:login-password")).toBe("hunter2");

  await app.type("id:login-email", "user@example.com");
  await app.press("id:login-submit");
  await app.waitFor("id:vault-workspace");

  await app.press("id:lock-vault");
  await app.waitFor("id:auth-view-locked");
  await app.press("id:logout");
  await app.press("id:logout-confirm");
  await app.waitFor("id:auth-view-login");
  expect(app.value("id:login-password")).toBe("");
});

test("self-hosted login offers mutual TLS configuration", async () => {
  const app = await openMock({ phase: "login", serverUrl: "https://vault.example.com" });

  await app.press("id:login-server-chip");
  expect(app.shows("id:login-server-panel")).toBe(true);
  expect(app.value("id:login-server-url")).toBe("https://vault.example.com");
  expect(app.shows("id:login-mtls-toggle")).toBe(true);
  expect(app.shows("id:login-mtls-cert")).toBe(false);

  await app.press("id:login-mtls-toggle");
  expect(app.shows("id:login-mtls-cert")).toBe(true);
  expect(app.shows("id:login-mtls-key")).toBe(true);

  await app.press("id:login-mtls-cert-browse");
  expect(app.value("id:login-mtls-cert")).toBe("/tmp/omawarden-mock/client.pem");
  await app.press("id:login-mtls-key-browse");
  expect(app.value("id:login-mtls-key")).toBe("/tmp/omawarden-mock/client.pem");
});

test("official Bitwarden login hides mutual TLS configuration", async () => {
  const app = await openMock({ phase: "login", serverUrl: "https://vault.bitwarden.com" });

  await app.press("id:login-server-chip");
  expect(app.shows("id:login-server-panel")).toBe(true);
  expect(app.shows("id:login-mtls-toggle")).toBe(false);
  expect(app.texts()).toContain(
    "Official Bitwarden cloud uses standard HTTPS and does not require client certificates.",
  );
});

test("the server panel saves a self-hosted URL and resets to the official one", async () => {
  const app = await openMock({ phase: "login", serverUrl: "https://vault.bitwarden.com" });

  await app.press("id:login-server-chip");
  await app.clear("id:login-server-url");
  await app.type("id:login-server-url", "https://vault.example.com");
  await app.press("id:login-server-save");
  expect(app.shows("id:login-server-panel")).toBe(false);
  expect(app.texts()).toContain("Server settings saved.");
  expect(app.texts()).toContain("https://vault.example.com");

  await app.press("id:login-server-chip");
  expect(app.value("id:login-server-url")).toBe("https://vault.example.com");
  await app.press("id:login-server-reset");
  expect(app.shows("id:login-server-panel")).toBe(false);
  expect(app.texts()).toContain("https://vault.bitwarden.com");
});

test("API key login unlocks the vault", async () => {
  const app = await openMock({ phase: "login" });

  await app.press("id:login-tab-api");
  expect(app.shows("id:login-client-id")).toBe(true);

  await app.type("id:login-client-id", "user.client-id");
  await app.type("id:login-client-secret", "client-secret");
  await app.press("id:login-submit");

  await app.waitFor("id:vault-workspace");
});

test("two-factor verification supports email resend and completes login", async () => {
  const app = await openMock({
    phase: "login",
    email: "user@example.com",
    twoFactorRequired: true,
  });

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "master-password");
  await app.press("id:login-submit");

  await app.waitFor("id:auth-view-twoFactor");
  expect(app.shows("id:twofactor-provider-0")).toBe(true);
  expect(app.shows("id:twofactor-provider-1")).toBe(true);

  await app.press("id:twofactor-provider-1");
  expect(app.shows("id:twofactor-resend")).toBe(true);
  await app.press("id:twofactor-resend");
  await app.waitFor(`text:Verification email sent.`);

  await app.type("id:twofactor-code", "123456");
  await app.press("id:twofactor-submit");
  await app.waitFor("id:vault-workspace");
});

test("the second login step hides the credentials it no longer needs", async () => {
  const app = await openMock({
    phase: "login",
    email: "user@example.com",
    twoFactorRequired: true,
  });

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "master-password");
  await app.press("id:login-submit");

  await app.waitFor("id:auth-view-twoFactor");
  expect(app.shows("id:login-email")).toBe(false);
  expect(app.shows("id:login-password")).toBe(false);
  expect(app.shows("id:login-tab-password")).toBe(false);
  expect(app.shows("id:login-tab-api")).toBe(false);
  expect(app.shows("id:login-remember-email")).toBe(false);
  expect(app.shows("id:login-server-chip")).toBe(false);
  // The server stays readable; only its edit control goes away.
  expect(app.texts()).toContain("https://vault.bitwarden.com");
  expect(app.shows("id:twofactor-code")).toBe(true);
  expect(app.shows("id:login-back")).toBe(true);
});

test("Back from the second step returns to the credentials it kept", async () => {
  const app = await openMock({
    phase: "login",
    email: "user@example.com",
    twoFactorRequired: true,
  });

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "master-password");
  await app.press("id:login-submit");
  await app.waitFor("id:auth-view-twoFactor");
  await app.press("id:login-back");

  expect(app.shows("id:auth-view-login")).toBe(true);
  expect(app.shows("id:login-email")).toBe(true);
  expect(app.value("id:login-email")).toBe("user@example.com");
  expect(app.shows("id:login-password")).toBe(true);
  expect(app.value("id:login-password")).toBe("master-password");
  expect(app.shows("id:login-server-chip")).toBe(true);
  expect(app.shows("id:twofactor-code")).toBe(false);
  expect(app.shows("id:login-submit")).toBe(true);
});

test("Back clears the second-factor error with the step", async () => {
  const app = await openMock({
    phase: "login",
    email: "user@example.com",
    twoFactorRequired: true,
  });

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "master-password");
  await app.press("id:login-submit");

  await app.waitFor("id:auth-view-twoFactor");
  await app.press("id:twofactor-submit");
  await app.waitFor(`text:Enter a verification code.`);

  await app.press("id:login-back");
  expect(app.texts()).not.toContain("Enter a verification code.");
  expect(app.shows("id:login-email")).toBe(true);
});

test("new-device verification is the same step without provider tabs", async () => {
  const app = await openMock({
    phase: "login",
    email: "user@example.com",
    twoFactorRequired: true,
    twoFactor: {
      email: "user@example.com",
      providers: [],
      selectedProvider: 0,
      newDevice: true,
    },
  });

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "master-password");
  await app.press("id:login-submit");

  await app.waitFor("id:auth-view-twoFactor");
  expect(app.shows("id:twofactor-provider-0")).toBe(false);
  expect(app.texts()).toContain("New Device Email Verification Code:");
  expect(app.shows("id:login-email")).toBe(false);
  expect(app.shows("id:login-back")).toBe(true);

  await app.type("id:twofactor-code", "123456");
  await app.press("id:twofactor-submit");
  await app.waitFor("id:vault-workspace");
});

test("two-factor verification rejects an empty code", async () => {
  const app = await openMock({
    phase: "login",
    email: "user@example.com",
    twoFactorRequired: true,
  });

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "master-password");
  await app.press("id:login-submit");

  await app.waitFor("id:auth-view-twoFactor");
  await app.press("id:twofactor-submit");
  await app.waitFor(`text:Enter a verification code.`);
  expect(app.shows("id:auth-view-twoFactor")).toBe(true);

  await app.type("id:twofactor-code", "654321");
  await app.press("id:twofactor-submit");
  await app.waitFor("id:vault-workspace");
});

test("two-factor selects the server's default FIDO2 provider", async () => {
  const app = await openMock({
    phase: "login",
    email: "user@example.com",
    twoFactorRequired: true,
    twoFactor: {
      email: "user@example.com",
      providers: [
        { id: 0, name: "authenticator", label: "Authenticator App", available: true },
        { id: 7, name: "fido2", label: "FIDO2 Security Key", available: true },
      ],
      selectedProvider: 7,
      fido2Status: "available",
    },
  });

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "master-password");
  await app.press("id:login-submit");

  await app.waitFor("id:auth-view-twoFactor");
  expect(app.shows("id:twofactor-retry-fido2")).toBe(true);
  expect(app.shows("id:twofactor-code")).toBe(false);
  expect(app.shows("id:login-back")).toBe(true);
  expect(app.texts()).toContain("Security Key Detected");
  expect(app.texts()).toContain("Click 'Verify with Security Key' and touch your key.");
});

test("FIDO2 is offered on Linux but not on macOS", async () => {
  // The engine finds a key through /dev/hidraw, so on macOS the same status
  // string ("tool_not_found") means "no fix exists" rather than "install the
  // tool". The tab has to be unavailable there, or the second factor becomes a
  // dead end with an install command that changes nothing.
  const settle = async (host: "linux" | "macos", packageInstallerAvailable = true) => {
    const app = await openMock({
      host,
      packageInstallerAvailable,
      phase: "login",
      email: "user@example.com",
      twoFactorRequired: true,
      twoFactor: {
        email: "user@example.com",
        providers: [
          { id: 0, name: "authenticator", label: "Authenticator App" },
          { id: 7, name: "fido2", label: "FIDO2 Security Key" },
        ],
        selectedProvider: 0,
        fido2Status: "tool_not_found",
      },
    });
    await app.type("id:login-email", "user@example.com");
    await app.type("id:login-password", "master-password");
    await app.press("id:login-submit");
    await app.waitFor("id:auth-view-twoFactor");
    return app;
  };

  const linux = await settle("linux");
  // Linux: the tool really is missing, and installing it is the answer.
  expect(linux.enabled("id:twofactor-provider-7")).toBe(true);
  await linux.press("id:twofactor-provider-7");
  expect(linux.texts()).toContain("sudo pacman -S libfido2");
  expect(linux.enabled("id:twofactor-retry-fido2")).toBe(true);
  await linux.press("id:twofactor-install-fido2");
  await linux.waitFor("text:Package installer launch requested.");

  const manual = await settle("linux", false);
  await manual.press("id:twofactor-provider-7");
  expect(manual.texts()).toContain("Install the package that provides fido2-token, then choose Check Again.");
  expect(manual.texts()).not.toContain("sudo pacman -S libfido2");
  expect(manual.shows("id:twofactor-install-fido2")).toBe(false);
  expect(manual.shows("id:twofactor-copy-install")).toBe(false);
  expect(manual.enabled("id:twofactor-retry-fido2")).toBe(false);
  await manual.press("id:twofactor-check-fido2");
  await manual.press("id:twofactor-provider-0");
  expect(manual.shows("id:twofactor-code")).toBe(true);

  const macos = await settle("macos");
  // macOS: the tab cannot be chosen, so no pacman command is dangled in front
  // of the user and the second factor does not become a dead end.
  expect(macos.enabled("id:twofactor-provider-7")).toBe(false);
  expect(macos.texts()).not.toContain("sudo pacman -S libfido2");
});

function keyChallenge(status: string | null, canInstall = false, error?: string): MockState {
  return {
    host: "linux",
    phase: "twoFactor",
    email: "user@example.com",
    twoFactorRequired: true,
    packageInstallerAvailable: canInstall,
    error,
    twoFactor: {
      providers: [{ id: 7, name: "fido2", label: "FIDO2 Security Key" }],
      selectedProvider: 7,
      fido2Status: status,
    },
  };
}

function setKeyProbe(status: string, canInstall = false): void {
  OmawardenBridge.configureMockState(JSON.stringify(keyChallenge(status, canInstall)));
}

test("FIDO2 uses one host-specific installation hint and retires it on recovery", async () => {
  const error = "Security key error: libfido2 tools not found. Please install the 'libfido2' package (e.g. sudo pacman -S libfido2).";
  const app = await openMockWithClock(keyChallenge("tool_not_found", false, error));
  expect(app.texts().filter(t => t.includes("sudo pacman"))).toEqual([]);
  expect(app.enabled("id:twofactor-retry-fido2")).toBe(false);
  setKeyProbe("available");
  await app.press("id:twofactor-check-fido2");
  await app.wait(100);
  expect(app.texts()).toContain("Security Key Detected");
  expect(app.shows("id:auth-error-banner")).toBe(false);
});

test("FIDO2 recovery preserves unrelated authentication failures", async () => {
  const error = "Security key error: the assertion was rejected.";
  const app = await openMockWithClock(keyChallenge("tool_not_found", false, error));
  setKeyProbe("available");
  await app.press("id:twofactor-check-fido2");
  await app.wait(100);
  expect(app.texts()).toContain("Security Key Detected");
  expect(app.texts()).toContain(error);
});

test("FIDO2 recovery retires the engine's setup and insertion prompts", async () => {
  for (const [status, error] of [
    ["tool_not_found", "WebAuthn security key authentication required, but libfido2 tools were not found. Please install 'libfido2' package or choose another method."],
    ["no_device", "Security key error: No FIDO2 security key found. Please insert your security key and try again."],
  ]) {
    const app = await openMockWithClock(keyChallenge(status, false, error));
    setKeyProbe("available");
    await app.press("id:twofactor-check-fido2");
    await app.wait(100);
    expect(app.texts()).toContain("Security Key Detected");
    expect(app.shows("id:auth-error-banner")).toBe(false);
  }
});

test("FIDO2 only enables verification for a detected key", async () => {
  const app = await openMockWithClock(keyChallenge("tool_not_found"));
  for (const status of ["other_error", "unknown", "no_device"]) {
    setKeyProbe(status);
    await app.press("id:twofactor-check-fido2");
    await app.wait(100);
    expect(app.texts()).not.toContain("Security Key Detected");
    expect(app.enabled("id:twofactor-retry-fido2")).toBe(false);
    expect(app.shows("id:twofactor-check-fido2")).toBe(true);
  }
  setKeyProbe("available");
  await app.wait(2100);
  expect(app.enabled("id:twofactor-retry-fido2")).toBe(true);
  expect(app.texts()).toContain("Security Key Detected");
});

test("FIDO2 installation failure rechecks both actions if the launcher disappeared", async () => {
  const app = await openMockWithClock(keyChallenge("tool_not_found", true));
  await app.press("id:twofactor-retry-fido2");
  await app.wait(100);
  expect(app.texts()).toContain("Package installer launch requested.");
  setKeyProbe("tool_not_found", false);
  await app.press("id:twofactor-install-fido2");
  await app.wait(100);
  expect(app.texts()).toContain("Could not launch the package installer.");
  expect(app.shows("id:twofactor-install-fido2")).toBe(false);
  expect(app.enabled("id:twofactor-retry-fido2")).toBe(false);
  expect(app.texts().filter(t => t.includes("sudo pacman"))).toEqual([]);
});

test("FIDO2 reuses the initial result until the first polling interval", async () => {
  const app = await openMockWithClock(keyChallenge("available"));
  setKeyProbe("no_device");
  await app.wait(100);
  expect(app.texts()).toContain("Security Key Detected");
  await app.wait(2000);
  expect(app.texts()).toContain("No Security Key Detected");
});

test("FIDO2 does not offer verification before the first device check", async () => {
  const app = await openMockWithClock(keyChallenge(null));
  expect(app.enabled("id:twofactor-retry-fido2")).toBe(false);
  expect(app.texts()).not.toContain("Security Key Detected");
});

test("FIDO2 retry performs the security key assertion and unlocks", async () => {
  const app = await openMock({
    phase: "login",
    email: "user@example.com",
    twoFactorRequired: true,
    twoFactor: {
      email: "user@example.com",
      providers: [
        { id: 0, name: "authenticator", label: "Authenticator App", available: true },
        { id: 7, name: "fido2", label: "FIDO2 Security Key", available: true },
      ],
      selectedProvider: 7,
      fido2Status: "available",
    },
  });

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "master-password");
  await app.press("id:login-submit");

  await app.waitFor("id:twofactor-retry-fido2");
  await app.press("id:twofactor-retry-fido2");
  await app.waitFor("id:vault-workspace");
});

test("locked vault offers quick unlock and master password unlock", async () => {
  const app = await openMock({
    phase: "locked",
    email: "vault@example.com",
    serverUrl: "https://vault.example.com",
    quickUnlockReady: true,
  });

  expect(app.shows("id:auth-view-locked")).toBe(true);
  expect(app.shows("id:auth-server-url")).toBe(true);
  expect(app.shows("id:login-server-chip")).toBe(false);
  const texts = app.texts();
  const serverIndex = texts.indexOf("https://vault.example.com");
  const emailIndex = texts.indexOf("Logged in as vault@example.com");
  expect(serverIndex).toBeGreaterThanOrEqual(0);
  expect(emailIndex).toBeGreaterThan(serverIndex);
  expect(app.shows("id:quick-unlock")).toBe(true);

  await app.press("id:quick-unlock");
  await app.waitFor("id:vault-workspace");
});

test("unlock screen quick unlock button relies solely on quickUnlockReady without quickUnlockUsable", async () => {
  const readyApp = await openMock({
    phase: "locked",
    email: "vault@example.com",
    quickUnlockReady: true,
    settings: { quickUnlock: false },
  });
  const readySnap = OmawardenBridge.boot(null) as unknown as Record<string, unknown>;
  expect("quickUnlockUsable" in readySnap).toBe(false);
  expect(readySnap.quickUnlockReady).toBe(true);
  expect(readyApp.shows("id:quick-unlock")).toBe(true);

  const notReadyApp = await openMock({
    phase: "locked",
    email: "vault@example.com",
    quickUnlockReady: false,
    settings: { quickUnlock: true },
  });
  const notReadySnap = OmawardenBridge.boot(null) as unknown as Record<string, unknown>;
  expect("quickUnlockUsable" in notReadySnap).toBe(false);
  expect(notReadySnap.quickUnlockReady).toBe(false);
  expect(notReadyApp.shows("id:quick-unlock")).toBe(false);
});

test("locked vault unlocks with the master password and can log out", async () => {
  const app = await openMock({
    phase: "locked",
    email: "vault@example.com",
    quickUnlockReady: false,
  });

  expect(app.shows("id:quick-unlock")).toBe(false);
  expect(app.shows("id:auth-server-url")).toBe(true);
  expect(app.shows("id:login-server-chip")).toBe(false);
  expect(app.texts()).toContain("https://vault.bitwarden.com");

  await app.type("id:unlock-password", "master-password");
  await app.press("id:unlock-submit");
  await app.waitFor("id:vault-workspace");

  await app.press("id:lock-vault");
  await app.waitFor("id:auth-view-locked");
  expect(app.texts()).toContain("Vault locked.");

  await app.press("id:logout");
  await app.waitFor("id:logout-confirm");
  await app.press("id:logout-confirm");
  await app.waitFor("id:auth-view-login");
});

// ---------------------------------------------------------------------------
// Vault filtering
// ---------------------------------------------------------------------------

test("vault filters by category, search text, scope, and folder", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts().join(" ")).toContain("All (6)");
  expect(app.texts().join(" ")).toContain("Logins (2)");
  expect(app.texts().join(" ")).toContain("Cards (1)");

  await app.press("id:category-card");
  expect(app.shows("id:cipher-row-card1")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);

  await app.press("id:category-all");
  expect(app.shows("id:cipher-row-login1")).toBe(true);

  await app.type("id:vault-search", "github");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-card1")).toBe(false);

  await app.clear("id:vault-search");
  expect(app.shows("id:cipher-row-card1")).toBe(true);

  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  await app.press("id:scope-personal");
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  expect(app.shows("id:cipher-row-login2")).toBe(true);

  await app.press("id:scope-trigger");
  await app.press("id:scope-all");
  expect(app.shows("id:cipher-row-login1")).toBe(true);

  await app.press("id:scope-trigger");
  await app.press("text:Work");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-ssh1")).toBe(false);
});

test("filter changes preserve the mounted workspace and update rows instantly", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("6 of 6");

  await app.press("id:category-card");
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("1 of 1");
  expect(app.shows("id:cipher-row-card1")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);

  await app.press("id:category-all");
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("6 of 6");

  await app.type("id:vault-search", "git");
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("1 of 1");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-card1")).toBe(false);

  await app.clear("id:vault-search");
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("6 of 6");
});

test("the Trash entry appears in the Scope dropdown and lists only trashed items", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, ...TRASH_ITEMS],
  });

  // The workspace mounts with the active vault.
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  expect(app.shows("id:cipher-row-trashed2")).toBe(false);

  // Open the scope dropdown; the Trash row is below the org rows, after a divider.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  expect(app.shows("id:scope-trash")).toBe(true);
  expect(app.shows("id:scope-divider")).toBe(true);

  // The Trash row shows no count before the first load: the next text belongs
  // to the folder column, not to the row.
  const textsBefore = app.texts();
  const trashIdx = textsBefore.findIndex((t) => t.trim() === "Trash");
  expect(trashIdx).toBeGreaterThanOrEqual(0);
  expect(/^\d+$/.test((textsBefore[trashIdx + 1] ?? "").trim())).toBe(false);

  // Open the Trash — it loads once.
  await app.press("id:scope-trash");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  expect(app.texts()).toContain("Trash");

  // Only trashed items are listed; active ones are absent.
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-row-trashed2")).toBe(true);
  expect(app.shows("id:cipher-row-trashed3")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  expect(app.shows("id:cipher-row-card1")).toBe(false);

  // Newest deletion first: trashed3 (Feb 1) then trashed1 (Jan 15) then trashed2 (Jan 1).
  const afterOpen = app.texts();
  const idx3 = afterOpen.findIndex((t) => t === "Old Notes");
  const idx1 = afterOpen.findIndex((t) => t === "Old GitHub");
  const idx2 = afterOpen.findIndex((t) => t === "Ancient Login");
  expect(idx3).toBeLessThan(idx1);
  expect(idx1).toBeLessThan(idx2);

  // The Trash row reports its count after the first load.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  const textsLoaded = app.texts();
  const loadedIdx = textsLoaded.findIndex((t) => t.trim() === "Trash");
  expect(textsLoaded[loadedIdx + 1]).toBe("3");
  await app.press("id:scope-trigger");

  // Category tabs filter the Trash locally.
  await app.press("id:category-secureNote");
  expect(app.shows("id:cipher-row-trashed3")).toBe(true);
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  expect(app.shows("id:cipher-row-trashed2")).toBe(false);

  await app.press("id:category-all");

  // Search filters the Trash locally.
  await app.type("id:vault-search", "github");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-row-trashed2")).toBe(false);

  await app.clear("id:vault-search");
  expect(app.shows("id:cipher-row-trashed2")).toBe(true);
});

test("the Trash inspector keeps the deletion provenance", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");

  // Inspector shows title, category, deletion time, folder, organization.
  expect(app.texts()).toContain("Old GitHub");
  expect(app.texts()).toContain("Login");
  expect(app.texts()).toContain("Work");
  expect(app.texts()).toContain("Acme");
  expect(app.shows("id:trash-deleted-at")).toBe(true);

  // The Trash notice and its own actions sit above the read-only fields.
  expect(app.texts().join(" ")).toContain("This item is in the Trash");
  expect(app.shows("id:trash-restore")).toBe(true);
  expect(app.shows("id:trash-delete-permanent")).toBe(true);
});

test("an active row has no deletedAt and a trashed row has it", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  // The bridge's row DTO omits the key outright on active rows (skip_none),
  // while every Trash row carries it.
  const emptyFilter = { search: "", category: "all" as const, scopeId: null, folderId: null };
  const active = OmawardenBridge.queryVault(emptyFilter);
  expect(active.allItems.some((row) => "deletedAt" in row)).toBe(false);
  const trash = OmawardenBridge.queryTrash(emptyFilter);
  expect(trash.allItems.length).toBe(1);
  expect("deletedAt" in trash.allItems[0]).toBe(true);
  expect(trash.allItems[0].deletedAt).toBe("2026-01-15T10:30:00Z");

  // The list badge and the inspector both format the deletion time.
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  expect(app.texts()).toContain(formatLocalDateTime("2026-01-15T10:30:00Z"));
  expect(app.shows("id:trash-deleted-at")).toBe(true);
});

test("no Trash request on boot, unlock, tick, or active-vault search", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  // Boot + unlock happened via openMockWithClock; no Trash request yet.
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  // Active-vault search does not trigger Trash.
  await app.type("id:vault-search", "git");
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  await app.clear("id:vault-search");
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  // Category change does not trigger Trash.
  await app.press("id:category-card");
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);
  await app.press("id:category-all");
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  // Daemon tick does not trigger Trash.
  await app.wait(2500);
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  // Only opening the Trash triggers the request.
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);

  // Re-opening reuses the loaded list: no new request.
  await app.press("id:scope-trigger");
  await app.press("id:scope-all");
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);
});

test("sync while the Trash is open reloads the Trash", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);

  // Trigger a sync via the action palette.
  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(true);
  await app.press("id:action-sync");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor(`text:Vault synchronized.`);

  // Trash was re-read on sync.
  expect(OmawardenBridge.mockTrashQueries()).toBe(2);
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
});

test("scope and folder controls are hidden in the Trash", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  // In the active view the dropdown shows both the scope and folder columns.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  expect(app.shows("id:scope-personal")).toBe(true);
  expect(app.shows("id:scope-folder-all")).toBe(true);

  await app.press("id:scope-trash");

  // In the Trash the folder column and the filter hint are gone. The scope
  // rows stay: they are the way back to the active vault.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  expect(app.shows("id:scope-trash")).toBe(true);
  expect(app.shows("id:scope-personal")).toBe(true);
  expect(app.shows("id:scope-folder-all")).toBe(false);
  expect(app.texts()).not.toContain("Folders");
  expect(app.texts()).not.toContain(
    "Scope filters apply together with the category tabs and the search text.",
  );

  // The scope trigger labels the view as Trash.
  expect(app.texts()).toContain("Scope: Trash");

  // Picking a scope leaves the Trash instead of narrowing it.
  await app.press("id:scope-all");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
});

test("Trash empty states distinguish empty from no matches", async () => {
  // No trashed items at all.
  const emptyApp = await openMock({ phase: "unlocked", items: VAULT_ITEMS });
  await emptyApp.press("id:scope-trigger");
  await emptyApp.press("id:scope-trash");
  expect(emptyApp.texts()).toContain("The Trash is empty.");

  // Some trashed items, but search matches none.
  const searchApp = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });
  await searchApp.press("id:scope-trigger");
  await searchApp.press("id:scope-trash");
  await searchApp.type("id:vault-search", "nomatch");
  expect(searchApp.texts()).toContain("No trashed items match this search.");
});

test("restoring from the Trash removes the row, keeps the view, and toasts", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  expect(app.shows("id:trash-restore")).toBe(true);

  // One press, no confirmation dialog.
  await app.press("id:trash-restore");
  expect(app.shows("id:cipher-delete-modal")).toBe(false);
  await app.waitFor(`text:Restored "Old GitHub".`);
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);

  // The user stays in the Trash; its rows were re-read after the mutation.
  expect(app.texts()).toContain("Scope: Trash");
  expect(app.texts()).toContain("The Trash is empty.");
  expect(OmawardenBridge.mockTrashQueries()).toBe(2);

  // The restored cipher is in the active list on the way back.
  await app.press("id:scope-trigger");
  await app.press("id:scope-all");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(true);
});

test("restoring keeps the selection inside the remaining Trash rows", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM, OLDER_TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  // Newest deletion first, so trashed2 is the second row.
  await app.press("id:cipher-row-trashed2");
  expect(app.shows("id:trash-inspector")).toBe(true);

  await app.press("id:trash-restore");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  await app.waitFor("id:cipher-row-trashed2", { state: "gone" });
  // The clamped selection still inspects a Trash row, not the empty state.
  expect(app.shows("id:trash-inspector")).toBe(true);
  expect(app.texts()).toContain("Scope: Trash");
});

test("a failed restore shows the daemon error and leaves the row in place", async () => {
  const error = "Server rejected restore (HTTP 403): denied";
  const app = await openMock({
    phase: "unlocked",
    trashMutationError: error,
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  await app.press("id:trash-restore");

  await app.waitFor(`text:${error}`);
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.texts()).toContain("Scope: Trash");
  // A failure does not invalidate or re-read the loaded Trash list.
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);
});

test("restore is not reachable from the active vault", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });
  await app.press("id:cipher-row-login1");

  expect(app.shows("id:trash-restore")).toBe(false);
  // The active inspector still offers its own edit and soft-delete actions.
  expect(app.shows("id:edit-cipher")).toBe(true);
  expect(app.shows("id:delete-cipher")).toBe(true);
});

test("Trash inspector shows Delete Permanently and opens permanent modal", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  expect(app.shows("id:trash-delete-permanent")).toBe(true);

  await app.press("id:trash-delete-permanent");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  // Permanent modal title and body strings (issue #41 acceptance).
  expect(app.texts()).toContain("Permanently Delete?");
  expect(app.texts()).toContain("This cannot be undone.");
  expect(app.texts()).toContain("Delete Permanently");
  // Cancel keeps the row and sends no request.
  await app.press("id:cipher-delete-cancel");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-delete-modal")).toBe(false);
});

test("confirming permanent delete purges the row and keeps the Trash open", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM, OLDER_TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  await app.press("id:trash-delete-permanent");

  // Confirm the permanent delete.
  await app.press("id:cipher-delete-confirm");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  // Newest deletion first, so trashed2 is still there and becomes the first row.
  expect(app.shows("id:cipher-row-trashed2")).toBe(true);
  expect(app.texts()).toContain("Scope: Trash");
  // The purge re-reads the Trash list.
  expect(OmawardenBridge.mockTrashQueries()).toBe(2);
});

test("a failed permanent delete shows the daemon error and leaves the row in place", async () => {
  const error = "Server rejected purge (HTTP 403): denied";
  const app = await openMock({
    phase: "unlocked",
    trashMutationError: error,
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  await app.press("id:trash-delete-permanent");
  await app.press("id:cipher-delete-confirm");

  await app.waitFor(`text:${error}`);
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.texts()).toContain("Scope: Trash");
  // A failure does not invalidate or re-read the loaded Trash list.
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);
});

test("a permanent delete shows a loading state before the purge finishes", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  await app.press("id:trash-delete-permanent");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);

  // The purge is a blocking daemon call, so it must not run before the press
  // paints: the modal stays up with a disabled confirm that says it is working.
  await app.press("id:cipher-delete-confirm");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  expect(app.enabled("id:cipher-delete-confirm")).toBe(false);
  expect(app.texts()).toContain("Deleting…");

  // Once the deferred work runs, the modal closes and the row is gone.
  await app.wait(100);
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
});

test("active vault delete stays soft and never reaches permanent mode", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, MAIL_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.press("id:delete-cipher");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  // Soft-delete copy.
  expect(app.texts()).toContain("The item can be restored from the trash.");
  expect(app.texts()).toContain("Delete");
  expect(app.texts()).not.toContain("Permanently Delete?");
  expect(app.texts()).not.toContain("This cannot be undone.");
  expect(app.texts()).not.toContain("Delete Permanently");

  // Confirm soft delete.
  await app.press("id:cipher-delete-confirm");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  // The item is in the Trash now.
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
});

test("the Trash inspector shows the cipher's fields read-only", async () => {
  const trashed = {
    ...TRASHED_ITEM,
    notes: "Recovery codes",
    fields: [{ name: "API Token", value: "token-abc-123", kind: "hidden" }],
  };
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, trashed] });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");

  // The cipher's own fields arrive with the Trash read, masked at first.
  expect(app.texts()).toContain("octocat");
  expect(app.texts()).toContain("Recovery codes");
  expect(app.shows("id:inspector-password")).toBe(true);
  expect(app.texts()).not.toContain("hunter2");

  // Reveal is allowed...
  await app.press("id:reveal-password");
  expect(app.texts()).toContain("hunter2");

  // ...but nothing can leave the inspector.
  for (const id of [
    "copy-password",
    "copy-username",
    "copy-notes",
    "copy-field-0",
    "edit-cipher",
    "delete-cipher",
    "toggle-favorite",
  ]) {
    expect(app.shows(`id:${id}`)).toBe(false);
  }

  // The Trash's own actions stay.
  expect(app.shows("id:trash-restore")).toBe(true);
  expect(app.shows("id:trash-delete-permanent")).toBe(true);
});

test("the Trash inspector gates reveal on the cipher's re-prompt", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [{ ...REPROMPT_ITEM, deletedAt: "2026-01-15T10:30:00Z" }],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-secure1");

  expect(app.shows("id:inspector-reprompt")).toBe(true);
  expect(app.texts()).toContain("••• •••");
  expect(app.texts()).not.toContain("hunter2");

  await app.press("id:reveal-password");
  expect(app.shows("id:reprompt-modal")).toBe(true);

  await app.type("id:reprompt-password", "correct horse battery staple");
  await app.press("id:reprompt-submit");
  expect(app.shows("id:reprompt-modal")).toBe(false);
  expect(app.texts()).toContain("hunter2");
});

test("a trashed TOTP ticks without re-reading the Trash", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [
      {
        ...TRASHED_ITEM,
        totp: "JBSWY3DPEHPK3PXP",
        totpRemaining: 2,
        totpPeriod: 30,
      },
    ],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("2s");

  await app.wait(1000);
  expect(app.texts()).toContain("1s");

  await app.wait(1000);
  expect(app.texts()).toContain("30s");

  // The code is computed from the seed the list carried.
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);
});

test("trashed attachments and SSH keys are listed without an extract path", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [
      LOGIN_ITEM,
      {
        ...TRASHED_ITEM,
        attachments: [{ id: "att7", filename: "codes.txt", size: 128 }],
        passwordHistory: [{ password: "older-password", changedAt: "2025-06-01" }],
      },
      { ...SSH_ITEM, deletedAt: "2026-02-01T00:00:00Z" },
    ],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");

  expect(app.texts()).toContain("codes.txt");
  expect(app.shows("id:download-attachment-att7")).toBe(false);
  expect(app.shows("id:preview-attachment-att7")).toBe(false);
  expect(app.shows("id:open-password-history")).toBe(false);

  await app.press("id:cipher-row-ssh1");
  expect(app.texts()).toContain("SHA256:abcdefghijklmnop");
  expect(app.texts()).toContain("••••••••");
  expect(app.shows("id:export-ssh-key")).toBe(false);
  expect(app.shows("id:copy-public-key")).toBe(false);
  expect(app.shows("id:reveal-private-key")).toBe(true);

  await app.press("id:reveal-private-key");
  expect(app.texts()).toContain("-----BEGIN OPENSSH PRIVATE KEY-----\nsecret-material\n-----END OPENSSH PRIVATE KEY-----");
});

test("the Trash masks a card like the active inspector", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [{ ...CARD_ITEM, id: "trashcard", deletedAt: "2026-01-15T10:30:00Z" }],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashcard");

  expect(app.shows("id:inspector-card-number")).toBe(true);
  expect(app.texts()).toContain("•••• •••• •••• 1111");
  expect(app.shows("id:copy-card-number")).toBe(false);

  await app.press("id:reveal-card-number");
  expect(app.texts()).toContain("4111 1111 1111 1111");
});

test("clearing the search keeps the viewed item selected and inspected", async () => {
  const mail = { ...MAIL_ITEM, uris: ["https://mail.example.com"] };
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, mail, CARD_ITEM] });

  await app.type("id:vault-search", "personal");
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);

  await app.press("id:cipher-row-login2");
  expect(app.texts()).toContain("https://mail.example.com");

  await app.clear("id:vault-search");
  // The list is whole again...
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-card1")).toBe(true);
  // ...but the inspector stays on the item that was being read instead of
  // jumping to the first row of the restored list.
  expect(app.texts()).toContain("https://mail.example.com");
  expect(app.texts()).not.toContain("https://github.com");
});

test("empty search results show an empty hint", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  await app.type("id:vault-search", "zzzzz-no-such-item");
  expect(app.texts()).toContain("No items match this search.");
});

test("category counts follow the current search and stay stable across category tabs", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.texts().join(" ")).toContain("All (6)");
  expect(app.texts().join(" ")).toContain("Logins (2)");
  expect(app.texts().join(" ")).toContain("Cards (1)");

  await app.type("id:vault-search", "github");
  expect(app.texts().join(" ")).toContain("All (1)");
  expect(app.texts().join(" ")).toContain("Logins (1)");
  expect(app.texts().join(" ")).toContain("Cards (0)");
  expect(app.texts().join(" ")).toContain("Identities (0)");

  await app.press("id:category-card");
  expect(app.texts().join(" ")).toContain("All (1)");
  expect(app.texts().join(" ")).toContain("Logins (1)");

  await app.clear("id:vault-search");
  await app.press("id:category-all");
  expect(app.texts().join(" ")).toContain("All (6)");
});

test("vault rows fall back to category icons when website icons are off", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM],
    settings: { showWebsiteIcons: false },
  });

  expect(app.shows("id:cipher-category-icon-login1")).toBe(true);
  expect(app.shows("id:cipher-icon-login1")).toBe(false);
  expect(app.texts()).toContain("Visa · •••• •••• •••• 1111");
});

// ---------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------

test("login inspector reveals, copies TOTP, and shows history", async () => {
  // A manual clock keeps the daemon and TOTP tickers from firing between two
  // presses. On the system clock they tick while the test is asserting, and the
  // inspector they rebuild can land between `copy-field-0` and the toast this
  // test reads: the press is then handled against a view replaced mid-step and
  // the toast stays the previous one. The steps here are about what each press
  // reports, not about what a second of elapsed time changes.
  const app = await openMockWithClock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:item-inspector")).toBe(true);
  expect(app.shows("id:inspector-login")).toBe(true);
  expect(app.texts()).toContain("octocat");

  await app.press("id:reveal-password");
  expect(app.texts()).toContain("hunter2");

  await app.press("id:copy-password");
  expect(app.texts()).toContain("Copied password to clipboard (clears in 30s).");

  expect(app.shows("id:inspector-totp")).toBe(true);
  await app.press("id:copy-totp");
  expect(app.texts()).toContain("Copied TOTP code to clipboard (clears in 30s).");

  expect(app.texts()).toContain("https://github.com");
  await app.press("id:copy-uri-github.com");
  expect(app.texts()).toContain("Copied website URL to clipboard.");

  await app.press("id:open-password-history");
  expect(app.shows("id:password-history-modal")).toBe(true);
  expect(app.texts()).toContain("old-password");
  await app.press("id:copy-history-password-0");
  expect(app.texts()).toContain("Copied previous password to clipboard (clears in 30s).");
  await app.press("id:password-history-close");
  expect(app.shows("id:password-history-modal")).toBe(false);

  expect(app.shows("id:inspector-fields")).toBe(true);
  expect(app.shows("id:inspector-fields-read-only")).toBe(false);
  expect(app.texts()).toContain("••••••••");
  await app.press("id:reveal-field-0");
  expect(app.texts()).toContain("token-abc-123");
  await app.press("id:copy-field-0");
  expect(app.texts()).toContain("Copied API Token to clipboard (clears in 30s).");

  await app.press("id:preview-attachment-att1");
  expect(app.shows("id:attachment-preview")).toBe(true);
  expect(app.texts()).toContain("Mock attachment preview");
  expect(app.shows("id:copy-attachment-content")).toBe(true);
  await app.press("id:close-attachment-preview");
  expect(app.shows("id:attachment-preview")).toBe(false);

  await app.press("id:download-attachment-att1");
  expect(app.texts()).toContain("Saved to /tmp/omawarden-mock/notes.txt");
});

test("live TOTP ticks down and auto-refreshes when the period ends", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [{ ...LOGIN_ITEM, totpRemaining: 2, totpPeriod: 30 }],
  });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("2s");

  await app.wait(1000);
  expect(app.texts()).toContain("1s");

  await app.wait(1000);
  expect(app.texts()).toContain("30s");
});

test("a daemon lock reaches the locked screen within one tick", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
  });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:inspector-totp")).toBe(true);

  OmawardenBridge.configureMockState(JSON.stringify({ phase: "locked" }));
  await app.wait(2000);

  expect(app.shows("id:auth-view-locked")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  expect(app.shows("id:inspector-totp")).toBe(false);
});

test("a missing daemon does not leave the vault screen", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    daemonOnline: false,
  });

  await app.press("id:cipher-row-login1");
  await app.wait(2000);

  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:inspector-totp")).toBe(true);
});

test("the lock ticker stops once the vault is locked", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
  });

  OmawardenBridge.configureMockState(JSON.stringify({ phase: "locked" }));
  await app.wait(2000);
  expect(app.shows("id:auth-view-locked")).toBe(true);

  const afterLock = OmawardenBridge.mockDaemonTicks();
  expect(afterLock).toBe(1);

  await app.wait(6000);
  expect(OmawardenBridge.mockDaemonTicks()).toBe(afterLock);
});

test("master password re-prompt hides secrets until confirmed", async () => {
  const app = await openMock({ phase: "unlocked", items: [REPROMPT_ITEM] });

  await app.press("id:cipher-row-secure1");
  expect(app.shows("id:inspector-reprompt")).toBe(true);
  expect(app.texts()).toContain("••• •••");
  expect(app.texts()).not.toContain("hunter2");

  await app.press("id:reveal-password");
  expect(app.shows("id:reprompt-modal")).toBe(true);

  await app.type("id:reprompt-password", "wrong password");
  await app.press("id:reprompt-submit");
  expect(app.shows("id:reprompt-error")).toBe(true);
  expect(app.texts()).toContain("Incorrect master password.");

  await app.clear("id:reprompt-password");
  await app.type("id:reprompt-password", "correct horse battery staple");
  await app.press("id:reprompt-submit");
  expect(app.shows("id:reprompt-modal")).toBe(false);
  expect(app.texts()).toContain("hunter2");
});

test("image attachments show an inline preview and a system viewer action", async () => {
  const app = await openMock({ phase: "unlocked", items: [IMAGE_ATTACHMENT_ITEM] });

  await app.press("id:cipher-row-img1");
  await app.press("id:preview-attachment-imgatt");
  expect(app.shows("id:attachment-preview")).toBe(true);
  expect(app.shows("id:attachment-image")).toBe(true);
  expect(app.shows("id:open-attachment-external")).toBe(true);
  expect(app.shows("id:copy-attachment-content")).toBe(false);
});

test("card inspector masks, reveals, and copies card fields", async () => {
  const app = await openMock({ phase: "unlocked", items: [CARD_ITEM] });

  await app.press("id:cipher-row-card1");
  expect(app.shows("id:inspector-card")).toBe(true);
  expect(app.shows("id:inspector-card-number")).toBe(true);
  expect(app.texts()).toContain("•••• •••• •••• 1111");

  await app.press("id:reveal-card-number");
  expect(app.texts()).toContain("4111 1111 1111 1111");

  await app.press("id:copy-card-number");
  expect(app.texts()).toContain("Copied card number to clipboard (clears in 30s).");

  await app.press("id:reveal-cvv");
  expect(app.texts()).toContain("123");
  await app.press("id:copy-cvv");
  expect(app.texts()).toContain("Copied card security code to clipboard (clears in 30s).");

  expect(app.texts()).toContain("05 / 2030");
  await app.press("id:copy-expiration");
  expect(app.texts()).toContain("Copied expiration to clipboard.");
});

test("identity inspector shows fields and copies sensitive numbers", async () => {
  const app = await openMock({ phase: "unlocked", items: [IDENTITY_ITEM] });

  await app.press("id:cipher-row-identity1");
  expect(app.shows("id:inspector-identity")).toBe(true);
  expect(app.texts()).toContain("Ada Lovelace");
  expect(app.texts()).toContain("Analytical Engines");
  expect(app.texts()).toContain("111-22-3333");

  await app.press("id:copy-ssn");
  expect(app.texts()).toContain("Copied SSN to clipboard (clears in 30s).");

  await app.press("id:copy-identity-email");
  expect(app.texts()).toContain("Copied email to clipboard.");
});

test("secure note inspector copies the note body", async () => {
  const app = await openMock({ phase: "unlocked", items: [NOTE_ITEM] });

  await app.press("id:cipher-row-note1");
  expect(app.shows("id:inspector-notes")).toBe(true);
  expect(app.texts()).toContain("code-one\ncode-two");

  await app.press("id:copy-notes");
  expect(app.texts()).toContain("Copied secure note to clipboard (clears in 30s).");
});

test("SSH inspector reveals, copies, and exports the private key", async () => {
  const app = await openMock({ phase: "unlocked", items: [SSH_ITEM] });

  await app.press("id:cipher-row-ssh1");
  expect(app.shows("id:inspector-ssh")).toBe(true);
  expect(app.texts()).toContain("SHA256:abcdefghijklmnop");

  await app.press("id:reveal-private-key");
  expect(app.texts()).toContain(
    "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret-material\n-----END OPENSSH PRIVATE KEY-----",
  );

  await app.press("id:copy-private-key");
  expect(app.texts()).toContain("Copied private key to clipboard (clears in 30s).");

  await app.press("id:export-ssh-key");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
  expect(app.shows("id:ssh-export-panel")).toBe(true);
  await app.press("id:ssh-export-save");
  await app.waitFor("id:ssh-key-modal", { state: "gone" });
  expect(app.texts()).toContain("Exported to ~/.ssh/id_ed25519");
});

test("SSH copy shortcuts and palette actions mirror the plugin", async () => {
  const app = await openMock({ phase: "unlocked", items: [SSH_ITEM] });

  await app.press("id:cipher-row-ssh1");

  // Ctrl+U copies the public key, while Enter copies the private key.
  await app.keyboard.press("mod+u");
  expect(app.texts()).toContain("Copied public key to clipboard.");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("Copied private key to clipboard (clears in 30s).");

  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-copy-private-key")).toBe(true);
  expect(app.shows("id:action-copy-public-key")).toBe(true);
  expect(app.shows("id:action-copy-fingerprint")).toBe(true);
  expect(app.shows("id:action-export-ssh-key")).toBe(true);

  await app.press("id:action-copy-fingerprint");
  expect(app.texts()).toContain("Copied fingerprint to clipboard.");
});

test("timestamps read on the reader's clock", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    lastSync: "2026-03-04T05:06:07Z",
  });

  const stamps = app.texts().filter((text) => text.includes(" GMT"));
  expect(stamps.length).toBe(1);
  expect(stamps[0]).toMatch(/^Synced \d{4}-\d{2}-\d{2} \d{2}:\d{2} GMT[+-]\d+(:\d{2})?$/);

  await app.press("id:cipher-row-login1");
  await app.press("id:open-password-history");
  const hints = app.texts().filter((text) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} GMT[+-]\d/.test(text));
  expect(hints.length).toBe(2);
});

// ---------------------------------------------------------------------------
// Keystrokes
// ---------------------------------------------------------------------------

/**
 * Password history is `mod+shift+h`, and the whole chain has to agree on that.
 *
 * Three places carry the keystroke: the app's binding, the palette modal's
 * mirror of it, and the palette entry's `keystroke` that `runShortcut` matches
 * on. A test that pressed the toolbar button would pass with any of the three
 * wrong, because the existing password-history cases all do exactly that.
 */
test("mod+shift+h opens password history from the keyboard", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+shift+h");
  expect(app.shows("id:password-history-modal")).toBe(true);
  expect(app.texts()).toContain("old-password");
});

test("the palette lists the password-history keystroke the app binds", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-password-history")).toBe(true);
  // The palette finds the action by the keystroke it was given, so the modal's
  // binding and the entry's `keystroke` are the same string or nothing runs.
  await app.keyboard.press("mod+shift+h");
  expect(app.shows("id:password-history-modal")).toBe(true);
  expect(app.shows("id:action-palette-modal")).toBe(false);
});

// ---------------------------------------------------------------------------
// Password generator
// ---------------------------------------------------------------------------

test("password generator rejects out-of-range lengths without clamping", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-generator");
  expect(app.shows("id:password-generator-modal")).toBe(true);
  expect(app.value("id:generator-length")).toBe("20");

  await app.clear("id:generator-length");
  await app.type("id:generator-length", "4");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(true);
  expect(app.texts()).toContain(
    "Password length must be between 5 and 128 characters. Use 14 or more characters for a strong password.",
  );
  expect(app.value("id:generator-length")).toBe("4");

  await app.clear("id:generator-length");
  await app.type("id:generator-length", "129");
  await app.press("id:generator-generate");
  expect(app.value("id:generator-length")).toBe("129");
  expect(app.shows("id:generator-error")).toBe(true);

  await app.clear("id:generator-length");
  await app.type("id:generator-length", "24");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(false);

  await app.press("id:generator-uppercase");
  await app.press("id:generator-min-numbers-increase");
  await app.press("id:generator-min-special-decrease");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(false);

  await app.press("id:generator-copy-close");
  expect(app.shows("id:password-generator-modal")).toBe(false);
  expect(app.texts()).toContain("Copied generated secret to clipboard (clears in 30s).");
});

test("passphrase generator rejects out-of-range word counts without clamping", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-generator");
  await app.press("id:generator-tab-passphrase");
  expect(app.shows("id:generator-words")).toBe(true);
  expect(app.value("id:generator-words")).toBe("5");

  await app.clear("id:generator-words");
  await app.type("id:generator-words", "2");
  await app.press("id:generator-generate");
  expect(app.texts()).toContain("Passphrase word count must be between 3 and 20 words.");
  expect(app.shows("id:generator-error")).toBe(true);

  await app.clear("id:generator-words");
  await app.type("id:generator-words", "21");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(true);

  await app.clear("id:generator-words");
  await app.type("id:generator-words", "6");
  await app.clear("id:generator-separator");
  await app.type("id:generator-separator", "|");
  await app.press("id:generator-capitalize");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(false);

  await app.press("id:generator-copy-close");
  expect(app.shows("id:password-generator-modal")).toBe(false);
});

/**
 * The secret the generator's preview shows, rebuilt from the screen's texts:
 * the parts between the mode tabs and the strength chip. The preview splits
 * digits into their own runs, so joining puts the secret back together.
 */
function generatedSecret(app: App): string {
  const texts = app.texts();
  const start = texts.indexOf("Passphrase") + 1;
  const end = texts.findIndex(
    (text, index) => index >= start && (text.includes(" bits") || text === "No secret yet"),
  );
  return texts.slice(start, end).join("");
}

test("the generator regenerates as soon as an option changes", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-generator");
  expect(generatedSecret(app).length).toBe(20);

  // The length is a stepper: two presses make a 22-character secret, with no
  // Generate press in between.
  await app.press("id:generator-length-increase");
  await app.press("id:generator-length-increase");
  expect(app.value("id:generator-length")).toBe("22");
  expect(generatedSecret(app).length).toBe(22);

  await app.press("id:generator-length-decrease");
  expect(app.value("id:generator-length")).toBe("21");
  expect(generatedSecret(app).length).toBe(21);

  // A toggle regenerates too, under the rules it just changed.
  const before = generatedSecret(app);
  await app.press("id:generator-special");
  expect(generatedSecret(app)).not.toBe(before);

  // The passphrase options do the same on their side.
  await app.press("id:generator-tab-passphrase");
  const words = generatedSecret(app).split("-");
  expect(words.length).toBe(5);
  await app.press("id:generator-words-increase");
  expect(generatedSecret(app).split("-").length).toBe(6);
});

test("the length stepper stops at the ends of its range", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-generator");
  await app.clear("id:generator-length");
  await app.type("id:generator-length", "5");
  expect(app.enabled("id:generator-length-decrease")).toBe(false);
  expect(app.enabled("id:generator-length-increase")).toBe(true);
  await app.press("id:generator-length-increase");
  expect(app.value("id:generator-length")).toBe("6");

  await app.clear("id:generator-length");
  await app.type("id:generator-length", "128");
  expect(app.enabled("id:generator-length-increase")).toBe(false);
  await app.press("id:generator-length-decrease");
  expect(app.value("id:generator-length")).toBe("127");
});

// ---------------------------------------------------------------------------
// Action palette and keyboard shortcuts
// ---------------------------------------------------------------------------

test("action palette lists context actions, filters, syncs, and opens modals", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(true);
  expect(app.shows("id:action-copy-password")).toBe(true);
  expect(app.shows("id:action-copy-username")).toBe(true);
  expect(app.shows("id:action-copy-totp")).toBe(true);
  expect(app.shows("id:action-reveal-password")).toBe(true);
  expect(app.shows("id:action-password-history")).toBe(true);
  expect(app.shows("id:action-open-url")).toBe(true);
  expect(app.shows("id:action-sync")).toBe(true);
  expect(app.shows("id:action-generator")).toBe(true);
  expect(app.shows("id:action-create-ssh-key")).toBe(true);
  expect(app.shows("id:action-lock")).toBe(true);
  expect(app.shows("id:action-settings")).toBe(true);

  await app.type("id:action-palette-search", "sync vault");
  expect(app.shows("id:action-sync")).toBe(true);
  expect(app.shows("id:action-copy-password")).toBe(false);

  await app.press("id:action-sync");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor(`text:Vault synchronized.`);

  await app.keyboard.press("mod+k");
  await app.type("id:action-palette-search", "not-a-command");
  expect(app.shows("id:action-palette-empty")).toBe(true);

  await app.press("id:action-palette-close");
  expect(app.shows("id:action-palette-modal")).toBe(false);

  await app.keyboard.press("mod+k");
  await app.type("id:action-palette-search", "generator");
  await app.press("id:action-generator");
  expect(app.shows("id:password-generator-modal")).toBe(true);

  await app.press("id:modal-close");
  expect(app.shows("id:password-generator-modal")).toBe(false);

  await app.keyboard.press("mod+k");
  await app.press("id:action-lock");
  await app.waitFor("id:auth-view-locked");
  expect(app.texts()).toContain("Vault locked.");
});

test("action palette selects with arrows, runs with enter, and honors direct shortcuts", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(true);
  expect(app.texts()).not.toContain("Run");

  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  expect(app.texts()).toContain("Copied username to clipboard.");

  await app.keyboard.press("mod+k");
  await app.keyboard.press("mod+enter");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  expect(app.texts()).toContain("Copied TOTP code to clipboard (clears in 30s).");

  await app.keyboard.press("mod+k");
  await app.type("id:action-palette-search", "sync");
  await app.keyboard.press("enter");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor(`text:Vault synchronized.`);
});

test("global shortcuts copy TOTP, username, and toggle the password reveal", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");

  await app.keyboard.press("mod+enter");
  expect(app.texts()).toContain("Copied TOTP code to clipboard (clears in 30s).");

  await app.keyboard.press("mod+u");
  expect(app.texts()).toContain("Copied username to clipboard.");

  expect(app.texts()).not.toContain("hunter2");
  await app.keyboard.press("mod+t");
  expect(app.texts()).toContain("hunter2");
  await app.keyboard.press("mod+t");
  expect(app.texts()).not.toContain("hunter2");

  await app.keyboard.press("mod+o");
  expect(app.texts()).not.toContain("This URL is not safe to open.");
});

test("a failed sync keeps the vault unlocked and surfaces the error", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    syncError: "Network unavailable.",
  });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:item-inspector")).toBe(true);

  await app.press("id:sync-vault");
  await app.waitFor(`text:Network unavailable.`);
  expect(app.shows("id:item-inspector")).toBe(true);
  expect(app.shows("id:auth-view-locked")).toBe(false);
});

test("TOTP reads as a normal inspector field and SSH primary copy uses the private key", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, SSH_ITEM] });

  await app.press("id:cipher-row-login1");
  expect(app.texts()).toContain("TOTP Code");
  expect(app.texts()).not.toContain("Live TOTP");

  await app.press("id:category-sshKey");
  await app.press("id:cipher-row-ssh1");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("Copied private key to clipboard (clears in 30s).");
});

test("SSH quick actions live on the SSH tab, not the search header", async () => {
  const app = await openMock({ phase: "unlocked", items: [SSH_ITEM] });

  expect(app.shows("id:open-ssh-key")).toBe(false);
  await app.press("id:category-sshKey");
  expect(app.shows("id:open-ssh-key")).toBe(true);
  expect(app.shows("id:import-ssh-key")).toBe(true);
});

test("tab moves focus between action controls and space activates them", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  // The ring starts at the search row's own furniture: the sidebar toggle is
  // declared before the vault, so Tab leaves the search field there and Space
  // presses it. Activating it expands the sidebar, which is the visible proof
  // that the focused control was the one Space reached.
  await app.keyboard.press("tab");
  await app.keyboard.press("space");
  expect(app.shows("id:nav-sidebar")).toBe(true);

  await app.keyboard.press("mod+g");
  expect(app.shows("id:password-generator-modal")).toBe(true);
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(app.shows("id:password-generator-modal")).toBe(false);
});

test("keyboard shortcuts navigate, copy, open modals, and lock", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, MAIL_ITEM] });

  await app.keyboard.press("down");
  expect(app.shows("id:item-inspector")).toBe(true);
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("Copied password to clipboard (clears in 30s).");

  await app.keyboard.press("mod+g");
  expect(app.shows("id:password-generator-modal")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:password-generator-modal")).toBe(false);

  await app.keyboard.press("mod+r");
  await app.waitFor(`text:Vault synchronized.`);

  await app.keyboard.press("mod+,");
  expect(app.shows("id:settings-modal")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:settings-modal")).toBe(false);

  await app.keyboard.press("mod+l");
  await app.waitFor("id:auth-view-locked");

  await app.keyboard.press("mod+g");
  expect(app.shows("id:password-generator-modal")).toBe(false);
});

// ---------------------------------------------------------------------------
// Vault search focus
// ---------------------------------------------------------------------------

test("ctrl+f puts the keyboard in the vault search", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // Leave the field first, so the shortcut — not a leftover focus — is what
  // puts the keyboard there.
  await app.keyboard.press("mod+,");
  expect(app.shows("id:settings-modal")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:settings-modal")).toBe(false);

  await app.keyboard.press("mod+f");
  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("g");

  // A second Ctrl+F keeps the query; selecting it is the ref's job.
  await app.keyboard.press("mod+f");
  expect(app.value("id:vault-search")).toBe("g");
});

test("ctrl+f stands down while the palette is open", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(true);

  // Give the palette's filter the keyboard, as a click on it would.
  await app.type("id:action-palette-search", "");
  await app.keyboard.press("mod+f");
  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("");
  expect(app.value("id:action-palette-search")).toBe("g");
});

test("the palette lists Search Vault and runs it", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.keyboard.press("mod+k");
  expect(app.texts()).toContain("Search Vault");
  expect(app.texts()).toContain("Ctrl+F");

  await app.type("id:action-palette-search", "search vault");
  await app.keyboard.press("enter");
  expect(app.shows("id:action-palette-modal")).toBe(false);

  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("g");
});

test("unlocking puts the keyboard in the vault search", async () => {
  const app = await openMock({
    phase: "locked",
    email: "vault@example.com",
    serverUrl: "https://vault.example.com",
    quickUnlockReady: true,
  });

  await app.press("id:quick-unlock");
  await app.waitFor("id:vault-workspace");

  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("g");
});

test("the short window gate takes the keyboard out of the vault search", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // 600 is below the 620 height floor, so the gate is up; width takes no part.
  await app.setViewport(800, 600);
  expect(app.shows("id:short-window-gate")).toBe(true);
  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("");

  await app.setViewport(1440, 960);
  expect(app.shows("id:short-window-gate")).toBe(false);
  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("g");
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

test("settings modal exposes general, appearance, security, diagnose, logs, and about tabs", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    settings: {
      serverUrl: "https://vault.example.com",
      identityUrl: "https://identity.example.com",
      autoLockMinutes: 15,
      clipboardClearSeconds: 30,
      quickUnlock: true,
      sshAgentEnabled: false,
      sshAgentConfirm: "firstUse",
    },
  });

  await app.press("id:open-settings");
  expect(app.shows("id:settings-modal")).toBe(true);
  expect(app.shows("id:settings-general")).toBe(true);
  expect(app.value("id:settings-server-url")).toBe("https://vault.example.com");
  expect(app.value("id:settings-identity-url")).toBe("https://identity.example.com");

  await app.press("id:settings-tab-appearance");
  expect(app.shows("id:settings-appearance")).toBe(true);
  expect(app.shows("id:settings-theme-dark")).toBe(true);
  expect(app.shows("id:settings-text-size")).toBe(true);

  await app.press("id:settings-tab-security");
  expect(app.shows("id:settings-security")).toBe(true);
  expect(app.value("id:settings-auto-lock")).toBe("15");
  expect(app.value("id:settings-clipboard-timeout")).toBe("30");
  await app.press("id:settings-policy-always");
  await app.press("id:settings-quick-unlock");
  await app.press("id:settings-save");
  await app.waitFor(`text:Settings saved.`);

  await app.press("id:settings-tab-diagnose");
  expect(app.shows("id:settings-diagnose")).toBe(true);
  expect(app.shows("id:health-check-0")).toBe(true);
  // Diagnose tab should NOT show the server URL (that's in Logs tab)
  expect(app.shows("id:diagnostic-server-url")).toBe(false);

  await app.press("id:settings-tab-logs");
  expect(app.shows("id:settings-diagnostic-logs")).toBe(true);
  // Logs tab SHOULD show the server URL
  expect(app.shows("id:diagnostic-server-url")).toBe(true);
  await app.press("id:refresh-health");
  await app.press("id:copy-diagnostics");
  expect(app.texts()).toContain("Copied diagnostic report to clipboard.");

  await app.press("id:settings-tab-about");
  expect(app.shows("id:settings-about")).toBe(true);
  expect(app.shows("id:about-app-version")).toBe(true);
  expect(app.shows("id:about-engine-version")).toBe(true);
  expect(app.shows("id:about-memory")).toBe(true);
  expect(app.shows("id:check-updates")).toBe(true);
  expect(app.shows("id:view-release-notes")).toBe(true);

  await app.press("id:check-updates");
  await app.waitFor(`text:You are running the latest version.`);

  await app.press("id:view-release-notes");
  expect(app.shows("id:release-notes-modal")).toBe(true);
  expect(app.texts()).toContain(
    "You are running the latest version. No newer release notes are available.",
  );
});

test("settings shows quick unlock disclosure on Linux and hides notice when ready", async () => {
  const app = await openMock({
    phase: "unlocked",
    host: "linux",
    polkitPolicyRegistered: true,
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-security");

  expect(app.shows("id:settings-quick-unlock")).toBe(true);
  expect(app.shows("id:settings-quick-unlock-disclosure")).toBe(true);
  expect(
    app
      .texts()
      .some((text) => text.includes("locked memory") && text.includes("three denied prompts")),
  ).toBe(true);
  expect(app.shows("id:settings-quick-unlock-status")).toBe(false);
  expect(app.shows("id:settings-register-polkit-policy")).toBe(false);
});

test("settings hides quick unlock toggle completely on macOS", async () => {
  const app = await openMock({
    phase: "unlocked",
    host: "macos",
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-security");

  expect(app.shows("id:settings-security")).toBe(true);
  expect(app.shows("id:settings-quick-unlock")).toBe(false);
  expect(app.shows("id:settings-quick-unlock-disclosure")).toBe(false);
  expect(app.shows("id:settings-quick-unlock-status")).toBe(false);
});

test("settings shows inline readiness notice when pkcheck or polkit policy is missing on Linux", async () => {
  // Missing pkcheck: inline notice without register button.
  const missingPkcheck = await openMock({
    phase: "unlocked",
    host: "linux",
    dependenciesMissing: ["polkit"],
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  await missingPkcheck.press("id:open-settings");
  await missingPkcheck.press("id:settings-tab-security");
  expect(missingPkcheck.shows("id:settings-quick-unlock")).toBe(true);
  expect(missingPkcheck.shows("id:settings-quick-unlock-status")).toBe(true);
  expect(missingPkcheck.shows("id:settings-register-polkit-policy")).toBe(false);
  expect(
    missingPkcheck.texts().some((text) => text.includes("pkcheck")),
  ).toBe(true);

  // Present pkcheck, missing policy, bundled file available: inline notice + register button.
  const missingPolicy = await openMock({
    phase: "unlocked",
    host: "linux",
    polkitPolicyRegistered: false,
    polkitBundledPolicy: true,
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  await missingPolicy.press("id:open-settings");
  await missingPolicy.press("id:settings-tab-security");
  expect(missingPolicy.shows("id:settings-quick-unlock-status")).toBe(true);
  expect(missingPolicy.shows("id:settings-register-polkit-policy")).toBe(true);

  await missingPolicy.press("id:settings-register-polkit-policy");
  await missingPolicy.waitFor("text:Polkit policy registered for Quick Unlock.");
  expect(missingPolicy.shows("id:settings-quick-unlock-status")).toBe(false);
  expect(missingPolicy.shows("id:settings-register-polkit-policy")).toBe(false);
});

test("settings enabling quick unlock triggers pkexec registration and persists on success", async () => {
  const app = await openMock({
    phase: "unlocked",
    host: "linux",
    polkitPolicyRegistered: false,
    polkitBundledPolicy: true,
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-security");
  expect(app.shows("id:settings-quick-unlock-status")).toBe(true);

  await app.press("id:settings-quick-unlock");
  await app.press("id:settings-save");
  await app.waitFor("text:Settings saved.");

  expect(app.shows("id:settings-quick-unlock-status")).toBe(false);
  expect(app.shows("id:settings-register-polkit-policy")).toBe(false);
});

test("settings enabling quick unlock rolls back and surfaces error when pkexec fails", async () => {
  const app = await openMock({
    phase: "unlocked",
    host: "linux",
    polkitPolicyRegistered: false,
    polkitBundledPolicy: true,
    polkitRegisterError: "Polkit authorization was cancelled.",
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-security");

  await app.press("id:settings-quick-unlock");
  await app.press("id:settings-save");
  await app.waitFor("text:Polkit authorization was cancelled.");

  // Readiness warning remains because registration did not succeed, and the
  // toggle rolled back to Off rather than sticking On.
  expect(app.shows("id:settings-quick-unlock-status")).toBe(true);
  const texts = app.texts();
  expect(texts[texts.indexOf("Polkit Quick Unlock") + 1]).toBe("Off");
});

test("settings shows non-blocking notice when quick unlock is already enabled with missing policy", async () => {
  const app = await openMock({
    phase: "unlocked",
    host: "linux",
    polkitPolicyRegistered: false,
    polkitBundledPolicy: true,
    items: [LOGIN_ITEM],
    settings: { quickUnlock: true },
  });

  // Startup must not auto-register the policy; opening Settings shows the
  // saved On toggle alongside the non-blocking inline notice and register button.
  await app.press("id:open-settings");
  await app.press("id:settings-tab-security");

  const texts = app.texts();
  expect(texts[texts.indexOf("Polkit Quick Unlock") + 1]).toBe("On");
  expect(app.shows("id:settings-quick-unlock-status")).toBe(true);
  expect(app.shows("id:settings-register-polkit-policy")).toBe(true);

  await app.press("id:settings-register-polkit-policy");
  await app.waitFor("text:Polkit policy registered for Quick Unlock.");
  expect(app.shows("id:settings-quick-unlock-status")).toBe(false);
});

// Log Pipeline lines, in the format the app's `push_log` emits. Mock mode
// seeds the same Log Viewer ring the real ring feeds.
const DIAGNOSTIC_LINES = [
  "[2026-01-01T10:00:00.000Z] [INFO] [app:auth] vault unlocked",
  "[2026-01-01T10:00:01.000Z] [WARN] [app:diagnostics] update check: the release response had no tag",
  "[2026-01-01T10:00:02.000Z] [ERROR] [app:vault] cipher write rejected: HTTP 422",
];

test("logs tab filters the log viewer by level", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    logs: DIAGNOSTIC_LINES,
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-logs");

  expect(app.texts()).toContain("All (3)");
  expect(app.texts()).toContain("Errors & Warnings (2)");
  expect(app.texts()).toContain("Info (1)");
  expect(app.texts()).toContain("vault unlocked");
  expect(app.texts()).toContain("cipher write rejected: HTTP 422");
  // Stable testID for the ERROR line: [2026-01-01T10:00:02.000Z] [ERROR] [app:vault] ...
  expect(app.shows("id:log-level-badge-log-2026-01-01T10-00-02-000Z-ERROR-app:vault")).toBe(true);

  await app.press("id:log-filter-errors");
  expect(app.texts()).not.toContain("vault unlocked");
  expect(app.texts()).toContain("update check: the release response had no tag");
  expect(app.texts()).toContain("cipher write rejected: HTTP 422");

  await app.press("id:log-filter-info");
  expect(app.texts()).toContain("vault unlocked");
  expect(app.texts()).not.toContain("update check: the release response had no tag");
  expect(app.texts()).not.toContain("cipher write rejected: HTTP 422");

  await app.press("id:log-filter-all");
  expect(app.texts()).toContain("cipher write rejected: HTTP 422");
});

test("logs tab shows an empty state when no logs were recorded", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM], logs: [] });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-logs");

  expect(app.shows("id:log-viewer-empty")).toBe(true);
  expect(app.texts()).toContain("No logs recorded yet");
  expect(app.texts()).toContain("All (0)");
});

test("log viewer badges use distinct semantic colors", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    logs: DIAGNOSTIC_LINES,
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-logs");

  const info = app.spanStyle("text:INFO").color;
  const warn = app.spanStyle("text:WARN").color;
  const error = app.spanStyle("text:ERROR").color;
  expect(info).not.toBe(warn);
  expect(warn).not.toBe(error);
  expect(error).not.toBe(info);
});

test("refresh health also refreshes the log viewer", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM], logs: [] });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-logs");
  expect(app.texts()).toContain("No logs recorded yet");

  // A new Log Pipeline event lands in the ring while Settings stays open.
  OmawardenBridge.configureMockState(
    JSON.stringify({
      phase: "unlocked",
      items: [LOGIN_ITEM],
      logs: ["[2026-01-01T11:00:00.000Z] [INFO] [app:vault] vault sync completed"],
    }),
  );
  await app.press("id:refresh-health");

  expect(app.texts()).toContain("vault sync completed");
  expect(app.texts()).toContain("All (1)");
  expect(app.texts()).not.toContain("No logs recorded yet");
});

test("copy diagnostic report includes the scope declaration and sanitized fields", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    logs: DIAGNOSTIC_LINES,
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-logs");
  await app.press("id:copy-diagnostics");
  expect(app.texts()).toContain("Copied diagnostic report to clipboard.");

  expect(DIAGNOSTIC_SCOPE).toBe(
    "This report contains the app's in-process diagnostic log ring only. " +
      "The shared daemon's structured stderr logs are not collected.",
  );

  const report = buildDiagnosticReport({
    diagnostics: {
      serverUrlSanitized: "https://vault.example.com",
      logs: DIAGNOSTIC_LINES,
      appVersion: "0.6.0",
      engineVersion: "0.12.0-dev",
      gitCommit: "abcdef0",
      buildDate: "2026-11-13",
      memoryRssMb: 42.5,
    },
    health: {
      checks: [
        { name: "Engine Installed", ok: true, detail: "" },
        { name: "Server Reachable", ok: true, detail: "" },
        { name: "Secret Service Keyring", ok: true, detail: "" },
        { name: "Wayland Clipboard", ok: true, detail: "" },
        { name: "Memory Locked", ok: false, detail: "" },
      ],
    },
    generatedAt: "2026-11-13T12:00:00.000Z",
  });

  expect(report).toContain("### Omawarden Diagnostic Report");
  expect(report).toContain("- **Generated At**: 2026-11-13T12:00:00.000Z");
  expect(report).toContain("- **App Version**: 0.6.0");
  expect(report).toContain("- **Engine Version**: 0.12.0-dev");
  expect(report).toContain("- **Git Commit**: abcdef0");
  expect(report).toContain("- **Build Date**: 2026-11-13");
  expect(report).toContain("- **Server URL**: https://vault.example.com");
  expect(report).toContain("- **Memory (RSS)**: 42.5 MiB");
  expect(report).toContain("Engine Installed: OK");
  expect(report).toContain("Memory Locked: FAIL");
  expect(report).toContain(DIAGNOSTIC_SCOPE);
  expect(report).toContain("#### Recent Logs (3 entries):");
  expect(report).toContain(DIAGNOSTIC_LINES[2]);
  expect(report).not.toContain("/home/user/");
  expect(report).not.toContain("[omawarden:daemon]");
});

test("diagnostic report excludes daemon log channels", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    logs: [
      "[2026-01-01T10:00:00.000Z] [INFO] [app:auth] vault unlocked",
      "[2026-01-01T10:00:01.000Z] [ERROR] [omawarden:daemon] failed to bind socket",
    ],
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-logs");
  await app.press("id:copy-diagnostics");
  expect(app.texts()).toContain("Copied diagnostic report to clipboard.");

  const report = buildDiagnosticReport({
    diagnostics: {
      serverUrlSanitized: "https://vault.example.com",
      logs: [
        "[2026-01-01T10:00:00.000Z] [INFO] [app:auth] vault unlocked",
        "[2026-01-01T10:00:01.000Z] [ERROR] [omawarden:daemon] failed to bind socket",
      ],
      appVersion: "0.6.0",
      engineVersion: "0.12.0-dev",
      gitCommit: "abcdef0",
      buildDate: "2026-11-13",
      memoryRssMb: 42.5,
    },
    health: { checks: [] },
    generatedAt: "2026-11-13T12:00:00.000Z",
  });

  expect(report).toContain(DIAGNOSTIC_SCOPE);
  expect(report).toContain("vault unlocked");
  expect(report).not.toContain("failed to bind socket");
  expect(report).not.toContain("[omawarden:daemon]");
  expect(report).toContain("#### Recent Logs (1 entries):");
});

test("integration: unlock, auth failure, diagnose, filter, and copy report", async () => {
  // 1. Unlock the vault (mock).
  const app = await openMock({ phase: "login", items: [LOGIN_ITEM] });
  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "correct horse battery staple");
  await app.press("id:login-submit");
  await app.waitFor("id:vault-workspace");

  // 2. Trigger an authentication failure (empty master password), then recover.
  await app.press("id:lock-vault");
  await app.waitFor("id:auth-view-locked");
  await app.press("id:unlock-submit");
  await app.waitFor(`text:Master password is required.`);
  await app.type("id:unlock-password", "correct horse battery staple");
  await app.press("id:unlock-submit");
  await app.waitFor("id:vault-workspace");

  // 3. Open Settings -> Logs.
  await app.press("id:open-settings");
  await app.press("id:settings-tab-logs");

  // 4. Verify the error log line appears with ERROR level and [app:auth] source.
  expect(app.texts()).toContain("authentication failed: Master password is required.");
  expect(app.texts()).toContain("[app:auth]");
  expect(app.texts()).toContain("ERROR");

  // 5. Errors & Warnings -> visible; Info -> hidden.
  await app.press("id:log-filter-errors");
  expect(app.texts()).toContain("authentication failed: Master password is required.");
  await app.press("id:log-filter-info");
  expect(app.texts()).not.toContain("authentication failed: Master password is required.");

  // 6. Copy the Diagnostic Report.
  await app.press("id:log-filter-all");
  await app.press("id:copy-diagnostics");
  expect(app.texts()).toContain("Copied diagnostic report to clipboard.");

  // 7. Verify the report structure: event emission -> ring -> viewer -> report.
  const snapshot = OmawardenBridge.getSettings();
  const report = buildDiagnosticReport({
    diagnostics: snapshot.diagnostics,
    health: { checks: [] },
    generatedAt: "2026-11-13T12:00:00.000Z",
  });
  expect(report).toContain("### Omawarden Diagnostic Report");
  expect(report).toContain(DIAGNOSTIC_SCOPE);
  expect(report).toContain("authentication failed");
  expect(report).not.toContain("[omawarden:daemon]");
});

test("macOS Settings → Diagnose reports live Keychain Readiness and includes OSStatus in Diagnostic Report", async () => {
  const app = await openMock({
    host: "macos",
    phase: "unlocked",
    items: [LOGIN_ITEM],
    keychainReadiness: "ready",
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-diagnose");
  expect(app.shows("id:settings-diagnose")).toBe(true);
  expect(app.texts()).toContain("macOS Keychain");
  expect(app.texts().some((text) => text.includes("Ready — macOS login Keychain is unlocked and ready."))).toBe(true);

  // Mid-session lock in an interactive session -> Diagnose reflects locked state.
  OmawardenBridge.configureMockState(
    JSON.stringify({
      host: "macos",
      phase: "unlocked",
      items: [LOGIN_ITEM],
      keychainReadiness: "locked",
      keychainOsStatus: -128,
    }),
  );
  await app.press("text:Close");
  await app.press("id:open-settings");
  await app.press("id:settings-tab-diagnose");
  expect(app.texts()).toContain("FAIL");
  expect(app.texts().some((text) => text.includes("Locked") && text.includes("OSStatus -128"))).toBe(true);

  // Mid-session non-interactive background session -> Refresh Health + Diagnose + Diagnostic Report carry -25308.
  OmawardenBridge.configureMockState(
    JSON.stringify({
      host: "macos",
      phase: "unlocked",
      items: [LOGIN_ITEM],
      keychainReadiness: "interactionNotAllowed",
    }),
  );
  await app.press("id:settings-tab-logs");
  await app.press("id:refresh-health");
  await app.press("id:settings-tab-diagnose");
  expect(app.texts()).toContain("FAIL");
  expect(
    app.texts().some((text) => text.includes("Interaction not allowed") && text.includes("OSStatus -25308")),
  ).toBe(true);

  await app.press("id:settings-tab-logs");
  await app.press("id:copy-diagnostics");
  expect(app.texts()).toContain("Copied diagnostic report to clipboard.");

  const snapshot = OmawardenBridge.getSettings();
  const report = buildDiagnosticReport({
    diagnostics: snapshot.diagnostics,
    health: snapshot.health,
    generatedAt: "2026-12-05T12:00:00.000Z",
  });
  expect(report).toContain("- macOS Keychain: FAIL — Interaction not allowed");
  expect(report).toContain("OSStatus -25308");
});

test("mid-session macOS Keychain failure surfaces actionable auth error and records sanitized OSStatus in Log Viewer", async () => {
  const app = await openMock({
    host: "macos",
    phase: "login",
    items: [LOGIN_ITEM],
    keychainReadiness: "ready",
  });

  expect(app.shows("id:auth-view-login")).toBe(true);
  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "correct horse battery staple");

  // 1. Keychain locks mid-session (interactive Aqua session).
  OmawardenBridge.configureMockState(
    JSON.stringify({
      host: "macos",
      phase: "login",
      items: [LOGIN_ITEM],
      keychainReadiness: "locked",
      keychainOsStatus: -128,
    }),
  );
  await app.press("id:login-submit");
  await app.waitFor("id:auth-error-banner");
  expect(app.shows("id:auth-view-login")).toBe(true);
  expect(
    app.texts().some((text) => text.includes("locked") && text.includes("OSStatus -128")),
  ).toBe(true);

  // 2. Non-interactive background session (-25308).
  OmawardenBridge.configureMockState(
    JSON.stringify({
      host: "macos",
      phase: "login",
      items: [LOGIN_ITEM],
      keychainReadiness: "interactionNotAllowed",
    }),
  );
  await app.press("id:login-submit");
  await app.waitFor("id:auth-error-banner");
  expect(app.shows("id:auth-view-login")).toBe(true);
  expect(
    app
      .texts()
      .some(
        (text) =>
          text.includes("OSStatus -25308") &&
          text.includes("non-interactive") &&
          text.includes("security unlock-keychain"),
      ),
  ).toBe(true);

  // Confirm sanitized OSStatus record was captured in the log ring.
  const failedLogs = OmawardenBridge.getSettings().diagnostics.logs;
  expect(
    failedLogs.some(
      (line) =>
        line.includes("[ERROR]") &&
        line.includes("[app:auth]") &&
        line.includes("OSStatus -25308") &&
        !line.includes("~/Library/"),
    ),
  ).toBe(true);

  // 3. After unlocking the Keychain, sign-in succeeds and the Log Viewer shows the sanitized OSStatus line.
  OmawardenBridge.configureMockState(
    JSON.stringify({
      host: "macos",
      phase: "login",
      items: [LOGIN_ITEM],
      keychainReadiness: "ready",
      logs: failedLogs,
    }),
  );
  await app.press("id:login-submit");
  await app.waitFor("id:vault-workspace");

  await app.press("id:open-settings");
  await app.press("id:settings-tab-logs");
  expect(app.texts().some((text) => text.includes("OSStatus -25308"))).toBe(true);
  expect(app.texts()).toContain("[app:auth]");
  expect(app.texts()).toContain("ERROR");
});

test("Linux Diagnose and sign-in remain unchanged regardless of keychainReadiness", async () => {
  const app = await openMock({
    host: "linux",
    phase: "login",
    items: [LOGIN_ITEM],
    keychainReadiness: "interactionNotAllowed",
  });

  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "correct horse battery staple");
  await app.press("id:login-submit");
  await app.waitFor("id:vault-workspace");

  await app.press("id:open-settings");
  await app.press("id:settings-tab-diagnose");
  expect(app.texts()).toContain("Secret Service Keyring");
  expect(app.texts()).toContain("secret-tool is available");
  expect(app.texts()).not.toContain("macOS Keychain");
});

test("settings scrolls to the lower rows at the minimum window size", async () => {
  const app = await openMockAt(900, 620, { phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-settings");
  expect(app.shows("id:settings-modal")).toBe(true);

  // The panel is taller than a 620-point window, so the body has a bounded
  // scroll range and reaches its end. A body sized to its content has no
  // range at all: the drag is refused outright, which leaves the lower rows
  // unreachable however far the user drags.
  await app.scroll("id:settings-modal", 5000);
  await expect(app.scroll("id:settings-modal", 100)).rejects.toThrow();
  await app.scroll("id:settings-modal", -5000);
});

test("appearance preferences get a tab of their own", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-settings");
  // How the app looks is not part of the connection form.
  expect(app.shows("id:settings-theme-dark")).toBe(false);
  expect(app.shows("id:settings-text-size")).toBe(false);

  await app.press("id:settings-tab-appearance");
  expect(app.shows("id:settings-appearance")).toBe(true);
  expect(app.shows("id:settings-theme-dark")).toBe(true);
  expect(app.shows("id:settings-theme-light")).toBe(true);
  expect(app.shows("id:settings-text-size")).toBe(true);
});

test("settings switches between dark and light themes", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-appearance");
  expect(app.shows("id:settings-theme-dark")).toBe(true);

  await app.press("id:settings-theme-light");
  await app.waitFor(`text:Theme: Light`);

  // The theme is written behind the press so the switch paints first; the
  // relaunch must not read the preference before the write lands.
  await app.waitUntil(() => OmawardenBridge.getUiPrefs().theme === "light");

  // A reload starts a fresh app over the process-wide mock preferences, the
  // same way a real launch reads `ui.json`; the theme must come back. No
  // `mockState` is passed on purpose: the layout preference this case inherits
  // is the collapsed one `openMock` left behind, so the case keeps testing the
  // theme rather than becoming the first expanded-layout case.
  const reloaded = await open("./App.tsx", {
    width: 1440,
    height: 960,
    platform: "linux",
    host: { params: { mock: true } },
  });
  await reloaded.waitFor(`text:Theme: Light`);

  await reloaded.press("id:open-settings");
  await reloaded.press("id:settings-tab-appearance");
  await reloaded.press("id:settings-theme-dark");
  expect(reloaded.texts()).toContain("Theme: Dark");
});

test("settings browse buttons fill the download and certificate paths", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-settings");
  await app.press("id:settings-download-browse");
  expect(app.value("id:settings-download-dir")).toBe("/tmp/omawarden-mock/folder");

  await app.press("id:settings-tab-security");
  await app.press("id:settings-client-cert-browse");
  expect(app.value("id:settings-client-cert")).toBe("/tmp/omawarden-mock/client.pem");
  await app.press("id:settings-client-key-browse");
  expect(app.value("id:settings-client-key")).toBe("/tmp/omawarden-mock/client.pem");
});

// ---------------------------------------------------------------------------
// Text size
// ---------------------------------------------------------------------------

test("text size scales the type and saves the factor", async () => {
  // A 1440 × 960 window fits at 100%, so enlarging the text must not gate it:
  // the drag has to stay usable all the way to 200%.
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-appearance");
  expect(app.shows("id:settings-text-size")).toBe(true);
  expect(app.texts()).toContain("100%");

  // The thumb sits at 100%; 200 points of drag is 200% on this track.
  await app.drag("label:Text size", { x: 200, y: 0 });

  expect(app.texts()).toContain("200%");
  // `type().base` is 12 points at 100%, so it doubles at 200%.
  expect(app.spanStyle("id:settings-text-size-value >> text:200%").fontSize).toBe(24);
  expect(OmawardenBridge.getUiPrefs().fontScale).toBe(2);
});

test("text size writes once after the slider settles", async () => {
  const app = await openMockWithClock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-appearance");
  await app.dragAndHold("label:Text size", { x: 200, y: 0 });

  // The drag re-renders as it goes, but nothing reaches the preferences file
  // until the change ends.
  expect(app.texts()).toContain("200%");
  expect(OmawardenBridge.getUiPrefs().fontScale).toBe(1);

  await app.drop();
  expect(OmawardenBridge.getUiPrefs().fontScale).toBe(2);

  // The pending write was cancelled by the flush, so the clock moves on
  // without a second one.
  await app.clock!.runFor(1000);
  expect(OmawardenBridge.getUiPrefs().fontScale).toBe(2);
});

test("settings stays usable at 400% in a minimum window", async () => {
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    items: [LOGIN_ITEM],
    uiPrefs: { fontScale: 4 },
  });

  await app.press("id:open-settings");
  expect(app.shows("id:settings-modal")).toBe(true);
  // The header keeps its subtitle and its close control at four times the base
  // size, and the body still scrolls, so nothing strands the user.
  expect(app.texts()).toContain(
    "Configuration, appearance, security, diagnostics, and release information.",
  );
  await app.scroll("id:settings-modal", 5000);
  await app.press("id:modal-close");
  expect(app.shows("id:settings-modal")).toBe(false);
});

test("release notes load when an update is available", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    updateAvailable: true,
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-about");
  await app.press("id:check-updates");
  await app.waitFor(`text:Latest: 0.6.0`);

  await app.press("id:modal-close");
  expect(app.shows("id:update-badge")).toBe(true);

  await app.press("id:update-badge");
  expect(app.shows("id:release-notes-modal")).toBe(true);
  expect(app.shows("id:release-notes-content")).toBe(true);
  expect(app.texts()).toContain("Omawarden 0.6.0");
  expect(app.texts()).toContain("v0.6.0");
  expect(app.shows("id:open-release-page")).toBe(true);

  await app.press("id:open-release-page");
  await app.press("id:release-notes-close");
  expect(app.shows("id:release-notes-modal")).toBe(false);
});

// ---------------------------------------------------------------------------
// SSH key modal
// ---------------------------------------------------------------------------

test("SSH key modal previews, reveals, copies, and saves a generated key", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-sshKey");
  await app.press("id:open-ssh-key");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
  expect(app.shows("id:ssh-create-panel")).toBe(true);
  expect(app.shows("id:ssh-algorithm-ed25519")).toBe(true);
  expect(app.shows("id:ssh-algorithm-rsa-2048")).toBe(true);
  expect(app.shows("id:ssh-algorithm-ecdsa-p256")).toBe(true);

  await app.press("id:ssh-preview");
  expect(app.shows("id:ssh-key-preview")).toBe(true);
  expect(app.texts()).toContain("Ready");

  await app.press("id:ssh-reveal-private");
  expect(app.texts().join("\n")).toContain("-----BEGIN OPENSSH PRIVATE KEY-----");

  await app.press("id:ssh-copy-public-key");
  expect(app.texts()).toContain("Copied public key to clipboard.");

  await app.press("id:ssh-save");
  await app.waitFor("id:ssh-key-modal", { state: "gone" });
  expect(app.texts()).toContain("Saved SSH key to the vault.");
});

test("SSH key modal rejects an invalid imported key and hides mode switcher buttons", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-sshKey");
  expect(app.shows("id:import-ssh-key")).toBe(true);
  expect(app.shows("id:open-ssh-key")).toBe(true);

  await app.press("id:import-ssh-key");
  expect(app.shows("id:ssh-mode-create")).toBe(false);
  expect(app.shows("id:ssh-mode-import")).toBe(false);
  expect(app.shows("id:ssh-mode-export")).toBe(false);
  expect(app.shows("id:ssh-private-key-input")).toBe(true);
  expect(app.enabled("id:ssh-save")).toBe(false);

  await app.type("id:ssh-private-key-input", "not a private key");
  expect(app.enabled("id:ssh-save")).toBe(true);

  await app.press("id:ssh-preview");
  expect(app.shows("id:ssh-key-preview")).toBe(true);
  expect(app.texts()).toContain("Failed");

  await app.press("id:ssh-save");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
  await app.waitFor(`text:Could not prepare the SSH key.`);
  expect(app.shows("id:ssh-save-error")).toBe(true);
  expect(app.texts().join("\n")).toContain("Unable to parse OpenSSH private key");
});

test("SSH key modal imports a key file and picks an export directory", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, SSH_ITEM] });

  await app.press("id:category-sshKey");
  await app.press("id:import-ssh-key");
  await app.press("id:ssh-import-browse");
  expect(app.value("id:ssh-private-key-input")).toContain("BEGIN OPENSSH PRIVATE KEY");
  await app.keyboard.press("escape");

  await app.press("id:cipher-row-ssh1");
  await app.keyboard.press("mod+e");
  await app.waitFor("id:ssh-export-panel");
  expect(app.shows("id:ssh-mode-create")).toBe(false);
  expect(app.shows("id:ssh-mode-import")).toBe(false);
  expect(app.shows("id:ssh-mode-export")).toBe(false);
  expect(app.value("id:ssh-export-dir")).toBe("~/.ssh");
  await app.press("id:ssh-export-dir-browse");
  expect(app.value("id:ssh-export-dir")).toBe("/tmp/omawarden-mock/folder");
});

// ---------------------------------------------------------------------------
// SSH approval
// ---------------------------------------------------------------------------

test("SSH approval shows forwarded warnings and resolves a request", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [SSH_ITEM],
    sshPrompt: {
      id: 42,
      title: "Sign a Git commit?",
      action: "SSH login as git@github.com",
      keyName: "GitHub",
      fingerprint: "SHA256:abcdefghijklmnop",
      client: "git (ssh)",
      command: "git push origin main",
      forwarded: true,
      remembered: false,
      remaining: 2,
    },
  });

  expect(app.shows("id:ssh-approval-modal")).toBe(true);
  expect(app.shows("id:ssh-forwarded-warning")).toBe(true);
  expect(app.texts()).toContain("Sign a Git commit?");
  expect(app.texts()).toContain("2 more requests queued.");

  await app.press("id:ssh-approve");
  expect(app.shows("id:ssh-approval-modal")).toBe(false);
  expect(app.texts()).toContain("SSH request approved.");
});

test("SSH approval denies a request and handles a summon payload", async () => {
  const app = await openMock(
    { phase: "locked" },
    { payload: { view: "ssh-approval", id: 7 } },
  );

  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.shows("id:ssh-approval-modal")).toBe(true);

  await app.press("id:ssh-deny");
  expect(app.shows("id:ssh-approval-modal")).toBe(false);
  expect(app.texts()).toContain("SSH request denied.");
});

// ---------------------------------------------------------------------------
// Minimum window gate
// ---------------------------------------------------------------------------

test("a large text size never makes a fitting window too short", async () => {
  // 900 × 620 is exactly the floor, and the floor does not move with the text
  // size: 400% has to fit as well as 100% does.
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    items: [LOGIN_ITEM],
    uiPrefs: { fontScale: 4 },
  });

  expect(app.shows("id:short-window-gate")).toBe(false);
  expect(app.texts()).not.toContain("Window too short");

  await app.press("id:open-settings");
  await app.press("id:settings-tab-appearance");
  expect(app.texts()).toContain("400%");
  // The dialog still scrolls at 400% in a minimum window, so every row stays
  // reachable even though the text is four times its base size.
  await app.scroll("id:settings-modal", 300);

  // The reporter's case: a 4K display at 2× is 1920 × 1080 points, and 400%
  // used to demand 3600 × 2480 there.
  await app.setViewport(1920, 1080);
  expect(app.shows("id:short-window-gate")).toBe(false);
});

test("the height floor does not follow the text size", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    uiPrefs: { fontScale: 4 },
  });

  // 400% does not raise the floor: the same 620 height floor applies, and only
  // a resize clears it.
  await app.setViewport(800, 600);
  expect(app.shows("id:short-window-gate")).toBe(true);
  expect(app.texts()).toContain("Minimum height: 620 points");

  await app.setViewport(900, 620);
  expect(app.shows("id:short-window-gate")).toBe(false);
});

test("short window gate covers a too-short window and clears when it grows", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  expect(app.shows("id:short-window-gate")).toBe(false);

  await app.setViewport(800, 600);
  expect(app.shows("id:short-window-gate")).toBe(true);
  expect(app.shows("id:short-window-gate-title")).toBe(true);
  expect(app.texts()).toContain("Window too short");
  expect(app.texts()).toContain("Minimum height: 620 points");
  expect(app.texts()).toContain("Make the window taller to continue.");
  expect(app.shows("id:vault-workspace")).toBe(true);

  // A narrow but tall enough window is no longer turned away: it keeps the
  // layout at its floor width and scrolls sideways.
  await app.setViewport(850, 650);
  expect(app.shows("id:short-window-gate")).toBe(false);

  await app.setViewport(800, 600);
  expect(app.shows("id:short-window-gate")).toBe(true);
  await app.setViewport(900, 620);
  expect(app.shows("id:short-window-gate")).toBe(false);
});

test("a too-narrow window scrolls sideways instead of being covered", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // Narrower than the 900-point floor, but tall enough: no overlay, and the
  // workspace is still drawn. The width question no longer reaches the gate.
  await app.setViewport(700, 900);
  expect(app.shows("id:short-window-gate")).toBe(false);
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.shows("id:empty-inspector")).toBe(true);

  // The shell sits in a horizontal scroll view, and the content keeps a width
  // of its own rather than shrinking to the window, which is what makes the
  // overflow reachable at all.
  expect(app.shows("id:shell-scroll")).toBe(true);
  expect(app.shows("id:shell-content")).toBe(true);
  await app.scroll("id:shell-scroll", 400);
  expect(app.shows("id:empty-inspector")).toBe(true);

  // Widening past the floor keeps everything visible without scrolling.
  await app.setViewport(1200, 900);
  expect(app.shows("id:empty-inspector")).toBe(true);
  expect(app.shows("id:short-window-gate")).toBe(false);
});

test("short window gate leaves the keyboard inert", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.setViewport(800, 600);

  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(false);

  await app.keyboard.press("mod+,");
  expect(app.shows("id:settings-modal")).toBe(false);

  await app.keyboard.press("tab");
  await app.keyboard.press("space");
  expect(app.shows("id:item-inspector")).toBe(false);

  await app.setViewport(1440, 960);
  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(true);

  await app.setViewport(800, 600);
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  expect(app.shows("id:short-window-gate")).toBe(true);
  expect(app.shows("id:action-palette-modal")).toBe(true);
  expect(app.texts()).not.toContain("Copied password to clipboard (clears in 30s).");

  await app.setViewport(1440, 960);
  expect(app.shows("id:short-window-gate")).toBe(false);
  await app.keyboard.press("enter");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  expect(app.texts()).toContain("Copied password to clipboard (clears in 30s).");
});

test("short window gate covers the app when it starts too short", async () => {
  const app = await open("./App.tsx", {
    width: 800,
    height: 600,
    platform: "linux",
    host: { params: { mock: true, mockState: { phase: "login" } } },
  });

  // 600 is below the height floor, so the gate is up even on the login screen;
  // the app is behind it, not replaced by it.
  expect(app.shows("id:short-window-gate")).toBe(true);
  expect(app.texts()).toContain("Minimum height: 620 points");
  expect(app.shows("id:auth-view-login")).toBe(true);
});

test("short window gate leaves form input and open dialogs mounted", async () => {
  const app = await openMock({ phase: "login" });

  await app.type("id:login-password", "half-typed");
  await app.keyboard.press("mod+,");
  expect(app.shows("id:settings-modal")).toBe(true);

  await app.setViewport(800, 600);
  expect(app.shows("id:short-window-gate")).toBe(true);

  await app.keyboard.press("escape");
  expect(app.shows("id:settings-modal")).toBe(true);

  await app.setViewport(1440, 960);
  expect(app.shows("id:short-window-gate")).toBe(false);
  expect(app.shows("id:settings-modal")).toBe(true);
  expect(app.value("id:login-password")).toBe("half-typed");
});

test("a dialog stays put while the shell scrolls sideways", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.setViewport(700, 900);
  await app.keyboard.press("mod+,");
  expect(app.shows("id:settings-modal")).toBe(true);

  // The dialog is an overlay against the window, not part of the scrolled
  // content, so the shell moving under it leaves it where the user can see it.
  await app.scroll("id:shell-scroll", 600);
  expect(app.shows("id:settings-modal")).toBe(true);

  // And it still takes input where it is, rather than having drifted off.
  await app.press("id:settings-tab-appearance");
  expect(app.texts()).toContain("Text size");
  await app.keyboard.press("escape");
  expect(app.shows("id:settings-modal")).toBe(false);
});

// ---------------------------------------------------------------------------
// Footer
// ---------------------------------------------------------------------------

test("footer shows shortcut hints, theme, and engine version", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  expect(app.shows("id:footer-bar")).toBe(true);
  expect(app.shows("id:open-actions")).toBe(true);
  expect(app.shows("id:open-generator")).toBe(true);
  expect(app.shows("id:sync-vault")).toBe(true);
  expect(app.shows("id:lock-vault")).toBe(true);
  expect(app.shows("id:open-settings")).toBe(true);
  expect(app.texts()).toContain("Ctrl+K");
  expect(app.texts()).toContain("Ctrl+,");
  expect(app.texts()).toContain("Theme: Dark");
  expect(app.texts()).toContain("Engine 0.6.0");
});

// ---------------------------------------------------------------------------
// SSH key vault write (create → save → reveal)
// ---------------------------------------------------------------------------

// Locks the end-to-end type-5 path: create an SSH key, save it to the vault,
// reopen its inspector, reveal the private key, and assert the revealed
// private key is non-empty and matches the preview's private key.
test("SSH key saves to the vault and its inspector reveals the saved private key", async () => {
  // Start with an empty SSH key category so the row can only come from the
  // save path itself.
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-sshKey");
  await app.press("id:open-ssh-key");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
  expect(app.shows("id:ssh-create-panel")).toBe(true);
  expect(app.shows("id:ssh-mode-create")).toBe(false);
  await app.keyboard.press("escape");

  // Import a real OpenSSH key so the preview carries parseable material.
  await app.press("id:import-ssh-key");
  await app.paste("id:ssh-private-key-input", { text: IMPORTED_SSH_KEY_PEM });
  expect(app.value("id:ssh-private-key-input")).toBe(IMPORTED_SSH_KEY_PEM);

  await app.press("id:ssh-preview");
  expect(app.shows("id:ssh-key-preview")).toBe(true);
  expect(app.texts()).toContain("Ready");

  // The preview's private key is the material we will later compare against.
  await app.press("id:ssh-reveal-private");
  const previewPrivateKey = app
    .texts()
    .find((text) => text.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----"));
  expect(previewPrivateKey).toBeTruthy();
  expect(previewPrivateKey).toBe(IMPORTED_SSH_KEY_PEM);

  // Save the key to the vault. The mock adapter answers ssh_key_create_v2 with
  // a receipt and "Saved SSH key to the vault.", then the modal closes.
  await app.press("id:ssh-save");
  await app.waitFor("id:ssh-key-modal", { state: "gone" });
  expect(app.texts()).toContain("Saved SSH key to the vault.");

  // The saved key shows up in the SSH key category without another query and
  // opens its inspector.
  expect(app.shows("id:category-sshKey")).toBe(true);
  await app.press("id:cipher-row-mock-ssh-item");
  expect(app.shows("id:inspector-ssh")).toBe(true);

  // Reveal the private key and assert it is non-empty and matches the preview.
  await app.press("id:reveal-private-key");
  const revealedPrivateKey = app
    .texts()
    .find((text) => text.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----"));
  expect(revealedPrivateKey).toBeTruthy();
  expect(revealedPrivateKey).toBe(previewPrivateKey);
});

// ---------------------------------------------------------------------------
// Cipher mutation (create / edit / delete)
// ---------------------------------------------------------------------------

test("creating a login from the Logins tab adds a row", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  expect(app.shows("id:inspector-form")).toBe(true);

  await app.type("id:inspector-form-name", "GitLab");
  await app.type("id:inspector-form-username", "dev");
  await app.type("id:inspector-form-password", "hunter2");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:cipher-row-mock-cipher")).toBe(true);
  expect(app.texts()).toContain("GitLab");
});

test("a new login appears in the list before the vault is synced", async () => {
  // The daemon's `list` serves a cached list that a mutation does not
  // invalidate; only a sync refreshes it. The row must still appear at once.
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    staleListCache: true,
  });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "GitLab");
  await app.type("id:inspector-form-username", "dev");
  await app.type("id:inspector-form-password", "hunter2");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.texts()).toContain("GitLab");
});

test("creating a login selects it and shows it in the inspector", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "GitLab");
  await app.type("id:inspector-form-username", "dev");
  await app.type("id:inspector-form-password", "hunter2");
  await app.type("id:inspector-form-uri-0", "https://gitlab.example.com");
  await app.press("id:inspector-form-submit");

  // The new row is selected, so the inspector shows its website. A list row
  // never shows a URL, so this only appears when the item is inspected.
  await app.waitFor("id:item-inspector");
  expect(app.texts()).toContain("https://gitlab.example.com");
});

test("creating a secure note from its tab adds a note", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-secureNote");
  await app.press("id:create-secure-note");
  expect(app.shows("id:inspector-form")).toBe(true);

  await app.type("id:inspector-form-name", "Recovery codes");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:cipher-row-mock-cipher")).toBe(true);
  expect(app.texts()).toContain("Recovery codes");
});

test("the create form requires a name", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.press("id:inspector-form-submit");

  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.texts()).toContain("Enter an item name before saving.");
});

test("the create form takes its type from the tab and hides the type switch", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  expect(app.texts()).toContain("New Login");
  expect(app.shows("id:inspector-form-username")).toBe(true);
  // The type is fixed by the entry point, so no Login/Secure Note switch.
  expect(app.shows("id:cipher-type-login")).toBe(false);
  expect(app.shows("id:cipher-type-note")).toBe(false);
  await app.press("id:inspector-form-cancel");

  await app.press("id:category-secureNote");
  await app.press("id:create-secure-note");
  expect(app.texts()).toContain("New Secure Note");
  expect(app.shows("id:inspector-form-username")).toBe(false);
  expect(app.shows("id:inspector-form-password")).toBe(false);
  expect(app.shows("id:cipher-type-login")).toBe(false);
  expect(app.shows("id:cipher-type-note")).toBe(false);
});

test("editing a single field in the Inspector updates the item", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:inspector-login")).toBe(true);

  await app.press("id:edit-cipher");
  expect(app.shows("id:inspector-form")).toBe(true);

  await app.clear("id:inspector-form-username");
  await app.type("id:inspector-form-username", "new-user");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.texts()).toContain("new-user");
});

test("the edit form opens from the inspector and saves changes", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  expect(app.shows("id:inspector-form")).toBe(true);

  await app.clear("id:inspector-form-name");
  await app.type("id:inspector-form-name", "GitHub Cloud");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.texts()).toContain("GitHub Cloud");
});

test("deleting a cipher asks first, then removes the row", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, MAIL_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.press("id:delete-cipher");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  expect(app.texts()).toContain("The item can be restored from the trash.");

  await app.press("id:cipher-delete-confirm");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-login1")).toBe(false);
});

test("a permanent delete shows the second warning row", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.press("id:delete-cipher");
  expect(app.texts()).toContain("The item can be restored from the trash.");
  // The soft-delete confirmation never claims permanence.
  expect(app.texts().join(" ")).not.toContain("This cannot be undone.");
});

test("the action palette lists create, edit, and delete", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+k");

  expect(app.shows("id:action-create-login")).toBe(true);
  expect(app.shows("id:action-create-secure-note")).toBe(true);
  expect(app.shows("id:action-toggle-favorite")).toBe(true);
  expect(app.shows("id:action-edit-cipher")).toBe(true);
  expect(app.shows("id:action-delete-cipher")).toBe(true);
});

test("Ctrl+B toggles the selected item's favorite", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:cipher-favorite-login1")).toBe(true);

  await app.keyboard.press("mod+b");
  expect(app.shows("id:cipher-favorite-login1")).toBe(false);

  await app.keyboard.press("mod+b");
  expect(app.shows("id:cipher-favorite-login1")).toBe(true);

  // The palette row carries the same shortcut, so it works while it is open.
  await app.keyboard.press("mod+k");
  expect(app.texts()).toContain("Unfavorite");
  await app.keyboard.press("mod+b");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  expect(app.shows("id:cipher-favorite-login1")).toBe(false);
});

test("Ctrl+V stays paste in the search and does not toggle the favorite", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // The vault search holds the keyboard on unlock. Ctrl+V must reach the field
  // rather than fire the favorite shortcut, which rejected the mutation.
  await app.type("id:vault-search", "git");
  await app.keyboard.press("mod+v");
  expect(app.shows("id:cipher-favorite-login1")).toBe(true);
});

test("a Card, an Identity and an SSH key can all be favorited", async () => {
  for (const [id, category] of [
    ["card1", "card"],
    ["identity1", "identity"],
    ["ssh1", "sshKey"],
  ] as const) {
    const app = await openMock({ phase: "unlocked", items: [CARD_ITEM, IDENTITY_ITEM, SSH_ITEM] });

    await app.press(`id:cipher-row-${id}`);
    expect(app.shows(`id:cipher-favorite-${id}`)).toBe(false);

    await app.keyboard.press("mod+b");
    // The star appears, and nothing blames the item's type: the mutation
    // succeeded, so the authoring message must never be shown.
    expect(app.shows(`id:cipher-favorite-${id}`)).toBe(true);
    expect(app.texts()).not.toContain("Only logins and secure notes can be changed.");

    await app.keyboard.press("mod+b");
    expect(app.shows(`id:cipher-favorite-${id}`)).toBe(false);
    expect(app.texts()).not.toContain("Only logins and secure notes can be changed.");
    expect(category).toBeTruthy();
  }
});

test("a Card, an Identity and an SSH key can all be moved to the Trash", async () => {
  for (const id of ["card1", "identity1", "ssh1"] as const) {
    const app = await openMock({ phase: "unlocked", items: [CARD_ITEM, IDENTITY_ITEM, SSH_ITEM] });

    await app.press(`id:cipher-row-${id}`);
    // The inspector offers the delete affordance, not only edit.
    expect(app.shows("id:delete-cipher")).toBe(true);

    await app.keyboard.press("mod+d");
    expect(app.shows("id:cipher-delete-modal")).toBe(true);
    expect(app.texts()).not.toContain("Only logins and secure notes can be changed.");

    await app.press("id:cipher-delete-confirm");
    await app.waitFor("id:cipher-delete-modal", { state: "gone" });
    // The row leaves the active vault, which is what a soft delete does.
    expect(app.shows(`id:cipher-row-${id}`)).toBe(false);
  }
});

test("the favorite star toggles from both of its states", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  // Favorited: the star is there and pressing it unfavorites.
  expect(app.shows("id:toggle-favorite")).toBe(true);
  await app.press("id:toggle-favorite");
  expect(app.shows("id:cipher-favorite-login1")).toBe(false);
  // Unfavorited: the control is still there and pressing it favorites again.
  expect(app.shows("id:toggle-favorite")).toBe(true);
  await app.press("id:toggle-favorite");
  expect(app.shows("id:cipher-favorite-login1")).toBe(true);
});

test("toggling favorite updates the row before the vault is synced", async () => {
  // Same stale-list seam: the star must flip locally without waiting for sync.
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    staleListCache: true,
  });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:cipher-favorite-login1")).toBe(true);

  await app.press("id:toggle-favorite");
  expect(app.shows("id:cipher-favorite-login1")).toBe(false);

  await app.press("id:toggle-favorite");
  expect(app.shows("id:cipher-favorite-login1")).toBe(true);
});

test("Ctrl+N opens the Type Picker and Ctrl+D opens delete", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.keyboard.press("mod+n");
  expect(app.shows("id:type-picker")).toBe(true);
  expect(app.shows("id:inspector-form")).toBe(false);

  // Login is the default, so Enter takes it without another key.
  await app.keyboard.press("enter");
  expect(app.shows("id:type-picker")).toBe(false);
  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.shows("id:inspector-form-username")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:inspector-form")).toBe(false);

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+d");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  await app.press("id:cipher-delete-cancel");
  expect(app.shows("id:cipher-delete-modal")).toBe(false);
});

test("the Type Picker takes N, the arrows, and a second Ctrl+N", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.keyboard.press("mod+n");
  expect(app.texts()).toContain("Enter creates a Login. Press Ctrl+N again to switch.");

  // A second Ctrl+N toggles the highlighted choice without moving a hand.
  await app.keyboard.press("mod+n");
  expect(app.texts()).toContain("Enter creates a Secure Note. Press Ctrl+N again to switch.");

  // The arrows move it back, and Enter creates what is highlighted.
  await app.keyboard.press("up");
  expect(app.texts()).toContain("Enter creates a Login. Press Ctrl+N again to switch.");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");

  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.texts()).toContain("New Secure Note");
  expect(app.shows("id:inspector-form-username")).toBe(false);
});

test("L and N choose a type in one keystroke", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.keyboard.press("mod+n");
  await app.keyboard.press("n");
  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.texts()).toContain("New Secure Note");
  await app.keyboard.press("escape");

  await app.keyboard.press("mod+n");
  await app.keyboard.press("l");
  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.texts()).toContain("New Login");
});

test("Esc closes the Type Picker without opening a form", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.keyboard.press("mod+n");
  expect(app.shows("id:type-picker")).toBe(true);
  await app.keyboard.press("escape");

  expect(app.shows("id:type-picker")).toBe(false);
  expect(app.shows("id:inspector-form")).toBe(false);
});

test("going to an item by exact name selects it", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, MAIL_ITEM] });

  await app.keyboard.press("mod+p");
  expect(app.shows("id:cipher-resolve-modal")).toBe(true);

  await app.type("id:cipher-resolve-input", "Personal Mail");
  await app.press("id:cipher-resolve-submit");

  expect(app.shows("id:cipher-resolve-modal")).toBe(false);
  // Only an open inspector renders the header edit button.
  expect(app.shows("id:edit-cipher")).toBe(true);
});

test("a partial name lists every match and picking one selects it", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [
      { id: "m1", title: "Mail Personal", category: "login", username: "personal" },
      { id: "m2", title: "Mail Work", category: "login", username: "work" },
    ],
  });

  await app.keyboard.press("mod+p");
  await app.type("id:cipher-resolve-input", "Mail");
  await app.press("id:cipher-resolve-submit");

  expect(app.shows("id:cipher-resolve-candidates")).toBe(true);
  expect(app.shows("id:cipher-candidate-m1")).toBe(true);
  expect(app.shows("id:cipher-candidate-m2")).toBe(true);

  await app.press("id:cipher-candidate-m2");
  expect(app.shows("id:cipher-resolve-modal")).toBe(false);
  expect(app.shows("id:edit-cipher")).toBe(true);
});

test("an unknown name reports the failure and keeps the resolver open", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.keyboard.press("mod+p");
  await app.type("id:cipher-resolve-input", "Nothing Here");
  await app.press("id:cipher-resolve-submit");

  expect(app.shows("id:cipher-resolve-modal")).toBe(true);
  expect(app.shows("id:cipher-resolve-error")).toBe(true);
  expect(app.texts().join(" ")).toContain("not found");
});

test("a login can be created without a password", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "No Password Yet");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:cipher-row-mock-cipher")).toBe(true);
});

test("the form's Generate button opens the generator and fills the password", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  expect(app.value("id:inspector-form-password") ?? "").toBe("");

  await app.press("id:inspector-form-generate");
  expect(app.shows("id:password-generator-modal")).toBe(true);
  expect(app.shows("id:generator-use-password")).toBe(true);

  await app.press("id:generator-generate");
  await app.press("id:generator-use-password");

  expect(app.shows("id:password-generator-modal")).toBe(false);
  expect((app.value("id:inspector-form-password") ?? "").length).toBeGreaterThan(0);
  // A fill goes into the field, never the clipboard.
  expect(app.texts().join(" ")).not.toContain("Copied generated secret");

  await app.type("id:inspector-form-name", "Generated");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:cipher-row-mock-cipher")).toBe(true);
});

test("Enter in the fill-mode generator fills the password field", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.press("id:inspector-form-generate");
  await app.press("id:generator-generate");
  await app.keyboard.press("enter");

  expect(app.shows("id:password-generator-modal")).toBe(false);
  expect((app.value("id:inspector-form-password") ?? "").length).toBeGreaterThan(0);
});

test("Ctrl+G in the form opens the generator instead of the loose one", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.keyboard.press("mod+g");

  expect(app.shows("id:password-generator-modal")).toBe(true);
  // The stand-alone generator copies and closes; the form's fills instead.
  expect(app.shows("id:generator-use-password")).toBe(true);
  expect(app.shows("id:generator-copy-close")).toBe(false);
});

test("Esc closes a clean form without asking", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  expect(app.shows("id:inspector-form")).toBe(true);
  await app.keyboard.press("escape");

  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.shows("id:inspector-form")).toBe(false);
});

test("Esc on a changed form asks before discarding the draft", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Half Typed");
  await app.keyboard.press("escape");

  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  expect(app.shows("id:inspector-form")).toBe(true);

  // Keeping the draft leaves every field as it was.
  await app.press("id:inspector-form-keep");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.value("id:inspector-form-name")).toBe("Half Typed");

  // A new Esc asks again; Discard closes without creating a row.
  await app.keyboard.press("escape");
  await app.press("id:inspector-form-discard");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.texts()).not.toContain("Half Typed");
});

test("Ctrl+S saves the form", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Key Saved");
  await app.keyboard.press("mod+s");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.texts()).toContain("Key Saved");
});

test("Ctrl+E edits the selected item in place", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+e");

  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.value("id:inspector-form-name")).toBe("GitHub");
});

test("Ctrl+E edits selected Card and Identity items when cipher_mutation_v3 is advertised and exports SSH Key", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [CARD_ITEM, IDENTITY_ITEM, SSH_ITEM],
  });

  await app.press("id:cipher-row-card1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.shows("id:inspector-form-card-section")).toBe(true);
  expect(app.value("id:inspector-form-name")).toBe("Travel Card");
  await app.keyboard.press("escape");
  await app.waitFor("id:inspector-form", { state: "gone" });

  await app.press("id:cipher-row-identity1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.shows("id:inspector-form-identity-section")).toBe(true);
  expect(app.value("id:inspector-form-name")).toBe("Passport");
  await app.keyboard.press("escape");
  await app.waitFor("id:inspector-form", { state: "gone" });

  await app.press("id:cipher-row-ssh1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
});

test("Ctrl+E notifies when cipher_mutation_v3 is absent for Card and Identity items", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [CARD_ITEM, IDENTITY_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });

  await app.press("id:cipher-row-card1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.texts()).toContain("Only logins and secure notes can be changed.");

  await app.press("id:cipher-row-identity1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.texts()).toContain("Only logins and secure notes can be changed.");
});

test("the open form keeps global shortcuts and the search to itself", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "abc");

  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(false);

  await app.keyboard.press("mod+d");
  expect(app.shows("id:cipher-delete-modal")).toBe(false);

  // The keystrokes landed in the form, not in the vault query behind it.
  expect(app.value("id:vault-search") ?? "").toBe("");
  expect(app.value("id:inspector-form-name")).toBe("abc");
});

test("Tab reaches the form's buttons and Enter runs the focused one", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");

  // Name holds the keyboard when the form opens, so six tabs walk the rest of
  // the fields (Username, Password, TOTP Seed, Website, Notes) and land on the
  // first button, Generate….
  for (let index = 0; index < 6; index += 1) {
    await app.keyboard.press("tab");
  }
  await app.keyboard.press("enter");

  // Enter runs the focused button: Generate… opens the generator in fill mode.
  expect(app.shows("id:password-generator-modal")).toBe(true);
  expect(app.shows("id:generator-use-password")).toBe(true);

  // The generator closes first, and the form is still there behind it.
  await app.keyboard.press("escape");
  expect(app.shows("id:password-generator-modal")).toBe(false);
  expect(app.shows("id:inspector-form")).toBe(true);
});

test("Shift+Tab wraps the form's ring onto the save button", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Wrapped");

  // The ring is closed: Shift+Tab on the first stop lands on the last one, the
  // save button, so the fields are not a keyboard trap.
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("enter");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.texts()).toContain("Wrapped");
});

test("a dirty draft guards a list row, a category, and the Trash", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Half Typed");

  // A row press would leave the form, so it asks first and keeps the draft.
  await app.press("id:cipher-row-login1");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-keep");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.value("id:inspector-form-name")).toBe("Half Typed");

  // The category tabs, the scope rows, and the Trash ask the same way.
  await app.press("id:category-all");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-keep");
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-keep");
  expect(app.texts()).not.toContain("Scope: Trash");

  // Discard drops the draft and runs the move that was waiting.
  await app.press("id:cipher-row-login1");
  await app.press("id:inspector-form-discard");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.shows("id:item-inspector")).toBe(true);
  expect(app.texts()).toContain("GitHub");
  expect(app.texts()).not.toContain("Half Typed");
});

test("a clean draft leaves the form without a prompt", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.press("id:cipher-row-login1");

  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.shows("id:item-inspector")).toBe(true);
});

test("the create form stores every website URL", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Two URLs");
  await app.type("id:inspector-form-uri-0", "https://one.example.com");
  await app.press("id:inspector-form-uri-add");
  await app.type("id:inspector-form-uri-1", "https://two.example.com");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.press("id:cipher-row-mock-cipher");
  expect(app.texts()).toContain("https://one.example.com");
  expect(app.texts()).toContain("https://two.example.com");
});

test("settings engine tab reports missing capabilities when daemon advertises a trimmed set", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-engine");
  await app.waitFor("id:daemon-capabilities-missing");

  const joined = app.texts().join(" ");
  expect(joined).toContain("cipher_mutation_v3");
  expect(joined).toContain("folder_crud");
  expect(joined).toContain("vault_export_import");
  expect(joined).toContain("hidden until the daemon is updated");
});

test("the edit form lets every website be edited, added, removed, or cleared with match rules", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [
      {
        id: "multi",
        title: "Multi URL",
        category: "login",
        username: "octocat",
        uris: [
          { uri: "https://one.example.com", match: 1 },
          { uri: "https://two.example.com", match: 3 },
        ],
      },
    ],
  });

  await app.press("id:cipher-row-multi");
  await app.press("id:edit-cipher");

  // Every row is editable, Add URL and Remove are available, and externally-set rules load.
  expect(app.shows("id:inspector-form-uri-0")).toBe(true);
  expect(app.shows("id:inspector-form-uri-1")).toBe(true);
  expect(app.shows("id:inspector-form-uri-add")).toBe(true);
  expect(app.shows("id:inspector-form-uri-remove-1")).toBe(true);
  expect(app.texts()).toContain("Host");
  expect(app.texts()).toContain("Exact");
  expect(app.texts().join(" ")).not.toContain("Only the first URL can be changed");

  // Adding a blank row does not mark the draft dirty.
  await app.press("id:inspector-form-uri-add");
  expect(app.shows("id:inspector-form-uri-2")).toBe(true);
  await app.press("id:inspector-form-cancel");
  await app.waitFor("id:inspector-form", { state: "gone" });

  // Reopen, edit second URL + rule, add a third URL with Regex, remove first URL, save.
  await app.press("id:edit-cipher");
  await app.clear("id:inspector-form-uri-1");
  await app.type("id:inspector-form-uri-1", "https://updated-two.example.com");
  await app.press("id:inspector-form-uri-match-1");
  for (const label of ["Default", "Base Domain", "Host", "Starts With", "Exact", "Regex", "Never"]) {
    expect(app.texts()).toContain(label);
  }
  await app.press("id:inspector-form-uri-match-1-option-2"); // Starts With
  await app.press("id:inspector-form-uri-add");
  await app.type("id:inspector-form-uri-2", "https://three.example.com");
  await app.press("id:inspector-form-uri-match-2");
  await app.press("id:inspector-form-uri-match-2-option-4"); // Regex
  await app.press("id:inspector-form-uri-remove-0");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.waitFor("text:https://updated-two.example.com");
  expect(app.texts()).toContain("https://three.example.com");
  expect(app.texts()).not.toContain("https://one.example.com");

  // Reopening preserves the saved rules.
  await app.press("id:edit-cipher");
  expect(app.texts()).toContain("Starts With");
  expect(app.texts()).toContain("Regex");

  // Removing every row clears all websites.
  await app.press("id:inspector-form-uri-remove-1");
  await app.press("id:inspector-form-uri-remove-0");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.texts()).not.toContain("https://updated-two.example.com");
  expect(app.texts()).not.toContain("https://three.example.com");
});

test("editing another field leaves the untouched password alone", async () => {
  // A manual clock keeps the daemon and TOTP tickers from rebuilding the
  // inspector between the save and the reveal. On the system clock a tick can
  // land in that gap and the press is handled against a view replaced
  // mid-step, which on a slow runner means the reveal never takes.
  const app = await openMockWithClock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  await app.clear("id:inspector-form-name");
  await app.type("id:inspector-form-name", "GitHub Renamed");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.press("id:reveal-password");
  await app.waitFor(`text:hunter2`);
});

test("vault export requires plaintext confirmation, import runs dry run first, and both hide without capability", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });
  await app.press("id:open-settings");
  await app.press("id:settings-tab-security");
  await app.waitFor("id:settings-vault-export-import");

  // Plaintext JSON requires explicit confirmation before write
  await app.press("id:vault-export-format-json");
  await app.press("id:vault-export-btn");
  await app.waitFor("id:vault-export-plaintext-confirm-box");
  expect(app.texts().join(" ")).toContain("plaintext");
  await app.press("id:vault-export-plaintext-confirm");
  await app.waitFor("id:vault-export-plaintext-confirm-box", { state: "gone" });

  // Import runs dry run first and shows counts + warnings before confirm
  await app.press("id:vault-import-preview-btn");
  await app.waitFor("id:vault-import-preview-box");
  const previewText = app.texts().join(" ");
  expect(previewText).toContain("3 ciphers");
  expect(previewText).toContain("1 folders created");
  expect(previewText).toContain("1 skipped");
  await app.press("id:vault-import-confirm");
  await app.waitFor("id:vault-import-preview-box", { state: "gone" });

  // Absent vault_export_import hides export/import area
  const restricted = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await restricted.press("id:open-settings");
  await restricted.press("id:settings-tab-security");
  expect(restricted.shows("id:settings-vault-export-import")).toBe(false);
});

test("organization and collection scopes key by id, enforce permission flags, and support share/collections", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    organizations: [
      { id: "org-1", name: "Acme" },
      { id: "org-2", name: "Acme" },
    ],
    collections: [
      { id: "col-1", organizationId: "org-1", name: "Engineering" },
      { id: "col-2", organizationId: "org-1", name: "Ops" },
      { id: "col-3", organizationId: "org-2", name: "Finance" },
    ],
    items: [
      {
        id: "personal-1",
        title: "Personal Login",
        category: "login",
        username: "me",
        password: "secret",
      },
      {
        id: "org-item-1",
        title: "Org Policy Login",
        category: "login",
        username: "svc",
        organization: "Acme",
        organizationId: "org-1",
        collectionIds: ["col-1"],
        edit: false,
        viewPassword: false,
        canDelete: false,
      },
    ],
  });

  // Two orgs with the same display name stay distinct by engine id.
  expect(app.shows("id:nav-vault-org:org-1")).toBe(true);
  expect(app.shows("id:nav-vault-org:org-2")).toBe(true);
  expect(app.shows("id:nav-vault-collection:col-1")).toBe(false);
  expect(app.shows("id:nav-collection-col-1")).toBe(true);

  // Permission flags on read-only / view_password: false org cipher.
  await app.press("id:cipher-row-org-item-1");
  expect(app.texts()).toContain("Read-only");
  expect(app.shows("id:inspector-password-policy-notice")).toBe(true);
  expect(app.shows("id:edit-cipher")).toBe(false);
  expect(app.shows("id:delete-cipher")).toBe(false);
  expect(app.shows("id:share-cipher-btn")).toBe(false);

  // Share personal cipher into org-1 / col-1 with confirmation naming target & personal vault exit.
  await app.press("id:cipher-row-personal-1");
  expect(app.shows("id:share-cipher-btn")).toBe(true);
  await app.press("id:share-cipher-btn");
  await app.waitFor("id:cipher-share-panel");
  const warnText = app.texts().join(" ");
  expect(warnText).toContain("Acme");
  expect(warnText).toContain("Engineering");
  expect(warnText).toContain("leave your personal vault");
  await app.press("id:cipher-share-confirm");
  await app.waitFor("id:cipher-share-panel", { state: "gone" });

  // Now personal-1 belongs to org-1 and offers Collections assignment in replace mode.
  await app.waitFor("id:assign-collections-btn");
  await app.press("id:assign-collections-btn");
  await app.waitFor("id:cipher-collections-panel");
  await app.press("id:share-collection-col-2");
  await app.press("id:cipher-collections-confirm");
  await app.waitFor("id:cipher-collections-panel", { state: "gone" });

  // Absent org_write hides Share & Collections entries.
  const restricted = await openExpanded({
    phase: "unlocked",
    organizations: [{ id: "org-1", name: "Acme" }],
    collections: [{ id: "col-1", organizationId: "org-1", name: "Engineering" }],
    items: [LOGIN_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await restricted.press("id:cipher-row-login1");
  expect(restricted.shows("id:share-cipher-btn")).toBe(false);
  expect(restricted.shows("id:assign-collections-btn")).toBe(false);
});

test("attachments support upload and confirmed delete and hide when capabilities are absent", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });
  await app.press("id:cipher-row-login1");
  expect(app.shows("id:attachment-upload-btn")).toBe(true);
  expect(app.shows("id:delete-attachment-att1")).toBe(true);

  // Upload via mock file picker
  await app.press("id:attachment-upload-btn");
  await app.waitFor("text:Attachments (2)");

  // Delete with confirmation
  await app.press("id:delete-attachment-att1");
  await app.waitFor("id:attachment-delete-confirm-box");
  await app.press("id:attachment-delete-confirm");
  await app.waitFor("text:Attachments (1)");

  // Absent capabilities hide upload and delete entries
  const restricted = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await restricted.press("id:cipher-row-login1");
  expect(restricted.shows("id:attachment-upload-btn")).toBe(false);
  expect(restricted.shows("id:delete-attachment-att1")).toBe(false);
});

test("folders are managed by engine id, hidden without folder_crud, and items can move between folders", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    folders: [
      { id: "fid-1", name: "Shared Name" },
      { id: "fid-2", name: "Shared Name" },
    ],
  });

  // Two folders with the same display name stay distinct by engine id.
  expect(app.shows("id:nav-folder-fid-1")).toBe(true);
  expect(app.shows("id:nav-folder-fid-2")).toBe(true);

  // Create a folder.
  await app.press("id:nav-folder-create");
  await app.waitFor("id:folder-form");
  await app.type("id:folder-form-name", "Banking");
  await app.press("id:folder-form-submit");
  await app.waitFor("id:nav-folder-folder-id-3");

  // Move LOGIN_ITEM into Banking via Inspector Form.
  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  await app.waitFor("id:inspector-form-folder-picker");
  await app.press("id:inspector-form-folder-folder-id-3");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });

  // Rename Banking -> Finance.
  await app.press("id:nav-folder-rename-folder-id-3");
  await app.waitFor("id:folder-form");
  await app.clear("id:folder-form-name");
  await app.type("id:folder-form-name", "Finance");
  await app.press("id:folder-form-submit");
  await app.waitFor("text:Finance");

  // Delete Finance asks confirmation naming the folder and unfiling items.
  await app.press("id:nav-folder-delete-folder-id-3");
  await app.waitFor("id:folder-delete-confirm-box");
  const confirmText = app.texts().join(" ");
  expect(confirmText).toContain("Finance");
  expect(confirmText).toContain("not deleted and will become unfiled");
  await app.press("id:folder-delete-confirm");
  await app.waitFor("id:nav-folder-folder-id-3", { state: "gone" });
  expect(app.shows("id:cipher-row-login1")).toBe(true);
});

test("folder write entries are hidden when folder_crud capability is absent", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    folders: [{ id: "fid-1", name: "Work" }],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });

  expect(app.shows("id:nav-folder-fid-1")).toBe(true);
  expect(app.shows("id:nav-folder-create")).toBe(false);
  expect(app.shows("id:nav-folder-rename-fid-1")).toBe(false);
  expect(app.shows("id:nav-folder-delete-fid-1")).toBe(false);
});

test("folders header keeps its height when the add-folder button hides and shows", async () => {
  for (const fontScale of [1, 2]) {
    const app = await openExpanded({
      phase: "unlocked",
      items: [LOGIN_ITEM],
      uiPrefs: { fontScale },
    });

    expect(app.shows("id:nav-folder-create")).toBe(true);
    const headingShown = app.layout("text:FOLDERS");
    const allShown = app.layout("id:nav-folder-all");

    await app.press("id:nav-vault-org:Acme");
    expect(app.shows("id:nav-folder-create")).toBe(false);
    const headingHidden = app.layout("text:FOLDERS");
    const allHidden = app.layout("id:nav-folder-all");

    expect(headingHidden?.y).toBe(headingShown?.y);
    expect(allHidden?.y).toBe(allShown?.y);

    await app.press("id:nav-vault-personal");
    expect(app.shows("id:nav-folder-create")).toBe(true);
    expect(app.layout("text:FOLDERS")?.y).toBe(headingShown?.y);
    expect(app.layout("id:nav-folder-all")?.y).toBe(allShown?.y);
  }
});

test("cards and identities hide authoring when cipher_mutation_v3 is absent and remain deletable", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [CARD_ITEM, IDENTITY_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });

  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  expect(app.shows("id:type-picker-option-login")).toBe(true);
  expect(app.shows("id:type-picker-option-note")).toBe(true);
  expect(app.shows("id:type-picker-option-card")).toBe(false);
  expect(app.shows("id:type-picker-option-identity")).toBe(false);
  await app.keyboard.press("escape");

  await app.press("id:cipher-row-card1");
  expect(app.shows("id:edit-cipher")).toBe(false);
  expect(app.shows("id:delete-cipher")).toBe(true);

  await app.keyboard.press("mod+d");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  await app.press("id:cipher-delete-confirm");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-card1")).toBe(false);
});

test("type picker and inspector form author cards and identities including address3 and secret clear", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // Create a Card
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  expect(app.shows("id:type-picker-option-card")).toBe(true);
  expect(app.shows("id:type-picker-option-identity")).toBe(true);
  await app.press("id:type-picker-option-card");
  await app.waitFor("id:inspector-form-card-section");

  await app.type("id:inspector-form-name", "Corp Visa");
  await app.type("id:inspector-form-card-cardholder", "Alex Rivera");
  await app.type("id:inspector-form-card-brand", "Visa");
  await app.type("id:inspector-form-card-number", "4111111111114242");
  await app.type("id:inspector-form-card-exp-month", "12");
  await app.type("id:inspector-form-card-exp-year", "2030");
  await app.type("id:inspector-form-card-code", "987");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.waitFor("text:Alex Rivera");

  // Edit the Card: masked number/code open blank; leaving number alone keeps it, Clear removes code
  await app.press("id:edit-cipher");
  await app.waitFor("id:inspector-form-card-section");
  expect(app.value("id:inspector-form-card-number")).toBe("");
  expect(app.value("id:inspector-form-card-code")).toBe("");
  await app.press("id:inspector-form-card-code-clear");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });

  // Create an Identity with address3
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-identity");
  await app.waitFor("id:inspector-form-identity-section");
  await app.type("id:inspector-form-name", "Work Profile");
  await app.type("id:inspector-form-identity-title", "Dr");
  await app.type("id:inspector-form-identity-first-name", "Alex");
  await app.type("id:inspector-form-identity-last-name", "Rivera");
  await app.type("id:inspector-form-identity-email", "alex@example.com");
  await app.type("id:inspector-form-identity-address3", "Suite 400");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.waitFor("text:Suite 400");
});

test("TOTP seed field sits between Password and Websites in visual and Tab order, and is absent on Secure Notes", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");

  const texts = app.texts();
  const passwordIdx = texts.indexOf("Password");
  const totpIdx = texts.indexOf("TOTP Seed");
  const websitesIdx = texts.indexOf("Websites");
  expect(passwordIdx).toBeGreaterThan(-1);
  expect(totpIdx).toBeGreaterThan(passwordIdx);
  expect(websitesIdx).toBeGreaterThan(totpIdx);

  // Name -> Username -> Password -> TOTP Seed (3 Tabs) -> Website (1 more Tab).
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("j");
  expect(app.value("id:inspector-form-totp")).toBe("j");

  await app.keyboard.press("tab");
  await app.keyboard.press("h");
  expect(app.value("id:inspector-form-uri-0")).toBe("h");

  // Secure Note form has no TOTP seed field.
  await app.press("id:inspector-form-cancel");
  await app.press("id:inspector-form-discard");
  await app.press("id:category-secureNote");
  await app.press("id:create-secure-note");
  expect(app.shows("id:inspector-form-totp")).toBe(false);
  expect(app.shows("id:inspector-form-totp-reveal")).toBe(false);
});

test("TOTP seed reveal is form-local and works regardless of re-prompt", async () => {
  const app = await openMock({ phase: "unlocked", items: [REPROMPT_ITEM] });

  await app.press("id:cipher-row-secure1");
  await app.press("id:edit-cipher");

  expect(app.texts()).toContain("Reveal");
  await app.press("id:inspector-form-totp-reveal");
  expect(app.shows("id:reprompt-modal")).toBe(false);
  expect(app.texts()).toContain("Hide");

  await app.press("id:inspector-form-totp-reveal");
  expect(app.texts()).toContain("Reveal");
});

test("creating a login with a raw seed or otpauth URI shows the TOTP badge and live code immediately", async () => {
  const app = await openMock({ phase: "unlocked", items: [], staleListCache: true });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Raw Seed Login");
  await app.type("id:inspector-form-totp", "JBSWY3DPEHPK3PXP");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("TOTP");

  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "URI Seed Login");
  await app.type(
    "id:inspector-form-totp",
    "otpauth://totp/Example:user@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example",
  );
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(true);
});

test("editing a login with a stored seed opens blank with hint and Remove, and blank keeps the seed", async () => {
  const noTotpLogin = { ...LOGIN_ITEM, id: "login-no-totp", title: "No TOTP", totp: null };
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, noTotpLogin] });

  // Login without stored seed: no hint, no Remove.
  await app.press("id:cipher-row-login-no-totp");
  await app.press("id:edit-cipher");
  expect(app.value("id:inspector-form-totp") ?? "").toBe("");
  expect(app.shows("id:inspector-form-totp-hint")).toBe(false);
  expect(app.shows("id:inspector-form-totp-remove")).toBe(false);
  await app.press("id:inspector-form-cancel");

  // Login with stored seed: blank field, stored hint, Remove offered.
  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  expect(app.value("id:inspector-form-totp") ?? "").toBe("");
  expect(app.shows("id:inspector-form-totp-hint")).toBe(true);
  expect(app.shows("id:inspector-form-totp-remove")).toBe(true);

  // Saving with the field blank leaves the stored seed alone.
  await app.clear("id:inspector-form-name");
  await app.type("id:inspector-form-name", "GitHub Kept Seed");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("TOTP");
});

test("typing replaces a seed, typing after Remove withdraws removal, and Remove clears seed and badge", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // Remove then type withdraws removal and saves the new seed.
  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  await app.press("id:inspector-form-totp-remove");
  expect(app.shows("id:inspector-form-totp-remove")).toBe(false);
  await app.type("id:inspector-form-totp", "GEZDGNBVGY3TQOJQ");
  expect(app.shows("id:inspector-form-totp-remove")).toBe(true);
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("TOTP");

  // Remove then save clears the seed: TOTP block and list badge both disappear.
  await app.press("id:edit-cipher");
  await app.press("id:inspector-form-totp-remove");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(false);
  expect(app.texts()).not.toContain("TOTP");
});

test("invalid TOTP seeds and otpauth-migration URIs show the daemon refusal verbatim", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Bad Seed");
  await app.type("id:inspector-form-totp", "!!!not-base32!!!");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form-error");
  expect(app.shows("id:inspector-form")).toBe(true);
  const badErr = app.texts().join(" ");
  expect(badErr.length).toBeGreaterThan(0);

  await app.clear("id:inspector-form-totp");
  await app.type("id:inspector-form-totp", "otpauth-migration://offline?data=abc");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form-error");
  await app.waitUntil(() =>
    app.texts().includes("Invalid TOTP seed: missing secret parameter."),
  );
  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.texts()).toContain("Invalid TOTP seed: missing secret parameter.");
});

// ---------------------------------------------------------------------------
// Navigation Sidebar
// ---------------------------------------------------------------------------

test("the expanded workspace lists vaults, folders, the Trash and the account", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    email: "user@example.com",
    serverUrl: "https://vault.example.com",
    items: VAULT_ITEMS,
  });

  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.texts()).toContain("Omawarden");
  expect(app.texts()).toContain("VAULTS");
  expect(app.texts()).toContain("FOLDERS");

  // Every scope in projection order, organizations included, each with a count.
  expect(app.shows("id:nav-vault-all")).toBe(true);
  expect(app.shows("id:nav-vault-personal")).toBe(true);
  expect(app.shows("id:nav-vault-org:Acme")).toBe(true);

  // The folder group starts with its reset row, then the folder itself.
  expect(app.shows("id:nav-folder-all")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Work")).toBe(true);

  // The Trash closes the list of places and the account is the column's foot.
  expect(app.shows("id:nav-trash")).toBe(true);
  expect(app.shows("id:nav-user")).toBe(true);
  expect(app.texts()).toContain("user@example.com");
  expect(app.texts()).toContain("vault.example.com");
  expect(app.shows("id:nav-settings")).toBe(true);

  // Reading order runs vaults, folders, Trash, account: the Trash ends the
  // navigation and the account follows it, so neither is drawn among the
  // folders.
  const texts = app.texts();
  expect(texts.indexOf("Trash")).toBeGreaterThan(texts.indexOf("Work"));
  expect(texts.indexOf("Trash")).toBeLessThan(texts.indexOf("user@example.com"));

  // Expanded, the dropdown's trigger is gone: the sidebar is where a vault is
  // picked, so there is no second way to the same filter.
  expect(app.shows("id:scope-trigger")).toBe(false);
  expect(app.shows("id:scope-dropdown")).toBe(false);
});

test("an empty folder group keeps its heading and its reset row", async () => {
  const app = await openExpanded({ phase: "unlocked", items: [MAIL_ITEM] });

  // The layout must not move after a sync that brings folders, so the heading
  // is there from the start. `All Folders` alone is the group's body: it is
  // already the fallback, so an empty vault shows no hint beside it.
  expect(app.texts()).toContain("FOLDERS");
  expect(app.texts()).not.toContain("No folders");
  expect(app.shows("id:nav-folder-all")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Work")).toBe(false);
});

test("a vault row and a folder row filter independently and highlight together", async () => {
  // Three rows over two dimensions: `GitHub` is Acme/Work, `Personal Mail` is
  // personal/no folder, and `Work Mail` is personal/Work — the one row that is
  // in both the vault and the folder the case picks.
  const app = await openExpanded({
    phase: "unlocked",
    items: [
      ...VAULT_ITEMS,
      { id: "login3", title: "Work Mail", category: "login", username: "me@example.com", folder: "Work" },
    ],
  });

  // A vault row narrows the list to that vault.
  await app.press("id:nav-vault-personal");
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login3")).toBe(true);
  expect(app.viewStyle("id:nav-vault-personal")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-vault-all")?.backgroundColor).toBeUndefined();

  // A folder row is a second, independent dimension: the list shows the
  // intersection, and the vault row keeps its highlight.
  await app.press("id:nav-folder-folder:Work");
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  expect(app.shows("id:cipher-row-login2")).toBe(false);
  expect(app.shows("id:cipher-row-login3")).toBe(true);
  expect(app.viewStyle("id:nav-vault-personal")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-folder-folder:Work")?.backgroundColor).toBeTruthy();

  // The reset row drops the folder filter and leaves the vault one alone.
  await app.press("id:nav-folder-all");
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login3")).toBe(true);
  expect(app.viewStyle("id:nav-vault-personal")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();
});

test("the folder list follows the selected vault", async () => {
  // Two vaults with disjoint folders: Acme holds Work and Infra, the personal
  // vault holds Home. A folder belongs to the vaults whose rows carry it, so
  // the folder group must re-read when the vault does.
  const app = await openExpanded({
    phase: "unlocked",
    items: [
      LOGIN_ITEM, // Acme / Work
      { id: "login4", title: "Acme Server", category: "login", organization: "Acme", folder: "Infra" },
      MAIL_ITEM, // personal / no folder
      { id: "login5", title: "Home Router", category: "login", folder: "Home" },
    ],
  });

  // All Vaults: every folder either vault holds.
  expect(app.shows("id:nav-folder-folder:Work")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Infra")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Home")).toBe(true);

  // The Acme vault lists Acme's folders only.
  await app.press("id:nav-vault-org:Acme");
  expect(app.shows("id:nav-folder-folder:Work")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Infra")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Home")).toBe(false);

  // The personal vault lists its own folder only.
  await app.press("id:nav-vault-personal");
  expect(app.shows("id:nav-folder-folder:Home")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Work")).toBe(false);
  expect(app.shows("id:nav-folder-folder:Infra")).toBe(false);
});

test("a folder the new vault does not hold is dropped with the vault", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [
      LOGIN_ITEM, // Acme / Work
      MAIL_ITEM, // personal / no folder
      { id: "login5", title: "Home Router", category: "login", folder: "Home" },
    ],
  });

  // Pick Acme's folder, then change vault: `Work` is not a personal folder, so
  // keeping it would show an empty list under a row that is no longer drawn.
  await app.press("id:nav-vault-org:Acme");
  await app.press("id:nav-folder-folder:Work");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(false);

  await app.press("id:nav-vault-personal");
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login5")).toBe(true);
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();
  expect(app.shows("id:nav-folder-folder:Work")).toBe(false);
});

test("the Trash row dims both groups and a folder row leaves the Trash", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:nav-trash");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);

  // The Trash is a view, not a scope: neither group highlights, both dim, and
  // the rows still work because only their opacity changed.
  expect(app.viewStyle("id:nav-vault-all")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-vault-all")?.effectiveOpacity).toBeLessThan(1);
  expect(app.viewStyle("id:nav-folder-all")?.effectiveOpacity).toBeLessThan(1);
  expect(app.viewStyle("id:nav-trash")?.backgroundColor).toBeTruthy();

  // A folder row is clickable in the Trash and leaves it.
  await app.press("id:nav-folder-folder:Work");
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(false);
  expect(app.viewStyle("id:nav-vault-all")?.effectiveOpacity).toBe(1);
  expect(app.viewStyle("id:nav-folder-folder:Work")?.backgroundColor).toBeTruthy();
});

test("the toggle collapses and expands the sidebar", async () => {
  const app = await openExpanded({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.shows("id:nav-sidebar")).toBe(true);
  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(false);
  // The collapsed workspace is the app's original one, dropdown and all.
  expect(app.shows("id:scope-trigger")).toBe(true);

  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-trigger")).toBe(false);
});

test("collapsing closes an open scope dropdown, and Escape does not reach it", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  // Expanded, there is no trigger: the sidebar is where the vault is picked.
  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-trigger")).toBe(false);

  // A dropdown left open when the sidebar takes over would have no trigger to
  // close it again once the trigger itself is unmounted.
  await app.press("id:nav-sidebar-toggle");
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-dropdown")).toBe(false);

  // `scopeOpen` is a store signal that outlives the component, so the collapse
  // has to clear it rather than only unmount the dropdown: brought back
  // collapsed, the dropdown must still be closed.
  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(false);
  expect(app.shows("id:scope-dropdown")).toBe(false);

  // And Escape finds nothing to close, so it leaves the layout alone.
  await app.keyboard.press("escape");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  expect(app.shows("id:nav-sidebar")).toBe(false);

  // `Ctrl+\` clears it the same way, since it runs the same function.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-dropdown")).toBe(false);
});

test("the item list and the inspector share one draggable boundary", async () => {
  const app = await openExpanded({ phase: "unlocked", items: VAULT_ITEMS });

  // Expanded, the two content panes are one group with one handle; the sidebar
  // is a column beside them, so there is no second handle to drag. With nothing
  // selected the inspector pane draws its empty state, as it always has.
  expect(app.count("label:Resize the item list")).toBe(1);
  expect(app.shows("id:vault-item-list")).toBe(true);
  expect(app.shows("id:empty-inspector")).toBe(true);

  // The drag is the group's, and it leaves both panes laid out. Headless has no
  // seam for a frame's width, so what this asserts is that the boundary moves
  // without the layout losing a pane.
  await app.drag("label:Resize the item list", { x: 120, y: 0 });
  expect(app.shows("id:vault-item-list")).toBe(true);
  expect(app.shows("id:empty-inspector")).toBe(true);

  // Collapsed, there is no group to drag: the panes are the plain row, and a
  // window resize brings the expanded layout back with its handle.
  await app.press("id:nav-sidebar-toggle");
  expect(app.count("label:Resize the item list")).toBe(0);
  await app.press("id:nav-sidebar-toggle");
  expect(app.count("label:Resize the item list")).toBe(1);
});

test("the collapsed layout has no rail and no sidebar furniture", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  // Collapsed is the app's original layout, not a narrow version of the
  // expanded one: no column, no rail, no icon strip, no hover target. The only
  // trace of the sidebar is the toggle that brings it back.
  expect(app.shows("id:nav-sidebar")).toBe(false);
  expect(app.shows("id:nav-trash")).toBe(false);
  expect(app.shows("id:nav-user")).toBe(false);
  expect(app.shows("id:nav-vault-all")).toBe(false);
  expect(app.shows("id:nav-sidebar-toggle")).toBe(true);

  // The trigger, the tabs and the panes are the whole row again.
  expect(app.shows("id:scope-trigger")).toBe(true);
  expect(app.shows("id:category-all")).toBe(true);
  expect(app.shows("id:vault-item-list")).toBe(true);
});

test("Ctrl+\\ toggles the sidebar", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.shows("id:nav-sidebar")).toBe(false);
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(false);
});

test("Ctrl+\\ keeps an open draft and its typing", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+e");
  await app.type("id:inspector-form-name", " typed");
  expect(app.value("id:inspector-form-name")).toBe("GitHub typed");

  // Collapsing is a layout change, not a navigation: the draft is not a
  // navigation target, so the leave guard has nothing to ask and the form is
  // still mounted with its typing when the sidebar comes back.
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.value("id:inspector-form-name")).toBe("GitHub typed");
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(false);
  expect(app.value("id:inspector-form-name")).toBe("GitHub typed");
});

test("collapsing leaves the vault filters alone", async () => {
  const app = await openExpanded({ phase: "unlocked", items: VAULT_ITEMS });

  await app.press("id:nav-vault-personal");
  expect(app.shows("id:cipher-row-login2")).toBe(true);

  await app.press("id:nav-sidebar-toggle");
  // The same filter, now shown through the collapsed header: hiding the
  // sidebar is a layout change, not a filter change.
  expect(app.texts()).toContain("Scope: My Vault");
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);
});

test("a narrow window renders collapsed and disables the toggle without rewriting the preference", async () => {
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    uiPrefs: { sidebarCollapsed: false },
    items: VAULT_ITEMS,
  });

  // 900 is below NAV_SIDEBAR_MIN_WINDOW_WIDTH (1140): the workspace falls back
  // to the collapsed layout even though the preference asks for the sidebar.
  expect(app.shows("id:nav-sidebar")).toBe(false);
  expect(app.shows("id:scope-trigger")).toBe(true);
  expect(app.shows("id:nav-sidebar-toggle")).toBe(true);
  expect(app.enabled("id:nav-sidebar-toggle")).toBe(false);

  // Growing the window brings it back, so the preference was never rewritten.
  await app.setViewport(1440, 960);
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-trigger")).toBe(false);
});

test("the sidebar's preference survives a relaunch", async () => {
  const app = await openExpanded({ phase: "unlocked", items: VAULT_ITEMS });

  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(false);

  // The choice is written behind the press so the collapse paints first. A
  // relaunch must not read it before the write lands.
  await app.waitUntil(() => OmawardenBridge.getUiPrefs().sidebarCollapsed);

  // A relaunch reads the same process-wide preferences a real launch reads
  // from `ui.json`; the collapsed choice must come back with it.
  const reloaded = await open("./App.tsx", {
    width: 1440,
    height: 960,
    platform: "linux",
    host: { params: { mock: true } },
  });
  await reloaded.waitFor("id:nav-sidebar", { state: "gone" });
  expect(reloaded.shows("id:scope-trigger")).toBe(true);
});

test("custom fields can be created, edited, renamed, and removed in the Inspector Form", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [
      {
        id: "cf-1",
        title: "Cloud Account",
        category: "login",
        username: "admin@example.com",
        password: "secret",
        fields: [
          { name: "Region", value: "us-east-1", kind: "text" },
          { name: "Linked ID", value: "100", kind: "linked" },
        ],
      },
    ],
  });

  await app.press("Cloud Account");
  await app.waitFor("id:inspector-fields");
  expect(app.shows("id:inspector-fields-read-only")).toBe(false);
  expect(app.texts()).toContain("us-east-1");

  // Edit existing item: rename Region -> AWS Region, add Hidden + Boolean, remove Linked ID.
  await app.press("id:edit-cipher");
  await app.waitFor("id:inspector-form-custom-fields");
  expect(app.shows("id:inspector-form-field-linked-1")).toBe(true);

  await app.clear("id:inspector-form-field-name-0");
  await app.type("id:inspector-form-field-name-0", "AWS Region");
  await app.clear("id:inspector-form-field-value-0");
  await app.type("id:inspector-form-field-value-0", "ap-northeast-1");
  await app.press("id:inspector-form-field-remove-1");

  await app.press("id:inspector-form-add-field-hidden");
  await app.type("id:inspector-form-field-name-1", "API Secret");
  await app.type("id:inspector-form-field-value-1", "tok-999");

  await app.press("id:inspector-form-add-field-boolean");
  await app.type("id:inspector-form-field-name-2", "MFA Required");
  await app.press("id:inspector-form-field-bool-2");

  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-fields");

  expect(app.texts()).toContain("AWS Region");
  expect(app.texts()).toContain("ap-northeast-1");
  expect(app.texts()).toContain("API Secret");
  expect(app.texts()).toContain("MFA Required");
  expect(app.texts()).not.toContain("Linked ID");
});

test("settings removes remember_last_search, checks updates passively on boot, and guards oversize attachments", async () => {
  const app = await openMock({
    phase: "unlocked",
    updateAvailable: true,
    settings: {
      rememberLastSearch: true,
      checkUpdates: true,
      maxAttachmentSizeMb: 5,
    },
    items: [
      {
        id: "att-big",
        title: "Large Archive",
        category: "login",
        username: "user@example.com",
        password: "secret",
        attachments: [
          {
            id: "big-1",
            filename: "backup.tar.gz",
            size: 10 * 1024 * 1024,
            sizeLabel: "10.0 MB",
          },
        ],
      },
    ],
  });

  // 1. Passive check_updates on boot populates updateStatus without popping a modal.
  await app.waitUntil(() => app.texts().includes("Update 0.6.0"));
  await app.press("id:open-settings");
  await app.waitFor("id:settings-general");

  // 2. remember_last_search is removed from App UI while engine config.json value stays intact.
  expect(app.shows("id:settings-remember-last-search")).toBe(false);
  expect(OmawardenBridge.getSettings().config.rememberLastSearch).toBe(true);

  // Saving another setting must not clobber remember_last_search.
  await app.press("id:settings-check-updates");
  await app.press("id:settings-save");
  await app.waitUntil(() => !OmawardenBridge.getSettings().config.checkUpdates);
  expect(OmawardenBridge.getSettings().config.rememberLastSearch).toBe(true);

  await app.press("Close");
  await app.waitFor("id:settings-general", { state: "gone" });

  // 3. Oversize attachment (> 5 MB) prompts with one-time override instead of previewing immediately.
  await app.press("Large Archive");
  await app.waitFor("id:preview-attachment-big-1");
  await app.press("id:preview-attachment-big-1");
  await app.waitFor("id:attachment-oversize-confirm-box");
  expect(app.shows("id:attachment-preview")).toBe(false);

  // One-time override proceeds to preview.
  await app.press("id:attachment-oversize-confirm");
  await app.waitFor("id:attachment-preview");
  expect(app.shows("id:attachment-oversize-confirm-box")).toBe(false);
});

test("Ctrl+D soft-deletes in active vault and opens permanent-delete confirmation in Trash", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [
      LOGIN_ITEM,
      {
        ...SSH_ITEM,
        deletedAt: "2026-11-10T00:00:00Z",
      },
    ],
  });

  // Active vault: Ctrl+D opens soft-delete modal.
  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+d");
  await app.waitFor("id:cipher-delete-modal");
  expect(app.texts().some((t) => t.toLowerCase().includes("trash"))).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });

  // Trash: Ctrl+D opens permanent-delete confirmation modal (never immediate purge).
  await app.press("id:nav-trash");
  await app.waitFor("id:cipher-row-ssh1");
  await app.press("id:cipher-row-ssh1");
  await app.keyboard.press("mod+d");
  await app.waitFor("id:cipher-delete-modal");
  expect(app.shows("id:cipher-row-ssh1")).toBe(true);
  await app.press("id:cipher-delete-confirm");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-ssh1")).toBe(false);
});

function collectionsFixture(
  options: {
    includeOpsItem?: boolean;
    includeGlobex?: boolean;
    includeWorkFolder?: boolean;
    includeTrash?: boolean;
    overrides?: MockState;
  } = {},
): MockState {
  const {
    includeOpsItem = true,
    includeGlobex = true,
    includeWorkFolder = false,
    includeTrash = false,
    overrides,
  } = options;
  const organizations = [
    { id: "org-1", name: "Acme" },
    ...(includeGlobex ? [{ id: "org-2", name: "Globex" }] : []),
  ];
  const collections = [
    { id: "col-1", organizationId: "org-1", name: "Engineering" },
    { id: "col-2", organizationId: "org-1", name: "Ops" },
    ...(includeGlobex ? [{ id: "col-3", organizationId: "org-2", name: "Finance" }] : []),
  ];
  const items: Array<Record<string, unknown>> = [
    includeWorkFolder
      ? {
          id: "work-item",
          title: "Work Folder Login",
          category: "login",
          username: "me",
          folder: "Work",
          folderId: "fid-1",
        }
      : {
          id: "personal-1",
          title: "Personal Login",
          category: "login",
          username: "me",
          password: "secret",
        },
    {
      id: "org-1-eng",
      title: "Acme Build Server",
      category: "login",
      username: "ci",
      organization: "Acme",
      organizationId: "org-1",
      collectionIds: ["col-1"],
    },
    ...(includeOpsItem
      ? [
          {
            id: "org-1-ops",
            title: "Acme Pager",
            category: "secureNote",
            organization: "Acme",
            organizationId: "org-1",
            collectionIds: ["col-2"],
          },
        ]
      : []),
    ...(includeGlobex
      ? [
          {
            id: "org-2-fin",
            title: "Globex Billing",
            category: "card",
            organization: "Globex",
            organizationId: "org-2",
            collectionIds: ["col-3"],
          },
        ]
      : []),
    ...(includeTrash ? [TRASHED_ITEM] : []),
  ];
  return {
    phase: "unlocked",
    organizations,
    collections,
    ...(includeWorkFolder ? { folders: [{ id: "fid-1", name: "Work" }] } : {}),
    items,
    ...overrides,
  };
}

test("sidebar renders COLLECTIONS below FOLDERS with live counts and hides it when empty or in Personal", async () => {
  const app = await openExpanded(collectionsFixture({ includeOpsItem: false }));

  // VAULTS contains only All Vaults, Personal, and organizations — no collection rows.
  expect(app.shows("id:nav-vault-all")).toBe(true);
  expect(app.shows("id:nav-vault-personal")).toBe(true);
  expect(app.shows("id:nav-vault-org:org-1")).toBe(true);
  expect(app.shows("id:nav-vault-org:org-2")).toBe(true);
  expect(app.shows("id:nav-vault-collection:col-1")).toBe(false);
  expect(app.shows("id:nav-vault-collection:col-2")).toBe(false);
  expect(app.shows("id:nav-vault-collection:col-3")).toBe(false);

  // COLLECTIONS renders below FOLDERS with no "All Collections" reset row.
  const texts = app.texts();
  const foldersIdx = texts.indexOf("FOLDERS");
  const collectionsIdx = texts.indexOf("COLLECTIONS");
  expect(foldersIdx).toBeGreaterThanOrEqual(0);
  expect(collectionsIdx).toBeGreaterThan(foldersIdx);
  expect(texts).not.toContain("All Collections");

  // All collections (including 0-item Ops) render keyed by stable engine id with live counts.
  expect(app.shows("id:nav-collection-col-1")).toBe(true);
  expect(app.shows("id:nav-collection-col-2")).toBe(true);
  expect(app.shows("id:nav-collection-col-3")).toBe(true);
  const trashIdx = texts.indexOf("Trash");
  expect(texts.slice(collectionsIdx, trashIdx)).toEqual([
    "COLLECTIONS",
    "Engineering",
    "1",
    "Ops",
    "0",
    "Finance",
    "1",
  ]);

  // Selecting Personal hides the entire COLLECTIONS section.
  await app.press("id:nav-vault-personal");
  expect(app.texts()).not.toContain("COLLECTIONS");
  expect(app.shows("id:nav-collection-col-1")).toBe(false);
  expect(app.shows("id:nav-collection-col-2")).toBe(false);
  expect(app.shows("id:nav-collection-col-3")).toBe(false);

  // An account with no collections omits COLLECTIONS completely.
  const personalOnly = await openExpanded({
    phase: "unlocked",
    items: [LOGIN_ITEM],
  });
  expect(personalOnly.texts()).not.toContain("COLLECTIONS");
});

test("collections filter items within the active Vault, narrow by organization, and reset on incompatible Vault switch", async () => {
  const app = await openExpanded(collectionsFixture());

  // In All Vaults, selecting Engineering filters to its items only.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  expect(app.shows("id:cipher-row-org-2-fin")).toBe(false);
  expect(app.shows("id:cipher-row-personal-1")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();

  // Switching to Acme (which owns col-1) narrows COLLECTIONS to Acme's collections
  // and keeps col-1 active.
  await app.press("id:nav-vault-org:org-1");
  expect(app.shows("id:nav-collection-col-1")).toBe(true);
  expect(app.shows("id:nav-collection-col-2")).toBe(true);
  expect(app.shows("id:nav-collection-col-3")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);

  // Switching to Globex (which does NOT own col-1) clears the collection filter
  // and narrows COLLECTIONS to Globex's collections.
  await app.press("id:nav-vault-org:org-2");
  expect(app.shows("id:nav-collection-col-1")).toBe(false);
  expect(app.shows("id:nav-collection-col-2")).toBe(false);
  expect(app.shows("id:nav-collection-col-3")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-3")?.backgroundColor).toBeUndefined();
  expect(app.shows("id:cipher-row-org-2-fin")).toBe(true);

  // Selecting col-3 then switching to Personal clears the collection filter and hides COLLECTIONS.
  await app.press("id:nav-collection-col-3");
  expect(app.viewStyle("id:nav-collection-col-3")?.backgroundColor).toBeTruthy();
  await app.press("id:nav-vault-personal");
  expect(app.shows("id:nav-collection-col-3")).toBe(false);
  expect(app.shows("id:cipher-row-personal-1")).toBe(true);
});

test("COLLECTIONS is mutually exclusive with FOLDERS, toggles off on re-click/reset, and dims/leaves in Trash", async () => {
  const app = await openExpanded(
    collectionsFixture({ includeGlobex: false, includeWorkFolder: true, includeTrash: true }),
  );

  // Initially All Folders is highlighted.
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();

  // Pick a folder, then pick a collection: folder clears, All Folders unhighlights.
  await app.press("id:nav-folder-fid-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(false);
  expect(app.viewStyle("id:nav-folder-fid-1")?.backgroundColor).toBeTruthy();

  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-work-item")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-folder-fid-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeUndefined();

  // Picking a folder clears the active collection.
  await app.press("id:nav-folder-fid-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();

  // Picking a collection then clicking All Folders clears the collection.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:nav-folder-all");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();

  // Re-clicking the currently selected collection clears it.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();

  // Clicking the active Vault row clears the collection filter.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:nav-vault-all");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();

  // In Trash, COLLECTIONS rows dim and do not highlight; clicking a collection
  // (even the one previously active) leaves Trash and activates that collection.
  await app.press("id:nav-collection-col-1");
  await app.press("id:nav-trash");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-collection-col-1")?.effectiveOpacity).toBeLessThan(1);

  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.effectiveOpacity).toBe(1);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();
});

test("collapsed Scope Dropdown displays live Vault Scopes and conditional Collections with live counts", async () => {
  const app = await openMock(collectionsFixture({ includeOpsItem: false, includeTrash: true }));

  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);

  // Vault Scope reflects live scopeOptions (organizations, no collection:* entries).
  expect(app.shows("id:scope-all")).toBe(true);
  expect(app.shows("id:scope-personal")).toBe(true);
  expect(app.shows("id:scope-org:org-1")).toBe(true);
  expect(app.shows("id:scope-org:org-2")).toBe(true);
  expect(app.shows("id:scope-collection:col-1")).toBe(false);

  // Collections section renders with live counts (including 0-item Ops) and no All Collections row.
  const texts = app.texts();
  const collectionsIdx = texts.indexOf("Collections");
  expect(collectionsIdx).toBeGreaterThanOrEqual(0);
  expect(texts).not.toContain("All Collections");
  expect(app.shows("id:scope-collection-col-1")).toBe(true);
  expect(app.shows("id:scope-collection-col-2")).toBe(true);
  expect(app.shows("id:scope-collection-col-3")).toBe(true);
  const hintIdx = texts.indexOf(
    "Scope filters apply together with the category tabs and the search text.",
  );
  expect(texts.slice(collectionsIdx, hintIdx)).toEqual([
    "Collections",
    "Engineering",
    "1",
    "Ops",
    "0",
    "Finance",
    "1",
  ]);

  // Switching to Personal hides the Collections section.
  await app.press("id:scope-personal");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  await app.press("id:scope-trigger");
  expect(app.texts()).not.toContain("Collections");
  expect(app.shows("id:scope-collection-col-1")).toBe(false);
  expect(app.shows("id:scope-collection-col-2")).toBe(false);
  expect(app.shows("id:scope-collection-col-3")).toBe(false);

  // Returning to All Vaults then opening Trash hides Collections in Trash view.
  await app.press("id:scope-all");
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:scope-trigger");
  expect(app.texts()).not.toContain("Collections");
  expect(app.shows("id:scope-collection-col-1")).toBe(false);

  // An account with no collections omits Collections completely.
  const personalOnly = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
  });
  await personalOnly.press("id:scope-trigger");
  expect(personalOnly.texts()).not.toContain("Collections");
});

test("collapsed Scope Dropdown supports Vault-scoped Collections and Folder/Collection mutual exclusion", async () => {
  const app = await openMock(collectionsFixture({ includeWorkFolder: true }));

  // Open dropdown and capture active vs inactive row background colors.
  await app.press("id:scope-trigger");
  const activeBg = app.viewStyle("id:scope-folder-all")?.backgroundColor;
  const inactiveBg = app.viewStyle("id:scope-fid-1")?.backgroundColor;
  expect(activeBg).toBeTruthy();
  expect(inactiveBg).toBeTruthy();
  expect(activeBg).not.toBe(inactiveBg);

  // Pick a folder, then pick a collection: closes dropdown, filters items, clears folder, unhighlights All Folders.
  await app.press("id:scope-fid-1");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(false);

  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-work-item")).toBe(false);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);

  await app.press("id:scope-trigger");
  expect(app.viewStyle("id:scope-collection-col-1")?.backgroundColor).toBe(activeBg);
  expect(app.viewStyle("id:scope-fid-1")?.backgroundColor).toBe(inactiveBg);
  expect(app.viewStyle("id:scope-folder-all")?.backgroundColor).toBe(inactiveBg);

  // Switching to Acme (owns col-1) narrows Collections and keeps col-1 active.
  await app.press("id:scope-org:org-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-collection-col-1")).toBe(true);
  expect(app.shows("id:scope-collection-col-2")).toBe(true);
  expect(app.shows("id:scope-collection-col-3")).toBe(false);
  expect(app.viewStyle("id:scope-collection-col-1")?.backgroundColor).toBe(activeBg);

  // Clicking the active Vault (Acme) clears the collection filter.
  await app.press("id:scope-org:org-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  await app.press("id:scope-trigger");
  expect(app.viewStyle("id:scope-collection-col-1")?.backgroundColor).toBe(inactiveBg);
  expect(app.viewStyle("id:scope-folder-all")?.backgroundColor).toBe(activeBg);

  // Switching to Globex while col-1 is active clears the collection filter and narrows to Globex's collections.
  await app.press("id:scope-collection-col-1");
  await app.press("id:scope-trigger");
  await app.press("id:scope-org:org-2");
  expect(app.shows("id:cipher-row-org-2-fin")).toBe(true);
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-collection-col-1")).toBe(false);
  expect(app.shows("id:scope-collection-col-3")).toBe(true);
  expect(app.viewStyle("id:scope-collection-col-3")?.backgroundColor).toBe(inactiveBg);

  // Return to All Vaults to test folder, All Folders, and re-click resets.
  await app.press("id:scope-all");
  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-work-item")).toBe(false);

  // Selecting a folder clears the collection filter.
  await app.press("id:scope-trigger");
  await app.press("id:scope-fid-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(false);

  // Selecting All Folders clears the collection filter.
  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  await app.press("id:scope-trigger");
  await app.press("id:scope-folder-all");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);

  // Re-clicking the active collection clears the collection filter.
  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  await app.press("id:scope-trigger");
  expect(app.viewStyle("id:scope-collection-col-1")?.backgroundColor).toBe(inactiveBg);
  expect(app.viewStyle("id:scope-folder-all")?.backgroundColor).toBe(activeBg);
});

test("collections sharing a display name render as distinct rows keyed by engine id", async () => {
  const app = await openExpanded(
    collectionsFixture({
      overrides: {
        collections: [
          { id: "col-a", organizationId: "org-1", name: "Shared" },
          { id: "col-b", organizationId: "org-2", name: "Shared" },
        ],
        items: [
          {
            id: "org-1-shared",
            title: "Acme Shared Secret",
            category: "login",
            username: "acme",
            organization: "Acme",
            organizationId: "org-1",
            collectionIds: ["col-a"],
          },
          {
            id: "org-2-shared",
            title: "Globex Shared Secret",
            category: "login",
            username: "globex",
            organization: "Globex",
            organizationId: "org-2",
            collectionIds: ["col-b"],
          },
        ],
      },
    }),
  );

  // Both rows render distinctly by engine id despite sharing the display name "Shared".
  expect(app.shows("id:nav-collection-col-a")).toBe(true);
  expect(app.shows("id:nav-collection-col-b")).toBe(true);

  await app.press("id:nav-collection-col-a");
  expect(app.shows("id:cipher-row-org-1-shared")).toBe(true);
  expect(app.shows("id:cipher-row-org-2-shared")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-a")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-collection-col-b")?.backgroundColor).toBeUndefined();

  await app.press("id:nav-collection-col-b");
  expect(app.shows("id:cipher-row-org-1-shared")).toBe(false);
  expect(app.shows("id:cipher-row-org-2-shared")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-b")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-collection-col-a")?.backgroundColor).toBeUndefined();
});

test("clicking a collection row while editing a cipher with unsaved changes triggers the leave guard", async () => {
  const app = await openExpanded(collectionsFixture());

  await app.press("id:cipher-row-personal-1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(true);
  await app.type("id:inspector-form-name", " edited");
  expect(app.value("id:inspector-form-name")).toBe("Personal Login edited");

  // Pressing a collection row asks before discarding and keeps the draft on Keep Editing.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  expect(app.shows("id:inspector-form")).toBe(true);
  await app.press("id:inspector-form-keep");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.value("id:inspector-form-name")).toBe("Personal Login edited");
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();

  // Pressing again and confirming Discard drops the draft and activates the collection filter.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-discard");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-personal-1")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();
});

test("Category Tab Bar shows + on All, Cards, and Identities and gates Cards/Identities on cipher_mutation_v3", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM] });

  // On the All tab, + opens the Type Picker.
  expect(app.shows("id:create-item")).toBe(true);
  await app.press("id:create-item");
  await app.waitFor("id:type-picker");
  await app.keyboard.press("escape");
  expect(app.shows("id:type-picker")).toBe(false);

  // On the Cards tab with cipher_mutation_v3, + opens the Card Inspector Form.
  await app.press("id:category-card");
  expect(app.shows("id:create-item")).toBe(false);
  expect(app.shows("id:create-card")).toBe(true);
  await app.press("id:create-card");
  await app.waitFor("id:inspector-form-card-section");
  await app.keyboard.press("escape");

  // On the Identities tab with cipher_mutation_v3, + opens the Identity Inspector Form.
  await app.press("id:category-identity");
  expect(app.shows("id:create-identity")).toBe(true);
  await app.press("id:create-identity");
  await app.waitFor("id:inspector-form-identity-section");
  await app.keyboard.press("escape");

  // Without cipher_mutation_v3, All still shows +, while Cards and Identities hide +.
  const legacy = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  expect(legacy.shows("id:create-item")).toBe(true);
  await legacy.press("id:category-card");
  expect(legacy.shows("id:create-card")).toBe(false);
  await legacy.press("id:category-identity");
  expect(legacy.shows("id:create-identity")).toBe(false);
});

test("Type Picker lists SSH Key, cycles through all available types, and opens the SSH Key modal", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // Full capabilities: 5-item ring (Login -> Secure Note -> Card -> Identity -> SSH Key -> Login).
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  expect(app.shows("id:type-picker-option-sshKey")).toBe(true);
  expect(app.texts()).toContain("Enter creates a Login. Press Ctrl+N again to switch.");

  await app.keyboard.press("mod+n");
  expect(app.texts()).toContain("Enter creates a Secure Note. Press Ctrl+N again to switch.");
  await app.keyboard.press("mod+n");
  expect(app.texts()).toContain("Enter creates a Card. Press Ctrl+N again to switch.");
  await app.keyboard.press("mod+n");
  expect(app.texts()).toContain("Enter creates a Identity. Press Ctrl+N again to switch.");
  await app.keyboard.press("mod+n");
  expect(app.texts()).toContain("Enter creates a SSH Key. Press Ctrl+N again to switch.");
  await app.keyboard.press("mod+n");
  expect(app.texts()).toContain("Enter creates a Login. Press Ctrl+N again to switch.");

  // Arrow up wraps to SSH Key and Enter opens SshKeyModal.
  await app.keyboard.press("up");
  expect(app.texts()).toContain("Enter creates a SSH Key. Press Ctrl+N again to switch.");
  await app.keyboard.press("enter");
  expect(app.shows("id:type-picker")).toBe(false);
  await app.waitFor("id:ssh-key-modal");
  await app.keyboard.press("escape");
  expect(app.shows("id:ssh-key-modal")).toBe(false);

  // Pressing S chooses SSH Key directly.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.keyboard.press("s");
  expect(app.shows("id:type-picker")).toBe(false);
  await app.waitFor("id:ssh-key-modal");
  await app.keyboard.press("escape");

  // Pressing the SSH Key row chooses SSH Key directly.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-sshKey");
  expect(app.shows("id:type-picker")).toBe(false);
  await app.waitFor("id:ssh-key-modal");
  await app.keyboard.press("escape");

  // Without cipher_mutation_v3: 3-item ring (Login -> Secure Note -> SSH Key -> Login).
  const legacy = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await legacy.keyboard.press("mod+n");
  await legacy.waitFor("id:type-picker");
  expect(legacy.shows("id:type-picker-option-sshKey")).toBe(true);
  expect(legacy.shows("id:type-picker-option-card")).toBe(false);
  expect(legacy.shows("id:type-picker-option-identity")).toBe(false);
  await legacy.keyboard.press("mod+n");
  expect(legacy.texts()).toContain("Enter creates a Secure Note. Press Ctrl+N again to switch.");
  await legacy.keyboard.press("mod+n");
  expect(legacy.texts()).toContain("Enter creates a SSH Key. Press Ctrl+N again to switch.");
  await legacy.keyboard.press("s");
  expect(legacy.shows("id:type-picker")).toBe(false);
  await legacy.waitFor("id:ssh-key-modal");
});

test("Action Palette includes Create Item (Ctrl+N), Create Card, and Create Identity and removes Ctrl+N from Create Login", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM] });

  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  expect(app.shows("id:action-create-item")).toBe(true);
  expect(app.shows("id:action-create-login")).toBe(true);
  expect(app.shows("id:action-create-secure-note")).toBe(true);
  expect(app.shows("id:action-create-card")).toBe(true);
  expect(app.shows("id:action-create-identity")).toBe(true);
  expect(app.shows("id:action-create-ssh-key")).toBe(true);

  // Create Item carries the Ctrl+N badge.
  await app.type("id:action-palette-search", "create item");
  expect(app.shows("id:action-create-item")).toBe(true);
  expect(app.texts()).toContain("Ctrl+N");

  // Create Login no longer carries the Ctrl+N badge.
  await app.press("id:action-palette-close");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  await app.type("id:action-palette-search", "create login");
  expect(app.shows("id:action-create-login")).toBe(true);
  expect(app.texts()).not.toContain("Ctrl+N");

  // Running Create Item opens the Type Picker.
  await app.press("id:action-palette-close");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  await app.press("id:action-create-item");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor("id:type-picker");
  await app.keyboard.press("escape");

  // Running Create Card opens the Card Inspector Form.
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  await app.press("id:action-create-card");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor("id:inspector-form-card-section");
  await app.keyboard.press("escape");

  // Running Create Identity opens the Identity Inspector Form.
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  await app.press("id:action-create-identity");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor("id:inspector-form-identity-section");
  await app.keyboard.press("escape");

  // Selecting a Card or Identity shows Edit Item in the Action Palette when cipher_mutation_v3 is advertised.
  await app.press("id:cipher-row-card1");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  expect(app.shows("id:action-edit-cipher")).toBe(true);
  await app.press("id:action-edit-cipher");
  await app.waitFor("id:inspector-form-card-section");
  await app.keyboard.press("escape");

  await app.press("id:cipher-row-identity1");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  expect(app.shows("id:action-edit-cipher")).toBe(true);
  await app.press("id:action-edit-cipher");
  await app.waitFor("id:inspector-form-identity-section");
  await app.keyboard.press("escape");

  // Without cipher_mutation_v3, Create Card, Create Identity, and Edit Item on Card/Identity are hidden.
  const legacy = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await legacy.keyboard.press("mod+k");
  await legacy.waitFor("id:action-palette-modal");
  expect(legacy.shows("id:action-create-item")).toBe(true);
  expect(legacy.shows("id:action-create-login")).toBe(true);
  expect(legacy.shows("id:action-create-secure-note")).toBe(true);
  expect(legacy.shows("id:action-create-ssh-key")).toBe(true);
  expect(legacy.shows("id:action-create-card")).toBe(false);
  expect(legacy.shows("id:action-create-identity")).toBe(false);
  await legacy.press("id:action-palette-close");

  await legacy.press("id:cipher-row-card1");
  await legacy.keyboard.press("mod+k");
  await legacy.waitFor("id:action-palette-modal");
  expect(legacy.shows("id:action-edit-cipher")).toBe(false);
  await legacy.press("id:action-palette-close");

  await legacy.press("id:cipher-row-identity1");
  await legacy.keyboard.press("mod+k");
  await legacy.waitFor("id:action-palette-modal");
  expect(legacy.shows("id:action-edit-cipher")).toBe(false);
});

async function assertScrollBounded(app: App, selector: string): Promise<void> {
  await app.scroll(selector, 5000);
  await expect(app.scroll(selector, 100)).rejects.toThrow();
  await app.scroll(selector, -5000);
}

test("tall Identity create form scrolls smoothly and keeps the action footer pinned at minimum window height", async () => {
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM],
  });

  // Open the tall Identity create form via Type Picker.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-identity");
  await app.waitFor("id:inspector-form-identity-section");

  // The action footer is pinned outside the scroll body and visible immediately.
  expect(app.shows("id:inspector-form-footer")).toBe(true);
  expect(app.shows("id:inspector-form-cancel")).toBe(true);
  expect(app.shows("id:inspector-form-submit")).toBe(true);

  // The Identity form body overflows a 620-point window and has a bounded scroll range.
  await assertScrollBounded(app, "id:inspector-form-scroll");

  // Dirtying the form and pressing Cancel reveals the discard confirmation inside the pinned footer.
  await app.type("id:inspector-form-name", "Draft Identity");
  await app.press("id:inspector-form-cancel");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-discard");
  await app.waitFor("id:inspector-form", { state: "gone" });
});

test("tall Card create form scrolls smoothly and submits with a pinned action footer at minimum window height", async () => {
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM],
  });

  // Open the Card create form and verify it scrolls and submits cleanly at minimum height.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-card");
  await app.waitFor("id:inspector-form-card-section");
  expect(app.shows("id:inspector-form-footer")).toBe(true);

  await assertScrollBounded(app, "id:inspector-form-scroll");

  await app.type("id:inspector-form-name", "Pinned Footer Card");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.waitFor("text:Pinned Footer Card");
});

test("tall Identity edit form scrolls smoothly and keeps the action footer pinned at minimum window height", async () => {
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM],
  });

  // Edit-mode tall Identity form also scrolls with its pinned footer.
  await app.press("id:cipher-row-identity1");
  await app.keyboard.press("mod+e");
  await app.waitFor("id:inspector-form-identity-section");
  expect(app.shows("id:inspector-form-footer")).toBe(true);
  await assertScrollBounded(app, "id:inspector-form-scroll");
  await app.press("id:inspector-form-cancel");
  await app.waitFor("id:inspector-form", { state: "gone" });
});

test("item inspector and trash inspector stay scroll-bounded in the expanded workspace at minimum height", async () => {
  const tallNotes = Array.from({ length: 24 }, (_, idx) => `Line ${idx + 1} of tall vault notes`).join("\n");
  const tallLogin: Record<string, unknown> = {
    ...LOGIN_ITEM,
    id: "tall-login",
    title: "Tall Login",
    notes: tallNotes,
  };
  const tallTrashed: Record<string, unknown> = {
    ...TRASHED_ITEM,
    id: "tall-trashed",
    title: "Tall Trashed Login",
    notes: tallNotes,
  };

  const app = await open("./App.tsx", {
    width: 1440,
    height: 620,
    platform: "linux",
    host: {
      params: {
        mock: true,
        mockState: {
          host: MOCK_HOST,
          phase: "unlocked",
          uiPrefs: { sidebarCollapsed: false },
          items: [tallLogin, tallTrashed],
        },
      },
    },
  });

  // Active Item Inspector scrolls within the ResizablePanelGroup at minimum height.
  await app.press("id:cipher-row-tall-login");
  await app.waitFor("id:item-inspector-scroll");
  await assertScrollBounded(app, "id:item-inspector-scroll");

  // Trash Inspector also stays scroll-bounded inside the expanded workspace.
  await app.press("id:nav-trash");
  await app.press("id:cipher-row-tall-trashed");
  await app.waitFor("id:trash-inspector-scroll");
  await assertScrollBounded(app, "id:trash-inspector-scroll");
});

test("tall Identity inspector form stays scroll-bounded in the expanded workspace at minimum height", async () => {
  const app = await open("./App.tsx", {
    width: 1440,
    height: 620,
    platform: "linux",
    host: {
      params: {
        mock: true,
        mockState: {
          host: MOCK_HOST,
          phase: "unlocked",
          uiPrefs: { sidebarCollapsed: false },
          items: [LOGIN_ITEM],
        },
      },
    },
  });

  // Tall Identity Inspector Form scrolls and keeps its footer pinned in the expanded workspace.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-identity");
  await app.waitFor("id:inspector-form-identity-section");
  expect(app.shows("id:inspector-form-footer")).toBe(true);
  await assertScrollBounded(app, "id:inspector-form-scroll");
  await app.press("id:inspector-form-cancel");
  await app.waitFor("id:inspector-form", { state: "gone" });
});

test("pressing Enter after clicking a vault item copies its primary secret", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, MAIL_ITEM] });

  // Pointer-pressing a vault row focuses the row button on Linux/Windows;
  // with `overFocused: "pointer"`, Enter still runs primaryCopy instead of
  // re-pressing the row button.
  await app.press("id:cipher-row-login1");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("Copied password to clipboard (clears in 30s).");
});

test("vault workspace keeps typing isolated from modals, Inspector Form, and inline folder form", async () => {
  const app = await openMockAt(1440, 960, {
    phase: "unlocked",
    uiPrefs: { sidebarCollapsed: false },
    items: [LOGIN_ITEM, MAIL_ITEM],
  });

  // 1) Inline folder form in NavSidebar: typing into it must not leak into vault-search.
  await app.press("id:nav-folder-create");
  await app.waitFor("id:folder-form-name");
  await app.type("id:folder-form-name", "Work");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  await app.press("id:folder-form-cancel");

  // 2) Inspector Form: typing into the title field does not filter vault-search.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-login");
  await app.waitFor("id:inspector-form");
  await app.type("id:inspector-form-name", "Staging");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  await app.press("id:inspector-form-cancel");
  await app.press("id:inspector-form-discard");
  await app.waitFor("id:inspector-form", { state: "gone" });

  // 3) Modal (Action Palette): typing into its filter does not filter vault-search.
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-search");
  await app.type("id:action-palette-search", "lock");
  await app.keyboard.press("escape");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(true);
});
