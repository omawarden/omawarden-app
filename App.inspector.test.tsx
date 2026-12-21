import { expect, test } from "nsh/test";
import {
  CARD_ITEM,
  IDENTITY_ITEM,
  IMAGE_ATTACHMENT_ITEM,
  IMPORTED_SSH_KEY_PEM,
  LOGIN_ITEM,
  MAIL_ITEM,
  NOTE_ITEM,
  REPROMPT_ITEM,
  SSH_ITEM,
  VAULT_ITEMS,
  openMock,
  openMockWithClock,
} from "./test/headlessHelpers";

// ---------------------------------------------------------------------------
// Vault filtering
// ---------------------------------------------------------------------------

test("vault filters by category, search text, scope, and folder", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts().join(" ")).toContain("All (6)");
  expect(app.texts().join(" ")).toContain("Logins (2)");
  expect(app.texts().join(" ")).toContain("Cards (1)");

  await app.press("id:category-card");
  expect(app.shows("id:cipher-row-card1")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);

  await app.press("id:category-all");
  expect(app.shows("id:cipher-row-login1")).toBe(true);

  await app.type("id:vault-search", "github");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-card1")).toBe(false);

  await app.clear("id:vault-search");
  expect(app.shows("id:cipher-row-card1")).toBe(true);

  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  await app.press("id:scope-personal");
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  expect(app.shows("id:cipher-row-login2")).toBe(true);

  await app.press("id:scope-trigger");
  await app.press("id:scope-all");
  expect(app.shows("id:cipher-row-login1")).toBe(true);

  await app.press("id:scope-trigger");
  await app.press("text:Work");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-ssh1")).toBe(false);
});


test("filter changes preserve the mounted workspace and update rows instantly", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("6 of 6");

  await app.press("id:category-card");
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("1 of 1");
  expect(app.shows("id:cipher-row-card1")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);

  await app.press("id:category-all");
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("6 of 6");

  await app.type("id:vault-search", "git");
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("1 of 1");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-card1")).toBe(false);

  await app.clear("id:vault-search");
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.texts()).toContain("6 of 6");
});


test("clearing the search keeps the viewed item selected and inspected", async () => {
  const mail = { ...MAIL_ITEM, uris: ["https://mail.example.com"] };
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, mail, CARD_ITEM] });

  await app.type("id:vault-search", "personal");
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);

  await app.press("id:cipher-row-login2");
  expect(app.texts()).toContain("https://mail.example.com");

  await app.clear("id:vault-search");
  // The list is whole again...
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-card1")).toBe(true);
  // ...but the inspector stays on the item that was being read instead of
  // jumping to the first row of the restored list.
  expect(app.texts()).toContain("https://mail.example.com");
  expect(app.texts()).not.toContain("https://github.com");
});


test("empty search results show an empty hint", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  await app.type("id:vault-search", "zzzzz-no-such-item");
  expect(app.texts()).toContain("No items match this search.");
});


test("category counts follow the current search and stay stable across category tabs", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.texts().join(" ")).toContain("All (6)");
  expect(app.texts().join(" ")).toContain("Logins (2)");
  expect(app.texts().join(" ")).toContain("Cards (1)");

  await app.type("id:vault-search", "github");
  expect(app.texts().join(" ")).toContain("All (1)");
  expect(app.texts().join(" ")).toContain("Logins (1)");
  expect(app.texts().join(" ")).toContain("Cards (0)");
  expect(app.texts().join(" ")).toContain("Identities (0)");

  await app.press("id:category-card");
  expect(app.texts().join(" ")).toContain("All (1)");
  expect(app.texts().join(" ")).toContain("Logins (1)");

  await app.clear("id:vault-search");
  await app.press("id:category-all");
  expect(app.texts().join(" ")).toContain("All (6)");
});


test("vault rows fall back to category icons when website icons are off", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM, CARD_ITEM],
    settings: { showWebsiteIcons: false },
  });

  expect(app.shows("id:cipher-category-icon-login1")).toBe(true);
  expect(app.shows("id:cipher-icon-login1")).toBe(false);
  expect(app.texts()).toContain("Visa · •••• •••• •••• 1111");
});


// ---------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------

