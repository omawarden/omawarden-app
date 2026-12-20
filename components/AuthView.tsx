import { computed, effect, Image, Text, View } from "nsh";
import type { InputRef } from "nsh";
import { Button, Checkbox, Input } from "nsh/base";
import * as store from "../store/appStore";
import logo from "../assets/icon.png";
import {
  clientId,
  clientSecret,
  confirmLogout,
  email,
  loginTab,
  mtlsCertPath,
  mtlsEnabled,
  mtlsKeyPath,
  newDeviceOtp,
  password,
  pendingPassword,
  rememberEmail,
  serverPanelOpen,
  serverUrlDraft,
  twoFactorCode,
  unlockPassword,
} from "../store/authForm";
import { FIDO2_PROVIDER_ID } from "../store/fido2";
import { isOfficialServer } from "../store/IconPolicy";
import { tint, textOnTint } from "../theme/palette";
import { actionID, ActionButton, focusOutline, SmallButton, useAction } from "./ui";
import { Icon } from "./Icon";

export type AuthMode = "login" | "twoFactor" | "locked";

const OFFICIAL_SERVER = "https://vault.bitwarden.com";

/**
 * The password field's handle, so Back can put the keyboard back where the user
 * left it. A module value rather than state, as the vault search field's is:
 * component bodies run once, and the next mount overwrites it.
 */
let passwordField: InputRef | null = null;

function setPasswordField(ref: InputRef | null): void {
  passwordField = ref;
}

/**
 * The three ways into the vault share one column and one header shape, as the
 * plugin's do: the app's logo for a login, a lock glyph for the locked vault,
 * the action's name, the server address, and (when locked) the signed-in account.
 *
 * Logging in is two steps here, which the plugin does not do: the credentials
 * step takes the server, the method and the first factor, and the second step
 * shows only the second factor. The engine's `phase` says a challenge is
 * outstanding; `loginStep` says which half of it the screen shows.
 */
export function AuthView(props: { mode: AuthMode }) {
  const palette = store.palette;
  const snap = store.snapshot;
  const loginLike = () => props.mode !== "locked";
  const secondFactor = () => props.mode === "twoFactor" && store.loginStep() === "secondFactor";
  const title = () => (props.mode === "locked" ? "Vault is Locked" : "Log In to Bitwarden");
  const testID = () =>
    props.mode === "locked"
      ? "auth-view-locked"
      : secondFactor()
        ? "auth-view-twoFactor"
        : "auth-view-login";

  return (
    <View
      testID={testID()}
      style={{
        flex: 1,
        backgroundColor: palette().menu.background,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <View style={{ width: "100%", maxWidth: 360, gap: 14 }}>
        <View style={{ alignItems: "center", gap: 4 }}>
          {loginLike() ? (
            <Image
              testID="auth-logo"
              src={logo}
              style={{ width: 64, height: 64, borderRadius: 14 }}
            />
          ) : (
            <Icon name="lock" size={28} color={palette().menu.selectedText} />
          )}
          <Text
            style={{
              color: palette().menu.text,
              fontSize: store.type()["5xl"],
              fontWeight: "bold",
              textAlign: "center",
            }}
          >
            {title()}
          </Text>
          <LoginServerRow editable={loginLike() && !secondFactor()} />
          {!loginLike() ? (
            <Text style={{ color: palette().muted, fontSize: store.type().sm, textAlign: "center" }}>
              Logged in as {snap().email || "your account"}
            </Text>
          ) : null}
        </View>

        {store.authError() ? (
          <View
            testID="auth-error-banner"
            style={{
              backgroundColor: tint(palette().danger, palette().menu.background, 0.18),
              borderColor: palette().danger,
              borderWidth: 1,
              borderRadius: 8,
              padding: 10,
            }}
          >
            <Text
              style={{
                color: textOnTint(palette().danger, palette().menu.background, 0.18),
                fontSize: store.type().base,
              }}
            >
              {store.authError()}
            </Text>
          </View>
        ) : null}

        {loginLike() ? (
          secondFactor() ? (
            <SecondFactorForm />
          ) : (
            <CredentialsForm />
          )
        ) : (
          <UnlockForm />
        )}
      </View>
    </View>
  );
}

/** The server the auth screen applies to, with the chip that opens its panel on login. */
function LoginServerRow(props: { editable: boolean }) {
  const palette = store.palette;
  const snap = store.snapshot;
  const shown = () =>
    store.settings()?.config.serverUrl || snap().serverUrl || OFFICIAL_SERVER;

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        flexWrap: "wrap",
      }}
    >
      <Text
        testID="auth-server-url"
        style={{
          color: palette().muted,
          fontSize: store.type().sm,
          textAlign: "center",
          userSelect: "text",
        }}
      >
        {shown()}
      </Text>
      {props.editable ? (
        <SmallButton testID="login-server-chip" paddingVertical={1} onPress={toggleServerPanel}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Icon
              name={serverPanelOpen() ? "x" : "settings"}
              size={10}
              color={palette().menu.selectedText}
            />
            <Text style={{ color: palette().menu.selectedText, fontSize: store.type().sm }}>
              {serverPanelOpen() ? "Close" : "Server"}
            </Text>
          </View>
        </SmallButton>
      ) : null}
    </View>
  );
}

