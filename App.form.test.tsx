import { expect, open, test, type App } from "nsh/test";
import { OmawardenBridge } from "omawarden-app/native";
import {
  CARD_ITEM,
  IDENTITY_ITEM,
  LOGIN_ITEM,
  MOCK_HOST,
  REPROMPT_ITEM,
  SSH_ITEM,
  TRASHED_ITEM,
  openMock,
  openMockAt,
  openMockWithClock,
} from "./test/headlessHelpers";

test("a login can be created without a password", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "No Password Yet");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:cipher-row-mock-cipher")).toBe(true);
});


test("the form's Generate button opens the generator and fills the password", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  expect(app.value("id:inspector-form-password") ?? "").toBe("");

  await app.press("id:inspector-form-generate");
  expect(app.shows("id:password-generator-modal")).toBe(true);
  expect(app.shows("id:generator-use-password")).toBe(true);

  await app.press("id:generator-generate");
  await app.press("id:generator-use-password");

  expect(app.shows("id:password-generator-modal")).toBe(false);
  expect((app.value("id:inspector-form-password") ?? "").length).toBeGreaterThan(0);
  // A fill goes into the field, never the clipboard.
  expect(app.texts().join(" ")).not.toContain("Copied generated secret");

  await app.type("id:inspector-form-name", "Generated");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:cipher-row-mock-cipher")).toBe(true);
});


test("Enter in the fill-mode generator fills the password field", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.press("id:inspector-form-generate");
  await app.press("id:generator-generate");
  await app.keyboard.press("enter");

  expect(app.shows("id:password-generator-modal")).toBe(false);
  expect((app.value("id:inspector-form-password") ?? "").length).toBeGreaterThan(0);
});


test("Ctrl+G in the form opens the generator instead of the loose one", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.keyboard.press("mod+g");

  expect(app.shows("id:password-generator-modal")).toBe(true);
  // The stand-alone generator copies and closes; the form's fills instead.
  expect(app.shows("id:generator-use-password")).toBe(true);
  expect(app.shows("id:generator-copy-close")).toBe(false);
});


test("Esc closes a clean form without asking", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  expect(app.shows("id:inspector-form")).toBe(true);
  await app.keyboard.press("escape");

  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.shows("id:inspector-form")).toBe(false);
});


test("Esc on a changed form asks before discarding the draft", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Half Typed");
  await app.keyboard.press("escape");

  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  expect(app.shows("id:inspector-form")).toBe(true);

  // Keeping the draft leaves every field as it was.
  await app.press("id:inspector-form-keep");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.value("id:inspector-form-name")).toBe("Half Typed");

  // A new Esc asks again; Discard closes without creating a row.
  await app.keyboard.press("escape");
  await app.press("id:inspector-form-discard");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.texts()).not.toContain("Half Typed");
});


test("Ctrl+S saves the form", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Key Saved");
  await app.keyboard.press("mod+s");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.texts()).toContain("Key Saved");
});


test("Ctrl+E edits the selected item in place", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+e");

  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.value("id:inspector-form-name")).toBe("GitHub");
});


test("Ctrl+E edits selected Card and Identity items when cipher_mutation_v3 is advertised and exports SSH Key", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [CARD_ITEM, IDENTITY_ITEM, SSH_ITEM],
  });

  await app.press("id:cipher-row-card1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.shows("id:inspector-form-card-section")).toBe(true);
  expect(app.value("id:inspector-form-name")).toBe("Travel Card");
  await app.keyboard.press("escape");
  await app.waitFor("id:inspector-form", { state: "gone" });

  await app.press("id:cipher-row-identity1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.shows("id:inspector-form-identity-section")).toBe(true);
  expect(app.value("id:inspector-form-name")).toBe("Passport");
  await app.keyboard.press("escape");
  await app.waitFor("id:inspector-form", { state: "gone" });

  await app.press("id:cipher-row-ssh1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
});


test("Ctrl+E notifies when cipher_mutation_v3 is absent for Card and Identity items", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [CARD_ITEM, IDENTITY_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });

  await app.press("id:cipher-row-card1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.texts()).toContain("Only logins and secure notes can be changed.");

  await app.press("id:cipher-row-identity1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.texts()).toContain("Only logins and secure notes can be changed.");
});


test("the open form keeps global shortcuts and the search to itself", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "abc");

  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(false);

  await app.keyboard.press("mod+d");
  expect(app.shows("id:cipher-delete-modal")).toBe(false);

  // The keystrokes landed in the form, not in the vault query behind it.
  expect(app.value("id:vault-search") ?? "").toBe("");
  expect(app.value("id:inspector-form-name")).toBe("abc");
});