test("login inspector reveals, copies TOTP, and shows history", async () => {
  // A manual clock keeps the daemon and TOTP tickers from firing between two
  // presses. On the system clock they tick while the test is asserting, and the
  // inspector they rebuild can land between `copy-field-0` and the toast this
  // test reads: the press is then handled against a view replaced mid-step and
  // the toast stays the previous one. The steps here are about what each press
  // reports, not about what a second of elapsed time changes.
  const app = await openMockWithClock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:item-inspector")).toBe(true);
  expect(app.shows("id:inspector-login")).toBe(true);
  expect(app.texts()).toContain("octocat");

  await app.press("id:reveal-password");
  expect(app.texts()).toContain("hunter2");

  await app.press("id:copy-password");
  expect(app.texts()).toContain("Copied password to clipboard (clears in 30s).");

  expect(app.shows("id:inspector-totp")).toBe(true);
  await app.press("id:copy-totp");
  expect(app.texts()).toContain("Copied TOTP code to clipboard (clears in 30s).");

  expect(app.texts()).toContain("https://github.com");
  await app.press("id:copy-uri-github.com");
  expect(app.texts()).toContain("Copied website URL to clipboard.");

  await app.press("id:open-password-history");
  expect(app.shows("id:password-history-modal")).toBe(true);
  expect(app.texts()).toContain("old-password");
  await app.press("id:copy-history-password-0");
  expect(app.texts()).toContain("Copied previous password to clipboard (clears in 30s).");
  await app.press("id:password-history-close");
  expect(app.shows("id:password-history-modal")).toBe(false);

  expect(app.shows("id:inspector-fields")).toBe(true);
  expect(app.shows("id:inspector-fields-read-only")).toBe(false);
  expect(app.texts()).toContain("••••••••");
  await app.press("id:reveal-field-0");
  expect(app.texts()).toContain("token-abc-123");
  await app.press("id:copy-field-0");
  expect(app.texts()).toContain("Copied API Token to clipboard (clears in 30s).");

  await app.press("id:preview-attachment-att1");
  expect(app.shows("id:attachment-preview")).toBe(true);
  expect(app.texts()).toContain("Mock attachment preview");
  expect(app.shows("id:copy-attachment-content")).toBe(true);
  await app.press("id:close-attachment-preview");
  expect(app.shows("id:attachment-preview")).toBe(false);

  await app.press("id:download-attachment-att1");
  expect(app.texts()).toContain("Saved to /tmp/omawarden-mock/notes.txt");
});


test("live TOTP ticks down and auto-refreshes when the period ends", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [{ ...LOGIN_ITEM, totpRemaining: 2, totpPeriod: 30 }],
  });

  await app.press("id:cipher-row-login1");
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("2s");

  await app.wait(1000);
  expect(app.texts()).toContain("1s");

  await app.wait(1000);
  expect(app.texts()).toContain("30s");
});


test("master password re-prompt hides secrets until confirmed", async () => {
  const app = await openMock({ phase: "unlocked", items: [REPROMPT_ITEM] });

  await app.press("id:cipher-row-secure1");
  expect(app.shows("id:inspector-reprompt")).toBe(true);
  expect(app.texts()).toContain("••• •••");
  expect(app.texts()).not.toContain("hunter2");

  await app.press("id:reveal-password");
  expect(app.shows("id:reprompt-modal")).toBe(true);

  await app.type("id:reprompt-password", "wrong password");
  await app.press("id:reprompt-submit");
  expect(app.shows("id:reprompt-error")).toBe(true);
  expect(app.texts()).toContain("Incorrect master password.");

  await app.clear("id:reprompt-password");
  await app.type("id:reprompt-password", "correct horse battery staple");
  await app.press("id:reprompt-submit");
  expect(app.shows("id:reprompt-modal")).toBe(false);
  expect(app.texts()).toContain("hunter2");
});


test("image attachments show an inline preview and a system viewer action", async () => {
  const app = await openMock({ phase: "unlocked", items: [IMAGE_ATTACHMENT_ITEM] });

  await app.press("id:cipher-row-img1");
  await app.press("id:preview-attachment-imgatt");
  expect(app.shows("id:attachment-preview")).toBe(true);
  expect(app.shows("id:attachment-image")).toBe(true);
  expect(app.shows("id:open-attachment-external")).toBe(true);
  expect(app.shows("id:copy-attachment-content")).toBe(false);
});


test("card inspector masks, reveals, and copies card fields", async () => {
  const app = await openMock({ phase: "unlocked", items: [CARD_ITEM] });

  await app.press("id:cipher-row-card1");
  expect(app.shows("id:inspector-card")).toBe(true);
  expect(app.shows("id:inspector-card-number")).toBe(true);
  expect(app.texts()).toContain("•••• •••• •••• 1111");

  await app.press("id:reveal-card-number");
  expect(app.texts()).toContain("4111 1111 1111 1111");

  await app.press("id:copy-card-number");
  expect(app.texts()).toContain("Copied card number to clipboard (clears in 30s).");

  await app.press("id:reveal-cvv");
  expect(app.texts()).toContain("123");
  await app.press("id:copy-cvv");
  expect(app.texts()).toContain("Copied card security code to clipboard (clears in 30s).");

  expect(app.texts()).toContain("05 / 2030");
  await app.press("id:copy-expiration");
  expect(app.texts()).toContain("Copied expiration to clipboard.");
});