/** Opens the panel on the stored configuration, so it edits what is in use. */
function toggleServerPanel(): void {
  if (serverPanelOpen()) {
    serverPanelOpen.set(false);
    return;
  }
  const config = store.loadServerConfig();
  serverUrlDraft.set(config.serverUrl || OFFICIAL_SERVER);
  mtlsCertPath.set(config.clientCertPath);
  mtlsKeyPath.set(config.clientKeyPath);
  mtlsEnabled.set(Boolean(config.clientCertPath));
  serverPanelOpen.set(true);
}

/** The plugin's inline server and mTLS configuration, above the login methods. */
function ServerPanel() {
  const palette = store.palette;
  const official = () => isOfficialServer(serverUrlDraft());

  const save = () => {
    const url = serverUrlDraft().trim() || OFFICIAL_SERVER;
    const useMtls = !isOfficialServer(url) && mtlsEnabled();
    store.saveServerConfig(
      url,
      useMtls ? mtlsCertPath().trim() : "",
      useMtls ? mtlsKeyPath().trim() : "",
    );
    serverUrlDraft.set(url);
    serverPanelOpen.set(false);
  };

  const reset = () => {
    serverUrlDraft.set(OFFICIAL_SERVER);
    mtlsEnabled.set(false);
    mtlsCertPath.set("");
    mtlsKeyPath.set("");
    store.saveServerConfig(OFFICIAL_SERVER, "", "");
    serverPanelOpen.set(false);
  };

  return (
    <View
      testID="login-server-panel"
      style={{
        backgroundColor: tint(palette().menu.text, palette().menu.background, 0.06),
        borderColor: palette().popups.border,
        borderWidth: 1,
        borderRadius: 8,
        padding: 10,
        gap: 8,
      }}
    >
      <Text
        style={{
          color: palette().menu.selectedText,
          fontSize: store.type().sm,
          fontWeight: "bold",
        }}
      >
        SERVER & mTLS CLIENT CERTIFICATE
      </Text>

      <Text style={{ color: palette().popups.text, fontSize: store.type().sm }}>Server URL:</Text>
      <Input
        testID="login-server-url"
        value={serverUrlDraft()}
        placeholder={OFFICIAL_SERVER}
        autoCapitalize="none"
        autoCorrect={false}
        onChange={({ value }) => serverUrlDraft.set(value)}
        style={inputStyle()}
      />

      {official() ? (
        <Text style={{ color: palette().muted, fontSize: store.type().xs }}>
          Official Bitwarden cloud uses standard HTTPS and does not require client certificates.
        </Text>
      ) : (
        <AuthCheckbox
          testID="login-mtls-toggle"
          checked={mtlsEnabled()}
          label="Use mTLS Client Certificate (for edge gateways)"
          fontSize={store.type().sm}
          onChange={(checked) => mtlsEnabled.set(checked)}
        />
      )}

      {!official() && mtlsEnabled() ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: palette().popups.text, fontSize: store.type().sm }}>
            Client Certificate Path (.pem / .crt):
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Input
              testID="login-mtls-cert"
              value={mtlsCertPath()}
              placeholder="~/.config/omawarden/client.crt"
              autoCapitalize="none"
              autoCorrect={false}
              onChange={({ value }) => mtlsCertPath.set(value)}
              style={{ ...inputStyle(), flex: 1 }}
            />
            <ActionButton
              label="Browse…"
              testID="login-mtls-cert-browse"
              onPress={() => {
                const path = store.pickFile("Select Client Certificate", "Certificate files", [
                  "crt",
                  "pem",
                ]);
                if (path) {
                  mtlsCertPath.set(path);
                  mtlsEnabled.set(true);
                }
              }}
            />
          </View>

          <Text style={{ color: palette().popups.text, fontSize: store.type().sm }}>
            Client Private Key Path (optional if merged):
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Input
              testID="login-mtls-key"
              value={mtlsKeyPath()}
              placeholder="~/.config/omawarden/client.key"
              autoCapitalize="none"
              autoCorrect={false}
              onChange={({ value }) => mtlsKeyPath.set(value)}
              style={{ ...inputStyle(), flex: 1 }}
            />
            <ActionButton
              label="Browse…"
              testID="login-mtls-key-browse"
              onPress={() => {
                const path = store.pickFile("Select Client Private Key", "Key files", [
                  "key",
                  "pem",
                ]);
                if (path) {
                  mtlsKeyPath.set(path);
                  mtlsEnabled.set(true);
                }
              }}
            />
          </View>

          <Text style={{ color: palette().muted, fontSize: store.type().xs }}>
            Private key files must be restricted to 0600 or 0400 file permissions.
          </Text>
        </View>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <SmallButton
          testID="login-server-save"
          label="Save & Apply"
          paddingVertical={4}
          onPress={save}
        />
        <SmallButton
          testID="login-server-reset"
          label="Reset to Official"
          paddingVertical={4}
          onPress={reset}
        />
      </View>
    </View>
  );
}

