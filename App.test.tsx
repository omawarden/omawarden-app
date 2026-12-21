import { expect, open, test, type App } from "nsh/test";
import { OmawardenBridge } from "omawarden-app/native";
import nshManifest from "./nsh.json";
import { LOGIN_ITEM, openMock, openMockAt } from "./test/headlessHelpers";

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
  expect(app.texts()).toContain(`Engine ${nshManifest.version}`);
});