test("identity inspector shows fields and copies sensitive numbers", async () => {
  const app = await openMock({ phase: "unlocked", items: [IDENTITY_ITEM] });

  await app.press("id:cipher-row-identity1");
  expect(app.shows("id:inspector-identity")).toBe(true);
  expect(app.texts()).toContain("Ada Lovelace");
  expect(app.texts()).toContain("Analytical Engines");
  expect(app.texts()).toContain("111-22-3333");

  await app.press("id:copy-ssn");
  expect(app.texts()).toContain("Copied SSN to clipboard (clears in 30s).");

  await app.press("id:copy-identity-email");
  expect(app.texts()).toContain("Copied email to clipboard.");
});


test("secure note inspector copies the note body", async () => {
  const app = await openMock({ phase: "unlocked", items: [NOTE_ITEM] });

  await app.press("id:cipher-row-note1");
  expect(app.shows("id:inspector-notes")).toBe(true);
  expect(app.texts()).toContain("code-one\ncode-two");

  await app.press("id:copy-notes");
  expect(app.texts()).toContain("Copied secure note to clipboard (clears in 30s).");
});


test("SSH inspector reveals, copies, and exports the private key", async () => {
  const app = await openMock({ phase: "unlocked", items: [SSH_ITEM] });

  await app.press("id:cipher-row-ssh1");
  expect(app.shows("id:inspector-ssh")).toBe(true);
  expect(app.texts()).toContain("SHA256:abcdefghijklmnop");

  await app.press("id:reveal-private-key");
  expect(app.texts()).toContain(
    "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret-material\n-----END OPENSSH PRIVATE KEY-----",
  );

  await app.press("id:copy-private-key");
  expect(app.texts()).toContain("Copied private key to clipboard (clears in 30s).");

  await app.press("id:export-ssh-key");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
  expect(app.shows("id:ssh-export-panel")).toBe(true);
  await app.press("id:ssh-export-save");
  await app.waitFor("id:ssh-key-modal", { state: "gone" });
  expect(app.texts()).toContain("Exported to ~/.ssh/id_ed25519");
});


test("SSH copy shortcuts and palette actions mirror the plugin", async () => {
  const app = await openMock({ phase: "unlocked", items: [SSH_ITEM] });

  await app.press("id:cipher-row-ssh1");

  // Ctrl+U copies the public key, while Enter copies the private key.
  await app.keyboard.press("mod+u");
  expect(app.texts()).toContain("Copied public key to clipboard.");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("Copied private key to clipboard (clears in 30s).");

  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-copy-private-key")).toBe(true);
  expect(app.shows("id:action-copy-public-key")).toBe(true);
  expect(app.shows("id:action-copy-fingerprint")).toBe(true);
  expect(app.shows("id:action-export-ssh-key")).toBe(true);

  await app.press("id:action-copy-fingerprint");
  expect(app.texts()).toContain("Copied fingerprint to clipboard.");
});


test("timestamps read on the reader's clock", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    lastSync: "2026-03-04T05:06:07Z",
  });

  const stamps = app.texts().filter((text) => text.includes(" GMT"));
  expect(stamps.length).toBe(1);
  expect(stamps[0]).toMatch(/^Synced \d{4}-\d{2}-\d{2} \d{2}:\d{2} GMT[+-]\d+(:\d{2})?$/);

  await app.press("id:cipher-row-login1");
  await app.press("id:open-password-history");
  const hints = app.texts().filter((text) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} GMT[+-]\d/.test(text));
  expect(hints.length).toBe(2);
});


test("TOTP reads as a normal inspector field and SSH primary copy uses the private key", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, SSH_ITEM] });

  await app.press("id:cipher-row-login1");
  expect(app.texts()).toContain("TOTP Code");
  expect(app.texts()).not.toContain("Live TOTP");

  await app.press("id:category-sshKey");
  await app.press("id:cipher-row-ssh1");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("Copied private key to clipboard (clears in 30s).");
});


test("SSH quick actions live on the SSH tab, not the search header", async () => {
  const app = await openMock({ phase: "unlocked", items: [SSH_ITEM] });

  expect(app.shows("id:open-ssh-key")).toBe(false);
  await app.press("id:category-sshKey");
  expect(app.shows("id:open-ssh-key")).toBe(true);
  expect(app.shows("id:import-ssh-key")).toBe(true);
});