test("Tab reaches the form's buttons and Enter runs the focused one", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");

  // Name holds the keyboard when the form opens, so six tabs walk the rest of
  // the fields (Username, Password, TOTP Seed, Website, Notes) and land on the
  // first button, Generate….
  for (let index = 0; index < 6; index += 1) {
    await app.keyboard.press("tab");
  }
  await app.keyboard.press("enter");

  // Enter runs the focused button: Generate… opens the generator in fill mode.
  expect(app.shows("id:password-generator-modal")).toBe(true);
  expect(app.shows("id:generator-use-password")).toBe(true);

  // The generator closes first, and the form is still there behind it.
  await app.keyboard.press("escape");
  expect(app.shows("id:password-generator-modal")).toBe(false);
  expect(app.shows("id:inspector-form")).toBe(true);
});


test("Shift+Tab wraps the form's ring onto the save button", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Wrapped");

  // The ring is closed: Shift+Tab on the first stop lands on the last one, the
  // save button, so the fields are not a keyboard trap.
  await app.keyboard.press("shift+tab");
  await app.keyboard.press("enter");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.texts()).toContain("Wrapped");
});


test("a dirty draft guards a list row, a category, and the Trash", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Half Typed");

  // A row press would leave the form, so it asks first and keeps the draft.
  await app.press("id:cipher-row-login1");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-keep");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.value("id:inspector-form-name")).toBe("Half Typed");

  // The category tabs, the scope rows, and the Trash ask the same way.
  await app.press("id:category-all");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-keep");
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-keep");
  expect(app.texts()).not.toContain("Scope: Trash");

  // Discard drops the draft and runs the move that was waiting.
  await app.press("id:cipher-row-login1");
  await app.press("id:inspector-form-discard");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.shows("id:item-inspector")).toBe(true);
  expect(app.texts()).toContain("GitHub");
  expect(app.texts()).not.toContain("Half Typed");
});


test("a clean draft leaves the form without a prompt", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.press("id:cipher-row-login1");

  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.shows("id:item-inspector")).toBe(true);
});


test("the create form stores every website URL", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Two URLs");
  await app.type("id:inspector-form-uri-0", "https://one.example.com");
  await app.press("id:inspector-form-uri-add");
  await app.type("id:inspector-form-uri-1", "https://two.example.com");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.press("id:cipher-row-mock-cipher");
  expect(app.texts()).toContain("https://one.example.com");
  expect(app.texts()).toContain("https://two.example.com");
});