/**
 * A checkbox drawn the app's way: the box and its label on one line, the box
 * filled with the accent colour while checked.
 */
function AuthCheckbox(props: {
  testID: string;
  checked: boolean;
  disabled?: boolean;
  label: string;
  fontSize: number;
  onChange: (checked: boolean) => void;
}) {
  const palette = store.palette;
  const accent = () => palette().menu.selectedText;
  return (
    <Checkbox
      testID={props.testID}
      checked={props.checked}
      disabled={props.disabled}
      onChange={({ checked }) => props.onChange(checked)}
      style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
      indicatorStyle={{
        width: 16,
        height: 16,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 4,
        borderWidth: 1,
        borderColor: props.checked ? accent() : palette().popups.border,
        backgroundColor: props.checked ? accent() : "transparent",
      }}
      indicator={
        <Icon
          name="check"
          size={11}
          color={props.checked ? palette().menu.background : "transparent"}
        />
      }
    >
      <Text style={{ flex: 1, color: palette().popups.text, fontSize: props.fontSize }}>
        {props.label}
      </Text>
    </Checkbox>
  );
}

/**
 * The first login step: the server's panel, the method, and that method's
 * credentials. The primary button fills the row; there is nowhere to go back to.
 */
function CredentialsForm() {
  const palette = store.palette;
  const submitting = store.isSubmitting;

  return (
    <View style={{ gap: 10 }}>
      {serverPanelOpen() ? <ServerPanel /> : null}

      <View style={{ flexDirection: "row", justifyContent: "center", gap: 6 }}>
        <TabButton
          label="Master Password"
          active={loginTab() === "password"}
          disabled={submitting()}
          onPress={() => loginTab.set("password")}
          testID="login-tab-password"
        />
        <TabButton
          label="API Key"
          active={loginTab() === "apiKey"}
          disabled={submitting()}
          onPress={() => loginTab.set("apiKey")}
          testID="login-tab-api"
        />
      </View>

      {loginTab() === "password" ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: palette().popups.text, fontSize: store.type().sm }}>Email:</Text>
          <Input
            testID="login-email"
            value={email()}
            placeholder="you@example.com"
            autoCapitalize="none"
            autoCorrect={false}
            readonly={submitting()}
            submitBehavior="submit"
            onChange={({ value }) => email.set(value)}
            style={inputStyle()}
          />
          <Text style={{ color: palette().popups.text, fontSize: store.type().sm }}>
            Master Password:
          </Text>
          <Input
            ref={setPasswordField}
            testID="login-password"
            value={password()}
            placeholder="Master password"
            masked
            autoCapitalize="none"
            autoCorrect={false}
            readonly={submitting()}
            submitBehavior="submit"
            onChange={({ value }) => password.set(value)}
            onSubmit={() => submitLogin()}
            style={inputStyle()}
          />
          <AuthCheckbox
            testID="login-remember-email"
            checked={rememberEmail()}
            disabled={submitting()}
            label="Remember email"
            fontSize={store.type().base}
            onChange={(checked) => rememberEmail.set(checked)}
          />
        </View>
      ) : (
        <View style={{ gap: 8 }}>
          <Text style={{ color: palette().popups.text, fontSize: store.type().sm }}>Client ID:</Text>
          <Input
            testID="login-client-id"
            value={clientId()}
            placeholder="user.client-id"
            autoCapitalize="none"
            autoCorrect={false}
            readonly={submitting()}
            submitBehavior="submit"
            onChange={({ value }) => clientId.set(value)}
            style={inputStyle()}
          />
          <Text style={{ color: palette().popups.text, fontSize: store.type().sm }}>
            Client Secret:
          </Text>
          <Input
            testID="login-client-secret"
            value={clientSecret()}
            placeholder="Client secret"
            masked
            autoCapitalize="none"
            autoCorrect={false}
            readonly={submitting()}
            submitBehavior="submit"
            onChange={({ value }) => clientSecret.set(value)}
            style={inputStyle()}
          />
        </View>
      )}

      <ActionButton
        label={submitting() ? "Logging in…" : "Log In"}
        testID="login-submit"
        tone="primary"
        disabled={submitting()}
        onPress={submitLogin}
      />
    </View>
  );
}