// ---------------------------------------------------------------------------
// SSH key modal
// ---------------------------------------------------------------------------

test("SSH key modal previews, reveals, copies, and saves a generated key", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-sshKey");
  await app.press("id:open-ssh-key");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
  expect(app.shows("id:ssh-create-panel")).toBe(true);
  expect(app.shows("id:ssh-algorithm-ed25519")).toBe(true);
  expect(app.shows("id:ssh-algorithm-rsa-2048")).toBe(true);
  expect(app.shows("id:ssh-algorithm-ecdsa-p256")).toBe(true);

  await app.press("id:ssh-preview");
  expect(app.shows("id:ssh-key-preview")).toBe(true);
  expect(app.texts()).toContain("Ready");

  await app.press("id:ssh-reveal-private");
  expect(app.texts().join("\n")).toContain("-----BEGIN OPENSSH PRIVATE KEY-----");

  await app.press("id:ssh-copy-public-key");
  expect(app.texts()).toContain("Copied public key to clipboard.");

  await app.press("id:ssh-save");
  await app.waitFor("id:ssh-key-modal", { state: "gone" });
  expect(app.texts()).toContain("Saved SSH key to the vault.");
});


test("SSH key modal rejects an invalid imported key and hides mode switcher buttons", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-sshKey");
  expect(app.shows("id:import-ssh-key")).toBe(true);
  expect(app.shows("id:open-ssh-key")).toBe(true);

  await app.press("id:import-ssh-key");
  expect(app.shows("id:ssh-mode-create")).toBe(false);
  expect(app.shows("id:ssh-mode-import")).toBe(false);
  expect(app.shows("id:ssh-mode-export")).toBe(false);
  expect(app.shows("id:ssh-private-key-input")).toBe(true);
  expect(app.enabled("id:ssh-save")).toBe(false);

  await app.type("id:ssh-private-key-input", "not a private key");
  expect(app.enabled("id:ssh-save")).toBe(true);

  await app.press("id:ssh-preview");
  expect(app.shows("id:ssh-key-preview")).toBe(true);
  expect(app.texts()).toContain("Failed");

  await app.press("id:ssh-save");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
  await app.waitFor(`text:Could not prepare the SSH key.`);
  expect(app.shows("id:ssh-save-error")).toBe(true);
  expect(app.texts().join("\n")).toContain("Unable to parse OpenSSH private key");
});


test("SSH key modal imports a key file and picks an export directory", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, SSH_ITEM] });

  await app.press("id:category-sshKey");
  await app.press("id:import-ssh-key");
  await app.press("id:ssh-import-browse");
  expect(app.value("id:ssh-private-key-input")).toContain("BEGIN OPENSSH PRIVATE KEY");
  await app.keyboard.press("escape");

  await app.press("id:cipher-row-ssh1");
  await app.keyboard.press("mod+e");
  await app.waitFor("id:ssh-export-panel");
  expect(app.shows("id:ssh-mode-create")).toBe(false);
  expect(app.shows("id:ssh-mode-import")).toBe(false);
  expect(app.shows("id:ssh-mode-export")).toBe(false);
  expect(app.value("id:ssh-export-dir")).toBe("~/.ssh");
  await app.press("id:ssh-export-dir-browse");
  expect(app.value("id:ssh-export-dir")).toBe("/tmp/omawarden-mock/folder");
});


// ---------------------------------------------------------------------------
// SSH approval
// ---------------------------------------------------------------------------

test("SSH approval shows forwarded warnings and resolves a request", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [SSH_ITEM],
    sshPrompt: {
      id: 42,
      title: "Sign a Git commit?",
      action: "SSH login as git@github.com",
      keyName: "GitHub",
      fingerprint: "SHA256:abcdefghijklmnop",
      client: "git (ssh)",
      command: "git push origin main",
      forwarded: true,
      remembered: false,
      remaining: 2,
    },
  });

  expect(app.shows("id:ssh-approval-modal")).toBe(true);
  expect(app.shows("id:ssh-forwarded-warning")).toBe(true);
  expect(app.texts()).toContain("Sign a Git commit?");
  expect(app.texts()).toContain("2 more requests queued.");

  await app.press("id:ssh-approve");
  expect(app.shows("id:ssh-approval-modal")).toBe(false);
  expect(app.texts()).toContain("SSH request approved.");
});


