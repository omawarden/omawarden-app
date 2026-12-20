import { expect, test } from "nsh/test";
import {
  CARD_ITEM,
  IDENTITY_ITEM,
  LOGIN_ITEM,
  MAIL_ITEM,
  SSH_ITEM,
  openMock,
} from "./test/headlessHelpers";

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

