import { expect, open, test } from "nsh/test";
import { OmawardenBridge } from "omawarden-app/native";

type MockState = Record<string, unknown>;

function openChallenge(mockState: MockState) {
  return open("./App.tsx", {
    width: 1440,
    height: 960,
    platform: "linux",
    clock: {},
    host: { params: { mock: true, mockState } },
  });
}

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
  const app = await openChallenge(keyChallenge("tool_not_found", false, error));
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
  const app = await openChallenge(keyChallenge("tool_not_found", false, error));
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
    const app = await openChallenge(keyChallenge(status, false, error));
    setKeyProbe("available");
    await app.press("id:twofactor-check-fido2");
    await app.wait(100);
    expect(app.texts()).toContain("Security Key Detected");
    expect(app.shows("id:auth-error-banner")).toBe(false);
  }
});

test("FIDO2 only enables verification for a detected key", async () => {
  const app = await openChallenge(keyChallenge("tool_not_found"));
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
  const app = await openChallenge(keyChallenge("tool_not_found", true));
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
  const app = await openChallenge(keyChallenge("available"));
  setKeyProbe("no_device");
  await app.wait(100);
  expect(app.texts()).toContain("Security Key Detected");
  await app.wait(2000);
  expect(app.texts()).toContain("No Security Key Detected");
});

test("FIDO2 starts polling when a password submission opens the challenge", async () => {
  const app = await openChallenge({ ...keyChallenge("no_device"), phase: "login" });
  await app.type("id:login-email", "user@example.com");
  await app.type("id:login-password", "master-password");
  await app.press("id:login-submit");
  await app.wait(100);
  expect(app.texts()).toContain("No Security Key Detected");
  setKeyProbe("available");
  await app.wait(2000);
  expect(app.texts()).toContain("Security Key Detected");
});

test("FIDO2 does not offer verification before the first device check", async () => {
  const app = await openChallenge(keyChallenge(null));
  expect(app.enabled("id:twofactor-retry-fido2")).toBe(false);
  expect(app.texts()).not.toContain("Security Key Detected");
});

test("FIDO2 pauses a due poll before dispatching the assertion", async () => {
  const app = await openChallenge(keyChallenge("available"));
  setKeyProbe("no_device");
  // The next poll would land inside the 50 ms before the native submit.
  await app.wait(1980);
  await app.press("id:twofactor-retry-fido2");
  await app.wait(30);
  expect(app.texts()).toContain("Waiting for key touch…");
  expect(app.texts()).not.toContain("No Security Key Detected");
  await app.wait(100);
  expect(app.shows("id:vault-workspace")).toBe(true);
});

test("FIDO2 warns about missing tools regardless of installation availability", async () => {
  for (const canInstall of [true, false]) {
    const app = await openChallenge(keyChallenge("tool_not_found", canInstall));
    expect(app.shows("id:twofactor-fido2-warning")).toBe(true);
    expect(app.enabled("id:twofactor-retry-fido2")).toBe(canInstall);
  }
});

test("FIDO2 shows a key for an empty reader and a warning for a failed check", async () => {
  const app = await openChallenge(keyChallenge("no_device"));
  expect(app.shows("id:twofactor-fido2-key")).toBe(true);
  setKeyProbe("other_error");
  await app.press("id:twofactor-check-fido2");
  await app.wait(100);
  expect(app.shows("id:twofactor-fido2-warning")).toBe(true);
  setKeyProbe("available");
  await app.press("id:twofactor-check-fido2");
  await app.wait(100);
  expect(app.shows("id:twofactor-fido2-key")).toBe(true);
});
