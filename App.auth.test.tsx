import { expect, test, type App } from "nsh/test";
import { OmawardenBridge } from "omawarden-app/native";
import { LOGIN_ITEM, openMock, openMockWithClock } from "./test/headlessHelpers";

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


test("macOS soft-locked AuthView handles Touch ID label, 3-strike Hard Lock, and Unavailable fallback", async () => {
  // 1. Authorized macOS Quick Unlock shows macOS label and unlocks cleanly.
  const authorized = await openMock({
    phase: "locked",
    host: "macos",
    quickUnlockReady: true,
    quickUnlockOutcome: "authorized",
    items: [LOGIN_ITEM],
  });
  expect(authorized.shows("id:quick-unlock")).toBe(true);
  expect(
    authorized.texts().some((t) => t.includes("Unlock with Touch ID or Password")),
  ).toBe(true);
  await authorized.press("id:quick-unlock");
  expect(authorized.shows("id:quick-unlock")).toBe(false);
  expect(authorized.shows("id:open-settings")).toBe(true);

  // 2. Three Denied attempts trigger Hard Lock and hide Quick Unlock button.
  const denied = await openMock({
    phase: "locked",
    host: "macos",
    quickUnlockReady: true,
    quickUnlockOutcome: "denied",
    items: [LOGIN_ITEM],
  });
  for (let i = 0; i < 3; i++) {
    await denied.press("id:quick-unlock");
  }
  expect(denied.shows("id:quick-unlock")).toBe(false);
  expect(denied.shows("id:unlock-password")).toBe(true);

  // 3. Unavailable keeps Quick Unlock ready (no strike wipe) and surfaces error.
  const unavail = await openMock({
    phase: "locked",
    host: "macos",
    quickUnlockReady: true,
    quickUnlockOutcome: "unavailable",
    items: [LOGIN_ITEM],
  });
  await unavail.press("id:quick-unlock");
  expect(unavail.shows("id:quick-unlock")).toBe(true);
  expect(
    unavail.texts().some((t) => t.toLowerCase().includes("unavailable")),
  ).toBe(true);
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

