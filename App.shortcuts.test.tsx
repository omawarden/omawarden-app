import { expect, open, test, type App } from "nsh/test";
import {
  CARD_ITEM,
  IDENTITY_ITEM,
  LOGIN_ITEM,
  MAIL_ITEM,
  VAULT_ITEMS,
  openMock,
  openMockAt,
  openMockWithClock,
} from "./test/headlessHelpers";

// ---------------------------------------------------------------------------
// Keystrokes
// ---------------------------------------------------------------------------

for (const platform of ["macos", "linux"] as const) {
  test(`shortcut labels follow the ${platform} keymap`, async () => {
    const mod = platform === "macos" ? "⌘" : "Ctrl+";
    const mockState = {
      host: platform,
      phase: "unlocked",
      items: [LOGIN_ITEM],
      settings: { quickUnlock: true },
    };
    const app = await open("./App.tsx", {
      width: 1440,
      height: 960,
      platform,
      host: { params: { mock: true, mockState } },
    });

    expect(app.texts("id:open-actions")[0]).toContain(`${mod}K`);
    expect(app.accessibility("id:open-settings")?.label).toBe(`Settings (${mod},)`);
    expect(app.accessibility("id:lock-vault")?.label).toBe(
      `Lock (${mod}L). Your master password will be required to unlock it.`,
    );

    await app.press("id:cipher-row-login1");
    await app.keyboard.press("mod+k");
    expect(app.texts("id:action-copy-password")[0]).toContain("↵");
    expect(app.texts("id:action-copy-username")[0]).toContain(`${mod}U`);
    expect(app.texts("id:action-copy-totp")[0]).toContain(
      platform === "macos" ? "⌘↩" : "Ctrl+Enter",
    );
    await app.type("id:action-palette-search", "sync vault");
    expect(app.texts("id:action-sync")[0]).toContain(`${mod}R`);
    await app.press("id:action-palette-close");

    await app.keyboard.press("mod+n");
    expect(app.texts("id:type-picker-hint")[0]).toContain(`Press ${mod}N again`);
    await app.keyboard.press("enter");
    expect(app.texts("id:inspector-form")[0]).toContain(`${mod}S saves · Esc cancels`);
  });
}

/**
 * Password history is `mod+shift+h`, and the whole chain has to agree on that.
 *
 * Three places carry the keystroke: the app's binding, the palette modal's
 * mirror of it, and the palette entry's `keystroke` that `runShortcut` matches
 * on. A test that pressed the toolbar button would pass with any of the three
 * wrong, because the existing password-history cases all do exactly that.
 */
test("mod+shift+h opens password history from the keyboard", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+shift+h");
  expect(app.shows("id:password-history-modal")).toBe(true);
  expect(app.texts()).toContain("old-password");
});


test("the palette lists the password-history keystroke the app binds", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-password-history")).toBe(true);
  // The palette finds the action by the keystroke it was given, so the modal's
  // binding and the entry's `keystroke` are the same string or nothing runs.
  await app.keyboard.press("mod+shift+h");
  expect(app.shows("id:password-history-modal")).toBe(true);
  expect(app.shows("id:action-palette-modal")).toBe(false);
});


// ---------------------------------------------------------------------------
// Password generator
// ---------------------------------------------------------------------------

test("password generator rejects out-of-range lengths without clamping", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-generator");
  expect(app.shows("id:password-generator-modal")).toBe(true);
  expect(app.value("id:generator-length")).toBe("20");

  await app.clear("id:generator-length");
  await app.type("id:generator-length", "4");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(true);
  expect(app.texts()).toContain(
    "Password length must be between 5 and 128 characters. Use 14 or more characters for a strong password.",
  );
  expect(app.value("id:generator-length")).toBe("4");

  await app.clear("id:generator-length");
  await app.type("id:generator-length", "129");
  await app.press("id:generator-generate");
  expect(app.value("id:generator-length")).toBe("129");
  expect(app.shows("id:generator-error")).toBe(true);

  await app.clear("id:generator-length");
  await app.type("id:generator-length", "24");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(false);

  await app.press("id:generator-uppercase");
  await app.press("id:generator-min-numbers-increase");
  await app.press("id:generator-min-special-decrease");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(false);

  await app.press("id:generator-copy-close");
  expect(app.shows("id:password-generator-modal")).toBe(false);
  expect(app.texts()).toContain("Copied generated secret to clipboard (clears in 30s).");
});