test("the edit form lets every website be edited, added, removed, or cleared with match rules", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [
      {
        id: "multi",
        title: "Multi URL",
        category: "login",
        username: "octocat",
        uris: [
          { uri: "https://one.example.com", match: 1 },
          { uri: "https://two.example.com", match: 3 },
        ],
      },
    ],
  });

  await app.press("id:cipher-row-multi");
  await app.press("id:edit-cipher");

  // Every row is editable, Add URL and Remove are available, and externally-set rules load.
  expect(app.shows("id:inspector-form-uri-0")).toBe(true);
  expect(app.shows("id:inspector-form-uri-1")).toBe(true);
  expect(app.shows("id:inspector-form-uri-add")).toBe(true);
  expect(app.shows("id:inspector-form-uri-remove-1")).toBe(true);
  expect(app.texts()).toContain("Host");
  expect(app.texts()).toContain("Exact");
  expect(app.texts().join(" ")).not.toContain("Only the first URL can be changed");

  // Adding a blank row does not mark the draft dirty.
  await app.press("id:inspector-form-uri-add");
  expect(app.shows("id:inspector-form-uri-2")).toBe(true);
  await app.press("id:inspector-form-cancel");
  await app.waitFor("id:inspector-form", { state: "gone" });

  // Reopen, edit second URL + rule, add a third URL with Regex, remove first URL, save.
  await app.press("id:edit-cipher");
  await app.clear("id:inspector-form-uri-1");
  await app.type("id:inspector-form-uri-1", "https://updated-two.example.com");
  await app.press("id:inspector-form-uri-match-1");
  for (const label of ["Default", "Base Domain", "Host", "Starts With", "Exact", "Regex", "Never"]) {
    expect(app.texts()).toContain(label);
  }
  await app.press("id:inspector-form-uri-match-1-option-2"); // Starts With
  await app.press("id:inspector-form-uri-add");
  await app.type("id:inspector-form-uri-2", "https://three.example.com");
  await app.press("id:inspector-form-uri-match-2");
  await app.press("id:inspector-form-uri-match-2-option-4"); // Regex
  await app.press("id:inspector-form-uri-remove-0");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.waitFor("text:https://updated-two.example.com");
  expect(app.texts()).toContain("https://three.example.com");
  expect(app.texts()).not.toContain("https://one.example.com");

  // Reopening preserves the saved rules.
  await app.press("id:edit-cipher");
  expect(app.texts()).toContain("Starts With");
  expect(app.texts()).toContain("Regex");

  // Removing every row clears all websites.
  await app.press("id:inspector-form-uri-remove-1");
  await app.press("id:inspector-form-uri-remove-0");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.texts()).not.toContain("https://updated-two.example.com");
  expect(app.texts()).not.toContain("https://three.example.com");
});


test("syncing refreshes the selected item's editor", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [
      {
        id: "login1",
        title: "GitHub",
        category: "login",
        username: "octocat",
        uris: ["https://a.example.com"],
      },
    ],
    syncItems: [
      {
        id: "login1",
        title: "GitHub",
        category: "login",
        username: "octocat",
        uris: ["https://a.example.com", "https://b.example.com"],
      },
    ],
  });

  await app.press("id:cipher-row-login1");
  expect(app.texts()).toContain("https://a.example.com");

  await app.press("id:sync-vault");
  await app.waitFor("text:Vault synchronized.");

  // The selected item stays open across the sync, so the editor must read the
  // refreshed inspector instead of the pre-sync copy.
  await app.press("id:edit-cipher");
  await app.waitFor("id:inspector-form");
  expect(app.shows("id:inspector-form-uri-1")).toBe(true);
  expect(app.value("id:inspector-form-uri-1")).toBe("https://b.example.com");
});


test("editing another field leaves the untouched password alone", async () => {
  // A manual clock keeps the daemon and TOTP tickers from rebuilding the
  // inspector between the save and the reveal. On the system clock a tick can
  // land in that gap and the press is handled against a view replaced
  // mid-step, which on a slow runner means the reveal never takes.
  const app = await openMockWithClock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  await app.clear("id:inspector-form-name");
  await app.type("id:inspector-form-name", "GitHub Renamed");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.press("id:reveal-password");
  await app.waitFor(`text:hunter2`);
});


test("a queued edit keeps its submitted changes and leaves the next draft open", async () => {
  const app = await openMockWithClock({ phase: "unlocked", items: [LOGIN_ITEM] });
  const clock = app.clock!;
  clock.pause();

  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  await app.clear("id:inspector-form-username");
  await app.type("id:inspector-form-username", "saved-user");
  await app.press("id:inspector-form-submit");
  expect(app.enabled("id:inspector-form-submit")).toBe(false);

  await app.press("id:category-secureNote");
  await app.press("id:inspector-form-discard");
  await app.press("id:create-secure-note");
  expect(app.texts()).toContain("New Secure Note");
  await clock.runFor(100);

  expect(app.texts()).toContain("New Secure Note");
  expect(app.enabled("id:inspector-form-submit")).toBe(true);
  await app.type("id:inspector-form-name", "New draft");
  await app.press("id:category-login");
  await app.press("id:inspector-form-discard");
  await app.press("id:cipher-row-login1");
  expect(app.texts()).toContain("saved-user");
});

