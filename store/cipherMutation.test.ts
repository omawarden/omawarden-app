import { expect, test } from "nsh/test";
import { OmawardenBridge, type CipherMutationOutcomeView } from "omawarden-app/native";
import { LOGIN_ITEM, MAIL_ITEM } from "../test/headlessHelpers";
import * as store from "./appStore";

const tick = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const UPDATED_AT = "2026-02-01T00:00:00.000Z";
const NEEDS_SYNC = "Sync the vault before editing this item again.";

async function withSelectedLogin(work: () => Promise<void>): Promise<void> {
  const { inspectCipher, mutateCipher } = OmawardenBridge;
  const snapshot = store.snapshot();
  const rows = store.rawItems();
  const inspector = store.inspector();
  const selectedIndex = store.selectedIndex();
  try {
    const next = OmawardenBridge.configureMockState(JSON.stringify({
      phase: "unlocked",
      items: [{ ...LOGIN_ITEM, title: "Work Login" }, MAIL_ITEM],
    }));
    store.snapshot.set(next);
    store.rawItems.set(next.allItems ?? next.items);
    store.selectCipher(0);
    expect(store.inspector()?.id).toBe("login1");
    await work();
  } finally {
    store.confirmCipherFormDiscard();
    store.dismissToast();
    OmawardenBridge.inspectCipher = inspectCipher;
    OmawardenBridge.mutateCipher = mutateCipher;
    OmawardenBridge.setMockMode(false);
    store.snapshot.set(snapshot);
    store.rawItems.set(rows);
    store.inspector.set(inspector);
    store.selectedIndex.set(selectedIndex);
  }
}

for (const outcome of ["saved", "saved_needs_sync", "unknown"] as const) {
  test(`a favorite ${outcome} refreshes the selected inspector`, async () => {
    await withSelectedLogin(async () => {
      const { inspectCipher } = OmawardenBridge;
      let submitted: Parameters<typeof OmawardenBridge.mutateCipher>[0] | null = null;
      const needsSync = outcome !== "saved";
      OmawardenBridge.mutateCipher = (input, id): CipherMutationOutcomeView => {
        submitted = input;
        return {
          ok: outcome !== "unknown",
          outcome,
          id: id ?? null,
          name: null,
          revisionDate: needsSync ? null : UPDATED_AT,
          error: outcome === "unknown" ? "The save result is unknown." : null,
        };
      };
      OmawardenBridge.inspectCipher = (id, reveal) => {
        const detail = inspectCipher(id, reveal);
        return submitted ? {
          ...detail,
          metadata: { ...detail.metadata, updatedAt: UPDATED_AT },
          canEdit: !needsSync,
          error: needsSync ? NEEDS_SYNC : null,
        } : detail;
      };

      store.toggleFavorite();
      expect(store.selectedCipher()?.favorite).toBe(false);
      await tick(100);
      expect(submitted).toEqual({ cipherType: "login", favorite: false });
      if (needsSync) {
        expect(store.inspector()?.canEdit).toBe(false);
        expect(store.inspector()?.error).toBe(NEEDS_SYNC);
        expect(store.toast()?.message).toContain(
          outcome === "unknown" ? "The save result is unknown." : NEEDS_SYNC,
        );
      } else {
        store.openCipherEdit();
        expect(store.cipherFormBaseline()?.expectedRevision).toBe(UPDATED_AT);
      }
    });
  });
}

for (const ok of [true, false]) {
  test(`a ${ok ? "saved" : "rejected"} favorite leaves the new selection alone`, async () => {
    await withSelectedLogin(async () => {
      const { inspectCipher } = OmawardenBridge;
      const inspections: string[] = [];
      OmawardenBridge.inspectCipher = (id, reveal) => {
        inspections.push(id);
        return inspectCipher(id, reveal);
      };
      OmawardenBridge.mutateCipher = (_input, id) => ({
        ok,
        outcome: ok ? "saved" : "",
        id: id ?? null,
        name: null,
        revisionDate: ok ? UPDATED_AT : null,
        error: ok ? null : "Favorite failed.",
      });
      store.toggleFavorite();
      // The optimistic unfavorite put Personal Mail above Work Login.
      store.selectCipher(0);
      await tick(100);
      expect(store.rawItems().find((row) => row.id === "login1")?.favorite).toBe(!ok);
      expect(store.selectedCipher()?.id).toBe("login2");
      expect(store.inspector()?.id).toBe("login2");
      expect(inspections).toEqual(["login2"]);
    });
  });
}

test("an unknown edit keeps the draft and exposes the sync requirement after discard", async () => {
  await withSelectedLogin(async () => {
    const { inspectCipher } = OmawardenBridge;
    let submitted = false;
    OmawardenBridge.mutateCipher = (_input, id) => {
      submitted = true;
      return {
        ok: false, outcome: "unknown", id: id ?? null, name: null, revisionDate: null,
        error: "The save result is unknown.",
      };
    };
    OmawardenBridge.inspectCipher = (id, reveal) => {
      const detail = inspectCipher(id, reveal);
      return submitted ? { ...detail, canEdit: false, error: NEEDS_SYNC } : detail;
    };
    store.openCipherEdit();
    store.updateCipherDraft({ username: "edited-user" });
    store.submitCipherFormDraft();
    await tick(100);
    expect(store.cipherFormOutcome()?.outcome).toBe("unknown");
    expect(store.cipherForm()?.username).toBe("edited-user");
    store.cancelCipherForm();
    expect(store.cipherFormDiscardConfirm()).toBe(true);
    store.confirmCipherFormDiscard();
    expect(store.cipherForm()).toBe(null);
    expect(store.inspector()?.canEdit).toBe(false);
    expect(store.inspector()?.error).toBe(NEEDS_SYNC);
  });
});