test("passphrase generator rejects out-of-range word counts without clamping", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-generator");
  await app.press("id:generator-tab-passphrase");
  expect(app.shows("id:generator-words")).toBe(true);
  expect(app.value("id:generator-words")).toBe("5");

  await app.clear("id:generator-words");
  await app.type("id:generator-words", "2");
  await app.press("id:generator-generate");
  expect(app.texts()).toContain("Passphrase word count must be between 3 and 20 words.");
  expect(app.shows("id:generator-error")).toBe(true);

  await app.clear("id:generator-words");
  await app.type("id:generator-words", "21");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(true);

  await app.clear("id:generator-words");
  await app.type("id:generator-words", "6");
  await app.clear("id:generator-separator");
  await app.type("id:generator-separator", "|");
  await app.press("id:generator-capitalize");
  await app.press("id:generator-generate");
  expect(app.shows("id:generator-error")).toBe(false);

  await app.press("id:generator-copy-close");
  expect(app.shows("id:password-generator-modal")).toBe(false);
});


/**
 * The secret the generator's preview shows, rebuilt from the screen's texts:
 * the parts between the mode tabs and the strength chip. The preview splits
 * digits into their own runs, so joining puts the secret back together.
 */
function generatedSecret(app: App): string {
  const texts = app.texts();
  const start = texts.indexOf("Passphrase") + 1;
  const end = texts.findIndex(
    (text, index) => index >= start && (text.includes(" bits") || text === "No secret yet"),
  );
  return texts.slice(start, end).join("");
}


test("the generator regenerates as soon as an option changes", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-generator");
  expect(generatedSecret(app).length).toBe(20);

  // The length is a stepper: two presses make a 22-character secret, with no
  // Generate press in between.
  await app.press("id:generator-length-increase");
  await app.press("id:generator-length-increase");
  expect(app.value("id:generator-length")).toBe("22");
  expect(generatedSecret(app).length).toBe(22);

  await app.press("id:generator-length-decrease");
  expect(app.value("id:generator-length")).toBe("21");
  expect(generatedSecret(app).length).toBe(21);

  // A toggle regenerates too, under the rules it just changed.
  const before = generatedSecret(app);
  await app.press("id:generator-special");
  expect(generatedSecret(app)).not.toBe(before);

  // The passphrase options do the same on their side.
  await app.press("id:generator-tab-passphrase");
  const words = generatedSecret(app).split("-");
  expect(words.length).toBe(5);
  await app.press("id:generator-words-increase");
  expect(generatedSecret(app).split("-").length).toBe(6);
});


test("the length stepper stops at the ends of its range", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:open-generator");
  await app.clear("id:generator-length");
  await app.type("id:generator-length", "5");
  expect(app.enabled("id:generator-length-decrease")).toBe(false);
  expect(app.enabled("id:generator-length-increase")).toBe(true);
  await app.press("id:generator-length-increase");
  expect(app.value("id:generator-length")).toBe("6");

  await app.clear("id:generator-length");
  await app.type("id:generator-length", "128");
  expect(app.enabled("id:generator-length-increase")).toBe(false);
  await app.press("id:generator-length-decrease");
  expect(app.value("id:generator-length")).toBe("127");
});


// ---------------------------------------------------------------------------
// Action palette and keyboard shortcuts
// ---------------------------------------------------------------------------