test("SSH approval denies a request and handles a summon payload", async () => {
  const app = await openMock(
    { phase: "locked" },
    { payload: { view: "ssh-approval", id: 7 } },
  );

  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.shows("id:ssh-approval-modal")).toBe(true);

  await app.press("id:ssh-deny");
  expect(app.shows("id:ssh-approval-modal")).toBe(false);
  expect(app.texts()).toContain("SSH request denied.");
});


// ---------------------------------------------------------------------------
// SSH key vault write (create → save → reveal)
// ---------------------------------------------------------------------------

// Locks the end-to-end type-5 path: create an SSH key, save it to the vault,
// reopen its inspector, reveal the private key, and assert the revealed
// private key is non-empty and matches the preview's private key.
test("SSH key saves to the vault and its inspector reveals the saved private key", async () => {
  // Start with an empty SSH key category so the row can only come from the
  // save path itself.
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:category-sshKey");
  await app.press("id:open-ssh-key");
  expect(app.shows("id:ssh-key-modal")).toBe(true);
  expect(app.shows("id:ssh-create-panel")).toBe(true);
  expect(app.shows("id:ssh-mode-create")).toBe(false);
  await app.keyboard.press("escape");

  // Import a real OpenSSH key so the preview carries parseable material.
  await app.press("id:import-ssh-key");
  await app.paste("id:ssh-private-key-input", { text: IMPORTED_SSH_KEY_PEM });
  expect(app.value("id:ssh-private-key-input")).toBe(IMPORTED_SSH_KEY_PEM);

  await app.press("id:ssh-preview");
  expect(app.shows("id:ssh-key-preview")).toBe(true);
  expect(app.texts()).toContain("Ready");

  // The preview's private key is the material we will later compare against.
  await app.press("id:ssh-reveal-private");
  const previewPrivateKey = app
    .texts()
    .find((text) => text.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----"));
  expect(previewPrivateKey).toBeTruthy();
  expect(previewPrivateKey).toBe(IMPORTED_SSH_KEY_PEM);

  // Save the key to the vault. The mock adapter answers ssh_key_create_v2 with
  // a receipt and "Saved SSH key to the vault.", then the modal closes.
  await app.press("id:ssh-save");
  await app.waitFor("id:ssh-key-modal", { state: "gone" });
  expect(app.texts()).toContain("Saved SSH key to the vault.");

  // The saved key shows up in the SSH key category without another query and
  // opens its inspector.
  expect(app.shows("id:category-sshKey")).toBe(true);
  await app.press("id:cipher-row-mock-ssh-item");
  expect(app.shows("id:inspector-ssh")).toBe(true);

  // Reveal the private key and assert it is non-empty and matches the preview.
  await app.press("id:reveal-private-key");
  const revealedPrivateKey = app
    .texts()
    .find((text) => text.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----"));
  expect(revealedPrivateKey).toBeTruthy();
  expect(revealedPrivateKey).toBe(previewPrivateKey);
});


test("attachments support upload and confirmed delete and hide when capabilities are absent", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });
  await app.press("id:cipher-row-login1");
  expect(app.shows("id:attachment-upload-btn")).toBe(true);
  expect(app.shows("id:delete-attachment-att1")).toBe(true);

  // Upload via mock file picker
  await app.press("id:attachment-upload-btn");
  await app.waitFor("text:Attachments (2)");

  // Delete with confirmation
  await app.press("id:delete-attachment-att1");
  await app.waitFor("id:attachment-delete-confirm-box");
  await app.press("id:attachment-delete-confirm");
  await app.waitFor("text:Attachments (1)");

  // Absent capabilities hide upload and delete entries
  const restricted = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await restricted.press("id:cipher-row-login1");
  expect(restricted.shows("id:attachment-upload-btn")).toBe(false);
  expect(restricted.shows("id:delete-attachment-att1")).toBe(false);
});

test("attachment preview and download fail closed with upgrade guidance when attachment_download capability is absent", async () => {
  const previewRestricted = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await previewRestricted.press("id:cipher-row-login1");
  await previewRestricted.press("id:preview-attachment-att1");
  expect(previewRestricted.shows("id:attachment-preview")).toBe(false);
  expect(
    previewRestricted
      .texts()
      .some(
        (text) =>
          text.includes("attachment_download") &&
          text.includes("Settings → Engine"),
      ),
  ).toBe(true);

  const downloadRestricted = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await downloadRestricted.press("id:cipher-row-login1");
  await downloadRestricted.press("id:download-attachment-att1");
  expect(
    downloadRestricted
      .texts()
      .some(
        (text) =>
          text.includes("attachment_download") &&
          text.includes("Settings → Engine"),
      ),
  ).toBe(true);
});

