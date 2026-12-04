import { Text, View } from "nsh";
import { Button } from "nsh/base";
import type { CategoryCountsView, ItemCategory } from "omawarden-app/native";
import * as store from "../store/appStore";
import { tint } from "../theme/palette";
import { actionID, focusOutline, useAction } from "./ui";
import { GhostIconButton } from "./GhostIconButton";

const TABS: Array<{ category: ItemCategory; label: string; count: keyof CategoryCountsView }> = [
  { category: "all", label: "All", count: "all" },
  { category: "login", label: "Logins", count: "logins" },
  { category: "card", label: "Cards", count: "cards" },
  { category: "identity", label: "Identities", count: "identities" },
  { category: "secureNote", label: "Secure Notes", count: "secureNotes" },
  { category: "sshKey", label: "SSH Keys", count: "sshKeys" },
];

export function CategoryTabBar() {
  const palette = store.palette;

  return (
    <View
      testID="category-tabs"
      style={{
        flexDirection: "row",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 8,
        backgroundColor: palette().menu.background,
        borderBottomWidth: 1,
        borderBottomColor: palette().menu.border,
        flexWrap: "wrap",
      }}
    >
      <Each of={TABS} key="index">
        {(tab) => <CategoryTab tab={tab()} />}
      </Each>
      <View style={{ flex: 1 }} />
      {store.category() === "all" ? (
        <GhostIconButton
          testID="create-item"
          label="Create item"
          icon="plus"
          onPress={store.openTypePicker}
        />
      ) : null}
      {store.category() === "sshKey" ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <GhostIconButton
            testID="open-ssh-key"
            label="Create SSH key"
            icon="plus"
            onPress={() => store.openSshKey("create")}
          />
          <GhostIconButton
            testID="import-ssh-key"
            label="Import SSH key"
            icon="download"
            onPress={() => store.openSshKey("import")}
          />
        </View>
      ) : null}
      {store.category() === "login" ? (
        <GhostIconButton
          testID="create-login"
          label="Create login"
          icon="plus"
          onPress={() => store.openCipherForm("login")}
        />
      ) : null}
      {store.category() === "card" && store.hasDaemonCapability("cipher_mutation_v3") ? (
        <GhostIconButton
          testID="create-card"
          label="Create card"
          icon="plus"
          onPress={() => store.openCipherForm("card")}
        />
      ) : null}
      {store.category() === "identity" && store.hasDaemonCapability("cipher_mutation_v3") ? (
        <GhostIconButton
          testID="create-identity"
          label="Create identity"
          icon="plus"
          onPress={() => store.openCipherForm("identity")}
        />
      ) : null}
      {store.category() === "secureNote" ? (
        <GhostIconButton
          testID="create-secure-note"
          label="Create secure note"
          icon="plus"
          onPress={() => store.openCipherForm("note")}
        />
      ) : null}
    </View>
  );
}

function CategoryTab(props: {
  tab: { category: ItemCategory; label: string; count: keyof CategoryCountsView };
}) {
  const palette = store.palette;
  const counts = store.categoryCounts;
  const active = () => store.category() === props.tab.category;
  const count = () => counts()[props.tab.count];
  const id = actionID(`category-${props.tab.category}`);
  useAction(id, () => store.setCategory(props.tab.category));
  const focused = () => store.focusedAction() === id;
  const accent = () => palette().menu.selectedText;
  const background = () =>
    active() ? palette().menu.selectedBackground : palette().menu.background;
  return (
    <Button
      testID={`category-${props.tab.category}`}
      selected={active()}
      onPress={() => store.setCategory(props.tab.category)}
      style={{
        backgroundColor: background(),
        borderColor: focused() ? accent() : palette().menu.border,
        borderWidth: 1,
        borderRadius: 7,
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
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Text
          style={{
            color: active() ? palette().menu.selectedText : palette().menu.text,
            fontSize: store.type().base,
            fontWeight: active() ? "bold" : "normal",
          }}
        >
          {props.tab.label}
        </Text>
        <Text
          testID={`category-count-${props.tab.category}`}
          style={{
            color: active() ? palette().menu.selectedText : palette().muted,
            fontSize: store.type().base,
            opacity: count() === 0 ? 0.4 : 1,
          }}
        >
          ({count()})
        </Text>
      </View>
    </Button>
  );
}
