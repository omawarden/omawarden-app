import { Animated, createMotion, effect, keymap, Text, View } from "nsh";
import { Button } from "nsh/base";
import * as store from "../store/appStore";
import * as paletteActions from "../store/actionPalette";
import { formatLocalDateTime } from "../store/DateTime";
import { SYNC_INDICATOR_SIZE, scaleLength } from "../theme/layout";
import { tint } from "../theme/palette";
import { Icon, type IconName } from "./Icon";
import { actionID, focusOutline, useAction } from "./ui";

export function FooterBar() {
  const palette = store.palette;
  const snap = store.snapshot;
  const update = store.updateStatus;
  const lockShortcut = keymap.label("mod+l");
  const updateID = actionID("update-badge");
  useAction(updateID, store.openReleaseNotes);
  const updateFocused = () => store.focusedAction() === updateID;
  const updateAccent = () => palette().info;
  const updateBackground = () => tint(palette().info, palette().menu.background, 0.2);

  return (
    <View
      testID="footer-bar"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 6,
        backgroundColor: palette().menu.background,
        borderTopWidth: 1,
        borderTopColor: palette().menu.border,
        flexWrap: "wrap",
      }}
    >
      <FooterAction
        icon="zap"
        label="Actions"
        shortcut={keymap.label("mod+k")}
        testID="open-actions"
        onPress={paletteActions.openPalette}
      />
      <FooterAction
        icon="key"
        label="Generate"
        shortcut={keymap.label("mod+g")}
        testID="open-generator"
        onPress={store.openGenerator}
      />
      <FooterAction
        icon="refresh-cw"
        label="Sync"
        shortcut={keymap.label("mod+r")}
        testID="sync-vault"
        onPress={store.sync}
      />
      {store.isSyncing() ? <SyncIndicator /> : null}
      <FooterAction
        icon="lock"
        label="Lock"
        shortcut={lockShortcut}
        testID="lock-vault"
        tooltip={() =>
          store.quickUnlockEnabled()
            ? "Lock Vault — Your master password will be required to unlock it."
            : null
        }
        accessibilityLabel={() =>
          store.quickUnlockEnabled()
            ? `Lock (${lockShortcut}). Your master password will be required to unlock it.`
            : `Lock (${lockShortcut})`
        }
        onPress={() => store.lockOrLogout(false)}
      />
      <FooterAction
        icon="settings"
        label="Settings"
        shortcut={keymap.label("mod+,")}
        testID="open-settings"
        onPress={store.openSettings}
      />
      <View style={{ flex: 1 }} />
      <Text style={{ color: palette().muted, fontSize: store.type().xs }}>
        Theme: {store.theme() === "light" ? "Light" : "Dark"}
      </Text>
      <Text style={{ color: palette().muted, fontSize: store.type().xs }}>
        Engine {snap().engineVersion ?? "unknown"}
      </Text>
      {snap().lastSync ? (
        <Text style={{ color: palette().muted, fontSize: store.type().xs }}>
          Synced {formatLocalDateTime(snap().lastSync)}
        </Text>
      ) : null}
      {update()?.available ? (
        <Button
          testID="update-badge"
          onPress={store.openReleaseNotes}
          style={{
            backgroundColor: updateBackground(),
            borderColor: updateFocused() ? updateAccent() : updateBackground(),
            borderWidth: 1,
            borderRadius: 999,
            paddingHorizontal: 8,
            paddingVertical: 2,
            ...focusOutline(updateFocused(), updateAccent()),
          }}
          hoverStyle={{
            backgroundColor: tint(updateAccent(), updateBackground(), 0.22),
            borderColor: updateAccent(),
          }}
          activeStyle={{ backgroundColor: tint(updateAccent(), updateBackground(), 0.34) }}
          focusVisibleStyle={{ borderColor: updateAccent() }}
        >
          <Text style={{ color: palette().info, fontSize: store.type().xs, fontWeight: "bold" }}>
            Update {update()?.latestVersion}
          </Text>
        </Button>
      ) : null}
    </View>
  );
}

/** A small refresh glyph that spins while a sync is in flight. */
function SyncIndicator() {
  const palette = store.palette;
  const motion = createMotion();
  effect(() => {
    if (!store.isSyncing()) {
      motion.reset();
      return;
    }
    const spin = Animated.loop(
      Animated.timing(motion.rotate, { toValue: 360, duration: 900, easing: "linear" }),
    );
    spin.start();
    return () => {
      spin.stop();
      motion.reset();
    };
  });

  return (
    <View
      testID="sync-indicator"
      accessibilityLabel="Syncing"
      style={{
        width: scaleLength(SYNC_INDICATOR_SIZE, store.totalScale()),
        height: scaleLength(SYNC_INDICATOR_SIZE, store.totalScale()),
        alignItems: "center",
        justifyContent: "center",
        ...motion.style,
      }}
    >
      <Icon name="refresh-cw" size={12} color={palette().muted} />
    </View>
  );
}

function FooterAction(props: {
  icon: IconName;
  label: string;
  shortcut: string;
  testID: string;
  onPress: () => void;
  tooltip?: () => string | null;
  accessibilityLabel?: () => string;
}) {
  const palette = store.palette;
  const id = actionID(props.testID);
  useAction(id, () => props.onPress());
  const focused = () => store.focusedAction() === id;
  const accent = () => palette().menu.selectedText;
  const background = () => palette().menu.background;
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={
        props.accessibilityLabel
          ? props.accessibilityLabel()
          : `${props.label} (${props.shortcut})`
      }
      tooltip={
        props.tooltip?.() ? (
          <Text style={{ color: palette().popups.text }}>{props.tooltip()}</Text>
        ) : undefined
      }
      onPress={props.onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 4,
        backgroundColor: "transparent",
        ...focusOutline(focused(), accent()),
      }}
      hoverStyle={{ backgroundColor: tint(accent(), background(), 0.08) }}
      activeStyle={{ backgroundColor: tint(accent(), background(), 0.16) }}
      focusVisibleStyle={{ backgroundColor: tint(accent(), background(), 0.08) }}
    >
      <Icon name={props.icon} size={11} color={palette().muted} />
      <Text style={{ color: palette().muted, fontSize: store.type().sm, fontWeight: "bold" }}>
        {props.label}
      </Text>
      <Text style={{ color: palette().muted, fontSize: store.type()["2xs"] }}>{props.shortcut}</Text>
    </Button>
  );
}