test("action palette lists context actions, filters, syncs, and opens modals", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(true);
  expect(app.shows("id:action-copy-password")).toBe(true);
  expect(app.shows("id:action-copy-username")).toBe(true);
  expect(app.shows("id:action-copy-totp")).toBe(true);
  expect(app.shows("id:action-reveal-password")).toBe(true);
  expect(app.shows("id:action-password-history")).toBe(true);
  expect(app.shows("id:action-open-url")).toBe(true);
  expect(app.shows("id:action-sync")).toBe(true);
  expect(app.shows("id:action-generator")).toBe(true);
  expect(app.shows("id:action-create-ssh-key")).toBe(true);
  expect(app.shows("id:action-lock")).toBe(true);
  expect(app.shows("id:action-settings")).toBe(true);

  await app.type("id:action-palette-search", "sync vault");
  expect(app.shows("id:action-sync")).toBe(true);
  expect(app.shows("id:action-copy-password")).toBe(false);

  await app.press("id:action-sync");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor(`text:Vault synchronized.`);

  await app.keyboard.press("mod+k");
  await app.type("id:action-palette-search", "not-a-command");
  expect(app.shows("id:action-palette-empty")).toBe(true);

  await app.press("id:action-palette-close");
  expect(app.shows("id:action-palette-modal")).toBe(false);

  await app.keyboard.press("mod+k");
  await app.type("id:action-palette-search", "generator");
  await app.press("id:action-generator");
  expect(app.shows("id:password-generator-modal")).toBe(true);

  await app.press("id:modal-close");
  expect(app.shows("id:password-generator-modal")).toBe(false);

  await app.keyboard.press("mod+k");
  await app.press("id:action-lock");
  await app.waitFor("id:auth-view-locked");
  expect(app.texts()).toContain("Vault locked.");
});


test("action palette selects with arrows, runs with enter, and honors direct shortcuts", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(true);
  expect(app.texts()).not.toContain("Run");

  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  expect(app.texts()).toContain("Copied username to clipboard.");

  await app.keyboard.press("mod+k");
  await app.keyboard.press("mod+enter");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  expect(app.texts()).toContain("Copied TOTP code to clipboard (clears in 30s).");

  await app.keyboard.press("mod+k");
  await app.type("id:action-palette-search", "sync");
  await app.keyboard.press("enter");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor(`text:Vault synchronized.`);
});


test("global shortcuts copy TOTP, username, and toggle the password reveal", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");

  await app.keyboard.press("mod+enter");
  expect(app.texts()).toContain("Copied TOTP code to clipboard (clears in 30s).");

  await app.keyboard.press("mod+u");
  expect(app.texts()).toContain("Copied username to clipboard.");

  expect(app.texts()).not.toContain("hunter2");
  await app.keyboard.press("mod+t");
  expect(app.texts()).toContain("hunter2");
  await app.keyboard.press("mod+t");
  expect(app.texts()).not.toContain("hunter2");

  await app.keyboard.press("mod+o");
  expect(app.texts()).not.toContain("This URL is not safe to open.");
});


test("a failed sync keeps the vault unlocked and surfaces the error", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    syncError: "Network unavailable.",
  });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:item-inspector")).toBe(true);

  await app.press("id:sync-vault");
  await app.waitFor(`text:Network unavailable.`);
  expect(app.shows("id:item-inspector")).toBe(true);
  expect(app.shows("id:auth-view-locked")).toBe(false);
});


test("tab moves focus between action controls and space activates them", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  // The ring starts at the search row's own furniture: the sidebar toggle is
  // declared before the vault, so Tab leaves the search field there and Space
  // presses it. Activating it expands the sidebar, which is the visible proof
  // that the focused control was the one Space reached.
  await app.keyboard.press("tab");
  await app.keyboard.press("space");
  expect(app.shows("id:nav-sidebar")).toBe(true);

  await app.keyboard.press("mod+g");
  expect(app.shows("id:password-generator-modal")).toBe(true);
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  expect(app.shows("id:password-generator-modal")).toBe(false);
});


test("keyboard shortcuts navigate, copy, open modals, and lock", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, MAIL_ITEM] });

  await app.keyboard.press("down");
  expect(app.shows("id:item-inspector")).toBe(true);
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("Copied password to clipboard (clears in 30s).");

  await app.keyboard.press("mod+g");
  expect(app.shows("id:password-generator-modal")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:password-generator-modal")).toBe(false);

  await app.keyboard.press("mod+r");
  await app.waitFor(`text:Vault synchronized.`);

  await app.keyboard.press("mod+,");
  expect(app.shows("id:settings-modal")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:settings-modal")).toBe(false);

  await app.keyboard.press("mod+l");
  await app.waitFor("id:auth-view-locked");

  await app.keyboard.press("mod+g");
  expect(app.shows("id:password-generator-modal")).toBe(false);
});