/** Both the status card and the primary action must agree on readiness. */
const securityKey = computed<{
  title: string;
  description: string;
  primary: string;
  tone: "normal" | "warning";
  action?: "verify" | "install";
  retry?: boolean;
}>(() => {
  const unsupported = store.snapshot().twoFactor?.fido2Unsupported;
  if (unsupported) {
    return {
      title: "Security Keys Unavailable",
      tone: "normal",
      description: unsupported,
      primary: "Security Keys Unavailable",
    };
  }
  switch (store.fido2Status()) {
    case "tool_not_found": {
      const install = store.fido2InstallAvailable();
      return {
        title: "libfido2 not installed",
        tone: "warning",
        description: install
          ? "Install libfido2 to use a security key."
          : "Install the package that provides fido2-token, then choose Check Again.",
        primary: install ? "Install libfido2" : "Security Key Tool Required",
        action: install ? "install" : undefined,
        retry: true,
      };
    }
    case "no_device":
      return {
        title: "No Security Key Detected",
        tone: "normal",
        description: "Insert your USB security key. It will be detected automatically.",
        primary: "Insert Security Key to Verify",
        retry: true,
      };
    case "available":
      return {
        title: "Security Key Detected",
        tone: "normal",
        description: store.isSubmitting()
          ? "Waiting for security key touch…"
          : "Click 'Verify with Security Key' and touch your key.",
        primary: store.isSubmitting() ? "Waiting for key touch…" : "Verify with Security Key",
        action: "verify",
      };
    case null:
      return {
        title: "Checking for Security Keys…",
        tone: "normal",
        description: "Looking for a connected security key.",
        primary: "Checking…",
      };
    default:
      return {
        title: "Could Not Check Security Key",
        tone: "warning",
        description: "Check the device connection and permissions, then try again.",
        primary: "Security Key Unavailable",
        retry: true,
      };
  }
});

/**
 * The second login step: only the second factor, with the primary action on the
 * left and Back on its right. The credentials that started the challenge stay
 * in the store — the engine needs them again to verify — but are not shown.
 */
