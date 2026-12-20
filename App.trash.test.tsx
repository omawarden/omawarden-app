import { expect, test } from "nsh/test";
import { OmawardenBridge } from "omawarden-app/native";
import { formatLocalDateTime } from "./store/DateTime";
import {
  CARD_ITEM,
  LOGIN_ITEM,
  MAIL_ITEM,
  OLDER_TRASHED_ITEM,
  REPROMPT_ITEM,
  SSH_ITEM,
  TRASHED_ITEM,
  TRASH_ITEMS,
  VAULT_ITEMS,
  openExpanded,
  openMock,
  openMockWithClock,
} from "./test/headlessHelpers";

test("the Trash entry appears in the Scope dropdown and lists only trashed items", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, ...TRASH_ITEMS],
  });

  // The workspace mounts with the active vault.
  expect(app.shows("id:vault-workspace")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  expect(app.shows("id:cipher-row-trashed2")).toBe(false);

  // Open the scope dropdown; the Trash row is below the org rows, after a divider.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  expect(app.shows("id:scope-trash")).toBe(true);
  expect(app.shows("id:scope-divider")).toBe(true);

  // The Trash row shows no count before the first load: the next text belongs
  // to the folder column, not to the row.
  const textsBefore = app.texts();
  const trashIdx = textsBefore.findIndex((t) => t.trim() === "Trash");
  expect(trashIdx).toBeGreaterThanOrEqual(0);
  expect(/^\d+$/.test((textsBefore[trashIdx + 1] ?? "").trim())).toBe(false);

  // Open the Trash — it loads once.
  await app.press("id:scope-trash");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  expect(app.texts()).toContain("Trash");

  // Only trashed items are listed; active ones are absent.
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-row-trashed2")).toBe(true);
  expect(app.shows("id:cipher-row-trashed3")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  expect(app.shows("id:cipher-row-card1")).toBe(false);

  // Newest deletion first: trashed3 (Feb 1) then trashed1 (Jan 15) then trashed2 (Jan 1).
  const afterOpen = app.texts();
  const idx3 = afterOpen.findIndex((t) => t === "Old Notes");
  const idx1 = afterOpen.findIndex((t) => t === "Old GitHub");
  const idx2 = afterOpen.findIndex((t) => t === "Ancient Login");
  expect(idx3).toBeLessThan(idx1);
  expect(idx1).toBeLessThan(idx2);

  // The Trash row reports its count after the first load.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  const textsLoaded = app.texts();
  const loadedIdx = textsLoaded.findIndex((t) => t.trim() === "Trash");
  expect(textsLoaded[loadedIdx + 1]).toBe("3");
  await app.press("id:scope-trigger");

  // Category tabs filter the Trash locally.
  await app.press("id:category-secureNote");
  expect(app.shows("id:cipher-row-trashed3")).toBe(true);
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  expect(app.shows("id:cipher-row-trashed2")).toBe(false);

  await app.press("id:category-all");

  // Search filters the Trash locally.
  await app.type("id:vault-search", "github");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-row-trashed2")).toBe(false);

  await app.clear("id:vault-search");
  expect(app.shows("id:cipher-row-trashed2")).toBe(true);
});


test("the Trash inspector keeps the deletion provenance", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");

  // Inspector shows title, category, deletion time, folder, organization.
  expect(app.texts()).toContain("Old GitHub");
  expect(app.texts()).toContain("Login");
  expect(app.texts()).toContain("Work");
  expect(app.texts()).toContain("Acme");
  expect(app.shows("id:trash-deleted-at")).toBe(true);

  // The Trash notice and its own actions sit above the read-only fields.
  expect(app.texts().join(" ")).toContain("This item is in the Trash");
  expect(app.shows("id:trash-restore")).toBe(true);
  expect(app.shows("id:trash-delete-permanent")).toBe(true);
});


test("an active row has no deletedAt and a trashed row has it", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  // The bridge's row DTO omits the key outright on active rows (skip_none),
  // while every Trash row carries it.
  const emptyFilter = { search: "", category: "all" as const, scopeId: null, folderId: null };
  const active = OmawardenBridge.queryVault(emptyFilter);
  expect(active.allItems.some((row) => "deletedAt" in row)).toBe(false);
  const trash = OmawardenBridge.queryTrash(emptyFilter);
  expect(trash.allItems.length).toBe(1);
  expect("deletedAt" in trash.allItems[0]).toBe(true);
  expect(trash.allItems[0].deletedAt).toBe("2026-01-15T10:30:00Z");

  // The list badge and the inspector both format the deletion time.
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  expect(app.texts()).toContain(formatLocalDateTime("2026-01-15T10:30:00Z"));
  expect(app.shows("id:trash-deleted-at")).toBe(true);
});