// ---------------------------------------------------------------------------
// Vault search focus
// ---------------------------------------------------------------------------

test("ctrl+f puts the keyboard in the vault search", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // Leave the field first, so the shortcut — not a leftover focus — is what
  // puts the keyboard there.
  await app.keyboard.press("mod+,");
  expect(app.shows("id:settings-modal")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:settings-modal")).toBe(false);

  await app.keyboard.press("mod+f");
  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("g");

  // A second Ctrl+F keeps the query; selecting it is the ref's job.
  await app.keyboard.press("mod+f");
  expect(app.value("id:vault-search")).toBe("g");
});


test("ctrl+f stands down while the palette is open", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(true);

  // Give the palette's filter the keyboard, as a click on it would.
  await app.type("id:action-palette-search", "");
  await app.keyboard.press("mod+f");
  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("");
  expect(app.value("id:action-palette-search")).toBe("g");
});


test("the palette lists Search Vault and runs it", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.keyboard.press("mod+k");
  expect(app.texts()).toContain("Search Vault");
  expect(app.texts()).toContain("Ctrl+F");

  await app.type("id:action-palette-search", "search vault");
  await app.keyboard.press("enter");
  expect(app.shows("id:action-palette-modal")).toBe(false);

  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("g");
});


test("unlocking puts the keyboard in the vault search", async () => {
  const app = await openMock({
    phase: "locked",
    email: "vault@example.com",
    serverUrl: "https://vault.example.com",
    quickUnlockReady: true,
  });

  await app.press("id:quick-unlock");
  await app.waitFor("id:vault-workspace");

  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("g");
});


test("the short window gate takes the keyboard out of the vault search", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  // 380 is below the 400 height floor, so the gate is up; width takes no part.
  await app.setViewport(800, 380);
  expect(app.shows("id:short-window-gate")).toBe(true);
  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("");

  await app.setViewport(1440, 960);
  expect(app.shows("id:short-window-gate")).toBe(false);
  await app.keyboard.press("g");
  expect(app.value("id:vault-search")).toBe("g");
});


test("Action Palette includes Create Item (Ctrl+N), Create Card, and Create Identity and removes Ctrl+N from Create Login", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM] });

  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  expect(app.shows("id:action-create-item")).toBe(true);
  expect(app.shows("id:action-create-login")).toBe(true);
  expect(app.shows("id:action-create-secure-note")).toBe(true);
  expect(app.shows("id:action-create-card")).toBe(true);
  expect(app.shows("id:action-create-identity")).toBe(true);
  expect(app.shows("id:action-create-ssh-key")).toBe(true);

  // Create Item carries the Ctrl+N badge.
  await app.type("id:action-palette-search", "create item");
  expect(app.shows("id:action-create-item")).toBe(true);
  expect(app.texts()).toContain("Ctrl+N");

  // Create Login no longer carries the Ctrl+N badge.
  await app.press("id:action-palette-close");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  await app.type("id:action-palette-search", "create login");
  expect(app.shows("id:action-create-login")).toBe(true);
  expect(app.texts()).not.toContain("Ctrl+N");

  // Running Create Item opens the Type Picker.
  await app.press("id:action-palette-close");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  await app.press("id:action-create-item");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor("id:type-picker");
  await app.keyboard.press("escape");

  // Running Create Card opens the Card Inspector Form.
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  await app.press("id:action-create-card");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor("id:inspector-form-card-section");
  await app.keyboard.press("escape");

  // Running Create Identity opens the Identity Inspector Form.
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  await app.press("id:action-create-identity");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor("id:inspector-form-identity-section");
  await app.keyboard.press("escape");

  // Selecting a Card or Identity shows Edit Item in the Action Palette when cipher_mutation_v3 is advertised.
  await app.press("id:cipher-row-card1");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  expect(app.shows("id:action-edit-cipher")).toBe(true);
  await app.press("id:action-edit-cipher");
  await app.waitFor("id:inspector-form-card-section");
  await app.keyboard.press("escape");

  await app.press("id:cipher-row-identity1");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  expect(app.shows("id:action-edit-cipher")).toBe(true);
  await app.press("id:action-edit-cipher");
  await app.waitFor("id:inspector-form-identity-section");
  await app.keyboard.press("escape");

  // Without cipher_mutation_v3, Create Card, Create Identity, and Edit Item on Card/Identity are hidden.
  const legacy = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM, IDENTITY_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await legacy.keyboard.press("mod+k");
  await legacy.waitFor("id:action-palette-modal");
  expect(legacy.shows("id:action-create-item")).toBe(true);
  expect(legacy.shows("id:action-create-login")).toBe(true);
  expect(legacy.shows("id:action-create-secure-note")).toBe(true);
  expect(legacy.shows("id:action-create-ssh-key")).toBe(true);
  expect(legacy.shows("id:action-create-card")).toBe(false);
  expect(legacy.shows("id:action-create-identity")).toBe(false);
  await legacy.press("id:action-palette-close");

  await legacy.press("id:cipher-row-card1");
  await legacy.keyboard.press("mod+k");
  await legacy.waitFor("id:action-palette-modal");
  expect(legacy.shows("id:action-edit-cipher")).toBe(false);
  await legacy.press("id:action-palette-close");

  await legacy.press("id:cipher-row-identity1");
  await legacy.keyboard.press("mod+k");
  await legacy.waitFor("id:action-palette-modal");
  expect(legacy.shows("id:action-edit-cipher")).toBe(false);
});