test("a daemon lock cancels a queued edit", async () => {
  const app = await openMockWithClock({ phase: "unlocked", items: [LOGIN_ITEM] });
  const clock = app.clock!;
  clock.pause();
  // The lock poll is due before the save's deferred daemon call.
  await clock.runFor(1980);
  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  await app.clear("id:inspector-form-name");
  await app.type("id:inspector-form-name", "Queued before lock");
  await app.press("id:inspector-form-submit");
  OmawardenBridge.configureMockState(JSON.stringify({ phase: "locked", items: [LOGIN_ITEM] }));
  await clock.runFor(100);
  expect(app.shows("id:auth-view-locked")).toBe(true);

  await app.type("id:unlock-password", "master-password");
  await app.press("id:unlock-submit");
  await clock.runFor(100);
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("GitHub");
  expect(app.texts()).not.toContain("Queued before lock");
  expect(app.shows("id:inspector-form")).toBe(false);
});


test("a daemon lock cancels a queued favorite toggle", async () => {
  const app = await openMockWithClock({ phase: "unlocked", items: [LOGIN_ITEM] });
  const clock = app.clock!;
  clock.pause();
  await clock.runFor(1980);
  await app.press("id:cipher-row-login1");
  await app.press("id:toggle-favorite");
  expect(app.shows("id:cipher-favorite-login1")).toBe(false);
  OmawardenBridge.configureMockState(JSON.stringify({ phase: "locked", items: [LOGIN_ITEM] }));
  await clock.runFor(100);
  expect(app.shows("id:auth-view-locked")).toBe(true);

  await app.type("id:unlock-password", "master-password");
  await app.press("id:unlock-submit");
  await clock.runFor(100);
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.shows("id:cipher-favorite-login1")).toBe(true);
});


test("cards and identities hide authoring when cipher_mutation_v3 is absent and remain deletable", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [CARD_ITEM, IDENTITY_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });

  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  expect(app.shows("id:type-picker-option-login")).toBe(true);
  expect(app.shows("id:type-picker-option-note")).toBe(true);
  expect(app.shows("id:type-picker-option-card")).toBe(false);
  expect(app.shows("id:type-picker-option-identity")).toBe(false);
  await app.keyboard.press("escape");

  await app.press("id:cipher-row-card1");
  expect(app.shows("id:edit-cipher")).toBe(false);
  expect(app.shows("id:delete-cipher")).toBe(true);

  await app.keyboard.press("mod+d");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  await app.press("id:cipher-delete-confirm");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-card1")).toBe(false);
});


test("type picker and inspector form author cards and identities including address3 and secret clear", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // Create a Card
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  expect(app.shows("id:type-picker-option-card")).toBe(true);
  expect(app.shows("id:type-picker-option-identity")).toBe(true);
  await app.press("id:type-picker-option-card");
  await app.waitFor("id:inspector-form-card-section");

  await app.type("id:inspector-form-name", "Corp Visa");
  await app.type("id:inspector-form-card-cardholder", "Alex Rivera");
  await app.type("id:inspector-form-card-brand", "Visa");
  await app.type("id:inspector-form-card-number", "4111111111114242");
  await app.type("id:inspector-form-card-exp-month", "12");
  await app.type("id:inspector-form-card-exp-year", "2030");
  await app.type("id:inspector-form-card-code", "987");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.waitFor("text:Alex Rivera");

  // Edit the Card: masked number/code open blank; leaving number alone keeps it, Clear removes code
  await app.press("id:edit-cipher");
  await app.waitFor("id:inspector-form-card-section");
  expect(app.value("id:inspector-form-card-number")).toBe("");
  expect(app.value("id:inspector-form-card-code")).toBe("");
  await app.press("id:inspector-form-card-code-clear");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });

  // Create an Identity with address3
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-identity");
  await app.waitFor("id:inspector-form-identity-section");
  await app.type("id:inspector-form-name", "Work Profile");
  await app.type("id:inspector-form-identity-title", "Dr");
  await app.type("id:inspector-form-identity-first-name", "Alex");
  await app.type("id:inspector-form-identity-last-name", "Rivera");
  await app.type("id:inspector-form-identity-email", "alex@example.com");
  await app.type("id:inspector-form-identity-address3", "Suite 400");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.waitFor("text:Suite 400");
});