test("no Trash request on boot, unlock, tick, or active-vault search", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  // Boot + unlock happened via openMockWithClock; no Trash request yet.
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  // Active-vault search does not trigger Trash.
  await app.type("id:vault-search", "git");
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  await app.clear("id:vault-search");
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  // Category change does not trigger Trash.
  await app.press("id:category-card");
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);
  await app.press("id:category-all");
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  // Daemon tick does not trigger Trash.
  await app.wait(2500);
  expect(OmawardenBridge.mockTrashQueries()).toBe(0);

  // Only opening the Trash triggers the request.
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);

  // Re-opening reuses the loaded list: no new request.
  await app.press("id:scope-trigger");
  await app.press("id:scope-all");
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);
});


test("sync while the Trash is open reloads the Trash", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);

  // Trigger a sync via the action palette.
  await app.keyboard.press("mod+k");
  expect(app.shows("id:action-palette-modal")).toBe(true);
  await app.press("id:action-sync");
  expect(app.shows("id:action-palette-modal")).toBe(false);
  await app.waitFor(`text:Vault synchronized.`);

  // Trash was re-read on sync.
  expect(OmawardenBridge.mockTrashQueries()).toBe(2);
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
});


test("scope and folder controls are hidden in the Trash", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  // In the active view the dropdown shows both the scope and folder columns.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  expect(app.shows("id:scope-personal")).toBe(true);
  expect(app.shows("id:scope-folder-all")).toBe(true);

  await app.press("id:scope-trash");

  // In the Trash the folder column and the filter hint are gone. The scope
  // rows stay: they are the way back to the active vault.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  expect(app.shows("id:scope-trash")).toBe(true);
  expect(app.shows("id:scope-personal")).toBe(true);
  expect(app.shows("id:scope-folder-all")).toBe(false);
  expect(app.texts()).not.toContain("Folders");
  expect(app.texts()).not.toContain(
    "Scope filters apply together with the category tabs and the search text.",
  );

  // The scope trigger labels the view as Trash.
  expect(app.texts()).toContain("Scope: Trash");

  // Picking a scope leaves the Trash instead of narrowing it.
  await app.press("id:scope-all");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
});


test("Trash empty states distinguish empty from no matches", async () => {
  // No trashed items at all.
  const emptyApp = await openMock({ phase: "unlocked", items: VAULT_ITEMS });
  await emptyApp.press("id:scope-trigger");
  await emptyApp.press("id:scope-trash");
  expect(emptyApp.texts()).toContain("The Trash is empty.");

  // Some trashed items, but search matches none.
  const searchApp = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });
  await searchApp.press("id:scope-trigger");
  await searchApp.press("id:scope-trash");
  await searchApp.type("id:vault-search", "nomatch");
  expect(searchApp.texts()).toContain("No trashed items match this search.");
});


test("restoring from the Trash removes the row, keeps the view, and toasts", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  expect(app.shows("id:trash-restore")).toBe(true);

  // One press, no confirmation dialog.
  await app.press("id:trash-restore");
  expect(app.shows("id:cipher-delete-modal")).toBe(false);
  await app.waitFor(`text:Restored "Old GitHub".`);
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);

  // The user stays in the Trash; its rows were re-read after the mutation.
  expect(app.texts()).toContain("Scope: Trash");
  expect(app.texts()).toContain("The Trash is empty.");
  expect(OmawardenBridge.mockTrashQueries()).toBe(2);

  // The restored cipher is in the active list on the way back.
  await app.press("id:scope-trigger");
  await app.press("id:scope-all");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(true);
});


test("restoring keeps the selection inside the remaining Trash rows", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM, OLDER_TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  // Newest deletion first, so trashed2 is the second row.
  await app.press("id:cipher-row-trashed2");
  expect(app.shows("id:trash-inspector")).toBe(true);

  await app.press("id:trash-restore");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  await app.waitFor("id:cipher-row-trashed2", { state: "gone" });
  // The clamped selection still inspects a Trash row, not the empty state.
  expect(app.shows("id:trash-inspector")).toBe(true);
  expect(app.texts()).toContain("Scope: Trash");
});