test("pressing Enter after clicking a vault item copies its primary secret", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, MAIL_ITEM] });

  // Pointer-pressing a vault row focuses the row button on Linux/Windows;
  // with `overFocused: "pointer"`, Enter still runs primaryCopy instead of
  // re-pressing the row button.
  await app.press("id:cipher-row-login1");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("Copied password to clipboard (clears in 30s).");
});


test("Lock Vault explains the master password requirement when Quick Unlock is enabled", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    settings: { quickUnlock: true },
  });

  expect(app.accessibility("id:lock-vault")?.label).toBe(
    "Lock (Ctrl+L). Your master password will be required to unlock it.",
  );
  app.clock!.pause();
  await app.hover("id:lock-vault");
  await app.clock!.runFor(600);
  expect(app.texts()).toContain(
    "Lock Vault — Your master password will be required to unlock it.",
  );
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  expect(app.texts()).toContain(
    "Clear the session — your master password will be required to unlock it",
  );
  await app.press("id:action-palette-close");
});


test("Lock Vault keeps the plain wording when Quick Unlock is disabled", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    settings: { quickUnlock: false },
  });

  expect(app.accessibility("id:lock-vault")?.label).toBe("Lock (Ctrl+L)");
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-modal");
  expect(app.texts()).toContain("Clear the session and lock the vault");
});


test("vault workspace keeps typing isolated from modals, Inspector Form, and inline folder form", async () => {
  const app = await openMockAt(1440, 960, {
    phase: "unlocked",
    uiPrefs: { sidebarCollapsed: false },
    items: [LOGIN_ITEM, MAIL_ITEM],
  });

  // 1) Inline folder form in NavSidebar: typing into it must not leak into vault-search.
  await app.press("id:nav-folder-create");
  await app.waitFor("id:folder-form-name");
  await app.type("id:folder-form-name", "Work");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  await app.press("id:folder-form-cancel");

  // 2) Inspector Form: typing into the title field does not filter vault-search.
  await app.keyboard.press("mod+n");
  await app.waitFor("id:type-picker");
  await app.press("id:type-picker-option-login");
  await app.waitFor("id:inspector-form");
  await app.type("id:inspector-form-name", "Staging");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  await app.press("id:inspector-form-cancel");
  await app.press("id:inspector-form-discard");
  await app.waitFor("id:inspector-form", { state: "gone" });

  // 3) Modal (Action Palette): typing into its filter does not filter vault-search.
  await app.keyboard.press("mod+k");
  await app.waitFor("id:action-palette-search");
  await app.type("id:action-palette-search", "lock");
  await app.keyboard.press("escape");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(true);
});