test("TOTP seed field sits between Password and Websites in visual and Tab order, and is absent on Secure Notes", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");

  const texts = app.texts();
  const passwordIdx = texts.indexOf("Password");
  const totpIdx = texts.indexOf("TOTP Seed");
  const websitesIdx = texts.indexOf("Websites");
  expect(passwordIdx).toBeGreaterThan(-1);
  expect(totpIdx).toBeGreaterThan(passwordIdx);
  expect(websitesIdx).toBeGreaterThan(totpIdx);

  // Name -> Username -> Password -> TOTP Seed (3 Tabs) -> Website (1 more Tab).
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("j");
  expect(app.value("id:inspector-form-totp")).toBe("j");

  await app.keyboard.press("tab");
  await app.keyboard.press("h");
  expect(app.value("id:inspector-form-uri-0")).toBe("h");

  // Secure Note form has no TOTP seed field.
  await app.press("id:inspector-form-cancel");
  await app.press("id:inspector-form-discard");
  await app.press("id:category-secureNote");
  await app.press("id:create-secure-note");
  expect(app.shows("id:inspector-form-totp")).toBe(false);
  expect(app.shows("id:inspector-form-totp-reveal")).toBe(false);
});


test("TOTP seed reveal is form-local and works regardless of re-prompt", async () => {
  const app = await openMock({ phase: "unlocked", items: [REPROMPT_ITEM] });

  await app.press("id:cipher-row-secure1");
  await app.press("id:edit-cipher");

  expect(app.texts()).toContain("Reveal");
  await app.press("id:inspector-form-totp-reveal");
  expect(app.shows("id:reprompt-modal")).toBe(false);
  expect(app.texts()).toContain("Hide");

  await app.press("id:inspector-form-totp-reveal");
  expect(app.texts()).toContain("Reveal");
});


test("creating a login with a raw seed or otpauth URI shows the TOTP badge and live code immediately", async () => {
  const app = await openMock({ phase: "unlocked", items: [], staleListCache: true });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Raw Seed Login");
  await app.type("id:inspector-form-totp", "JBSWY3DPEHPK3PXP");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("TOTP");

  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "URI Seed Login");
  await app.type(
    "id:inspector-form-totp",
    "otpauth://totp/Example:user@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example",
  );
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(true);
});


test("editing a login with a stored seed opens blank with hint and Remove, and blank keeps the seed", async () => {
  const noTotpLogin = { ...LOGIN_ITEM, id: "login-no-totp", title: "No TOTP", totp: null };
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, noTotpLogin] });

  // Login without stored seed: no hint, no Remove.
  await app.press("id:cipher-row-login-no-totp");
  await app.press("id:edit-cipher");
  expect(app.value("id:inspector-form-totp") ?? "").toBe("");
  expect(app.shows("id:inspector-form-totp-hint")).toBe(false);
  expect(app.shows("id:inspector-form-totp-remove")).toBe(false);
  await app.press("id:inspector-form-cancel");

  // Login with stored seed: blank field, stored hint, Remove offered.
  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  expect(app.value("id:inspector-form-totp") ?? "").toBe("");
  expect(app.shows("id:inspector-form-totp-hint")).toBe(true);
  expect(app.shows("id:inspector-form-totp-remove")).toBe(true);

  // Saving with the field blank leaves the stored seed alone.
  await app.clear("id:inspector-form-name");
  await app.type("id:inspector-form-name", "GitHub Kept Seed");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("TOTP");
});