function SecondFactorForm() {
  const submitting = store.isSubmitting;
  const fido2 = () => store.selectedProvider() === FIDO2_PROVIDER_ID;
  const primaryLabel = () =>
    fido2() ? securityKey().primary : submitting() ? "Verifying…" : "Verify";
  const primaryDisabled = () => submitting() || (fido2() && !securityKey().action);
  const primaryPress = () => {
    if (primaryDisabled()) {
      return;
    }
    if (fido2() && securityKey().action === "install") {
      store.installFido2();
      return;
    }
    submitTwoFactor();
  };

  return (
    <View style={{ gap: 10 }}>
      <TwoFactorSection />
      <View style={{ flexDirection: "row", alignItems: "stretch", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <ActionButton
            label={primaryLabel()}
            testID={fido2() ? "twofactor-retry-fido2" : "twofactor-submit"}
            tone="primary"
            disabled={primaryDisabled()}
            onPress={primaryPress}
          />
        </View>
        <ActionButton
          label="Back"
          testID="login-back"
          disabled={submitting()}
          onPress={backToCredentials}
        />
      </View>
    </View>
  );
}

/** Leaves the second factor for the credentials step, keeping what was typed. */
function backToCredentials(): void {
  if (store.isSubmitting()) {
    return;
  }
  store.backToCredentials();
  setTimeout(() => passwordField?.focus(), 0);
}

function submitLogin(): void {
  if (store.isSubmitting()) {
    return;
  }
  if (loginTab() === "apiKey") {
    store.authenticate({
      kind: "apiKey",
      email: email(),
      password: "",
      clientId: clientId(),
      clientSecret: clientSecret(),
      code: "",
      provider: null,
      rememberEmail: rememberEmail(),
      newDeviceOtp: null,
    });
    return;
  }
  pendingPassword.set(password());
  store.authenticate({
    kind: "password",
    email: email(),
    password: password(),
    clientId: "",
    clientSecret: "",
    code: "",
    provider: null,
    rememberEmail: rememberEmail(),
    newDeviceOtp: null,
  });
}

/** The submit action shared by the password form's primary button and Enter. */
function submitTwoFactor(): void {
  if (store.isSubmitting()) {
    return;
  }
  const challenge = store.snapshot().twoFactor;
  if (!challenge) {
    return;
  }
  const provider = store.selectedProvider();
  const fido2 = provider === FIDO2_PROVIDER_ID;
  store.authenticate({
    kind: challenge.newDevice ? "newDevice" : "twoFactor",
    email: store.snapshot().email || email(),
    password: password() || pendingPassword(),
    clientId: "",
    clientSecret: "",
    code: fido2 ? "" : twoFactorCode(),
    provider,
    rememberEmail: rememberEmail(),
    // FIDO2 has no typed code: send none so the engine performs the
    // assertion instead of treating a blank OTP as a real code.
    newDeviceOtp: fido2 ? null : newDeviceOtp(),
  });
}

function providerTabLabel(id: number): string {
  switch (id) {
    case FIDO2_PROVIDER_ID:
      return "Security Key";
    case 1:
      return "Email";
    case 3:
      return "YubiKey OTP";
    default:
      return "Authenticator";
  }
}

function codeLabel(newDevice: boolean, id: number | undefined): string {
  if (newDevice) {
    return "New Device Email Verification Code:";
  }
  switch (id) {
    case 1:
      return "Email 2FA Verification Code:";
    case 3:
      return "Touch YubiKey or Enter OTP:";
    default:
      return "Two-Factor Authentication (2FA) Code:";
  }
}

/**
 * The challenge itself, laid out as the plugin's: the method tabs, then the
 * code field or the security-key card. It renders inside the second step, which
 * owns the primary and Back buttons.
 */
function TwoFactorSection() {
  const palette = store.palette;
  const challenge = () => store.snapshot().twoFactor;
  const providers = () => challenge()?.providers ?? [];
  const provider = () => store.selectedProvider();
  const active = () => providers().find((entry) => entry.id === provider()) ?? providers()[0];
  const isEmail = () => active()?.id === 1;
  const isFido2 = () => active()?.id === FIDO2_PROVIDER_ID;
  const newDevice = () => challenge()?.newDevice === true;
  const code = () => (newDevice() ? newDeviceOtp() : twoFactorCode());
  const setCode = (value: string) => {
    if (newDevice()) {
      newDeviceOtp.set(value);
    } else {
      twoFactorCode.set(value);
    }
  };

  return (
    <View testID="login-second-factor" style={{ gap: 6 }}>
      {providers().length > 1 ? (
        <View style={{ flexDirection: "row", gap: 4 }}>
          <Each of={providers()} key="index">
            {(entry) => (
              <TabButton
                fill
                label={providerTabLabel(entry().id)}
                active={entry().id === provider()}
                disabled={!entry().available || store.isSubmitting()}
                onPress={() => store.selectTwoFactorProvider(entry().id)}
                testID={`twofactor-provider-${entry().id}`}
              />
            )}
          </Each>
        </View>
      ) : null}

      {isFido2() ? (
        <Fido2Card />
      ) : (
        <View style={{ gap: 6 }}>
          <Text style={{ color: palette().popups.text, fontSize: store.type().sm }}>
            {codeLabel(newDevice(), active()?.id)}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Input
              testID="twofactor-code"
              value={code()}
              placeholder="123456"
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              readonly={store.isSubmitting()}
              submitBehavior="submit"
              onSubmit={submitTwoFactor}
              onChange={({ value }) => setCode(value)}
              style={{ ...inputStyle(), flex: 1 }}
            />
            {isEmail() ? (
              <SmallButton
                testID="twofactor-resend"
                label={store.twoFactorEmailSent() ? "Resend Email" : "Send Email"}
                disabled={store.isSubmitting()}
                paddingVertical={6}
                onPress={() =>
                  store.sendTwoFactorEmail(
                    store.snapshot().email || email(),
                    password() || pendingPassword(),
                  )
                }
              />
            ) : null}
          </View>
        </View>
      )}
    </View>
  );
}

/** The plugin's security-key status card, with its install command when missing. */
function Fido2Card() {
  const palette = store.palette;
  const warning = () => securityKey().tone === "warning";
  const accent = () => warning() ? palette().warning : palette().menu.selectedText;

  return (
    <View
      testID="twofactor-fido2-card"
      style={{
        backgroundColor: tint(palette().menu.text, palette().menu.background, 0.06),
        borderColor: accent(),
        borderWidth: 1,
        borderRadius: 8,
        padding: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        {warning() ? (
          <Icon testID="twofactor-fido2-warning" name="zap" size={18} color={accent()} />
        ) : (
          <Icon testID="twofactor-fido2-key" name="key" size={18} color={accent()} />
        )}
        <View style={{ flex: 1, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text
              style={{
                flex: 1,
                color: palette().menu.text,
                fontSize: store.type().sm,
                fontWeight: "bold",
              }}
            >
              {securityKey().title}
            </Text>
            {securityKey().retry ? (
              <SmallButton
                testID="twofactor-check-fido2"
                label="Check Again"
                paddingVertical={1}
                onPress={() => store.checkFido2Status()}
              />
            ) : null}
          </View>
          <Text style={{ color: palette().muted, fontSize: store.type().xs }}>
            {securityKey().description}
          </Text>
          {securityKey().action === "install" ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                backgroundColor: tint(palette().menu.text, palette().menu.background, 0.12),
                borderColor: palette().popups.border,
                borderWidth: 1,
                borderRadius: 6,
                paddingHorizontal: 6,
                paddingVertical: 3,
              }}
            >
              <Text
                style={{
                  flex: 1,
                  color: palette().popups.text,
                  fontSize: store.type().xs,
                  fontFamily: "monospace",
                }}
              >
                sudo pacman -S libfido2
              </Text>
              <SmallButton
                testID="twofactor-install-fido2"
                label="Install"
                paddingVertical={1}
                onPress={() => store.installFido2()}
              />
              <SmallButton
                testID="twofactor-copy-install"
                label="Copy"
                paddingVertical={1}
                onPress={() => store.copyText("sudo pacman -S libfido2", "Install command", false)}
              />
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function UnlockForm() {
  const palette = store.palette;
  const snap = store.snapshot;
  const submitting = store.isSubmitting;

  const unlock = () => {
    if (submitting()) {
      return;
    }
    store.authenticate({
      kind: "unlock",
      email: snap().email,
      password: unlockPassword(),
      clientId: "",
      clientSecret: "",
      code: "",
      provider: null,
      rememberEmail: rememberEmail(),
      newDeviceOtp: null,
    });
  };

  let unlockPasswordRef: InputRef | null = null;
  const quickUnlockLabel = () => store.quickUnlockButtonLabel();

  effect(() => {
    const err = snap().error;
    if (err && err.toLowerCase().includes("unavailable")) {
      unlockPasswordRef?.focus();
    }
  });

  return (
    <View style={{ gap: 10 }}>
      <Text style={{ color: palette().popups.text, fontSize: store.type().sm }}>
        Master Password:
      </Text>
      <Input
        ref={(node) => {
          unlockPasswordRef = node;
        }}
        testID="unlock-password"
        role="textbox"
        accessibilityLabel="Master password"
        value={unlockPassword()}
        placeholder="Master password"
        masked
        autoCapitalize="none"
        autoCorrect={false}
        readonly={submitting()}
        onChange={({ value }) => unlockPassword.set(value)}
        onSubmit={unlock}
        style={inputStyle()}
      />

      {snap().quickUnlockReady ? (
        <ActionButton
          label={submitting() ? "Authenticating…" : quickUnlockLabel()}
          testID="quick-unlock"
          tone="primary"
          disabled={submitting()}
          onPress={() =>
            store.authenticate({
              kind: "quickUnlock",
              email: snap().email,
              password: "",
              clientId: "",
              clientSecret: "",
              code: "",
              provider: null,
              rememberEmail: rememberEmail(),
              newDeviceOtp: null,
            })
          }
        />
      ) : null}

      <ActionButton
        label={submitting() ? "Unlocking…" : "Unlock Vault"}
        testID="unlock-submit"
        tone={snap().quickUnlockReady ? "secondary" : "primary"}
        disabled={submitting()}
        onPress={unlock}
      />

      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        {confirmLogout() ? (
          <>
            <ActionButton
              label="Cancel"
              testID="logout-cancel"
              onPress={() => confirmLogout.set(false)}
            />
            <ActionButton
              label="Confirm Log Out"
              testID="logout-confirm"
              tone="danger"
              onPress={() => {
                confirmLogout.set(false);
                store.lockOrLogout(true);
              }}
            />
          </>
        ) : (
          <SmallButton
            testID="logout"
            label="Log out from account"
            paddingVertical={2}
            onPress={() => confirmLogout.set(true)}
          />
        )}
      </View>
    </View>
  );
}

export function TabButton(props: {
  label: string;
  active: boolean;
  onPress: () => void;
  testID?: string;
  disabled?: boolean;
  /** Fill the row evenly, as the two-factor method tabs do. */
  fill?: boolean;
}) {
  const palette = store.palette;
  const id = actionID(props.testID);
  useAction(id, () => props.onPress());
  const focused = () => store.focusedAction() === id;
  const accent = () => palette().popups.selectedText;
  const background = () =>
    props.active ? palette().popups.selectedBackground : palette().popups.background;
  return (
    <Button
      testID={props.testID}
      disabled={props.disabled}
      selected={props.active}
      onPress={props.onPress}
      style={{
        flex: props.fill ? 1 : undefined,
        backgroundColor: background(),
        borderColor: focused() ? accent() : palette().popups.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 5,
        ...focusOutline(focused(), accent()),
      }}
      hoverStyle={{
        backgroundColor: tint(accent(), background(), 0.14),
        borderColor: accent(),
      }}
      activeStyle={{ backgroundColor: tint(accent(), background(), 0.26) }}
      focusVisibleStyle={{ borderColor: accent() }}
      disabledStyle={{ opacity: 0.5 }}
    >
      <Text
        style={{
          color: props.active ? palette().popups.selectedText : palette().popups.text,
          fontSize: store.type().base,
          fontWeight: props.active ? "bold" : "normal",
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

export function inputStyle() {
  const palette = store.palette();
  return {
    backgroundColor: palette.menu.background,
    borderColor: palette.menu.border,
    borderWidth: 1,
    borderRadius: 8,
    color: palette.menu.text,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: store.type().md,
    minHeight: store.lengths().inputMinHeight,
  };
}