test("a failed restore shows the daemon error and leaves the row in place", async () => {
  const error = "Server rejected restore (HTTP 403): denied";
  const app = await openMock({
    phase: "unlocked",
    trashMutationError: error,
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  await app.press("id:trash-restore");

  await app.waitFor(`text:${error}`);
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.texts()).toContain("Scope: Trash");
  // A failure does not invalidate or re-read the loaded Trash list.
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);
});


test("restore is not reachable from the active vault", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });
  await app.press("id:cipher-row-login1");

  expect(app.shows("id:trash-restore")).toBe(false);
  // The active inspector still offers its own edit and soft-delete actions.
  expect(app.shows("id:edit-cipher")).toBe(true);
  expect(app.shows("id:delete-cipher")).toBe(true);
});


test("Trash inspector shows Delete Permanently and opens permanent modal", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  expect(app.shows("id:trash-delete-permanent")).toBe(true);

  await app.press("id:trash-delete-permanent");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  // Permanent modal title and body strings (issue #41 acceptance).
  expect(app.texts()).toContain("Permanently Delete?");
  expect(app.texts()).toContain("This cannot be undone.");
  expect(app.texts()).toContain("Delete Permanently");
  // Cancel keeps the row and sends no request.
  await app.press("id:cipher-delete-cancel");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-delete-modal")).toBe(false);
});


test("confirming permanent delete purges the row and keeps the Trash open", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM, OLDER_TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  await app.press("id:trash-delete-permanent");

  // Confirm the permanent delete.
  await app.press("id:cipher-delete-confirm");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  // Newest deletion first, so trashed2 is still there and becomes the first row.
  expect(app.shows("id:cipher-row-trashed2")).toBe(true);
  expect(app.texts()).toContain("Scope: Trash");
  // The purge re-reads the Trash list.
  expect(OmawardenBridge.mockTrashQueries()).toBe(2);
});


test("a failed permanent delete shows the daemon error and leaves the row in place", async () => {
  const error = "Server rejected purge (HTTP 403): denied";
  const app = await openMock({
    phase: "unlocked",
    trashMutationError: error,
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  await app.press("id:trash-delete-permanent");
  await app.press("id:cipher-delete-confirm");

  await app.waitFor(`text:${error}`);
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.texts()).toContain("Scope: Trash");
  // A failure does not invalidate or re-read the loaded Trash list.
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);
});


test("a permanent delete shows a loading state before the purge finishes", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  await app.press("id:trash-delete-permanent");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);

  // The purge is a blocking daemon call, so it must not run before the press
  // paints: the modal stays up with a disabled confirm that says it is working.
  await app.press("id:cipher-delete-confirm");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  expect(app.enabled("id:cipher-delete-confirm")).toBe(false);
  expect(app.texts()).toContain("Deleting…");

  // Once the deferred work runs, the modal closes and the row is gone.
  await app.wait(100);
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
});


test("active vault delete stays soft and never reaches permanent mode", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, MAIL_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.press("id:delete-cipher");
  expect(app.shows("id:cipher-delete-modal")).toBe(true);
  // Soft-delete copy.
  expect(app.texts()).toContain("The item can be restored from the trash.");
  expect(app.texts()).toContain("Delete");
  expect(app.texts()).not.toContain("Permanently Delete?");
  expect(app.texts()).not.toContain("This cannot be undone.");
  expect(app.texts()).not.toContain("Delete Permanently");

  // Confirm soft delete.
  await app.press("id:cipher-delete-confirm");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  // The item is in the Trash now.
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
});


test("the Trash inspector shows the cipher's fields read-only", async () => {
  const trashed = {
    ...TRASHED_ITEM,
    notes: "Recovery codes",
    fields: [{ name: "API Token", value: "token-abc-123", kind: "hidden" }],
  };
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM, trashed] });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");

  // The cipher's own fields arrive with the Trash read, masked at first.
  expect(app.texts()).toContain("octocat");
  expect(app.texts()).toContain("Recovery codes");
  expect(app.shows("id:inspector-password")).toBe(true);
  expect(app.texts()).not.toContain("hunter2");

  // Reveal is allowed...
  await app.press("id:reveal-password");
  expect(app.texts()).toContain("hunter2");

  // ...but nothing can leave the inspector.
  for (const id of [
    "copy-password",
    "copy-username",
    "copy-notes",
    "copy-field-0",
    "edit-cipher",
    "delete-cipher",
    "toggle-favorite",
  ]) {
    expect(app.shows(`id:${id}`)).toBe(false);
  }

  // The Trash's own actions stay.
  expect(app.shows("id:trash-restore")).toBe(true);
  expect(app.shows("id:trash-delete-permanent")).toBe(true);
});