test("typing replaces a seed, typing after Remove withdraws removal, and Remove clears seed and badge", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // Remove then type withdraws removal and saves the new seed.
  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  await app.press("id:inspector-form-totp-remove");
  expect(app.shows("id:inspector-form-totp-remove")).toBe(false);
  await app.type("id:inspector-form-totp", "GEZDGNBVGY3TQOJQ");
  expect(app.shows("id:inspector-form-totp-remove")).toBe(true);
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("TOTP");

  // Remove then save clears the seed: TOTP block and list badge both disappear.
  await app.press("id:edit-cipher");
  await app.press("id:inspector-form-totp-remove");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form", { state: "gone" });
  expect(app.shows("id:inspector-totp")).toBe(false);
  expect(app.texts()).not.toContain("TOTP");
});


test("invalid TOTP seeds and otpauth-migration URIs show the daemon refusal verbatim", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-login");
  await app.press("id:create-login");
  await app.type("id:inspector-form-name", "Bad Seed");
  await app.type("id:inspector-form-totp", "!!!not-base32!!!");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form-error");
  expect(app.shows("id:inspector-form")).toBe(true);
  const badErr = app.texts().join(" ");
  expect(badErr.length).toBeGreaterThan(0);

  await app.clear("id:inspector-form-totp");
  await app.type("id:inspector-form-totp", "otpauth-migration://offline?data=abc");
  await app.press("id:inspector-form-submit");

  await app.waitFor("id:inspector-form-error");
  await app.waitUntil(() =>
    app.texts().includes("Invalid TOTP seed: missing secret parameter."),
  );
  expect(app.shows("id:inspector-form")).toBe(true);
  expect(app.texts()).toContain("Invalid TOTP seed: missing secret parameter.");
});


test("custom fields can be created, edited, renamed, and removed in the Inspector Form", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [
      {
        id: "cf-1",
        title: "Cloud Account",
        category: "login",
        username: "admin@example.com",
        password: "secret",
        fields: [
          { name: "Region", value: "us-east-1", kind: "text" },
          { name: "Linked ID", value: "100", kind: "linked" },
        ],
      },
    ],
  });

  await app.press("Cloud Account");
  await app.waitFor("id:inspector-fields");
  expect(app.shows("id:inspector-fields-read-only")).toBe(false);
  expect(app.texts()).toContain("us-east-1");

  // Edit existing item: rename Region -> AWS Region, add Hidden + Boolean, remove Linked ID.
  await app.press("id:edit-cipher");
  await app.waitFor("id:inspector-form-custom-fields");
  expect(app.shows("id:inspector-form-field-linked-1")).toBe(true);

  await app.clear("id:inspector-form-field-name-0");
  await app.type("id:inspector-form-field-name-0", "AWS Region");
  await app.clear("id:inspector-form-field-value-0");
  await app.type("id:inspector-form-field-value-0", "ap-northeast-1");
  await app.press("id:inspector-form-field-remove-1");

  await app.press("id:inspector-form-add-field-hidden");
  await app.type("id:inspector-form-field-name-1", "API Secret");
  await app.type("id:inspector-form-field-value-1", "tok-999");

  await app.press("id:inspector-form-add-field-boolean");
  await app.type("id:inspector-form-field-name-2", "MFA Required");
  await app.press("id:inspector-form-field-bool-2");

  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-fields");

  expect(app.texts()).toContain("AWS Region");
  expect(app.texts()).toContain("ap-northeast-1");
  expect(app.texts()).toContain("API Secret");
  expect(app.texts()).toContain("MFA Required");
  expect(app.texts()).not.toContain("Linked ID");
});


async function assertScrollBounded(app: App, selector: string): Promise<void> {
  await app.scroll(selector, 5000);
  await expect(app.scroll(selector, 100)).rejects.toThrow();
  await app.scroll(selector, -5000);
}


