import { expect, open, test, type App } from "nsh/test";
import { OmawardenBridge } from "omawarden-app/native";
import { buildDiagnosticReport, DIAGNOSTIC_SCOPE } from "./store/diagnosticReport";
import {
  LOGIN_ITEM,
  openMock,
  openMockAt,
  openMockWithClock,
} from "./test/headlessHelpers";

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


test("settings shows macOS Quick Unlock with native copy and no Polkit controls when ready", async () => {
  const app = await openMock({
    phase: "unlocked",
    host: "macos",
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  await app.press("id:open-settings");
  await app.press("id:settings-tab-security");

  expect(app.shows("id:settings-security")).toBe(true);
  expect(app.shows("id:settings-quick-unlock")).toBe(true);
  expect(app.shows("id:settings-quick-unlock-disclosure")).toBe(true);
  expect(app.shows("id:settings-quick-unlock-status")).toBe(false);
  expect(app.shows("id:settings-register-polkit-policy")).toBe(false);

  const texts = app.texts();
  expect(texts.some((t) => t.includes("Touch ID & macOS Password"))).toBe(true);
  expect(texts.some((t) => t.includes("Polkit"))).toBe(false);

  // Enabling and saving succeeds cleanly on macOS without any Polkit step.
  await app.press("id:settings-quick-unlock");
  await app.press("id:settings-save");
  expect(app.shows("id:settings-error")).toBe(false);
});


test("settings disables macOS Quick Unlock fail-closed when daemon lacks capability or session is unavailable", async () => {
  // 1. Stale daemon missing macos_quick_unlock capability
  const staleDaemon = await openMock({
    phase: "unlocked",
    host: "macos",
    capabilities: ["vault_get", "shared_lock_epoch"],
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  await staleDaemon.press("id:open-settings");
  await staleDaemon.press("id:settings-tab-security");
  expect(staleDaemon.shows("id:settings-quick-unlock")).toBe(true);
  expect(staleDaemon.shows("id:settings-quick-unlock-status")).toBe(true);
  expect(staleDaemon.shows("id:settings-register-polkit-policy")).toBe(false);
  expect(
    staleDaemon.texts().some((t) => t.includes("macos_quick_unlock")),
  ).toBe(true);

  // 2. Non-interactive background session (LocalAuthentication unavailable):
  //    startup gate must NOT block, and Diagnose reports System Auth status.
  const unavailable = await openMock({
    phase: "unlocked",
    host: "macos",
    macosSystemAuthAvailable: false,
    macosSystemAuthReason: "Background session (LAError -1004)",
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  // Startup advances directly to unlocked vault (DependencyCheckView never blocks on Quick Unlock).
  expect(unavailable.shows("id:dependency-check-view")).toBe(false);

  await unavailable.press("id:open-settings");
  await unavailable.press("id:settings-tab-security");
  expect(unavailable.shows("id:settings-quick-unlock-status")).toBe(true);
  expect(
    unavailable.texts().some((t) => t.includes("LAError -1004")),
  ).toBe(true);

  await unavailable.press("id:settings-tab-diagnose");
  expect(
    unavailable.texts().some((t) => t.includes("System Auth (Quick Unlock)")),
  ).toBe(true);
  expect(
    unavailable.texts().some((t) => t.includes("LAError -1004")),
  ).toBe(true);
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
  expect(joined).toContain("attachment_download");
  expect(joined).toContain("vault_export_import");
  expect(joined).toContain("hidden until the daemon is updated");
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

