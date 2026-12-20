import { expect, test } from "nsh/test";
import { OmawardenBridge } from "omawarden-app/native";
import * as store from "./appStore";

const tick = (ms = 0) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Keep the native read pending across the real store's deferred submit. A
// headless app step waits for its module stand-ins to settle before returning.
for (const [kind, provider, waits] of [
  ["password", null, true],
  ["twoFactor", 7, true],
  ["twoFactor", 0, false],
  ["twoFactor", 1, false],
  ["twoFactor", 3, false],
  ["newDevice", 0, false],
] as const) {
  const action = waits ? "drains" : "does not wait for";
  test(`FIDO2 ${action} the probe before ${kind} (provider ${provider})`, async () => {
    const initial = store.snapshot();
    const { checkFido2Status, authenticate } = OmawardenBridge;
    let finish!: (value: string) => void;
    const pending = new Promise<string>(resolve => { finish = resolve; });
    const calls: string[] = [];
    try {
      OmawardenBridge.checkFido2Status = () => {
        calls.push("probe");
        return pending;
      };
      OmawardenBridge.authenticate = input => {
        calls.push(input.kind);
        return { ...initial, error: "Please try again." };
      };
      store.snapshot.set({
        ...initial,
        phase: "twoFactor",
        twoFactor: { email: "", providers: [], selectedProvider: 7, newDevice: false },
      });
      store.loginStep.set("secondFactor");
      store.selectTwoFactorProvider(7);
      if (kind === "password") store.backToCredentials();
      if (provider !== null && provider !== 7) store.selectTwoFactorProvider(provider);
      store.authenticate({
        kind, provider, email: "", password: "", clientId: "", clientSecret: "",
        code: "", rememberEmail: false, newDeviceOtp: null,
      });

      // Restoring from the tray must not queue another read during submission.
      store.setMainWindowVisible(false);
      store.setMainWindowVisible(true);
      await tick(100);
      expect(calls).toEqual(waits ? ["probe"] : ["probe", kind]);
      expect(store.isSubmitting()).toBe(waits);

      finish("no_device");
      await tick();
      expect(calls).toEqual(["probe", kind]);
      expect(store.isSubmitting()).toBe(false);
      expect(store.fido2Status()).toBe(null);
    } finally {
      finish("other_error");
      await tick();
      OmawardenBridge.checkFido2Status = checkFido2Status;
      OmawardenBridge.authenticate = authenticate;
      store.setMainWindowVisible(true);
      store.backToCredentials();
      store.snapshot.set(initial);
      store.selectedProvider.set(0);
      store.authError.set(null);
    }
  });
}

test("FIDO2 keeps the selected method and challenge when discovery is still stopping", async () => {
  const initial = store.snapshot();
  const { authenticate } = OmawardenBridge;
  const challenge = {
    ...initial,
    phase: "twoFactor" as const,
    twoFactor: {
      email: "user@example.com",
      providers: [
        { id: 0, name: "authenticator", label: "Authenticator App", available: true },
        { id: 7, name: "fido2", label: "Security Key", available: true },
      ],
      selectedProvider: 0,
      newDevice: false,
    },
  };
  try {
    store.snapshot.set(challenge);
    store.loginStep.set("secondFactor");
    store.selectedProvider.set(7);
    store.fido2Status.set("available");
    OmawardenBridge.authenticate = () => null;
    const input = {
      kind: "twoFactor" as const, provider: 7, email: "", password: "", clientId: "",
      clientSecret: "", code: "", rememberEmail: false, newDeviceOtp: null,
    };
    store.authenticate(input);
    await tick(100);
    expect(store.snapshot()).toBe(challenge);
    expect(store.loginStep()).toBe("secondFactor");
    expect(store.selectedProvider()).toBe(7);
    expect(store.authError()).toContain("Try again");
    expect(store.isSubmitting()).toBe(false);
    expect(store.toast()).toBe(null);

    // After Back the snapshot still holds the challenge, but the user is on step one.
    store.backToCredentials();
    store.authenticate({ ...input, kind: "password", provider: null });
    await tick(100);
    expect(store.snapshot()).toBe(challenge);
    expect(store.loginStep()).toBe("credentials");
    expect(store.authError()).toContain("Try again");
  } finally {
    OmawardenBridge.authenticate = authenticate;
    store.backToCredentials();
    store.snapshot.set(initial);
    store.authError.set(null);
    store.dismissToast();
  }
});