test("tall Identity create form scrolls smoothly and keeps the action footer pinned at minimum window height", async () => {
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM],
  });

  // Open the tall Identity create form via Type Picker.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-identity");
  await app.waitFor("id:inspector-form-identity-section");

  // The action footer is pinned outside the scroll body and visible immediately.
  expect(app.shows("id:inspector-form-footer")).toBe(true);
  expect(app.shows("id:inspector-form-cancel")).toBe(true);
  expect(app.shows("id:inspector-form-submit")).toBe(true);

  // The Identity form body overflows a 620-point window and has a bounded scroll range.
  await assertScrollBounded(app, "id:inspector-form-scroll");

  // Dirtying the form and pressing Cancel reveals the discard confirmation inside the pinned footer.
  await app.type("id:inspector-form-name", "Draft Identity");
  await app.press("id:inspector-form-cancel");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-discard");
  await app.waitFor("id:inspector-form", { state: "gone" });
});


test("tall Card create form scrolls smoothly and submits with a pinned action footer at minimum window height", async () => {
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM],
  });

  // Open the Card create form and verify it scrolls and submits cleanly at minimum height.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-card");
  await app.waitFor("id:inspector-form-card-section");
  expect(app.shows("id:inspector-form-footer")).toBe(true);

  await assertScrollBounded(app, "id:inspector-form-scroll");

  await app.type("id:inspector-form-name", "Pinned Footer Card");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });
  await app.waitFor("text:Pinned Footer Card");
});


test("tall Identity edit form scrolls smoothly and keeps the action footer pinned at minimum window height", async () => {
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM],
  });

  // Edit-mode tall Identity form also scrolls with its pinned footer.
  await app.press("id:cipher-row-identity1");
  await app.keyboard.press("mod+e");
  await app.waitFor("id:inspector-form-identity-section");
  expect(app.shows("id:inspector-form-footer")).toBe(true);
  await assertScrollBounded(app, "id:inspector-form-scroll");
  await app.press("id:inspector-form-cancel");
  await app.waitFor("id:inspector-form", { state: "gone" });
});


test("item inspector and trash inspector stay scroll-bounded in the expanded workspace at minimum height", async () => {
  const tallNotes = Array.from({ length: 24 }, (_, idx) => `Line ${idx + 1} of tall vault notes`).join("\n");
  const tallLogin: Record<string, unknown> = {
    ...LOGIN_ITEM,
    id: "tall-login",
    title: "Tall Login",
    notes: tallNotes,
  };
  const tallTrashed: Record<string, unknown> = {
    ...TRASHED_ITEM,
    id: "tall-trashed",
    title: "Tall Trashed Login",
    notes: tallNotes,
  };

  const app = await open("./App.tsx", {
    width: 1440,
    height: 620,
    platform: "linux",
    host: {
      params: {
        mock: true,
        mockState: {
          host: MOCK_HOST,
          phase: "unlocked",
          uiPrefs: { sidebarCollapsed: false },
          items: [tallLogin, tallTrashed],
        },
      },
    },
  });

  // Active Item Inspector scrolls within the ResizablePanelGroup at minimum height.
  await app.press("id:cipher-row-tall-login");
  await app.waitFor("id:item-inspector-scroll");
  await assertScrollBounded(app, "id:item-inspector-scroll");

  // Trash Inspector also stays scroll-bounded inside the expanded workspace.
  await app.press("id:nav-trash");
  await app.press("id:cipher-row-tall-trashed");
  await app.waitFor("id:trash-inspector-scroll");
  await assertScrollBounded(app, "id:trash-inspector-scroll");
});


test("tall Identity inspector form stays scroll-bounded in the expanded workspace at minimum height", async () => {
  const app = await open("./App.tsx", {
    width: 1440,
    height: 620,
    platform: "linux",
    host: {
      params: {
        mock: true,
        mockState: {
          host: MOCK_HOST,
          phase: "unlocked",
          uiPrefs: { sidebarCollapsed: false },
          items: [LOGIN_ITEM],
        },
      },
    },
  });

  // Tall Identity Inspector Form scrolls and keeps its footer pinned in the expanded workspace.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-identity");
  await app.waitFor("id:inspector-form-identity-section");
  expect(app.shows("id:inspector-form-footer")).toBe(true);
  await assertScrollBounded(app, "id:inspector-form-scroll");
  await app.press("id:inspector-form-cancel");
  await app.waitFor("id:inspector-form", { state: "gone" });
});

