import { Text, View } from "nsh";
import { Input } from "nsh/base";
import * as store from "../store/appStore";
import { textOnTint, tint } from "../theme/palette";
import { Icon } from "./Icon";
import { ActionButton, Chip } from "./ui";

export function DependencyCheckView() {
  const palette = store.palette;
  const status = store.dependencies;
  const packages = () => status()?.packages ?? [];
  // A resolved source means the engine is available even when the distro
  // package that owns `/usr/bin/omawarden` is not installed, so the row and
  // the installer follow the resolution, not the package name.
  const missing = () => {
    const names = status()?.missingPackages ?? [];
    return status()?.daemonSource.resolvedPath
      ? names.filter((name) => name !== "omawarden")
      : names;
  };

  const sourceLine = () => {
    const source = status()?.daemonSource;
    if (!source) {
      return "";
    }
    const mode =
      source.mode === "system" ? "System" : source.mode === "custom" ? "Custom" : "Bundled";
    if (!source.resolvedPath) {
      return `Daemon Source: ${mode} · ${source.problem ?? "not resolved"}`;
    }
    const build = [source.resolvedVersion, source.resolvedCommit].filter(Boolean).join(" ");
    const suffix = build ? ` (${build})` : "";
    const match = source.matchesPinned ? "" : " · different build";
    const note = source.note ? ` — ${source.note}` : "";
    return `Daemon Source: ${mode} → ${source.resolvedPath}${suffix}${match}${note}`;
  };

  // A package no install can provide is neither ready nor missing: it is
  // unavailable on this host, and the row says why rather than suggesting an
  // install that cannot help.
  const stateColor = (installed: boolean, required: boolean, unsupported?: string | null) =>
    unsupported
      ? palette().muted
      : installed
        ? palette().success
        : required
          ? palette().danger
          : palette().warning;

  const stateLabel = (
    installed: boolean,
    unsupported?: string | null,
    policyMissing?: boolean,
  ) =>
    unsupported
      ? "— Unavailable"
      : installed
        ? "✓ Ready"
        : policyMissing
          ? "! Policy Missing"
          : "✗ Missing";

  const installLabel = () => {
    const names = missing();
    return names.length === 0
      ? "✓ All Dependencies Installed"
      : `⚡ Install Missing Packages (${names.join(", ")})`;
  };

  // macOS has no package manager the app may drive, so the action is absent
  // rather than opening a terminal that cannot work.
  const canInstall = () => status()?.installAvailable ?? false;

  const keychain = () => status()?.keychainReadiness ?? null;
  const keychainBlocked = () => {
    const state = keychain()?.state;
    return state === "locked" || state === "interactionNotAllowed";
  };
  const keychainLocked = () => keychain()?.state === "locked";
  const keychainInteractionBlocked = () => keychain()?.state === "interactionNotAllowed";
  const keychainTone = () => (keychainInteractionBlocked() ? palette().danger : palette().warning);
  const keychainTitle = () =>
    keychainInteractionBlocked()
      ? "macOS Keychain Unavailable in Background Session"
      : "macOS Keychain Locked";
  const keychainBadge = () => (keychainInteractionBlocked() ? "✗ Blocked" : "! Locked");

  return (
    <View
      testID="dependency-check-view"
      style={{
        flex: 1,
        backgroundColor: palette().menu.background,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <View style={{ width: "100%", maxWidth: 680, gap: 16 }}>
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <Icon name="terminal" size={28} color={palette().menu.selectedText} />
            <Text
              style={{ color: palette().menu.text, fontSize: store.type()["6xl"], fontWeight: "bold" }}
            >
              System Dependencies Required
            </Text>
            <Chip label="Prerequisite Setup" color={palette().menu.selectedText} />
          </View>
          <Text style={{ color: palette().muted, fontSize: store.type().md }}>
            Omawarden needs native packages for background encryption, system keyring session
            caching, and clipboard management.
          </Text>
        </View>

        <If when={keychainBlocked()}>
          {() => (
            <View
              testID="keychain-readiness-card"
              style={{
                backgroundColor: tint(keychainTone(), palette().menu.background, 0.14),
                borderColor: tint(keychainTone(), palette().menu.background, 0.45),
                borderWidth: 1,
                borderRadius: 8,
                padding: 14,
                gap: 10,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <View
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: 5,
                    backgroundColor: keychainTone(),
                  }}
                />
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <Text
                      style={{
                        color: palette().menu.text,
                        fontSize: store.type().lg,
                        fontWeight: "bold",
                      }}
                    >
                      {keychainTitle()}
                    </Text>
                    <Chip label="Required" color={palette().info} />
                  </View>
                  <Text
                    testID="keychain-readiness-detail"
                    style={{ color: palette().menu.text, fontSize: store.type().base }}
                  >
                    {keychain()?.detail ?? ""}
                  </Text>
                </View>
                <View
                  style={{
                    backgroundColor: tint(keychainTone(), palette().menu.background, 0.18),
                    borderColor: keychainTone(),
                    borderWidth: 1,
                    borderRadius: 999,
                    paddingHorizontal: 10,
                    paddingVertical: 3,
                  }}
                >
                  <Text
                    style={{
                      color: textOnTint(keychainTone(), palette().menu.background, 0.18),
                      fontSize: store.type().sm,
                      fontWeight: "bold",
                    }}
                  >
                    {keychainBadge()}
                  </Text>
                </View>
              </View>

              <If when={keychainInteractionBlocked()}>
                {() => (
                  <View style={{ gap: 8 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Input
                        testID="keychain-unlock-password"
                        value={store.keychainUnlockPassword()}
                        placeholder="macOS login password"
                        masked
                        autoCapitalize="none"
                        autoCorrect={false}
                        readonly={store.keychainUnlocking()}
                        submitBehavior="submit"
                        onChange={({ value }) => store.keychainUnlockPassword.set(value)}
                        onSubmit={() => store.unlockMacosKeychainWithPassword()}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          backgroundColor: palette().popups.background,
                          borderColor: palette().popups.border,
                          borderWidth: 1,
                          borderRadius: 6,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          color: palette().popups.text,
                          fontSize: store.type().base,
                        }}
                      />
                      <ActionButton
                        label={store.keychainUnlocking() ? "Unlocking…" : "Unlock Keychain"}
                        testID="unlock-macos-keychain-password"
                        tone="primary"
                        disabled={store.keychainUnlocking()}
                        onPress={store.unlockMacosKeychainWithPassword}
                      />
                    </View>
                  </View>
                )}
              </If>

              <If when={keychainInteractionBlocked() && Boolean(keychain()?.unlockCommand)}>
                {() => (
                  <View
                    style={{
                      backgroundColor: palette().popups.background,
                      borderColor: palette().popups.border,
                      borderWidth: 1,
                      borderRadius: 6,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                    }}
                  >
                    <Text
                      testID="keychain-unlock-command"
                      style={{
                        color: palette().popups.text,
                        fontSize: store.type().sm,
                        fontWeight: "bold",
                      }}
                    >
                      {keychain()?.unlockCommand ?? ""}
                    </Text>
                  </View>
                )}
              </If>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <If when={keychainLocked()}>
                  {() => (
                    <ActionButton
                      label={store.keychainUnlocking() ? "Unlocking Keychain…" : "Unlock Keychain"}
                      testID="unlock-macos-keychain"
                      tone="primary"
                      disabled={store.keychainUnlocking()}
                      onPress={store.unlockMacosKeychain}
                    />
                  )}
                </If>
                <If when={keychainInteractionBlocked() && Boolean(keychain()?.unlockCommand)}>
                  {() => (
                    <ActionButton
                      label="Copy Command"
                      testID="copy-keychain-unlock-command"
                      onPress={store.copyKeychainUnlockCommand}
                    />
                  )}
                </If>
              </View>
            </View>
          )}
        </If>

        <View style={{ gap: 10 }}>
          <Each of={packages()} key="index">
            {(pkg) => (
              <View
                testID={`dependency-${pkg().name}`}
                style={{
                  backgroundColor: tint(
                    stateColor(pkg().installed, pkg().required, pkg().unsupported),
                    palette().menu.background,
                    0.12,
                  ),
                  borderColor: tint(
                    stateColor(pkg().installed, pkg().required, pkg().unsupported),
                    palette().menu.background,
                    0.4,
                  ),
                  borderWidth: 1,
                  borderRadius: 8,
                  padding: 12,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                  <View
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 5,
                      backgroundColor: stateColor(pkg().installed, pkg().required, pkg().unsupported),
                    }}
                  />
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <Text
                        style={{
                          color: palette().menu.text,
                          fontSize: store.type().lg,
                          fontWeight: "bold",
                        }}
                      >
                        {pkg().name}
                      </Text>
                      <Chip
                        label={pkg().required ? "Required" : "Optional"}
                        color={pkg().required ? palette().info : palette().muted}
                      />
                      {pkg().version ? (
                        <Text
                          style={{
                            color: palette().success,
                            fontSize: store.type().sm,
                            fontWeight: "bold",
                          }}
                        >
                          v{pkg().version}
                        </Text>
                      ) : null}
                    </View>
                    <Text style={{ color: palette().muted, fontSize: store.type().base }}>
                      {pkg().description}
                    </Text>
                    {pkg().unsupported ? (
                      <Text
                        testID={`dependency-unsupported-${pkg().name}`}
                        style={{ color: palette().muted, fontSize: store.type().sm }}
                      >
                        {pkg().unsupported}
                      </Text>
                    ) : null}
                    {pkg().statusNote ? (
                      <Text
                        testID={`dependency-status-note-${pkg().name}`}
                        style={{
                          color: textOnTint(
                            palette().warning,
                            palette().menu.background,
                            0.12,
                          ),
                          fontSize: store.type().sm,
                        }}
                      >
                        {pkg().statusNote}
                      </Text>
                    ) : null}
                    {pkg().canRegisterPolicy ? (
                      <View style={{ alignSelf: "flex-start", marginTop: 4 }}>
                        <ActionButton
                          label="Register Polkit Policy"
                          testID="register-polkit-policy"
                          tone="primary"
                          onPress={store.registerPolkitPolicy}
                        />
                      </View>
                    ) : null}
                    {pkg().name === "omawarden" && status()?.daemonSource ? (
                      <Text
                        testID="dependency-daemon-source"
                        style={{ color: palette().muted, fontSize: store.type().sm }}
                      >
                        {sourceLine()}
                      </Text>
                    ) : null}
                  </View>
                  <View
                    style={{
                      backgroundColor: tint(
                        stateColor(pkg().installed, pkg().required, pkg().unsupported),
                        palette().menu.background,
                        0.18,
                      ),
                      borderColor: stateColor(pkg().installed, pkg().required, pkg().unsupported),
                      borderWidth: 1,
                      borderRadius: 999,
                      paddingHorizontal: 10,
                      paddingVertical: 3,
                    }}
                  >
                    <Text
                      style={{
                        color: textOnTint(
                          stateColor(pkg().installed, pkg().required, pkg().unsupported),
                          palette().menu.background,
                          0.18,
                        ),
                        fontSize: store.type().sm,
                        fontWeight: "bold",
                      }}
                    >
                      {stateLabel(pkg().installed, pkg().unsupported, pkg().policyMissing)}
                    </Text>
                  </View>
                </View>
              </View>
            )}
          </Each>
        </View>

        <If when={status()}>
          {() => (
            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "stretch", gap: 12 }}>
                <ActionButton
                  label="↻ Re-check"
                  testID="recheck-dependencies"
                  onPress={store.refreshDependencies}
                />
                <If when={canInstall()}>
                  <View style={{ flex: 1 }}>
                    <ActionButton
                      label={installLabel()}
                      testID="install-dependencies"
                      tone="primary"
                      disabled={missing().length === 0}
                      onPress={store.installMissingDependencies}
                    />
                  </View>
                </If>
              </View>
              <If when={canInstall()}>
                <Text style={{ color: palette().muted, fontSize: store.type().sm }}>
                  Installs in an Omarchy floating terminal through paru / yay / pacman.
                </Text>
              </If>
            </View>
          )}
        </If>
        <If when={!status()}>
          <Text style={{ color: palette().muted, fontSize: store.type().md }}>
            Checking system dependencies…
          </Text>
        </If>
      </View>
    </View>
  );
}