test("the Trash inspector gates reveal on the cipher's re-prompt", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [{ ...REPROMPT_ITEM, deletedAt: "2026-01-15T10:30:00Z" }],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-secure1");

  expect(app.shows("id:inspector-reprompt")).toBe(true);
  expect(app.texts()).toContain("••• •••");
  expect(app.texts()).not.toContain("hunter2");

  await app.press("id:reveal-password");
  expect(app.shows("id:reprompt-modal")).toBe(true);

  await app.type("id:reprompt-password", "correct horse battery staple");
  await app.press("id:reprompt-submit");
  expect(app.shows("id:reprompt-modal")).toBe(false);
  expect(app.texts()).toContain("hunter2");
});


test("a trashed TOTP ticks without re-reading the Trash", async () => {
  const app = await openMockWithClock({
    phase: "unlocked",
    items: [
      {
        ...TRASHED_ITEM,
        totp: "JBSWY3DPEHPK3PXP",
        totpRemaining: 2,
        totpPeriod: 30,
      },
    ],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");
  expect(app.shows("id:inspector-totp")).toBe(true);
  expect(app.texts()).toContain("2s");

  await app.wait(1000);
  expect(app.texts()).toContain("1s");

  await app.wait(1000);
  expect(app.texts()).toContain("30s");

  // The code is computed from the seed the list carried.
  expect(OmawardenBridge.mockTrashQueries()).toBe(1);
});


test("trashed attachments and SSH keys are listed without an extract path", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [
      LOGIN_ITEM,
      {
        ...TRASHED_ITEM,
        attachments: [{ id: "att7", filename: "codes.txt", size: 128 }],
        passwordHistory: [{ password: "older-password", changedAt: "2025-06-01" }],
      },
      { ...SSH_ITEM, deletedAt: "2026-02-01T00:00:00Z" },
    ],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashed1");

  expect(app.texts()).toContain("codes.txt");
  expect(app.shows("id:download-attachment-att7")).toBe(false);
  expect(app.shows("id:preview-attachment-att7")).toBe(false);
  expect(app.shows("id:open-password-history")).toBe(false);

  await app.press("id:cipher-row-ssh1");
  expect(app.texts()).toContain("SHA256:abcdefghijklmnop");
  expect(app.texts()).toContain("••••••••");
  expect(app.shows("id:export-ssh-key")).toBe(false);
  expect(app.shows("id:copy-public-key")).toBe(false);
  expect(app.shows("id:reveal-private-key")).toBe(true);

  await app.press("id:reveal-private-key");
  expect(app.texts()).toContain("-----BEGIN OPENSSH PRIVATE KEY-----\nsecret-material\n-----END OPENSSH PRIVATE KEY-----");
});


test("the Trash masks a card like the active inspector", async () => {
  const app = await openMock({
    phase: "unlocked",
    items: [{ ...CARD_ITEM, id: "trashcard", deletedAt: "2026-01-15T10:30:00Z" }],
  });

  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:cipher-row-trashcard");

  expect(app.shows("id:inspector-card-number")).toBe(true);
  expect(app.texts()).toContain("•••• •••• •••• 1111");
  expect(app.shows("id:copy-card-number")).toBe(false);

  await app.press("id:reveal-card-number");
  expect(app.texts()).toContain("4111 1111 1111 1111");
});


test("Ctrl+D soft-deletes in active vault and opens permanent-delete confirmation in Trash", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [
      LOGIN_ITEM,
      {
        ...SSH_ITEM,
        deletedAt: "2026-11-10T00:00:00Z",
      },
    ],
  });

  // Active vault: Ctrl+D opens soft-delete modal.
  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+d");
  await app.waitFor("id:cipher-delete-modal");
  expect(app.texts().some((t) => t.toLowerCase().includes("trash"))).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });

  // Trash: Ctrl+D opens permanent-delete confirmation modal (never immediate purge).
  await app.press("id:nav-trash");
  await app.waitFor("id:cipher-row-ssh1");
  await app.press("id:cipher-row-ssh1");
  await app.keyboard.press("mod+d");
  await app.waitFor("id:cipher-delete-modal");
  expect(app.shows("id:cipher-row-ssh1")).toBe(true);
  await app.press("id:cipher-delete-confirm");
  await app.waitFor("id:cipher-delete-modal", { state: "gone" });
  expect(app.shows("id:cipher-row-ssh1")).toBe(false);
});

