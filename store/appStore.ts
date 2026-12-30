import { computed, fontScale, host, signal, untracked, type ViewRef, windowSize } from "nsh";
import {
  OmawardenBridge,
  type AppPhase,
  type AuthActionInput,
  type CategoryCountsView,
  type CipherMutationInput,
  type CipherMutationOutcomeView,
  type CipherRowView,
  type CipherTargetCandidateView,
  type CopyOutcomeView,
  type CustomFieldInput,
  type DaemonCandidateView,
  type DaemonSourceMode,
  type DaemonSourceView,
  type DaemonTickView,
  type DependencyStatusView,
  type GeneratedSecretView,
  type FolderOptionView,
  type ScopeOptionView,
  type HealthSnapshotView,
  type InspectorView,
  type ItemCategory,
  type PasswordGenInput,
  type PassphraseGenInput,
  type RevealStateInput,
  type SettingsSnapshotView,
  type SettingsUpdateInput,
  type SettingsView,
  type SshKeyMode,
  type SshKeyPreviewView,
  type SshKeySaveInput,
  type ThemeAppearance,
  type UiPrefsView,
  type UpdateStatusView,
  type VaultFilterInput,
  type VaultImportOutcomeView,
  type VaultSnapshotView,
} from "omawarden-app/native";
import {
  GENERATOR_LABEL_WIDTH,
  INPUT_MIN_HEIGHT,
  LABEL_GUTTER_WIDTH,
  OTP_CELL_HEIGHT,
  OTP_CELL_WIDTH,
  SEARCH_CONTROL_HEIGHT,
  SIDEBAR_GROUP_HEADER_HEIGHT,
  WIDE_INPUT_WIDTH,
  itemListWidth,
  scaleLength,
  sidebarForcedCollapsed,
} from "../theme/layout";
import {
  mergePalette,
  paletteFor,
  type ThemePalette,
  type ThemePaletteOverrides,
} from "../theme/palette";
import { scaleType, type TypeScale } from "../theme/typeScale";
import { clearAuthSecrets, clearTwoFactorCodes, serverPanelOpen } from "./authForm";
import {
  blurCipherFields,
  blurCipherPassword,
  cipherFieldKeys,
  focusCipherField,
  focusCipherPassword,
  focusedCipherField,
  markCipherFieldFocus,
  resetCipherFields,
} from "./cipherFormFocus";
import { buildDiagnosticReport } from "./diagnosticReport";
import {
  createKeyPoller,
  FIDO2_PROVIDER_ID,
  type Fido2Status,
  keyPrompt,
  parseFido2Status,
} from "./fido2";

export type ModalKind =
  | "none"
  | "actionPalette"
  | "typePicker"
  | "cipherDelete"
  | "cipherResolve"
  | "generator"
  | "sshKey"
  | "passwordHistory"
  | "settings"
  | "releaseNotes"
  | "reprompt";

export type ToastKind = "success" | "error" | "info";

export interface ToastState {
  message: string;
  kind: ToastKind;
}

export interface MockParams {
  mock?: boolean;
  mockState?: Record<string, unknown>;
  payload?: Record<string, unknown>;
}

const EMPTY_COUNTS = {
  all: 0,
  logins: 0,
  cards: 0,
  identities: 0,
  secureNotes: 0,
  sshKeys: 0,
};

function emptySnapshot(phase: AppPhase): VaultSnapshotView {
  return {
    phase,
    email: "",
    serverUrl: "",
    identityUrl: null,
    quickUnlockReady: false,
    unlocked: phase === "unlocked",
    syncing: false,
    twoFactor: null,
    error: null,
    items: [],
    allItems: [],
    totalCount: 0,
    categoryCounts: { ...EMPTY_COUNTS },
    scopes: [],
    folders: [],
    activeScope: "all",
    activeFolder: null,
    search: "",
    category: "all",
    lastSync: null,
    selectedCipherId: null,
    sshPrompt: null,
    engineVersion: null,
  };
}

function defaultReveal(): RevealStateInput {
  return {
    revealPassword: false,
    revealCardNumber: false,
    revealCvv: false,
    revealPrivateKey: false,
    revealFields: [],
  };
}

// ---------------------------------------------------------------------------
// Signals
// ---------------------------------------------------------------------------

export const snapshot = signal<VaultSnapshotView>(emptySnapshot("login"));
export const rawItems = signal<CipherRowView[]>([]);
/**
 * Which vault the list shows. The Trash is a view, not an `ItemCategory`, so
 * the category tabs keep their meaning inside it.
 */
export type VaultView = "active" | "trash";
export const vaultView = signal<VaultView>("active");
/**
 * The loaded Trash rows, or null until the first open of the session.
 *
 * The Trash is read on demand and kept here, never in `rawItems`: the active
 * vault's cache stays active-only, and a cold path cannot reach a trashed row.
 */
export const trashItems = signal<CipherRowView[] | null>(null);
/**
 * Whether a Trash mutation changed the active rows while the Trash was open.
 *
 * A restore or purge does not re-read the active vault from inside the Trash:
 * the refresh happens once on the way back, so the view keeps its own row
 * source and no cold path gains an extra request.
 */
let activeRowsStale = false;
export const phase = computed<AppPhase>(() => snapshot().phase);
export const sshPrompt = computed(() => snapshot().sshPrompt);
export const dependencies = signal<DependencyStatusView | null>(null);
export const keychainUnlocking = signal(false);
export const keychainUnlockPassword = signal("");
/** Which daemon executable the app launches, and how it resolved. */
export const daemonSource = signal<DaemonSourceView | null>(null);
/** Every daemon binary the app could launch, refreshed when the tab opens. */
export const daemonCandidates = signal<DaemonCandidateView[]>([]);
export const inspector = signal<InspectorView | null>(null);
export const settings = signal<SettingsSnapshotView | null>(null);
export const settingsDraft = signal<SettingsUpdateInput>({});
/** Whether **Quick Unlock** is enabled in the saved settings. */
export const quickUnlockEnabled = computed<boolean>(() => settings()?.config.quickUnlock === true);
export const updateStatus = signal<UpdateStatusView | null>(null);
export const sshPreview = signal<SshKeyPreviewView | null>(null);
/** The daemon's reason for a failed SSH save, shown inside the modal. */
export const sshSaveError = signal<string | null>(null);
export const generatedSecret = signal<GeneratedSecretView | null>(null);
export const health = signal<HealthSnapshotView | null>(null);
export const attachmentPreview = signal<{
  filename: string;
  text: string;
  path: string;
  dataUrl: string;
  isImage: boolean;
} | null>(null);
export const toast = signal<ToastState | null>(null);
export const theme = signal<ThemeAppearance>("dark");
export const themeOverrides = signal<ThemePaletteOverrides>({});
export const activeModal = signal<ModalKind>("none");
export const reveal = signal<RevealStateInput>(defaultReveal());
export const selectedIndex = signal(0);
export const selectedProvider = signal(0);
/**
 * The login screen's own step. The engine's `phase` stays the truth about the
 * session; this only says which half of the login the screen shows, so Back
 * can return to the credentials without cancelling the outstanding challenge.
 */
export const loginStep = signal<"credentials" | "secondFactor">("credentials");
/** The auth failure the login or unlock form shows above its fields. */
export const authError = signal<string | null>(null);
/** The live security-key state, refreshed while the FIDO2 provider is active. */
export const fido2Status = signal<Fido2Status | null>(null);
export const fido2InstallAvailable = signal(false);
/** Whether this challenge has already sent its verification email. */
export const twoFactorEmailSent = signal(false);
export const focusedAction = signal<string | null>(null);
export const isSubmitting = signal(false);
/** Whether a vault sync is in flight (kept separate from auth submission). */
export const isSyncing = signal(false);
/** Whether a Trash restore is in flight, so a double press cannot fire twice. */
export const isRestoring = signal(false);
/** Whether a delete (soft or Trash purge) is in flight, so the dialog can say so. */
export const isDeleting = signal(false);
/** The cipher whose master-password re-prompt grant is active. */
export const repromptCipherId = signal<string | null>(null);
export const repromptError = signal<string | null>(null);

/** The Inspector Form's live draft, or null when the form is closed. */
export const cipherForm = signal<CipherMutationInput | null>(null);
/** The draft as the form opened it: what "unsaved changes" compares against. */
export const cipherFormBaseline = signal<CipherMutationInput | null>(null);
/** The id being edited, or null when the form is a create. */
export const cipherFormId = signal<string | null>(null);
/** The outcome of the last mutation, shown inline until the form closes. */
export const cipherFormOutcome = signal<CipherMutationOutcomeView | null>(null);
/** Whether the form asks before throwing an unsaved draft away. */
export const cipherFormDiscardConfirm = signal(false);
/** Whether the login being edited already has a stored TOTP seed. */
export const cipherFormHasStoredTotp = signal(false);
/** Whether the user chose Remove on the stored TOTP seed (withdrawn on typing). */
export const cipherFormTotpRemoved = signal(false);
/** Form-local reveal toggle for the TOTP seed input; never consults re-prompt. */
export type VaultExportFormat = "encrypted_json" | "account_encrypted_json" | "json" | "csv";
export const exportFormat = signal<VaultExportFormat>("encrypted_json");
export const exportPassword = signal("");
export const exportPlaintextPending = signal(false);
export const importFilePath = signal<string | null>(null);
export const importPassword = signal("");
export const importPreview = signal<VaultImportOutcomeView | null>(null);

export function selectExportFormat(fmt: VaultExportFormat): void {
  exportFormat.set(fmt);
  exportPlaintextPending.set(false);
}

export function requestExportVault(): void {
  if (!hasDaemonCapability("vault_export_import")) return;
  const fmt = exportFormat();
  if ((fmt === "json" || fmt === "csv") && !exportPlaintextPending()) {
    exportPlaintextPending.set(true);
    return;
  }
  const ext = fmt === "csv" ? "csv" : "json";
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const dest = OmawardenBridge.saveFile("Export Personal Vault", `omawarden-export-${stamp}.${ext}`);
  if (!dest) return;
  const res = OmawardenBridge.exportVault(
    fmt,
    dest,
    fmt === "encrypted_json" ? exportPassword() : null,
  );
  exportPlaintextPending.set(false);
  if (res.ok) {
    exportPassword.set("");
    notify(`Exported ${res.itemCount} items.`, "success");
  } else {
    notify(res.error ?? "Vault export failed.", "error");
  }
}

export function cancelPlaintextExport(): void {
  exportPlaintextPending.set(false);
}

export function startImportDryRun(): void {
  if (!hasDaemonCapability("vault_export_import")) return;
  const path = pickFile("Import Vault File");
  if (!path) return;
  importFilePath.set(path);
  const res = OmawardenBridge.importVault(path, true, importPassword() || null);
  if (res.ok) {
    importPreview.set(res);
  } else {
    importPreview.set(null);
    notify(res.error ?? "Import preview failed.", "error");
  }
}

export function cancelImportPreview(): void {
  importPreview.set(null);
  importFilePath.set(null);
}

export function confirmImportVault(): void {
  const path = importFilePath();
  if (!path || !importPreview()) return;
  const res = OmawardenBridge.importVault(path, false, importPassword() || null);
  importPreview.set(null);
  importFilePath.set(null);
  importPassword.set("");
  if (res.ok) {
    refreshFolders();
    notify(`Imported ${res.cipherCount} items.`, "success");
  } else {
    notify(res.error ?? "Vault import failed.", "error");
  }
}

export const engineOrgs = signal<
  Array<{ id: string; name: string }>
>([]);
export const engineCollections = signal<
  Array<{ id: string; organizationId: string; name: string }>
>([]);
export const sharePanelMode = signal<"none" | "share" | "collections">("none");
export const sharePanelCipherId = signal<string | null>(null);
export const sharePanelOrgId = signal<string>("");
export const sharePanelCollectionIds = signal<string[]>([]);

export function refreshOrganizations(): void {
  const res = OmawardenBridge.listOrganizations();
  engineOrgs.set(res.organizations);
  engineCollections.set(res.collections);
}

export function openShareCipher(cipherId: string): void {
  if (!hasDaemonCapability("org_write")) return;
  const orgs = engineOrgs();
  const firstOrgId = orgs[0]?.id ?? "";
  const firstCols = engineCollections().filter((c) => c.organizationId === firstOrgId);
  sharePanelCipherId.set(cipherId);
  sharePanelOrgId.set(firstOrgId);
  sharePanelCollectionIds.set(firstCols[0] ? [firstCols[0].id] : []);
  sharePanelMode.set("share");
}

export function openAssignCollections(cipherId: string, orgId: string, existingIds: string[]): void {
  if (!hasDaemonCapability("org_write")) return;
  sharePanelCipherId.set(cipherId);
  sharePanelOrgId.set(orgId);
  sharePanelCollectionIds.set([...existingIds]);
  sharePanelMode.set("collections");
}

export function closeSharePanel(): void {
  sharePanelMode.set("none");
  sharePanelCipherId.set(null);
}

export function selectShareOrg(orgId: string): void {
  sharePanelOrgId.set(orgId);
  const cols = engineCollections().filter((c) => c.organizationId === orgId);
  sharePanelCollectionIds.set(cols[0] ? [cols[0].id] : []);
}

export function toggleShareCollection(colId: string): void {
  sharePanelCollectionIds.update((list) =>
    list.includes(colId) ? list.filter((id) => id !== colId) : [...list, colId],
  );
}

export function confirmSharePanel(): void {
  const cipherId = sharePanelCipherId();
  const mode = sharePanelMode();
  if (!cipherId || mode === "none") return;
  const cols = sharePanelCollectionIds();
  if (mode === "share") {
    const orgId = sharePanelOrgId();
    const res = OmawardenBridge.shareCipher(cipherId, orgId, cols);
    if (res.ok) {
      const orgName = engineOrgs().find((o) => o.id === orgId)?.name ?? null;
      rawItems.update((rows) =>
        rows.map((r) =>
          r.id === cipherId
            ? { ...r, organizationId: orgId, organization: orgName, collectionIds: [...cols] }
            : r,
        ),
      );
      closeSharePanel();
      refreshInspector();
      notify("Cipher shared to organization.", "success");
    } else {
      notify(res.error ?? "Could not share cipher.", "error");
    }
  } else {
    const res = OmawardenBridge.assignCipherCollections(cipherId, cols);
    if (res.ok) {
      rawItems.update((rows) =>
        rows.map((r) => (r.id === cipherId ? { ...r, collectionIds: [...cols] } : r)),
      );
      closeSharePanel();
      refreshInspector();
      notify("Collections updated.", "success");
    } else {
      notify(res.error ?? "Could not update collections.", "error");
    }
  }
}

export const attachmentBusy = signal(false);
export const pendingAttachmentDelete = signal<{
  cipherId: string;
  attachmentId: string;
  filename: string;
} | null>(null);

export function uploadAttachment(cipherId: string, explicitPath?: string): void {
  if (!hasDaemonCapability("attachment_upload")) return;
  if (attachmentBusy()) {
    notify("An attachment operation is already in progress.", "info");
    return;
  }
  const path = explicitPath ?? pickFile("Attach File");
  if (!path) return;
  attachmentBusy.set(true);
  const res = OmawardenBridge.uploadAttachment(cipherId, path);
  attachmentBusy.set(false);
  if (res.ok) {
    rawItems.update((rows) =>
      rows.map((r) => (r.id === cipherId ? { ...r, attachmentCount: r.attachmentCount + 1 } : r)),
    );
    refreshInspector();
    notify(`Uploaded ${res.filename}.`, "success");
  } else {
    notify(res.error ?? "Could not upload attachment.", "error");
  }
}

export function requestDeleteAttachment(
  cipherId: string,
  attachmentId: string,
  filename: string,
): void {
  if (!hasDaemonCapability("attachment_delete")) return;
  if (attachmentBusy()) {
    notify("An attachment operation is already in progress.", "info");
    return;
  }
  pendingAttachmentDelete.set({ cipherId, attachmentId, filename });
}

export function cancelDeleteAttachment(): void {
  pendingAttachmentDelete.set(null);
}

export function confirmDeleteAttachment(): void {
  const pending = pendingAttachmentDelete();
  if (!pending) return;
  if (attachmentBusy()) {
    notify("An attachment operation is already in progress.", "info");
    return;
  }
  attachmentBusy.set(true);
  const res = OmawardenBridge.deleteAttachment(pending.cipherId, pending.attachmentId);
  attachmentBusy.set(false);
  pendingAttachmentDelete.set(null);
  if (res.ok) {
    rawItems.update((rows) =>
      rows.map((r) =>
        r.id === pending.cipherId
          ? { ...r, attachmentCount: Math.max(0, r.attachmentCount - 1) }
          : r,
      ),
    );
    refreshInspector();
    notify(`Deleted ${pending.filename}.`, "success");
  } else {
    notify(res.error ?? "Could not delete attachment.", "error");
  }
}

export const engineFolders = signal<FolderOptionView[]>([]);
export const folderFormMode = signal<"none" | "create" | "rename" | "delete">("none");
export const folderFormTargetId = signal<string | null>(null);
export const folderFormName = signal("");

export function refreshFolders(): void {
  engineFolders.set(OmawardenBridge.listFolders());
}

export function canManageFoldersInScope(): boolean {
  const s = scopeId();
  return hasDaemonCapability("folder_crud") && (s === "all" || s === "" || s === "personal");
}

export function openFolderCreate(): void {
  if (!canManageFoldersInScope()) return;
  activeModal.set("none");
  folderFormTargetId.set(null);
  folderFormName.set("");
  folderFormMode.set("create");
}

export function openFolderRename(id: string, currentName: string): void {
  if (!hasDaemonCapability("folder_crud")) return;
  folderFormTargetId.set(id);
  folderFormName.set(currentName);
  folderFormMode.set("rename");
}

export function openFolderDelete(id: string, currentName: string): void {
  if (!hasDaemonCapability("folder_crud")) return;
  folderFormTargetId.set(id);
  folderFormName.set(currentName);
  folderFormMode.set("delete");
}

export function closeFolderForm(): void {
  folderFormMode.set("none");
  folderFormTargetId.set(null);
  folderFormName.set("");
}

export function submitFolderCreate(): void {
  const name = folderFormName().trim();
  if (!name) {
    notify("Enter a folder name.", "error");
    return;
  }
  const res = OmawardenBridge.createFolder(name);
  if (res.ok) {
    refreshFolders();
    closeFolderForm();
    notify(`Created folder "${res.name ?? name}".`, "success");
  } else {
    notify(res.error ?? "Could not create folder.", "error");
  }
}

export function submitFolderRename(): void {
  const id = folderFormTargetId();
  const name = folderFormName().trim();
  if (!id || !name) {
    notify("Enter a folder name.", "error");
    return;
  }
  const res = OmawardenBridge.renameFolder(id, name);
  if (res.ok) {
    rawItems.update((rows) =>
      rows.map((row) => (row.folderId === id ? { ...row, folder: res.name ?? name } : row)),
    );
    refreshFolders();
    closeFolderForm();
    notify(`Renamed folder to "${res.name ?? name}".`, "success");
  } else {
    notify(res.error ?? "Could not rename folder.", "error");
  }
}

export function confirmFolderDelete(): void {
  const id = folderFormTargetId();
  const name = folderFormName();
  if (!id) return;
  const res = OmawardenBridge.deleteFolder(id);
  if (res.ok) {
    rawItems.update((rows) =>
      rows.map((row) =>
        row.folderId === id ? { ...row, folderId: undefined, folder: null } : row,
      ),
    );
    if (folderId() === id) {
      folderId.set(null);
    }
    refreshFolders();
    closeFolderForm();
    notify(`Deleted folder "${name}".`, "success");
  } else {
    notify(res.error ?? "Could not delete folder.", "error");
  }
}

export const cipherFormTotpRevealed = signal(false);
export interface CustomFieldDraft {
  id: string;
  originalName: string | null;
  name: string;
  kind: "text" | "hidden" | "boolean" | "linked";
  value: string;
  hasStoredHiddenValue?: boolean;
  revealed?: boolean;
  dirty?: boolean;
}

export const cipherFormClearedSecrets = signal<string[]>([]);
export const cipherFormCustomFields = signal<CustomFieldDraft[]>([]);
export const cipherFormRemovedCustomFields = signal<string[]>([]);
let nextCustomFieldDraftId = 1;
/**
 * The form's buttons in the order they read, as the form declares them.
 *
 * The action registry reports the order the platform mounted the controls in,
 * which is breadth first and puts the panel's buttons after the row below it;
 * the form names its own order so Tab walks the screen top to bottom.
 */
export const cipherFormActionRing = signal<string[]>([]);

// What to do after the form's discard strip is answered: a navigation that
// asked to leave the open form (a list row, a scope, the Trash) waits here.
let pendingCipherFormLeave: (() => void) | null = null;
/** The Type Picker's highlighted choice: 0 is Login, 1 is Secure Note. */
export const typePickerIndex = signal(0);
/** Whether the password generator fills the open form instead of the clipboard. */
export const generatorFillMode = signal(false);
/** The target-resolution menu, when a name matched more than one cipher. */
export const cipherCandidates = signal<CipherTargetCandidateView[] | null>(null);
/** The name typed into the "go to item" resolver. */
export const cipherResolveQuery = signal("");
/** The resolver's failure message, shown under its input. */
export const cipherResolveError = signal<string | null>(null);
/** The delete confirmation's permanent flag. */
export const cipherDeletePermanent = signal(false);

// Vault rows are GTK widget subtrees, so mounting every item at once makes a
// large vault expensive. Render a window and grow it as the user asks or moves
// the selection toward the end of the window.
export const DEFAULT_VISIBLE_LIMIT = 80;
export const visibleLimit = signal(DEFAULT_VISIBLE_LIMIT);

// The action controls on screen, in render order, and what pressing each
// does. Buttons register themselves so Tab can reach them on platforms whose
// native focus traversal only visits text fields (Linux/GTK).
interface ActionEntry {
  handler: () => void;
  layer: string;
}

const actionOrder: string[] = [];
const actionEntries = new Map<string, ActionEntry>();
export const category = signal<ItemCategory>("all");
export const scopeId = signal<string>("all");
export const folderId = signal<string | null>(null);
export const collectionId = signal<string | null>(null);
export const search = signal("");
export const scopeOpen = signal(false);
export const sshKeyMode = signal<SshKeyMode>("create");
export const palette = computed<ThemePalette>(() =>
  mergePalette(paletteFor(theme()), themeOverrides()),
);

/**
 * The app's own text-size factor, from the Text size setting. It multiplies on
 * top of the system factor; `Text` applies the system factor itself, so the
 * type ladder reads this one only.
 */
export const appFontScale = signal(1);

/** The factor for sizes that do not follow the system text scale themselves. */
export const totalScale = computed(() => fontScale() * appFontScale());

/** The type ladder at the app factor; `Text` applies the system factor on top. */
export const type = computed<TypeScale>(() => scaleType(appFontScale()));

/** The fixed lengths that make room for text, at the total factor. */
export const lengths = computed(() => ({
  labelGutter: scaleLength(LABEL_GUTTER_WIDTH, totalScale()),
  generatorLabel: scaleLength(GENERATOR_LABEL_WIDTH, totalScale()),
  wideInput: scaleLength(WIDE_INPUT_WIDTH, totalScale()),
  otpCellWidth: scaleLength(OTP_CELL_WIDTH, totalScale()),
  otpCellHeight: scaleLength(OTP_CELL_HEIGHT, totalScale()),
  inputMinHeight: scaleLength(INPUT_MIN_HEIGHT, totalScale()),
  searchControlHeight: scaleLength(SEARCH_CONTROL_HEIGHT, totalScale()),
  sidebarGroupHeaderHeight: scaleLength(SIDEBAR_GROUP_HEADER_HEIGHT, totalScale()),
}));

function isSubsequence(pattern: string, text: string): boolean {
  if (!pattern) return true;
  let pIdx = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === pattern[pIdx]) {
      pIdx += 1;
      if (pIdx === pattern.length) return true;
    }
  }
  return false;
}

function fuzzyScore(pattern: string, text: string): number | null {
  if (!pattern) return 0;
  const pat = pattern.toLowerCase();
  const txt = text.toLowerCase();
  if (!isSubsequence(pat, txt)) return null;
  if (txt === pat) return 1000;
  if (txt.startsWith(pat)) return 800 - Math.min(txt.length, 100);
  const idx = txt.indexOf(pat);
  if (idx >= 0) return 600 - Math.min(idx, 100);
  return 300 - Math.min(txt.length, 200);
}

function filterRows(
  rows: CipherRowView[],
  cat: ItemCategory,
  activeScope: string,
  activeFolder: string | null,
  activeCollection: string | null,
  queryText: string,
): CipherRowView[] {
  const scored: Array<{ score: number; row: CipherRowView }> = [];
  for (const row of rows) {
    if (cat !== "all" && row.category !== cat) continue;
    if (!rowInScope(row, activeScope)) continue;
    if (activeFolder !== null) {
      if (row.folderId) {
        if (row.folderId !== activeFolder && row.folder !== folderNameOf(activeFolder)) continue;
      } else if (row.folder !== folderNameOf(activeFolder)) {
        continue;
      }
    }
    if (activeCollection !== null) {
      if (!Array.isArray(row.collectionIds) || !row.collectionIds.includes(activeCollection)) {
        continue;
      }
    }
    const haystack = `${row.title} ${row.subtitle} ${row.organization ?? ""} ${row.folder ?? ""}`;
    const score = fuzzyScore(queryText, haystack);
    if (score !== null) {
      scored.push({ score, row });
    }
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.row.favorite !== b.row.favorite) return a.row.favorite ? -1 : 1;
    return a.row.title.toLowerCase().localeCompare(b.row.title.toLowerCase());
  });
  return scored.map((entry) => entry.row);
}

/** Extracts the organization id from an `"org:<id>"` scope key, or null otherwise. */
function parseOrgScopeId(scope: string): string | null {
  return scope.startsWith("org:") ? scope.slice(4) : null;
}

/** Whether a row belongs to the active scope, matching the projection's rule. */
function rowInScope(row: CipherRowView, activeScope: string): boolean {
  if (activeScope === "personal") {
    return row.organization === null && !row.organizationId;
  }
  if (activeScope === "all" || activeScope === "") {
    return true;
  }
  const targetOrgId = parseOrgScopeId(activeScope);
  if (targetOrgId !== null) {
    if (row.organizationId) {
      return row.organizationId === targetOrgId;
    }
    return row.organization === targetOrgId;
  }
  return true;
}

export const scopeOptions = computed<ScopeOptionView[]>(() => {
  const orgs = engineOrgs();
  if (orgs.length === 0) {
    return snapshot().scopes;
  }
  const rows = rawItems();
  const result: ScopeOptionView[] = [
    { id: "all", name: "All Vaults", kind: "all", count: rows.length },
    {
      id: "personal",
      name: "Personal",
      kind: "personal",
      count: rows.filter((r) => rowInScope(r, "personal")).length,
    },
  ];
  for (const org of orgs) {
    const scopeKey = `org:${org.id}`;
    result.push({
      id: scopeKey,
      name: org.name,
      kind: "organization",
      count: rows.filter((r) => rowInScope(r, scopeKey)).length,
    });
  }
  return result;
});

/** The folder name an option id carries. */
function folderNameOf(activeFolder: string): string {
  return activeFolder.startsWith("folder:") ? activeFolder.slice(7) : activeFolder;
}

/**
 * The folder options the active scope holds, in first-seen order with counts.
 *
 * A folder belongs to the vaults whose rows carry it, so this re-derives from
 * the cached rows instead of reading the snapshot: a scope switch is a hot
 * path, and a stale folder list would stay behind the scope the user picked.
 * The counts follow the scope only, like the projection's own.
 */
function foldersInScope(rows: CipherRowView[], activeScope: string): FolderOptionView[] {
  const options: FolderOptionView[] = [];
  for (const row of rows) {
    if (!rowInScope(row, activeScope)) continue;
    const folder = row.folder;
    if (!folder) continue;
    const entry = options.find((option) => option.name === folder);
    if (entry) {
      entry.count += 1;
    } else {
      options.push({ id: `folder:${folder}`, name: folder, count: 1 });
    }
  }
  return options;
}

/**
 * Filters the loaded Trash rows.
 *
 * The Trash is server-wide, so scope and folder do not narrow it. The rows
 * arrive newest-deletion-first and keep that order: a search must not re-sort
 * them by fuzzy score the way the active list does.
 */
function filterTrashRows(
  rows: CipherRowView[],
  cat: ItemCategory,
  queryText: string,
): CipherRowView[] {
  const kept: CipherRowView[] = [];
  for (const row of rows) {
    if (cat !== "all" && row.category !== cat) continue;
    const haystack = `${row.title} ${row.subtitle} ${row.organization ?? ""} ${row.folder ?? ""}`;
    if (fuzzyScore(queryText, haystack) === null) continue;
    kept.push(row);
  }
  return kept;
}

export const filteredItems = computed<CipherRowView[]>(() =>
  vaultView() === "trash"
    ? filterTrashRows(trashItems() ?? [], category(), search())
    : filterRows(rawItems(), category(), scopeId(), folderId(), collectionId(), search()),
);

/**
 * The folders the active vault holds, re-derived from the cached rows.
 *
 * Scope and folder are live dimensions on a hot path, so this follows
 * `scopeId()` rather than reading the snapshot's cold-path list: picking
 * another vault must drop the previous vault's folders at once. Both groups
 * that draw folders (`NavSidebar`, `ScopeDropdown`) read this, so the sidebar
 * and the dropdown never disagree.
 */
export const folderOptions = computed<FolderOptionView[]>(() => {
  const real = engineFolders();
  const rows = rawItems();
  const activeScope = scopeId();
  if (real.length > 0) {
    return real.map((folder) => {
      let count = 0;
      for (const row of rows) {
        if (!rowInScope(row, activeScope)) continue;
        if (
          row.folderId === folder.id ||
          (!row.folderId && row.folder === folder.name)
        ) {
          count += 1;
        }
      }
      return { id: folder.id, name: folder.name, count };
    });
  }
  return foldersInScope(rows, activeScope);
});

export interface CollectionOptionView {
  id: string;
  name: string;
  count: number;
}

/**
 * The collections belonging to the active Vault, with live counts of matching
 * active items (including 0-item collections). Personal has no collections.
 */
function collectionsInScope(rows: CipherRowView[], activeScope: string): CollectionOptionView[] {
  if (activeScope === "personal") {
    return [];
  }
  const targetOrgId = parseOrgScopeId(activeScope);
  const cols =
    targetOrgId !== null
      ? engineCollections().filter((col) => col.organizationId === targetOrgId)
      : engineCollections();
  return cols.map((col) => {
    let count = 0;
    for (const row of rows) {
      if (!rowInScope(row, activeScope)) continue;
      if (Array.isArray(row.collectionIds) && row.collectionIds.includes(col.id)) {
        count += 1;
      }
    }
    return {
      id: col.id,
      name: col.name,
      count,
    };
  });
}

export const collectionOptions = computed<CollectionOptionView[]>(() =>
  collectionsInScope(rawItems(), scopeId()),
);

/**
 * How many items the active vault holds, before the folder and search narrow
 * it: the count the `All Folders` reset row shows.
 *
 * It is the scope's own total, not the vault-wide one, so it agrees with the
 * folder rows beside it. The Trash keeps the active vault's count: its own
 * rows are loaded on demand and the row is not drawn in that view.
 */
export const scopeRowCount = computed<number>(() => {
  const rows = rawItems();
  return rows.filter((row) => rowInScope(row, scopeId())).length;
});

/** Every row the current view can list, before filtering. */
export const viewRows = computed<CipherRowView[]>(() =>
  vaultView() === "trash" ? trashItems() ?? [] : rawItems(),
);

/** The Trash's row count, or null before the first load. */
export const trashCount = computed<number | null>(() => trashItems()?.length ?? null);

/** Category badges for the current search, scope, and folder. */
export const categoryCounts = computed<CategoryCountsView>(() => {
  const counts: CategoryCountsView = {
    all: 0,
    logins: 0,
    cards: 0,
    identities: 0,
    secureNotes: 0,
    sshKeys: 0,
  };
  const rows =
    vaultView() === "trash"
      ? filterTrashRows(trashItems() ?? [], "all", search())
      : filterRows(rawItems(), "all", scopeId(), folderId(), collectionId(), search());
  for (const row of rows) {
    counts.all += 1;
    switch (row.category) {
      case "login":
        counts.logins += 1;
        break;
      case "card":
        counts.cards += 1;
        break;
      case "identity":
        counts.identities += 1;
        break;
      case "secureNote":
        counts.secureNotes += 1;
        break;
      case "sshKey":
        counts.sshKeys += 1;
        break;
      default:
        break;
    }
  }
  return counts;
});

/** Whether the selected item needs the master password again. */
export const repromptRequired = computed<boolean>(() => {
  const item = inspector();
  return Boolean(item && item.reprompt === 1 && repromptCipherId() !== item.id);
});

export const visibleItems = computed<CipherRowView[]>(() => {
  const items = filteredItems();
  const limit = Math.max(0, visibleLimit());
  return items.slice(0, limit);
});

export const selectedCipher = computed<CipherRowView | null>(() => {
  const items = filteredItems();
  if (items.length === 0) {
    return null;
  }
  const index = Math.max(0, Math.min(items.length - 1, selectedIndex()));
  return items[index] ?? null;
});

/**
 * Whether the current view has an item for the inspector to show.
 *
 * The active view needs an engine inspector; the Trash renders the selected row
 * itself, because the daemon's per-item reads are active-only.
 */
export const selectionActive = computed<boolean>(() =>
  vaultView() === "trash" ? selectedCipher() !== null : inspector() !== null,
);

/**
 * Refuses a write or extract action while the Trash is the current view.
 *
 * Edit, favourite, delete, copy, open URL, password history and SSH export all
 * leave the read-only view or write through an active-only path, so they stay
 * off in the Trash. Revealing in place is not one of them: the inspector
 * unmasks what the Trash read already carried.
 */
function trashBlocksItemActions(): boolean {
  if (vaultView() !== "trash") {
    return false;
  }
  notify("This item is in the Trash.", "info");
  return true;
}

export const activeScopeName = computed(() => {
  const active = scopeId();
  const match = snapshot().scopes.find((scope) => scope.id === active);
  return match ? match.name : "All Vaults";
});

/** The scope trigger's label: the Trash is a view, not a scope. */
export const scopeLabel = computed(() =>
  vaultView() === "trash" ? "Scope: Trash" : `Scope: ${activeScopeName()}`,
);

export const activeFolderName = computed(() => {
  const active = folderId();
  if (!active) {
    return "All Folders";
  }
  const match = folderOptions().find((folder) => folder.id === active);
  return match ? match.name : active;
});

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

let toastSerial = 0;

export function notify(message: string, kind: ToastKind = "info"): void {
  if (!message) {
    return;
  }
  toastSerial += 1;
  const serial = toastSerial;
  toast.set({ message, kind });
  setTimeout(() => {
    if (toastSerial === serial) {
      toast.set(null);
    }
  }, 4000);
}

export function dismissToast(): void {
  toastSerial += 1;
  toast.set(null);
}

// Bridge calls that touch the network or the disk block the app's thread. Run
// them after a frame so the "working" notification is painted first and the
// user sees the press acknowledged immediately instead of after the wait.
const DEFER_MS = 50;

function defer(work: () => void): void {
  setTimeout(work, DEFER_MS);
}

// ---------------------------------------------------------------------------
// Keyboard focus for action controls
// ---------------------------------------------------------------------------

// The topmost surface whose controls Tab may reach: a modal or the SSH prompt
// covers the workspace, and the controls behind it must not take focus.
function currentLayer(): string {
  if (snapshot().sshPrompt) {
    return "ssh";
  }
  const modal = activeModal();
  if (modal !== "none") {
    return `modal:${modal}`;
  }
  // The Inspector Form is not a dialog, but it owns the keyboard while it is
  // open: Tab walks its fields and its buttons, not the vault's controls.
  return cipherForm() !== null ? "form" : "base";
}

/** The native view behind each action, so the ring can move focus onto it. */
const actionElements = new Map<string, ViewRef | null>();

export function registerActionElement(id: string, ref: ViewRef | null): void {
  if (ref) {
    actionElements.set(id, ref);
    return;
  }
  actionElements.delete(id);
}

export function registerAction(id: string, handler: () => void): void {
  if (!actionOrder.includes(id)) {
    actionOrder.push(id);
  }
  actionEntries.set(id, { handler, layer: untracked(() => currentLayer()) });
}

export function unregisterAction(id: string): void {
  const index = actionOrder.indexOf(id);
  if (index >= 0) {
    actionOrder.splice(index, 1);
  }
  actionEntries.delete(id);
  if (focusedAction() === id) {
    focusedAction.set(null);
  }
}

export function cycleAction(delta: number): void {
  const layer = currentLayer();
  const focusable = actionOrder.filter((id) => actionEntries.get(id)?.layer === layer);
  if (focusable.length === 0) {
    return;
  }
  const current = focusedAction();
  const index = current ? focusable.indexOf(current) : -1;
  const next =
    index < 0
      ? delta > 0
        ? 0
        : focusable.length - 1
      : (index + delta + focusable.length) % focusable.length;
  focusedAction.set(focusable[next]);
}

export function activateFocusedAction(): boolean {
  const id = focusedAction();
  if (!id) {
    return false;
  }
  const entry = actionEntries.get(id);
  if (!entry || entry.layer !== currentLayer()) {
    focusedAction.set(null);
    return false;
  }
  entry.handler();
  return true;
}

export function clearActionFocus(): void {
  focusedAction.set(null);
}

/** The Inspector Form's button order for Tab, set by the form itself. */
export function setCipherFormActionRing(ids: string[]): void {
  cipherFormActionRing.set(ids);
}

/**
 * Tab's two stops: the vault's controls, or the Inspector Form's ring.
 *
 * Both the default Tab binding and the vault's `always` one call this, so the
 * order the platform resolves them in cannot change what Tab does.
 */
export function cycleVaultFocus(delta: number): void {
  if (cipherForm() !== null) {
    cycleCipherFormFocus(delta);
    return;
  }
  cycleAction(delta);
}

/**
 * Moves the keyboard one stop around the open Inspector Form.
 *
 * The ring is the form's text fields in the order they read, then its buttons:
 * the desktop's native traversal reaches text fields only, so the app walks the
 * buttons itself, as it does for the vault. Shift+Tab on the first stop wraps
 * to the last, so the ring is closed and the fields are never a trap (the form
 * is left with Esc).
 */
export function cycleCipherFormFocus(delta: number): void {
  // A dialog over the form owns the keyboard; nothing behind it moves.
  if (activeModal() !== "none") {
    return;
  }
  const layer = currentLayer();
  const declared = cipherFormActionRing().filter((id) => actionEntries.get(id)?.layer === layer);
  const actions =
    declared.length > 0
      ? declared
      : actionOrder.filter((id) => actionEntries.get(id)?.layer === layer);
  const stops = [...cipherFieldKeys().map((key) => `field:${key}`), ...actions];
  if (stops.length === 0) {
    return;
  }
  const focused = focusedCipherField();
  const current = focused ? `field:${focused}` : focusedAction();
  const index = current ? stops.indexOf(current) : -1;
  const from = index < 0 ? (delta > 0 ? -1 : 0) : index;
  const next = stops[(from + delta + stops.length) % stops.length];
  if (next.startsWith("field:")) {
    clearActionFocus();
    focusCipherField(next.slice(6));
    return;
  }
  blurCipherFields();
  focusedAction.set(next);
  // Real focus on the control, not just the app's ring: a text input holding
  // the keyboard would otherwise keep every key, Enter and Space included.
  actionElements.get(next)?.focus();
}

// ---------------------------------------------------------------------------
// Snapshot application
// ---------------------------------------------------------------------------

let lastFilterKey = "";
// Queued saves are scoped to one unlocked vault session.
let vaultSessionGeneration = 0;

function filterKey(next: VaultSnapshotView): string {
  return JSON.stringify([
    next.phase,
    next.search,
    next.category,
    next.activeScope,
    next.activeFolder,
  ]);
}

function resetVisibleLimit(): void {
  visibleLimit.set(DEFAULT_VISIBLE_LIMIT);
}

function expandVisibleLimitForSelection(index: number): void {
  const threshold = Math.max(0, visibleLimit() - 10);
  if (index < threshold) {
    return;
  }
  const target = Math.min(filteredItems().length, index + 10);
  visibleLimit.update((limit) => Math.max(limit, target));
}

/** Reveals the next page of vault rows. */
export function showMoreItems(): void {
  visibleLimit.update((limit) =>
    Math.min(filteredItems().length, limit + DEFAULT_VISIBLE_LIMIT),
  );
}

function applySnapshot(next: VaultSnapshotView): void {
  const nextFilterKey = filterKey(next);
  if (nextFilterKey !== lastFilterKey) {
    lastFilterKey = nextFilterKey;
    resetVisibleLimit();
  }
  const previousLayer = currentLayer();
  const previous = snapshot();
  if (
    previous.phase === "unlocked" &&
    (next.phase !== "unlocked" ||
      next.email !== previous.email ||
      next.serverUrl !== previous.serverUrl ||
      next.identityUrl !== previous.identityUrl)
  ) {
    vaultSessionGeneration += 1;
    if (cipherForm() !== null) {
      closeCipherEditor();
    }
  }
  snapshot.set(next);
  rawItems.set(next.allItems ?? next.items);
  search.set(next.search);
  category.set(next.category);
  scopeId.set(next.activeScope);
  folderId.set(next.activeFolder ?? null);
  if (next.phase !== "unlocked") {
    stopTotpTicker();
    inspector.set(null);
    repromptCipherId.set(null);
    repromptError.set(null);
    vaultView.set("active");
    trashItems.set(null);
    collectionId.set(null);
    // A new session re-reads the active rows on unlock, so neither a pending
    // Trash refresh nor an in-flight restore or delete survives the lock.
    activeRowsStale = false;
    isRestoring.set(false);
    isDeleting.set(false);
  }
  const keyHint =
    next.phase === "twoFactor" && next.twoFactor?.selectedProvider === FIDO2_PROVIDER_ID
      ? keyPrompt(next.error)
      : null;
  if (next.twoFactor) {
    selectedProvider.set(next.twoFactor.selectedProvider);
    const status = next.twoFactor.fido2Status;
    fido2Status.set(keyHint ?? (status == null ? null : parseFido2Status(status)));
  } else {
    fido2Status.set(null);
  }
  if (next.phase !== "twoFactor") {
    twoFactorEmailSent.set(false);
  }
  // The engine's phase decides the step: an outstanding challenge means the
  // second factor, and every other phase starts over at the credentials.
  loginStep.set(
    next.phase === "twoFactor" && next.twoFactor ? "secondFactor" : "credentials",
  );
  // The auth screens render the failure inside the form, so raising a toast as
  // well would show the same failure twice. Everything else has no inline
  // surface and still needs the notification.
  const showsErrorInline =
    next.phase === "login" || next.phase === "twoFactor" || next.phase === "locked";
  authError.set(showsErrorInline && !keyHint ? next.error ?? null : null);
  if (next.error && !showsErrorInline) {
    notify(next.error, "error");
  }
  // A fresh engine result already includes device discovery.
  syncFido2Ticker(fido2Status() === null);
  syncLockTicker();
  if (currentLayer() !== previousLayer) {
    clearActionFocus();
  }
  // A snapshot replaces the rows and the engine's cached items (sync, a reload
  // after a mutation). The open inspector is its own signal, so refresh it for
  // the selected row; otherwise the editor keeps reading the pre-sync fields
  // until the user selects the item again.
  if (next.phase === "unlocked" && vaultView() === "active" && inspector() !== null) {
    refreshInspector();
  }
}

function currentFilter(): VaultFilterInput {
  return {
    search: search(),
    category: category(),
    scopeId: scopeId(),
    folderId: folderId(),
  };
}

/**
 * The filter a Trash read sends: the whole list, filtered locally.
 *
 * The Trash is server-wide, so the request carries no scope or folder, and the
 * store applies the search and category tabs to the loaded rows itself.
 */
function trashFilter(): VaultFilterInput {
  return {
    search: "",
    category: "all",
    scopeId: null,
    folderId: null,
  };
}

function selectFirstIfNeeded(): void {
  const items = filteredItems();
  if (phase() !== "unlocked" || items.length === 0) {
    inspector.set(null);
    return;
  }
  if (selectedIndex() >= items.length) {
    selectedIndex.set(0);
  }
}

// ---------------------------------------------------------------------------
// Boot and lifecycle
// ---------------------------------------------------------------------------

let booted = false;

function finishBootPhase(next: VaultSnapshotView): void {
  applySnapshot(next);
  if (next.phase === "dependencyCheck") {
    dependencies.set(OmawardenBridge.checkDependencies());
  }
  if (next.phase === "unlocked") {
    refreshFolders();
    refreshOrganizations();
    selectFirstIfNeeded();
  }
  if (next.phase !== "dependencyCheck") {
    loadSettings();
    if (settings()?.config.checkUpdates) {
      defer(() => {
        void OmawardenBridge.checkUpdates(false).then((nextStatus) => {
          updateStatus.set(nextStatus);
        });
      });
    }
  }
}

export function bootApp(): void {
  if (booted) {
    return;
  }
  booted = true;
  const params = host.params as MockParams;
  if (params.mock === true) {
    OmawardenBridge.setMockMode(true);
    if (params.mockState && typeof params.mockState === "object") {
      OmawardenBridge.configureMockState(JSON.stringify(params.mockState));
    }
  }
  const payload =
    params.payload && typeof params.payload === "object"
      ? JSON.stringify(params.payload)
      : null;
  const next = OmawardenBridge.boot(payload);
  finishBootPhase(next);
  loadUiPrefs();
  loadDaemonSource();
}

/** Applies a live theme injected by the embedding Omarchy Shell. */
export function applyHostTheme(payload: unknown): void {
  if (!payload || typeof payload !== "object") {
    return;
  }
  const data = payload as {
    appearance?: string;
    theme?: string;
    menu?: ThemePaletteOverrides["menu"];
    popups?: ThemePaletteOverrides["popups"];
    muted?: string;
    success?: string;
    warning?: string;
    danger?: string;
    info?: string;
    purple?: string;
  };
  const appearance = data.appearance ?? data.theme;
  if (appearance === "light" || appearance === "dark") {
    theme.set(appearance);
  }
  themeOverrides.set({
    menu: data.menu,
    popups: data.popups,
    muted: data.muted,
    success: data.success,
    warning: data.warning,
    danger: data.danger,
    info: data.info,
    purple: data.purple,
  });
}

export function setTheme(next: ThemeAppearance): void {
  theme.set(next);
  defer(() => {
    // Only the theme comes back here: a text-size write may still be pending,
    // and its response would carry the older factor.
    const prefs = OmawardenBridge.updateUiPrefs({ theme: next });
    theme.set(prefs.theme);
  });
}

// A drag reports a new value on every step, so the disk write waits for the
// slider to settle. `flushAppFontScale` writes at once when the change ends.
const FONT_SCALE_WRITE_MS = 300;
const MIN_APP_FONT_SCALE = 1;
const MAX_APP_FONT_SCALE = 4;
let fontScaleTimer: ReturnType<typeof setTimeout> | null = null;

function cancelFontScaleWrite(): void {
  if (fontScaleTimer !== null) {
    clearTimeout(fontScaleTimer);
    fontScaleTimer = null;
  }
}

/** Sets the app's text-size factor, writing it after the slider settles. */
export function setAppFontScale(next: number): void {
  const clamped = Number.isFinite(next)
    ? Math.min(MAX_APP_FONT_SCALE, Math.max(MIN_APP_FONT_SCALE, next))
    : MIN_APP_FONT_SCALE;
  appFontScale.set(clamped);
  cancelFontScaleWrite();
  fontScaleTimer = setTimeout(() => {
    fontScaleTimer = null;
    OmawardenBridge.updateUiPrefs({ fontScale: clamped });
  }, FONT_SCALE_WRITE_MS);
}

/** Writes the pending text-size factor now, if the slider has not settled. */
export function flushAppFontScale(): void {
  if (fontScaleTimer === null) {
    return;
  }
  cancelFontScaleWrite();
  OmawardenBridge.updateUiPrefs({ fontScale: appFontScale() });
}

/** Applies a preferences snapshot to the signals the UI reads. */
function applyUiPrefs(prefs: UiPrefsView): void {
  theme.set(prefs.theme);
  appFontScale.set(prefs.fontScale);
  sidebarCollapsed.set(prefs.sidebarCollapsed);
}

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

function isKeychainReadyOrUnsupported(status: DependencyStatusView): boolean {
  const state = status.keychainReadiness.state;
  return state === "ready" || state === "unsupported";
}

function advanceFromDependencyCheck(): void {
  const next = OmawardenBridge.boot(null);
  finishBootPhase(next);
}

export function refreshDependencies(): void {
  const next = OmawardenBridge.checkDependencies();
  dependencies.set(next);
  if (
    phase() === "dependencyCheck" &&
    next.allRequiredInstalled &&
    isKeychainReadyOrUnsupported(next)
  ) {
    advanceFromDependencyCheck();
  }
}

export function unlockMacosKeychain(): void {
  if (keychainUnlocking()) {
    return;
  }
  keychainUnlocking.set(true);
  notify("Opening macOS Keychain unlock prompt…", "info");
  defer(() => {
    try {
      const outcome = OmawardenBridge.unlockMacosKeychain();
      refreshDependencies();
      if (outcome.state === "ready") {
        notify("macOS Keychain unlocked.", "success");
      } else if (outcome.state === "locked") {
        notify(outcome.detail || "macOS Keychain is still locked.", "info");
      } else if (outcome.state === "interactionNotAllowed") {
        notify(outcome.detail, "error");
      }
    } finally {
      keychainUnlocking.set(false);
    }
  });
}

export function unlockMacosKeychainWithPassword(): void {
  if (keychainUnlocking()) {
    return;
  }
  const password = keychainUnlockPassword();
  if (!password) {
    notify("Enter your macOS login password to unlock the login Keychain.", "error");
    return;
  }
  keychainUnlockPassword.set("");
  keychainUnlocking.set(true);
  notify("Unlocking macOS Keychain…", "info");
  defer(() => {
    try {
      const outcome = OmawardenBridge.unlockMacosKeychainWithPassword(password);
      refreshDependencies();
      if (outcome.state === "ready") {
        notify("macOS Keychain unlocked.", "success");
      } else {
        notify(outcome.detail || "Could not unlock macOS Keychain.", "error");
      }
    } finally {
      keychainUnlocking.set(false);
    }
  });
}

export function copyKeychainUnlockCommand(): void {
  const command = dependencies()?.keychainReadiness.unlockCommand ?? "";
  copyText(command, "unlock command", false);
}

export function installMissingDependencies(): void {
  const missing = dependencies()?.missingPackages ?? [];
  if (missing.length === 0) {
    notify("All required dependencies are already installed.", "success");
    return;
  }
  requestPackageInstallation(missing);
}

function requestPackageInstallation(packages: string[]): void {
  notify("Launching the package installer…", "info");
  defer(() => {
    const launched = OmawardenBridge.installMissingDependencies(packages);
    if (!launched && !OmawardenBridge.packageInstallerAvailable()) {
      fido2InstallAvailable.set(false);
      dependencies.update(current => current && { ...current, installAvailable: false });
    }
    notify(
      launched ? "Package installer launch requested." : "Could not launch the package installer.",
      launched ? "info" : "error",
    );
  });
}

export function registerPolkitPolicy(): void {
  notify("Requesting authorization to register the Polkit policy…", "info");
  defer(() => {
    const outcome = OmawardenBridge.registerPolkitPolicy();
    refreshDependencies();
    if (settings()) {
      const refreshed = OmawardenBridge.getSettings();
      settings.set(refreshed);
      health.set(refreshed.health);
    }
    if (outcome.ok) {
      notify(outcome.message || "Polkit policy registered for Quick Unlock.", "success");
    } else {
      notify(
        outcome.error ?? outcome.message ?? "Could not register the Polkit policy.",
        "error",
      );
    }
  });
}

// ---------------------------------------------------------------------------
// Daemon source
// ---------------------------------------------------------------------------

/**
 * Reads the stored daemon source and how it resolves right now.
 *
 * The choice names an executable that receives vault credentials, so it is
 * read on boot beside the settings rather than derived from the theme or the
 * package dependency list.
 */
export function loadDaemonSource(): void {
  daemonSource.set(OmawardenBridge.getDaemonSource());
}

/**
 * Re-lists the daemon binaries the app could launch.
 *
 * Called whenever the Engine tab opens: a `PATH` change or a package upgrade
 * should show up without restarting the app, and nothing watches the disk.
 */
export function refreshDaemonCandidates(): void {
  daemonCandidates.set(OmawardenBridge.listDaemonCandidates());
}

/**
 * Stores the daemon source. A rejected choice leaves the previous one in
 * place and surfaces the resolver's own message.
 */
export function hasDaemonCapability(capability: string): boolean {
  const caps = daemonSource()?.capabilities;
  if (!caps || !caps.known) {
    return true;
  }
  return caps.capabilities.includes(capability);
}

export function selectDaemonSource(mode: DaemonSourceMode, path?: string | null): void {
  const next = OmawardenBridge.setDaemonSource({ mode, path: path ?? null });
  daemonSource.set(next);
  if (next.problem) {
    notify(next.problem, "error");
    return;
  }
  if (mode !== "bundled" && !next.matchesPinned) {
    // The protocol handshake is the real gate; this only says the binary was
    // built from something other than the revision this app pins.
    notify(
      "That daemon was not built from the pinned engine revision. It will still be used.",
      "info",
    );
    return;
  }
  const label = next.resolvedPath ?? mode;
  notify(`Daemon source set to ${label}. It applies the next time no daemon is running.`, "success");
}

/** Picks an external daemon binary, returning the chosen path. */
export function pickDaemonBinary(): string | null {
  return OmawardenBridge.pickDaemonBinary();
}

// ---------------------------------------------------------------------------
// Two-factor: security-key detection
// ---------------------------------------------------------------------------

const keyPoller = createKeyPoller(
  () => OmawardenBridge.checkFido2Status(),
  (status) => {
    fido2Status.set(status);
    fido2InstallAvailable.set(status === "tool_not_found" && OmawardenBridge.packageInstallerAvailable());
  },
);
let mainWindowVisible = true;

function keyCheckActive(): boolean {
  return mainWindowVisible &&
    !isSubmitting() &&
    loginStep() === "secondFactor" &&
    snapshot().phase === "twoFactor" &&
    snapshot().twoFactor !== null &&
    selectedProvider() === FIDO2_PROVIDER_ID &&
    !snapshot().twoFactor?.fido2Unsupported;
}

function syncFido2Ticker(checkNow = true): void {
  const active = keyCheckActive();
  const missing = fido2Status() === "tool_not_found";
  fido2InstallAvailable.set(active && missing && OmawardenBridge.packageInstallerAvailable());
  if (!active) {
    keyPoller.reset("stop");
  } else if (checkNow) {
    if (fido2Status() === "available") fido2Status.set(null);
    keyPoller.reset("now");
  } else {
    keyPoller.reset(missing ? "stop" : "later");
  }
}

/** Hiding to the tray suspends device discovery only. */
export function setMainWindowVisible(visible: boolean): void {
  if (visible === mainWindowVisible) return;
  mainWindowVisible = visible;
  syncFido2Ticker();
}

export function checkFido2Status(): void {
  if (keyCheckActive()) void keyPoller.check();
}

/** Switches the two-factor method and restarts the security-key poll. */
export function selectTwoFactorProvider(id: number): void {
  selectedProvider.set(id);
  syncFido2Ticker();
}

/**
 * Returns the login screen to its credentials step.
 *
 * The engine keeps its outstanding challenge: there is no way to cancel one,
 * and a challenge without a completed first factor holds no session. Only the
 * screen's step and the transient state that belonged to the second step move.
 */
export function backToCredentials(): void {
  if (isSubmitting() || loginStep() !== "secondFactor") {
    return;
  }
  loginStep.set("credentials");
  authError.set(null);
  clearTwoFactorCodes();
  selectedProvider.set(0);
  fido2Status.set(null);
  twoFactorEmailSent.set(false);
  serverPanelOpen.set(false);
  syncFido2Ticker();
}

/** Requests libfido2 from the package installer offered for this challenge. */
export function installFido2(): void {
  if (fido2InstallAvailable()) {
    requestPackageInstallation(["libfido2"]);
  }
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

function authProgressMessage(kind: AuthActionInput["kind"]): string {
  switch (kind) {
    case "twoFactor":
    case "newDevice":
      return "Verifying…";
    case "unlock":
    case "quickUnlock":
      return "Unlocking…";
    default:
      return "Signing in…";
  }
}

function finishAuthentication(next: VaultSnapshotView): void {
  applySnapshot(next);
  // The progress toast must not outlive the attempt: on failure the form
  // shows the error inline, and a stale "Signing in…" would sit under it.
  dismissToast();
  if (next.error) {
    return;
  }
  if (next.phase === "unlocked") {
    clearAuthSecrets();
    inspector.set(null);
    selectedIndex.set(0);
    loadSettings();
  }
}

export function quickUnlockButtonLabel(): string {
  return OmawardenBridge.quickUnlockButtonLabel();
}

function endAuthentication(): void {
  isSubmitting.set(false);
  // applySnapshot ran with polling suspended. Reuse its device status on retry.
  if (loginStep() === "secondFactor") syncFido2Ticker(fido2Status() === null);
}

export function authenticate(input: AuthActionInput): void {
  if (isSubmitting()) {
    return;
  }
  isSubmitting.set(true);
  // Only password sign-in (including Back) and a security key can start WebAuthn.
  const mayAssert =
    input.kind === "password" ||
    (input.kind === "twoFactor" && input.provider === FIDO2_PROVIDER_ID);
  const probe = mayAssert ? keyPoller.pause() : null;
  notify(authProgressMessage(input.kind), "info");
  if (input.kind === "quickUnlock") {
    void OmawardenBridge.quickUnlock(input)
      .then(finishAuthentication)
      .finally(endAuthentication);
    return;
  }
  defer(async () => {
    try {
      if (probe) await probe;
      const next = OmawardenBridge.authenticate(input);
      if (next === null) {
        // No submission took place. Keep the active challenge and provider intact.
        dismissToast();
        authError.set("Security key discovery is still stopping. Try again.");
        return;
      }
      finishAuthentication(next);
    } finally {
      endAuthentication();
    }
  });
}

export function sendTwoFactorEmail(email: string, password: string): void {
  notify("Sending verification email…", "info");
  defer(() => {
    const outcome = OmawardenBridge.sendTwoFactorEmail(email, password);
    if (outcome.ok) {
      twoFactorEmailSent.set(true);
    }
    notify(outcome.message, outcome.ok ? "success" : "error");
  });
}

export function lockOrLogout(logout: boolean): void {
  notify(logout ? "Logging out…" : "Locking vault…", "info");
  defer(() => {
    const next = OmawardenBridge.lockOrLogout(logout);
    applySnapshot(next);
    inspector.set(null);
    selectedIndex.set(0);
    activeModal.set("none");
    clearActionFocus();
    notify(logout ? "Logged out." : "Vault locked.", "info");
  });
}

// ---------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------

export function query(keepId: string | null = null): void {
  resetVisibleLimit();
  // A filter change normally re-picks the first row, but the caller can ask to
  // keep a specific row selected — clearing the search should not move the
  // viewer away from the item they were reading.
  if (keepId !== null) {
    const index = filteredItems().findIndex((row) => row.id === keepId);
    if (index >= 0) {
      selectCipher(index);
      return;
    }
  }
  selectFirstIfNeeded();
  if (inspector() !== null) {
    refreshInspector();
  }
}

/** Re-reads the vault after a mutation so the rows reflect the new state. */
function reloadVault(): void {
  applySnapshot(OmawardenBridge.queryVault(currentFilter()));
  selectFirstIfNeeded();
}

export function sync(): void {
  if (isSyncing()) {
    return;
  }
  isSyncing.set(true);
  notify("Syncing vault…", "info");
  defer(() => {
    try {
      const next = OmawardenBridge.syncVault(currentFilter());
      applySnapshot(next);
      // The Trash is a separate read, so an explicit sync is the one moment it
      // has to be refreshed while the user is looking at it.
      if (vaultView() === "trash" && phase() === "unlocked") {
        reloadTrash();
      }
      // applySnapshot already surfaces `next.error`; only announce success.
      if (!next.error) {
        notify("Vault synchronized.", "success");
      }
    } catch (error) {
      notify(`Sync failed: ${String(error)}`, "error");
    } finally {
      isSyncing.set(false);
    }
  });
}

export function setSearch(text: string): void {
  if (search() === text) return;
  // Remember the row being inspected so the projection change keeps it — and
  // the inspector — in place instead of jumping back to the first row. The
  // Trash has no engine inspector, so its selection is the row itself.
  const keepId =
    vaultView() === "trash" ? (selectedCipher()?.id ?? null) : (inspector()?.id ?? null);
  search.set(text);
  query(keepId);
}

/**
 * Runs a navigation that would leave the open Inspector Form behind.
 *
 * A clean draft closes at once and the navigation proceeds; a changed one asks
 * with the form's own discard strip and remembers what to do after. Returns
 * true when the navigation was deferred, so the caller stops.
 */
function guardCipherFormLeave(proceed: () => void): boolean {
  if (cipherForm() === null) {
    return false;
  }
  if (cipherFormIsDirty()) {
    pendingCipherFormLeave = proceed;
    cipherFormDiscardConfirm.set(true);
    return true;
  }
  closeCipherEditor();
  return false;
}

export function setCategory(next: ItemCategory): void {
  if (category() === next) return;
  if (guardCipherFormLeave(() => setCategory(next))) return;
  category.set(next);
  query();
}

export function setScope(next: string): void {
  // The dropdown the row was picked from closes either way; a deferred move
  // must not leave it hanging over the form's discard strip.
  scopeOpen.set(false);
  if (guardCipherFormLeave(() => setScope(next))) return;
  const sameScope = scopeId() === next;
  scopeId.set(next);
  // A folder belongs to the vaults that hold it, so a folder the new vault
  // does not carry is dropped rather than kept: leaving it active would filter
  // the list to nothing under a row the user can no longer see.
  const active = folderId();
  if (active !== null && !foldersInScope(rawItems(), next).some((folder) => folder.id === active)) {
    folderId.set(null);
  }
  const activeCollection = collectionId();
  if (
    activeCollection !== null &&
    (sameScope || !collectionsInScope(rawItems(), next).some((col) => col.id === activeCollection))
  ) {
    collectionId.set(null);
  }
  // A scope belongs to the active vault: picking one leaves the Trash.
  leaveTrash();
  query();
}

export function setFolder(next: string | null): void {
  scopeOpen.set(false);
  if (guardCipherFormLeave(() => setFolder(next))) return;
  folderId.set(next);
  collectionId.set(null);
  leaveTrash();
  query();
}

export function setCollection(next: string | null): void {
  scopeOpen.set(false);
  if (guardCipherFormLeave(() => setCollection(next))) return;
  const wasInTrash = vaultView() === "trash";
  if (next !== null && !wasInTrash && collectionId() === next) {
    collectionId.set(null);
  } else {
    collectionId.set(next);
  }
  folderId.set(null);
  leaveTrash();
  query();
}

export function toggleScope(): void {
  scopeOpen.update((open) => !open);
}

// ---------------------------------------------------------------------------
// Navigation Sidebar
// ---------------------------------------------------------------------------

/** The persisted choice: whether the user asked for the sidebar to be collapsed. */
export const sidebarCollapsed = signal(false);

/**
 * Whether the window is wide enough to draw the sidebar.
 *
 * Below `NAV_SIDEBAR_MIN_WINDOW_WIDTH` the sidebar renders collapsed whatever
 * the preference says, because the detail pane would not have room otherwise.
 */
export const sidebarAllowed = computed(
  () => !sidebarForcedCollapsed(windowSize().width),
);

/**
 * Whether the Navigation Sidebar is drawn.
 *
 * The stored preference and the window's width both have to allow it. This is
 * the one predicate the workspace's layout reads, so the two can never
 * disagree.
 */
export const sidebarExpanded = computed(
  () => !sidebarCollapsed() && sidebarAllowed(),
);

/**
 * Whether the toggle has to be disabled: the user wants it, the window cannot.
 *
 * The preference is never rewritten by a window resize, so growing the window
 * again restores what the user chose.
 */
export const sidebarToggleBlocked = computed(
  () => !sidebarCollapsed() && !sidebarAllowed(),
);

/** Shows or hides the sidebar, closing the scope dropdown either way. */
export function setSidebarCollapsed(collapsed: boolean): void {
  // `scopeOpen` outlives the component, so it has to be cleared in both
  // directions: collapsing would leave a dropdown behind a hidden sidebar that
  // still answers Escape, and expanding would leave one showing beside the
  // sidebar with no trigger to close it.
  scopeOpen.set(false);
  sidebarCollapsed.set(collapsed);
  defer(() => {
    OmawardenBridge.updateUiPrefs({ sidebarCollapsed: collapsed });
  });
}

/** What the toggle and `Ctrl+\` run. */
export function toggleSidebar(): void {
  setSidebarCollapsed(!sidebarCollapsed());
}

/**
 * The Item List panel's width once the user has dragged its handle.
 *
 * `null` means "follow the curve": the panel asks for `itemListWidth(window)`
 * and moves with the window. The first drag stores a number, and from then on a
 * window resize leaves the user's width alone.
 */
export const itemListPanelWidth = signal<number | null>(null);

/** The Item List panel's size: the user's drag, or the curve until then. */
export const itemListPanelSize = computed(() => {
  const dragged = itemListPanelWidth();
  return dragged === null ? itemListWidth(windowSize().width) : dragged;
});

/** Records a completed drag of the Item List's handle. */
export function markItemListWidthTouched(width: number): void {
  itemListPanelWidth.set(Math.round(width));
}

/**
 * Switches the list to the Trash, loading it on first open.
 *
 * The Trash is read on demand: boot, unlock, the daemon tick, and active-vault
 * filtering never touch it. Once loaded it stays for the session, so re-opening
 * it is instant.
 */
export function openTrash(): void {
  scopeOpen.set(false);
  if (guardCipherFormLeave(openTrash)) return;
  vaultView.set("trash");
  resetVisibleLimit();
  selectedIndex.set(0);
  reveal.set(defaultReveal());
  repromptCipherId.set(null);
  repromptError.set(null);
  loadTrash();
  refreshInspector();
}

/**
 * Leaves the Trash for the active vault, applying a pending active-row refresh.
 *
 * Every way back (a scope row, the folder picker, the name resolver) goes
 * through here, so a restore or purge cannot leave the active list a mutation
 * behind.
 */
function leaveTrash(): void {
  if (vaultView() !== "trash") {
    return;
  }
  vaultView.set("active");
  selectedIndex.set(0);
  if (activeRowsStale) {
    activeRowsStale = false;
    // The active-vault cache doesn't know about the Trash mutation; clear it
    // so the next query_vault picks up the restored/purged cipher.
    OmawardenBridge.clearVaultCache();
    reloadVault();
  }
}

/** Leaves the Trash for the active vault, keeping the loaded Trash rows. */
export function closeTrash(): void {
  if (vaultView() === "active") {
    return;
  }
  leaveTrash();
  query();
}

/** Reads the Trash once per session, unless a mutation invalidates it. */
export function loadTrash(): void {
  if (trashItems() !== null) {
    return;
  }
  const next = OmawardenBridge.queryTrash(trashFilter());
  trashItems.set(next.allItems);
  if (next.error) {
    notify(next.error, "error");
  }
}

/** Re-reads the Trash after a restore, a purge, or an explicit sync. */
function reloadTrash(): void {
  trashItems.set(null);
  loadTrash();
  if (selectedIndex() >= (trashItems()?.length ?? 0)) {
    selectedIndex.set(0);
  }
  refreshInspector();
}

/**
 * Restores the selected Trash row in one action, with no confirmation.
 *
 * On success the Trash is re-read so the row disappears and the selection is
 * clamped to the rows that remain. The user stays in the Trash; the active rows
 * are marked stale so the cipher is there when they go back. A failure only
 * toasts the daemon's error and leaves the list untouched.
 */
export function restoreCipher(id: string): void {
  if (vaultView() !== "trash" || isRestoring()) {
    return;
  }
  const row = (trashItems() ?? []).find((item) => item.id === id);
  if (!row) {
    return;
  }
  isRestoring.set(true);
  defer(() => {
    try {
      const outcome: CipherMutationOutcomeView = OmawardenBridge.restoreCipher(id);
      if (!outcome.ok) {
        notify(outcome.error ?? "Could not restore the item.", "error");
        return;
      }
      notify(`Restored "${outcome.name ?? row.title}".`, "success");
      activeRowsStale = true;
      reloadTrash();
    } catch (error) {
      notify(`Restore failed: ${String(error)}`, "error");
    } finally {
      isRestoring.set(false);
    }
  });
}

export function selectCipher(index: number): void {
  if (guardCipherFormLeave(() => selectCipher(index))) return;
  expandVisibleLimitForSelection(index);
  selectedIndex.set(index);
  reveal.set(defaultReveal());
  repromptCipherId.set(null);
  repromptError.set(null);
  refreshInspector();
}

export function moveSelection(delta: number): void {
  const items = filteredItems();
  if (items.length === 0) {
    return;
  }
  if (!selectionActive()) {
    selectCipher(0);
    return;
  }
  const next = Math.max(0, Math.min(items.length - 1, selectedIndex() + delta));
  if (next !== selectedIndex()) {
    selectCipher(next);
  }
}

export function refreshInspector(): void {
  const cipher = selectedCipher();
  if (!cipher) {
    stopTotpTicker();
    inspector.set(null);
    return;
  }
  inspector.set(OmawardenBridge.inspectCipher(cipher.id, reveal()));
  syncTotpTicker();
}

let totpTimer: ReturnType<typeof setInterval> | null = null;

function stopTotpTicker(): void {
  if (totpTimer !== null) {
    clearInterval(totpTimer);
    totpTimer = null;
  }
}

function syncTotpTicker(): void {
  const totp = inspector()?.totp;
  if (phase() === "unlocked" && totp?.valid) {
    if (totpTimer === null) {
      totpTimer = setInterval(tickTotp, 1000);
    }
  } else {
    stopTotpTicker();
  }
}

// The daemon locks the vault on its own timer, and nothing else tells the app.
// Polling while unlocked is what turns that lock into a screen change; the
// probe carries `touch: false`, so it cannot postpone the lock it watches for.
const LOCK_TICK_MS = 2000;

let lockTimer: ReturnType<typeof setInterval> | null = null;
let lockTickRunning = false;

function stopLockTicker(): void {
  if (lockTimer !== null) {
    clearInterval(lockTimer);
    lockTimer = null;
  }
}

function syncLockTicker(): void {
  if (phase() !== "unlocked") {
    stopLockTicker();
    return;
  }
  if (lockTimer === null) {
    lockTimer = setInterval(tickDaemon, LOCK_TICK_MS);
  }
}

/** One daemon tick: notice a lock and leave the vault screen. */
function tickDaemon(): void {
  // Synchronous on purpose: the flag is exact only while the call owns the
  // thread, and there is no user action waiting to be acknowledged.
  if (lockTickRunning || phase() !== "unlocked") {
    return;
  }
  lockTickRunning = true;
  try {
    const tick = OmawardenBridge.pollDaemonTick(null);
    // A missing daemon is not a lock. Reacting to it would fight the daemon's
    // own idle exit; copy, inspect and TOTP already report it in place.
    if (!tick.online || tick.unlocked) {
      return;
    }
    applySnapshot(OmawardenBridge.boot(null));
    selectedIndex.set(0);
    activeModal.set("none");
  } finally {
    lockTickRunning = false;
  }
}

/** One TOTP tick: decrement, or fetch the next code when the period ends. */
export function tickTotp(): void {
  const current = inspector();
  const totp = current?.totp;
  if (phase() !== "unlocked" || !current || !totp || !totp.valid) {
    stopTotpTicker();
    return;
  }
  if (totp.remaining > 1) {
    inspector.set({
      ...current,
      totp: { ...totp, remaining: totp.remaining - 1 },
    });
    return;
  }
  const next = OmawardenBridge.refreshTotp(current.id);
  inspector.set({ ...current, totp: next });
  if (!next.valid) {
    stopTotpTicker();
  }
}

export function toggleReveal(field: "password" | "cardNumber" | "cvv" | "privateKey"): void {
  if (!ensureReprompt(() => applyReveal(field))) {
    return;
  }
}

function applyReveal(field: "password" | "cardNumber" | "cvv" | "privateKey"): void {
  const current = reveal();
  const next: RevealStateInput = { ...current, revealFields: [...current.revealFields] };
  if (field === "password") next.revealPassword = !current.revealPassword;
  if (field === "cardNumber") next.revealCardNumber = !current.revealCardNumber;
  if (field === "cvv") next.revealCvv = !current.revealCvv;
  if (field === "privateKey") next.revealPrivateKey = !current.revealPrivateKey;
  reveal.set(next);
  refreshInspector();
}

export function toggleRevealField(index: number): void {
  if (!ensureReprompt(() => applyRevealField(index))) {
    return;
  }
}

function applyRevealField(index: number): void {
  const current = reveal();
  const fields = current.revealFields.includes(index)
    ? current.revealFields.filter((entry) => entry !== index)
    : [...current.revealFields, index];
  reveal.set({ ...current, revealFields: fields });
  refreshInspector();
}

export function copyField(field: string, customIndex?: number): void {
  if (trashBlocksItemActions()) {
    return;
  }
  const cipher = selectedCipher();
  if (!cipher) {
    notify("Select an item first.", "error");
    return;
  }
  const run = () => {
    const outcome: CopyOutcomeView = OmawardenBridge.copyCipherField(
      cipher.id,
      field,
      customIndex ?? null,
    );
    notify(outcome.message, outcome.ok ? "success" : "error");
  };
  if (fieldIsSensitive(field, customIndex)) {
    ensureReprompt(run);
    return;
  }
  run();
}

function fieldIsSensitive(field: string, customIndex?: number): boolean {
  if (["password", "totp", "card_number", "cvv", "private_key"].includes(field)) {
    return true;
  }
  if (field === "custom" && customIndex !== undefined) {
    const entry = inspector()?.fields.find((item) => item.index === customIndex);
    return entry?.kind === "hidden";
  }
  return false;
}

let pendingRepromptAction: (() => void) | null = null;

/** Runs `action` now, or after the master password is confirmed. */
function ensureReprompt(action: () => void): boolean {
  if (!repromptRequired()) {
    action();
    return true;
  }
  pendingRepromptAction = action;
  requestReprompt();
  return false;
}

/** Opens the master-password re-prompt dialog. */
export function requestReprompt(): void {
  repromptError.set(null);
  activeModal.set("reprompt");
}

/** Verifies the master password and runs the pending action on success. */
export function confirmMasterPassword(secret: string): void {
  const cipher = selectedCipher();
  if (!cipher) {
    return;
  }
  if (!OmawardenBridge.verifyMasterPassword(secret)) {
    repromptError.set("Incorrect master password.");
    return;
  }
  repromptCipherId.set(cipher.id);
  repromptError.set(null);
  activeModal.set("none");
  const action = pendingRepromptAction;
  pendingRepromptAction = null;
  action?.();
}

export function copyText(text: string, label: string, sensitive: boolean): void {
  if (!text) {
    notify("Nothing to copy.", "error");
    return;
  }
  const outcome = OmawardenBridge.copyText(text, label, sensitive);
  notify(outcome.message, outcome.ok ? "success" : "error");
}

export function primaryCopy(): void {
  const cipher = selectedCipher();
  if (!cipher) {
    return;
  }
  switch (cipher.category) {
    case "login":
      copyField("password");
      break;
    case "card":
      copyField("card_number");
      break;
    case "identity":
      copyField("username");
      break;
    case "sshKey": {
      // The plugin's primary action is the private key, falling back to the
      // public key for a key that was imported without one.
      const ssh = inspector()?.ssh;
      if (ssh && ssh.privateKey) {
        copyField("private_key");
      } else {
        copyField("public_key");
      }
      break;
    }
    case "secureNote":
      copyField("notes");
      break;
    default:
      break;
  }
}

export function openUrl(rawUrl: string): void {
  const ok = OmawardenBridge.launchUrl(rawUrl);
  if (!ok) {
    notify("This URL is not safe to open.", "error");
  }
}

/** The daemon's name for a category, as the mutation payload spells it. */
function mutationTypeFor(category: ItemCategory): string {
  switch (category) {
    case "secureNote":
      return "note";
    case "card":
      return "card";
    case "identity":
      return "identity";
    case "sshKey":
      return "ssh";
    case "login":
      return "login";
    default:
      // "all" is a filter, not a cipher, so it never reaches a mutation.
      return "login";
  }
}

const SAVED_NEEDS_SYNC_MESSAGE = "Saved on the server. Sync the vault before editing this item again.";

/** Toggles the selected item's favorite flag and refreshes its open inspector. */
export function toggleFavorite(): void {
  const cipher = mutableCipher();
  if (!cipher || phase() !== "unlocked") {
    return;
  }
  const sessionGeneration = vaultSessionGeneration;
  const previous = cipher.favorite;
  const nextFavorite = !previous;
  // Flip the row and inspector locally first: the press must show at once, even
  // when the daemon's cached list still holds the old flag.
  patchRawItem(cipher.id, { favorite: nextFavorite });
  patchInspectorFavorite(cipher.id, nextFavorite);
  keepSelectionOn(cipher.id);

  const next: CipherMutationInput = {
    cipherType: mutationTypeFor(cipher.category),
    favorite: nextFavorite,
  };
  defer(() => {
    if (sessionGeneration !== vaultSessionGeneration) return;
    const outcome = OmawardenBridge.mutateCipher(next, cipher.id);
    const selectedId = selectedCipher()?.id;
    if (!outcome.ok) {
      // Roll back only if this toggle still owns the displayed value. The
      // rollback can reorder the rows, so keep the user's current selection.
      const row = rawItems().find((row) => row.id === cipher.id);
      if (row?.favorite === nextFavorite) {
        patchRawItem(cipher.id, { favorite: previous });
        patchInspectorFavorite(cipher.id, previous);
        if (selectedId) keepSelectionOn(selectedId);
      }
      notify(outcome.error ?? "Could not toggle favorite.", "error");
    } else if (outcome.outcome === "saved_needs_sync") {
      notify(SAVED_NEEDS_SYNC_MESSAGE, "info");
    }
    if (
      selectedId === cipher.id && inspector()?.id === cipher.id &&
      (outcome.ok || outcome.outcome === "unknown")
    ) {
      refreshInspector();
    }
  });
}

/** Opens the selected item's first website URI. */
export function openFirstUrl(): void {
  if (trashBlocksItemActions()) {
    return;
  }
  const uris = inspector()?.uris ?? [];
  if (uris.length === 0) {
    notify("This item has no website URL.", "error");
    return;
  }
  openUrl(uris[0].uri);
}

export interface OversizeAttachmentRequest {
  cipherId: string;
  attachmentId: string;
  filename: string;
  sizeLabel: string;
  limitMb: number;
  action: "preview" | "download";
  mode: string;
}

export const pendingOversizeAttachment = signal<OversizeAttachmentRequest | null>(null);

function checkOversizeAttachment(
  cipherId: string,
  attachmentId: string,
  action: "preview" | "download",
  mode: string,
): boolean {
  const limitMb = settings()?.config.maxAttachmentSizeMb ?? 0;
  if (limitMb <= 0) {
    return false;
  }
  const file = inspector()?.attachments.find((entry) => entry.id === attachmentId);
  if (!file) {
    return false;
  }
  const limitBytes = limitMb * 1024 * 1024;
  if (file.size <= limitBytes) {
    return false;
  }
  pendingOversizeAttachment.set({
    cipherId,
    attachmentId,
    filename: file.filename,
    sizeLabel: file.sizeLabel,
    limitMb,
    action,
    mode,
  });
  return true;
}

export function cancelOversizeAttachment(): void {
  pendingOversizeAttachment.set(null);
}

export function confirmOversizeAttachment(): void {
  const req = pendingOversizeAttachment();
  pendingOversizeAttachment.set(null);
  if (!req) {
    return;
  }
  if (req.action === "preview") {
    openAttachment(req.cipherId, req.attachmentId, req.mode, true);
  } else {
    saveAttachment(req.cipherId, req.attachmentId, true);
  }
}

const ATTACHMENT_DOWNLOAD_UPGRADE_MSG =
  "The connected daemon does not advertise the 'attachment_download' capability. Select an updated daemon in Settings → Engine and restart the running omawarden daemon.";

export function openAttachment(
  cipherId: string,
  attachmentId: string,
  mode: string,
  allowOversize = false,
): void {
  if (!hasDaemonCapability("attachment_download")) {
    notify(ATTACHMENT_DOWNLOAD_UPGRADE_MSG, "error");
    return;
  }
  if (!allowOversize && checkOversizeAttachment(cipherId, attachmentId, "preview", mode)) {
    return;
  }
  const outcome = OmawardenBridge.openAttachment(cipherId, attachmentId, mode);
  if (!outcome.ok) {
    notify(outcome.error ?? "Could not open the attachment.", "error");
    return;
  }
  if (mode === "preview") {
    attachmentPreview.set({
      filename: outcome.filename ?? "Attachment",
      text: outcome.textContent ?? "",
      path: outcome.path ?? "",
      dataUrl: outcome.previewDataUrl ?? "",
      isImage: outcome.isImage,
    });
  }
  notify(
    mode === "preview" ? `Preview ready: ${outcome.filename ?? ""}` : "Attachment downloaded.",
    "success",
  );
}

export function closeAttachmentPreview(): void {
  attachmentPreview.set(null);
}

export function launchAttachmentPreview(): void {
  const preview = attachmentPreview();
  if (!preview?.path) {
    return;
  }
  if (!OmawardenBridge.openAttachmentPath(preview.path)) {
    notify("Could not open the attachment in the system viewer.", "error");
  }
}

export function saveAttachment(
  cipherId: string,
  attachmentId: string,
  allowOversize = false,
): void {
  if (!hasDaemonCapability("attachment_download")) {
    notify(ATTACHMENT_DOWNLOAD_UPGRADE_MSG, "error");
    return;
  }
  if (!allowOversize && checkOversizeAttachment(cipherId, attachmentId, "download", "download")) {
    return;
  }
  const file = inspector()?.attachments.find((entry) => entry.id === attachmentId);
  const destination = OmawardenBridge.saveFile(
    "Save attachment",
    file?.filename ?? "attachment.bin",
  );
  if (!destination) {
    return;
  }
  const outcome = OmawardenBridge.saveAttachment(cipherId, attachmentId, destination);
  notify(
    outcome.ok
      ? `Saved to ${outcome.path ?? destination}`
      : outcome.error ?? "Could not save the attachment.",
    outcome.ok ? "success" : "error",
  );
}

// ---------------------------------------------------------------------------
// Native file pickers
// ---------------------------------------------------------------------------

export function pickFile(
  title: string,
  filterName?: string,
  extensions?: string[],
): string | null {
  return OmawardenBridge.pickFile(title, filterName ?? null, extensions ?? null);
}

export function pickFolder(title: string): string | null {
  return OmawardenBridge.pickFolder(title);
}

export function saveFile(title: string, defaultName?: string): string | null {
  return OmawardenBridge.saveFile(title, defaultName ?? null);
}

export function readTextFile(path: string): string | null {
  return OmawardenBridge.readTextFile(path);
}

export function browseClientCert(): void {
  const path = pickFile("Select Client Certificate", "Certificate files", [
    "crt",
    "pem",
  ]);
  if (path) {
    updateSettingsDraft({ clientCertPath: path });
  }
}

export function browseClientKey(): void {
  const path = pickFile("Select Client Private Key", "Key files", ["key", "pem"]);
  if (path) {
    updateSettingsDraft({ clientKeyPath: path });
  }
}

export function browseSshImport(): string | null {
  // OpenSSH private keys in ~/.ssh (id_ed25519, id_rsa, …) typically have no
  // extension, so omit the extension filter to keep all key files selectable.
  const path = pickFile("Select SSH Private Key");
  if (!path) {
    return null;
  }
  return readTextFile(path);
}

export function chooseFolder(title: string): string | null {
  return pickFolder(title);
}

/** Reads the stored configuration for the login screen's inline server panel. */
export function loadServerConfig(): SettingsView {
  const result = OmawardenBridge.getSettings();
  settings.set(result);
  health.set(result.health);
  if (result.error) {
    notify(result.error, "error");
  }
  return result.config;
}

/**
 * Saves the server URL and its mTLS material on their own, so the login
 * screen's panel cannot carry unsaved changes from the settings dialog.
 */
export function saveServerConfig(serverUrl: string, certPath: string, keyPath: string): void {
  const result = OmawardenBridge.updateSettings({
    serverUrl,
    clientCertPath: certPath,
    clientKeyPath: keyPath,
  });
  settings.set(result);
  health.set(result.health);
  if (result.error) {
    notify(result.error, "error");
    return;
  }
  notify("Server settings saved.", "success");
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

export function generatePassword(input: PasswordGenInput): void {
  generatedSecret.set(OmawardenBridge.generatePassword(input));
}

export function generatePassphrase(input: PassphraseGenInput): void {
  generatedSecret.set(OmawardenBridge.generatePassphrase(input));
}

// ---------------------------------------------------------------------------
// SSH
// ---------------------------------------------------------------------------

export function previewSshKey(
  mode: string,
  algorithm: string,
  comment: string,
  privateKeyPem: string,
): void {
  sshPreview.set(OmawardenBridge.previewSshKey(mode, algorithm, comment, privateKeyPem));
}

export function saveSshKey(input: SshKeySaveInput): void {
  sshSaveError.set(null);
  notify("Saving SSH key…", "info");
  defer(() => {
    const outcome = OmawardenBridge.saveSshKey(input, currentFilter());
    notify(outcome.message, outcome.ok ? "success" : "error");
    if (outcome.ok) {
      sshSaveError.set(null);
      sshPreview.set(null);
      activeModal.set("none");
      clearActionFocus();
      // A vault save adds a row; an export only writes to disk. Without this
      // the new key is missing from the SSH keys category until the next query.
      if (!outcome.path) {
        reloadVault();
      }
    } else {
      // The daemon's reason (a locked vault, a server without
      // `ssh-key-vault-item`, a rejected key) is more useful than the generic
      // "Could not save the SSH key." toast, so the modal carries it too.
      sshSaveError.set(outcome.error ?? outcome.message);
    }
  });
}

export function resolveSshPrompt(promptId: number, approve: boolean): void {
  const tick: DaemonTickView = OmawardenBridge.resolveSshPrompt(promptId, approve);
  snapshot.update((previous) => ({
    ...previous,
    sshPrompt: tick.sshPrompt ?? null,
  }));
  notify(approve ? "SSH request approved." : "SSH request denied.", approve ? "success" : "info");
}

// ---------------------------------------------------------------------------
// Settings and diagnostics
// ---------------------------------------------------------------------------

export function loadUiPrefs(): void {
  applyUiPrefs(OmawardenBridge.getUiPrefs());
}

export function loadSettings(): void {
  const next = OmawardenBridge.getSettings();
  settings.set(next);
  health.set(next.health);
  settingsDraft.set({ ...next.config });
  if (next.error) {
    notify(next.error, "error");
  }
}

export function updateSettingsDraft(patch: Partial<SettingsUpdateInput>): void {
  settingsDraft.update((draft) => ({ ...draft, ...patch }));
}

export function saveSettings(): void {
  notify("Saving settings…", "info");
  defer(() => {
    const result = OmawardenBridge.updateSettings(settingsDraft());
    settings.set(result);
    health.set(result.health);
    if (result.error) {
      if (settingsDraft().quickUnlock && !result.config.quickUnlock) {
        settingsDraft.update((draft) => ({ ...draft, quickUnlock: result.config.quickUnlock }));
      }
      notify(result.error, "error");
    } else {
      notify("Settings saved.", "success");
    }
  });
}

export function refreshHealth(): void {
  const next = OmawardenBridge.refreshHealth();
  // Re-read the whole snapshot so the Log Viewer picks up Log Pipeline events
  // emitted since Settings was opened, without a close/reopen round trip.
  const current = OmawardenBridge.getSettings();
  health.set(next);
  settings.set({ ...current, health: next });
}

export function checkUpdates(force: boolean): void {
  notify("Checking for updates…", "info");
  defer(() => {
    void OmawardenBridge.checkUpdates(force).then((next) => {
      updateStatus.set(next);
      notify(
        next.available
          ? `Version ${next.latestVersion ?? "new"} is available.`
          : next.error
            ? `Update check failed: ${next.error}`
            : "You are on the latest version.",
        next.error ? "error" : "info",
      );
    });
  });
}

export function copyDiagnosticReport(): void {
  const current = settings();
  if (!current) {
    return;
  }
  const snapshot = health();
  const report = buildDiagnosticReport({
    diagnostics: current.diagnostics,
    health: { checks: snapshot?.checks ?? [] },
    generatedAt: new Date().toISOString(),
  });
  copyText(report, "diagnostic report", false);
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

export function openModal(kind: ModalKind): void {
  activeModal.set(kind);
  scopeOpen.set(false);
  clearActionFocus();
}

export function closeModal(): void {
  if (activeModal() === "reprompt") {
    pendingRepromptAction = null;
    repromptError.set(null);
  }
  if (activeModal() === "cipherResolve") {
    cipherCandidates.set(null);
    cipherResolveError.set(null);
  }
  if (activeModal() === "generator") {
    generatorFillMode.set(false);
  }
  activeModal.set("none");
  clearActionFocus();
}

/**
 * Opens the generator. The panel regenerates from its own options as it mounts
 * and on every change, so opening it needs no secret of its own.
 */
export function openGenerator(): void {
  generatorFillMode.set(false);
  openModal("generator");
}

/**
 * Opens the generator over the Inspector Form to fill its password field.
 *
 * The password field lets go of the keyboard first: the dialog sits above it,
 * and the length the user types would otherwise edit the hidden secret.
 */
export function openGeneratorFill(): void {
  if (!cipherForm()) {
    return;
  }
  blurCipherPassword();
  openGenerator();
  generatorFillMode.set(true);
}

/**
 * Fills the open form's password with the generated secret.
 *
 * The secret goes straight into the field: it never reaches the clipboard, so
 * a fill cannot leave the generated password behind for a clipboard monitor.
 */
export function useGeneratedPassword(): void {
  const secret = generatedSecret();
  if (!cipherForm()) {
    return;
  }
  if (!secret?.ok || !secret.value) {
    notify("Generate a secret first.", "error");
    return;
  }
  updateCipherDraft({ password: secret.value });
  generatorFillMode.set(false);
  activeModal.set("none");
  clearActionFocus();
  focusCipherPassword(secret.value.length);
}

export function openSettings(): void {
  loadSettings();
  openModal("settings");
}

export function openSshKey(mode: SshKeyMode): void {
  // Creating a key is a vault-wide action; exporting the selected one is not,
  // because the Trash never shows secrets.
  if (mode === "export" && trashBlocksItemActions()) {
    return;
  }
  sshKeyMode.set(mode);
  sshPreview.set(null);
  sshSaveError.set(null);
  openModal("sshKey");
}

export function openPasswordHistory(): void {
  if (trashBlocksItemActions()) {
    return;
  }
  openModal("passwordHistory");
}

export function openReleaseNotes(): void {
  openModal("releaseNotes");
}

export function openActionPalette(): void {
  openModal("actionPalette");
}

// ---------------------------------------------------------------------------
// Cipher mutation: create, edit, delete
// ---------------------------------------------------------------------------

/** Replaces one cached row in place, so the list updates without a query. */
function patchRawItem(id: string, patch: Partial<CipherRowView>): void {
  rawItems.update((rows) =>
    rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
  );
}

/** Mirrors a row's favorite flag into the open inspector, if it is showing. */
function patchInspectorFavorite(id: string, favorite: boolean): void {
  inspector.update((current) =>
    current && current.id === id ? { ...current, favorite } : current,
  );
}

/** Keeps `id` selected after a local patch reorders the filtered list. */
function keepSelectionOn(id: string): void {
  const index = filteredItems().findIndex((row) => row.id === id);
  if (index >= 0) {
    selectedIndex.set(index);
  }
}

/** Resets the search, category, scope, folder, and collection filters. */
function resetFilters(): void {
  search.set("");
  category.set("all");
  scopeId.set("all");
  folderId.set(null);
  collectionId.set(null);
}

/**
 * Selects a row that was just added locally, clearing the filters that hide it.
 *
 * Unlike `selectCipherById`, this never queries the vault: the row exists only
 * in `rawItems` until the next snapshot, so a query would drop it.
 */
function selectLocalRow(id: string): void {
  const find = () => filteredItems().findIndex((row) => row.id === id);
  let index = find();
  if (index < 0) {
    resetFilters();
    index = find();
  }
  if (index >= 0) {
    selectCipher(index);
  }
}

/** The folder name for a form's folder id, matching the snapshot's options. */
function folderNameFor(folderId: string | null | undefined): string | null {
  if (!folderId) {
    return null;
  }
  const match = folderOptions().find((folder) => folder.id === folderId);
  if (match) {
    return match.name;
  }
  // A folder id is `folder:<name>`, and a cipher carries the bare name, so
  // stripping the prefix covers both shapes even when the option is not drawn
  // under the active vault.
  return folderNameOf(folderId);
}

/** Builds the list row a freshly created cipher shows, from the form input. */
function rowFromForm(id: string, input: CipherMutationInput): CipherRowView {
  const ct = (input.cipherType ?? "login").toLowerCase();
  const category: ItemCategory =
    ct === "note" || ct === "securenote"
      ? "secureNote"
      : ct === "card"
        ? "card"
        : ct === "identity"
          ? "identity"
          : "login";
  const uris = (input.uris ?? [])
    .map((entry) => entry.uri.trim())
    .filter((uri) => uri.length > 0);
  const subtitle =
    category === "secureNote"
      ? "Secure Note"
      : category === "card"
        ? input.card?.cardholderName ?? input.card?.brand ?? ""
        : category === "identity"
          ? [input.identity?.firstName, input.identity?.lastName]
              .filter((p) => typeof p === "string" && p.trim().length > 0)
              .join(" ") || input.identity?.email || ""
          : input.username ?? "";
  return {
    id,
    title: (input.name ?? "").trim() || "Untitled",
    subtitle,
    category,
    favorite: input.favorite ?? false,
    attachmentCount: 0,
    organization: null,
    folder: folderNameFor(input.folderId),
    hasTotp: category === "login" && typeof input.totp === "string" && input.totp.length > 0,
    hasPasswordHistory: false,
    uris,
    reprompt: 0,
    cardBrand: category === "card" ? (input.card?.brand ?? null) : null,
    cardMask: null,
  };
}

/** Applies an edit's dirty fields to the cached row. */
function patchRowFromMutation(
  row: CipherRowView,
  payload: CipherMutationInput,
): CipherRowView {
  const next: CipherRowView = { ...row };
  if (typeof payload.name === "string" && payload.name.length > 0) {
    next.title = payload.name;
  }
  if (typeof payload.favorite === "boolean") {
    next.favorite = payload.favorite;
  }
  if ("folderId" in payload) {
    const nextFid = payload.folderId ?? null;
    next.folderId = nextFid && nextFid.length > 0 ? nextFid : undefined;
    next.folder = nextFid && nextFid.length > 0 ? folderNameFor(nextFid) : null;
  }
  if (row.category === "login" && "username" in payload) {
    next.subtitle = payload.username ?? "";
  }
  if (row.category === "login" && typeof payload.totp === "string") {
    next.hasTotp = payload.totp.length > 0;
  }
  if (Array.isArray(payload.uris)) {
    next.uris = payload.uris
      .map((entry) => entry.uri.trim())
      .filter((uri) => uri.length > 0);
  }
  return next;
}

/**
 * Whether two draft values are the same for the purpose of "unsaved changes".
 *
 * Website rows compare without their blank scaffolding: adding a row, or
 * typing into it and clearing it again, is not a change the user would expect
 * to be told they are about to lose.
 */
function sameFormValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    const clean = (value: unknown) =>
      (Array.isArray(value) ? value : [])
        .map((entry) => {
          if (typeof entry === "string") {
            return { uri: entry.trim(), matchRule: null as number | null };
          }
          if (entry && typeof entry === "object" && "uri" in entry) {
            const row = entry as { uri?: unknown; matchRule?: unknown };
            const uri = typeof row.uri === "string" ? row.uri.trim() : "";
            const matchRule = typeof row.matchRule === "number" ? row.matchRule : null;
            return { uri, matchRule };
          }
          return { uri: "", matchRule: null as number | null };
        })
        .filter((entry) => entry.uri !== "");
    const leftUris = clean(left);
    const rightUris = clean(right);
    return (
      leftUris.length === rightUris.length &&
      leftUris.every(
        (row, index) =>
          row.uri === rightUris[index].uri && row.matchRule === rightUris[index].matchRule,
      )
    );
  }
  if (
    (left !== null && typeof left === "object" && !Array.isArray(left)) ||
    (right !== null && typeof right === "object" && !Array.isArray(right))
  ) {
    const lObj = (left && typeof left === "object" ? left : {}) as Record<string, unknown>;
    const rObj = (right && typeof right === "object" ? right : {}) as Record<string, unknown>;
    const keys = new Set([...Object.keys(lObj), ...Object.keys(rObj)]);
    for (const k of keys) {
      if ((lObj[k] ?? "") !== (rObj[k] ?? "")) {
        return false;
      }
    }
    return true;
  }
  return (left ?? "") === (right ?? "");
}

/** The draft fields that differ from the baseline, in payload-key order. */
export function cipherFormChangedFields(): string[] {
  const draft = cipherForm();
  const baseline = cipherFormBaseline();
  if (!draft || !baseline) {
    return [];
  }
  const changed: string[] = [];
  const source = draft as unknown as Record<string, unknown>;
  const original = baseline as unknown as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    if (key === "cipherType") {
      continue;
    }
    if (!sameFormValue(source[key], original[key])) {
      changed.push(key);
    }
  }
  if (cipherFormTotpRemoved() && !changed.includes("totp")) {
    changed.push("totp");
  }
  if (cipherFormClearedSecrets().some((k) => k.startsWith("card.")) && !changed.includes("card")) {
    changed.push("card");
  }
  const hasCustomFieldChanges =
    cipherFormRemovedCustomFields().length > 0 ||
    cipherFormCustomFields().some(
      (f) => f.dirty || f.originalName === null || f.name.trim() !== f.originalName,
    );
  if (hasCustomFieldChanges && !changed.includes("fields")) {
    changed.push("fields");
  }
  return changed;
}

/** Whether the form holds changes a cancel or Esc would throw away. */
export function cipherFormIsDirty(): boolean {
  return cipherFormChangedFields().length > 0;
}

/** Puts the Inspector into form view, closing any dialog that opened it. */
function openCipherEditor(
  draft: CipherMutationInput,
  id: string | null,
  hasStoredTotp = false,
): void {
  pendingCipherFormLeave = null;
  cipherForm.set(draft);
  cipherFormBaseline.set({
    ...draft,
    uris: draft.uris ? draft.uris.map((entry) => ({ ...entry })) : null,
    card: draft.card ? { ...draft.card } : null,
    identity: draft.identity ? { ...draft.identity } : null,
  });
  cipherFormId.set(id);
  cipherFormOutcome.set(null);
  cipherFormDiscardConfirm.set(false);
  cipherFormHasStoredTotp.set(hasStoredTotp);
  cipherFormTotpRemoved.set(false);
  cipherFormTotpRevealed.set(false);
  cipherFormClearedSecrets.set([]);
  cipherFormCustomFields.set([]);
  cipherFormRemovedCustomFields.set([]);
  cipherCandidates.set(null);
  activeModal.set("none");
  scopeOpen.set(false);
  clearActionFocus();
  // Name carries `autoFocus`, so the ring starts there whatever the platform
  // reports about focus; a Tab from the form's entry is a Tab from the title.
  markCipherFieldFocus("name", true);
}

export type AuthorableCipherType = "login" | "note" | "card" | "identity";

export function canAuthorCategory(category: ItemCategory): boolean {
  if (category === "login" || category === "secureNote") {
    return true;
  }
  if (category === "card" || category === "identity") {
    return hasDaemonCapability("cipher_mutation_v3");
  }
  return false;
}

/** Opens the create form in the Inspector for an authorable cipher type. */
export function openCipherForm(cipherType: AuthorableCipherType = "login"): void {
  closeTrash();
  openCipherEditor(
    {
      cipherType,
      name: null,
      username: null,
      password: null,
      totp: null,
      notes: null,
      uris: cipherType === "login" ? [{ uri: "", matchRule: null }] : null,
      folderId: null,
      favorite: null,
      card:
        cipherType === "card"
          ? {
              cardholderName: "",
              brand: "",
              number: "",
              expMonth: "",
              expYear: "",
              code: "",
            }
          : null,
      identity:
        cipherType === "identity"
          ? {
              title: "",
              firstName: "",
              middleName: "",
              lastName: "",
              address1: "",
              address2: "",
              address3: "",
              city: "",
              state: "",
              postalCode: "",
              country: "",
              company: "",
              email: "",
              phone: "",
              ssn: "",
              username: "",
              passportNumber: "",
              licenseNumber: "",
            }
          : null,
      fields: null,
      removeFields: null,
    },
    null,
  );
}

/**
 * The selected cipher when it can be authored in the Inspector Form, else null.
 *
 * Authoring is type-specific: the form only writes Login and Secure Note
 * fields. Favouriting and deleting are **not** — the daemon applies both to
 * every type — so they use [`mutableCipher`] instead. Sharing this predicate
 * between the three jobs is what once made Cards impossible to delete.
 */
function editableCipher(): CipherRowView | null {
  if (trashBlocksItemActions()) {
    return null;
  }
  const cipher = selectedCipher();
  if (!cipher) {
    notify("Select an item first.", "error");
    return null;
  }
  if (!canAuthorCategory(cipher.category)) {
    notify("This item type cannot be authored in the form.", "error");
    return null;
  }
  return cipher;
}

/**
 * Tells the user that only logins and secure notes can be authored.
 *
 * Reached from a shortcut that cannot open the form for the selected item, so
 * the reason is stated instead of the press doing nothing.
 */
export function notifyEditableOnly(): void {
  notify("Only logins and secure notes can be changed.", "error");
}

/**
 * The selected cipher when it can be favorited or moved to the Trash, else null.
 *
 * Every category qualifies: the daemon's `cipher_delete` takes no type at all,
 * and `favorite` is applied before any type guard on an update. The check here
 * is therefore about *where the user is*, not what the item is.
 */
function mutableCipher(): CipherRowView | null {
  if (trashBlocksItemActions()) {
    return null;
  }
  const cipher = selectedCipher();
  if (!cipher) {
    notify("Select an item first.", "error");
    return null;
  }
  return cipher;
}

/** Opens the edit form in the Inspector, pre-filled from the selected cipher. */
export function openCipherEdit(): void {
  const cipher = editableCipher();
  if (!cipher) {
    return;
  }
  const detail = inspector();
  if (!detail || detail.id !== cipher.id || detail.error) {
    notify(detail?.error ?? "Could not load this item for editing.", "error");
    return;
  }
  const cipherType: AuthorableCipherType =
    cipher.category === "secureNote"
      ? "note"
      : cipher.category === "card"
        ? "card"
        : cipher.category === "identity"
          ? "identity"
          : "login";
  openCipherEditor(
    {
      cipherType,
      expectedRevision: detail.metadata.updatedAt,
      name: detail.title,
      username: cipherType === "login" ? (detail?.username ?? null) : null,
      password: null,
      totp: null,
      notes: detail?.notes ?? null,
      uris:
        cipherType === "login"
          ? (detail?.uris ?? []).map((uri) => ({
              uri: uri.uri,
              matchRule: uri.matchRule ?? null,
            }))
          : null,
      folderId: cipher.folderId ?? (cipher.folder ? (engineFolders().find((f) => f.name === cipher.folder)?.id ?? cipher.folder) : null),
      favorite: detail.favorite,
      card:
        cipherType === "card"
          ? {
              cardholderName: detail?.card?.cardholderName ?? "",
              brand: detail?.card?.brand ?? "",
              number: null,
              expMonth: detail?.card?.expMonth ?? "",
              expYear: detail?.card?.expYear ?? "",
              code: null,
            }
          : null,
      identity:
        cipherType === "identity"
          ? {
              title: detail?.identity?.title ?? "",
              firstName: detail?.identity?.firstName ?? "",
              middleName: detail?.identity?.middleName ?? "",
              lastName: detail?.identity?.lastName ?? "",
              address1: detail?.identity?.address1 ?? "",
              address2: detail?.identity?.address2 ?? "",
              address3: detail?.identity?.address3 ?? "",
              city: detail?.identity?.city ?? "",
              state: detail?.identity?.state ?? "",
              postalCode: detail?.identity?.postalCode ?? "",
              country: detail?.identity?.country ?? "",
              company: detail?.identity?.company ?? "",
              email: detail?.identity?.email ?? "",
              phone: detail?.identity?.phone ?? "",
              ssn: detail?.identity?.ssn ?? "",
              username: detail?.identity?.username ?? "",
              passportNumber: detail?.identity?.passportNumber ?? "",
              licenseNumber: detail?.identity?.licenseNumber ?? "",
            }
          : null,
      fields: null,
      removeFields: null,
    },
    cipher.id,
    cipher.category === "login" && Boolean(cipher.hasTotp || detail?.totp),
  );
  const revealedIndices = reveal().revealFields;
  cipherFormCustomFields.set(
    (detail?.fields ?? []).map((field) => {
      const kind =
        field.kind === "hidden" || field.kind === "boolean" || field.kind === "linked"
          ? field.kind
          : "text";
      const isHiddenUnrevealed = kind === "hidden" && !revealedIndices.includes(field.index);
      return {
        id: `cf-${nextCustomFieldDraftId++}`,
        originalName: field.name,
        name: field.name,
        kind,
        value: isHiddenUnrevealed ? "" : field.value,
        hasStoredHiddenValue: isHiddenUnrevealed,
        revealed: false,
        dirty: false,
      };
    }),
  );
}

/** Submits the create/edit form through the daemon. */
export function submitCipherForm(input: CipherMutationInput, id: string | null): void {
  if (isSubmitting() || phase() !== "unlocked") {
    return;
  }
  // The deferred call belongs to the form and vault that the user submitted.
  // A category or row change can open another draft before this runs.
  const baseline = cipherFormBaseline();
  const sessionGeneration = vaultSessionGeneration;
  const payload = id === null ? attachCreateCustomFields(input) : editPayload(input);
  isSubmitting.set(true);
  cipherFormOutcome.set(null);
  notify(id ? "Saving item…" : "Creating item…", "info");
  defer(() => {
    try {
      if (sessionGeneration !== vaultSessionGeneration) return;
      const outcome: CipherMutationOutcomeView = OmawardenBridge.mutateCipher(payload, id);
      const ownsEditor = cipherFormBaseline() === baseline;
      if (ownsEditor) {
        cipherFormOutcome.set(outcome);
      }
      if (!outcome.ok) {
        if (outcome.outcome === "unknown" && id !== null && selectedCipher()?.id === id && inspector()?.id === id) {
          refreshInspector();
        }
        notify(outcome.error ?? "Could not save the item.", "error");
        return;
      }
      // Apply the receipt to the cached list instead of re-reading the vault:
      // the daemon's cached `list` may still hold the pre-save rows, so a query
      // here would drop the change until the next sync.
      const receiptId = outcome.id;
      const selectedId = ownsEditor ? id : selectedCipher()?.id;
      if (ownsEditor) {
        closeCipherEditor();
      }
      if (id !== null) {
        rawItems.update((rows) =>
          rows.map((row) =>
            row.id === id ? patchRowFromMutation(row, payload) : row,
          ),
        );
      } else if (receiptId) {
        rawItems.update((rows) => [...rows, rowFromForm(receiptId, payload)]);
      }
      if (ownsEditor && id === null && receiptId) {
        selectLocalRow(receiptId);
      } else if (selectedId) {
        keepSelectionOn(selectedId);
      }
      if (outcome.outcome === "saved_needs_sync") {
        notify(SAVED_NEEDS_SYNC_MESSAGE, "info");
      } else {
        notify(outcome.outcome || (id ? "Item saved." : "Item created."), "success");
      }
      if (ownsEditor || (id !== null && inspector()?.id === id)) {
        refreshInspector();
      }
    } finally {
      isSubmitting.set(false);
    }
  });
}

/**
 * Validates the live draft and saves it: the form's Save button and `Ctrl+S`
 * share this one path, so both answer a missing name the same way.
 */
export function submitCipherFormDraft(): void {
  const input = cipherForm();
  if (!input || isSubmitting()) {
    return;
  }
  const name = (input.name ?? "").trim();
  if (!name) {
    notify("Enter an item name before saving.", "error");
    return;
  }
  submitCipherForm({ ...input, name }, cipherFormId());
}

/** Updates one field of the live Inspector Form draft. */
export function updateCipherDraft(fields: Partial<CipherMutationInput>): void {
  cipherForm.update((current) => (current ? { ...current, ...fields } : current));
}

/** Toggles the Inspector Form's local reveal for the TOTP seed field. */
export function toggleCipherFormTotpReveal(): void {
  cipherFormTotpRevealed.update((revealed) => !revealed);
}

/** Marks the stored TOTP seed for removal on save, clearing any typed seed. */
export function removeCipherFormTotp(): void {
  if (!cipherFormHasStoredTotp()) {
    return;
  }
  cipherFormTotpRemoved.set(true);
  updateCipherDraft({ totp: null });
}

/** Updates the TOTP seed draft; typing withdraws any pending removal. */
export function updateCipherTotp(value: string): void {
  if (value.length > 0 && cipherFormTotpRemoved()) {
    cipherFormTotpRemoved.set(false);
  }
  updateCipherDraft({ totp: value.length > 0 ? value : null });
}

export function clearCipherSecret(key: string): void {
  cipherFormClearedSecrets.update((list) => (list.includes(key) ? list : [...list, key]));
  if (key === "card.number") {
    updateCardField("number", null);
  } else if (key === "card.code") {
    updateCardField("code", null);
  }
}

export function updateCardField(
  key: "cardholderName" | "brand" | "number" | "expMonth" | "expYear" | "code",
  value: string | null,
): void {
  if (typeof value === "string" && value.length > 0) {
    cipherFormClearedSecrets.update((list) => list.filter((entry) => entry !== `card.${key}`));
  }
  cipherForm.update((current) =>
    current
      ? {
          ...current,
          card: {
            ...(current.card ?? {}),
            [key]: value,
          },
        }
      : current,
  );
}

export function updateIdentityField(key: string, value: string): void {
  cipherForm.update((current) =>
    current
      ? {
          ...current,
          identity: {
            ...(current.identity ?? {}),
            [key]: value,
          },
        }
      : current,
  );
}

export function addCipherCustomField(kind: "text" | "hidden" | "boolean" = "text"): void {
  cipherFormCustomFields.update((list) => [
    ...list,
    {
      id: `cf-${nextCustomFieldDraftId++}`,
      originalName: null,
      name: "",
      kind,
      value: kind === "boolean" ? "false" : "",
      hasStoredHiddenValue: false,
      revealed: false,
      dirty: true,
    },
  ]);
}

export function updateCipherCustomField(
  id: string,
  patch: Partial<Pick<CustomFieldDraft, "name" | "kind" | "value">>,
): void {
  cipherFormCustomFields.update((list) =>
    list.map((field) => {
      if (field.id !== id || field.kind === "linked") {
        return field;
      }
      const nextKind = patch.kind ?? field.kind;
      let nextValue = patch.value !== undefined ? patch.value : field.value;
      if (patch.kind === "boolean" && nextValue !== "true" && nextValue !== "false") {
        nextValue = "false";
      }
      const clearedStoredHidden =
        patch.value !== undefined && patch.value.length > 0 ? false : field.hasStoredHiddenValue;
      return {
        ...field,
        ...patch,
        kind: nextKind,
        value: nextValue,
        hasStoredHiddenValue: clearedStoredHidden,
        dirty: true,
      };
    }),
  );
}

export function removeCipherCustomField(id: string): void {
  const existing = cipherFormCustomFields().find((f) => f.id === id);
  if (existing?.originalName) {
    const orig = existing.originalName;
    cipherFormRemovedCustomFields.update((names) =>
      names.includes(orig) ? names : [...names, orig],
    );
  }
  cipherFormCustomFields.update((list) => list.filter((f) => f.id !== id));
}

export function toggleCipherCustomFieldReveal(id: string): void {
  cipherFormCustomFields.update((list) =>
    list.map((f) => (f.id === id ? { ...f, revealed: !f.revealed } : f)),
  );
}

function attachCreateCustomFields(input: CipherMutationInput): CipherMutationInput {
  const fields: CustomFieldInput[] = [];
  for (const draft of cipherFormCustomFields()) {
    if (draft.kind === "linked") {
      continue;
    }
    const name = draft.name.trim();
    if (!name) {
      continue;
    }
    fields.push({
      name,
      value: draft.kind === "boolean" ? (draft.value === "true" ? "true" : "false") : draft.value,
      kind: draft.kind,
    });
  }
  return {
    ...input,
    fields: fields.length > 0 ? fields : null,
    removeFields: null,
  };
}

/**
 * On an edit, sends the name plus only the fields the user changed, so an
 * untouched password or TOTP seed is left alone instead of being cleared.
 */
function editPayload(input: CipherMutationInput): CipherMutationInput {
  const payload: CipherMutationInput = {
    cipherType: input.cipherType,
    name: input.name,
    expectedRevision: cipherFormBaseline()?.expectedRevision,
  };
  const target = payload as unknown as Record<string, unknown>;
  const source = input as unknown as Record<string, unknown>;
  const baseline = (cipherFormBaseline() ?? {}) as unknown as Record<string, unknown>;
  const cleared = cipherFormClearedSecrets();
  for (const key of cipherFormChangedFields()) {
    if (key === "name" || key === "cipherType") {
      continue;
    }
    if (key === "totp" && cipherFormTotpRemoved()) {
      target.totp = "";
      continue;
    }
    if (key === "card" && input.card) {
      const baseCard = (baseline.card ?? {}) as Record<string, unknown>;
      const curCard = input.card as unknown as Record<string, unknown>;
      const patch: Record<string, string | null> = {};
      for (const field of ["cardholderName", "brand", "number", "expMonth", "expYear", "code"]) {
        if (cleared.includes(`card.${field}`)) {
          patch[field] = "";
        } else if ((curCard[field] ?? "") !== (baseCard[field] ?? "")) {
          patch[field] = typeof curCard[field] === "string" ? (curCard[field] as string) : null;
        }
      }
      if (Object.keys(patch).length > 0) {
        target.card = patch;
      }
      continue;
    }
    if (key === "identity" && input.identity) {
      const baseId = (baseline.identity ?? {}) as Record<string, unknown>;
      const curId = input.identity as unknown as Record<string, unknown>;
      const patch: Record<string, string | null> = {};
      for (const field of Object.keys(curId)) {
        if ((curId[field] ?? "") !== (baseId[field] ?? "")) {
          patch[field] = typeof curId[field] === "string" ? (curId[field] as string) : "";
        }
      }
      if (Object.keys(patch).length > 0) {
        target.identity = patch;
      }
      continue;
    }
    if (key === "fields") {
      const removals = [...cipherFormRemovedCustomFields()];
      const upserts: CustomFieldInput[] = [];
      for (const draft of cipherFormCustomFields()) {
        if (draft.kind === "linked") {
          continue;
        }
        const trimmedName = draft.name.trim();
        if (!trimmedName) {
          continue;
        }
        const renamed =
          draft.originalName !== null &&
          draft.originalName.toLowerCase() !== trimmedName.toLowerCase();
        if (renamed && draft.originalName && !removals.includes(draft.originalName)) {
          removals.push(draft.originalName);
        }
        const changed = draft.originalName === null || renamed || Boolean(draft.dirty);
        if (!changed) {
          continue;
        }
        // Never overwrite an unrevealed hidden field with an empty string unless the user typed a value.
        if (draft.kind === "hidden" && draft.hasStoredHiddenValue && draft.value === "") {
          continue;
        }
        upserts.push({
          name: trimmedName,
          value:
            draft.kind === "boolean"
              ? draft.value === "true"
                ? "true"
                : "false"
              : draft.value,
          kind: draft.kind,
        });
      }
      if (removals.length > 0) {
        target.removeFields = removals;
      }
      if (upserts.length > 0) {
        target.fields = upserts;
      }
      continue;
    }
    target[key] = source[key];
  }
  return payload;
}

/** Leaves form view without saving. */
function closeCipherEditor(): void {
  pendingCipherFormLeave = null;
  cipherForm.set(null);
  cipherFormBaseline.set(null);
  cipherFormId.set(null);
  cipherFormOutcome.set(null);
  cipherFormDiscardConfirm.set(false);
  cipherFormHasStoredTotp.set(false);
  cipherFormTotpRemoved.set(false);
  cipherFormTotpRevealed.set(false);
  cipherFormCustomFields.set([]);
  cipherFormRemovedCustomFields.set([]);
  cipherCandidates.set(null);
  resetCipherFields();
  clearActionFocus();
}

/**
 * Cancels the form: a clean draft closes at once, a changed one asks first, so
 * a typed secret is not thrown away by a stray Esc.
 */
export function cancelCipherForm(): void {
  if (isSubmitting()) {
    return;
  }
  // Esc goes back to editing from the prompt itself rather than asking again.
  if (cipherFormDiscardConfirm()) {
    keepCipherFormEditing();
    return;
  }
  if (cipherFormIsDirty()) {
    cipherFormDiscardConfirm.set(true);
    return;
  }
  closeCipherEditor();
}

/** Throws the unsaved draft away, after the form asked. */
export function confirmCipherFormDiscard(): void {
  // A navigation that asked to leave runs once the draft is gone, so the row,
  // scope or Trash the user picked arrives without a second press.
  const leave = pendingCipherFormLeave;
  pendingCipherFormLeave = null;
  closeCipherEditor();
  leave?.();
}

/** Goes back to editing after the discard prompt, dropping a pending move. */
export function keepCipherFormEditing(): void {
  pendingCipherFormLeave = null;
  cipherFormDiscardConfirm.set(false);
}

// ---------------------------------------------------------------------------
// Type Picker
// ---------------------------------------------------------------------------

export type TypePickerChoice = AuthorableCipherType | "sshKey";

/** Opens the Type Picker: the "which kind?" step behind `Ctrl+N`. */
export function openTypePicker(): void {
  typePickerIndex.set(0);
  openModal("typePicker");
}

export function typePickerChoices(): TypePickerChoice[] {
  const choices: TypePickerChoice[] = ["login", "note"];
  if (canAuthorCategory("card")) {
    choices.push("card");
  }
  if (canAuthorCategory("identity")) {
    choices.push("identity");
  }
  choices.push("sshKey");
  return choices;
}

/** Moves the highlighted choice, keeping it inside the available options. */
export function moveTypePicker(delta: number): void {
  const count = typePickerChoices().length;
  typePickerIndex.update((current) => (current + delta + count) % count);
}

/** `Ctrl+N` again while the picker is open toggles the highlighted choice. */
export function cycleTypePicker(): void {
  moveTypePicker(1);
}

/** Creates the type the picker highlights. */
export function chooseTypePickerSelection(): void {
  const choices = typePickerChoices();
  selectTypePicker(choices[typePickerIndex()] ?? choices[0]);
}

/** Closes the picker and opens the Inspector Form or SSH Key modal for the chosen type. */
export function selectTypePicker(choice: TypePickerChoice): void {
  activeModal.set("none");
  clearActionFocus();
  if (choice === "sshKey") {
    openSshKey("create");
  } else {
    openCipherForm(choice);
  }
}

/** Opens the "go to item" resolver, which targets a cipher by name or id. */
export function openCipherResolve(): void {
  cipherResolveQuery.set("");
  cipherResolveError.set(null);
  cipherCandidates.set(null);
  openModal("cipherResolve");
}

/** Updates the resolver's query. */
export function updateCipherResolveQuery(value: string): void {
  cipherResolveQuery.set(value);
  cipherResolveError.set(null);
}

/**
 * Selects the row with `id`, clearing the search, category, scope, folder, and
 * collection when one of them hides it. Returns false when no row has that id.
 */
export function selectCipherById(id: string): boolean {
  // The resolver targets the active vault, so a hit there has to leave the
  // Trash first; otherwise the row is never in the list being searched.
  if (vaultView() === "trash") {
    leaveTrash();
  }
  const find = () => filteredItems().findIndex((row) => row.id === id);
  let index = find();
  if (index < 0) {
    resetFilters();
    query();
    index = find();
  }
  if (index < 0) {
    return false;
  }
  selectCipher(index);
  return true;
}

/**
 * Resolves the typed target and selects it. An exact id or name selects the
 * item directly; a name that matches several ciphers fills the candidate menu
 * instead, so the wrong item is never picked by accident.
 */
export function submitCipherResolve(): void {
  const target = cipherResolveQuery().trim();
  if (!target) {
    cipherResolveError.set("Enter an item name or id.");
    return;
  }
  const resolved = OmawardenBridge.resolveCipherTarget(target);
  if (resolved.ok && resolved.item) {
    if (selectCipherById(resolved.item.id)) {
      cipherCandidates.set(null);
      activeModal.set("none");
      clearActionFocus();
      return;
    }
    cipherResolveError.set(`Cipher '${target}' is not in the current vault.`);
    return;
  }
  if (resolved.candidates.length > 0) {
    cipherCandidates.set(resolved.candidates);
    cipherResolveError.set(resolved.error ?? "More than one item matched.");
    return;
  }
  cipherCandidates.set(null);
  cipherResolveError.set(resolved.error ?? `Cipher '${target}' not found.`);
}

/** Picks one candidate from the disambiguation menu and selects its row. */
export function pickCipherCandidate(candidate: CipherTargetCandidateView): void {
  if (!selectCipherById(candidate.id)) {
    cipherResolveError.set(`Cipher '${candidate.name}' is not in the current vault.`);
    return;
  }
  cipherCandidates.set(null);
  cipherResolveError.set(null);
  activeModal.set("none");
  clearActionFocus();
}

/**
 * Confirms a delete of the selected cipher.
 *
 * The daemon call blocks the app's thread, so it is deferred by a frame: the
 * dialog paints its "Deleting…" state first, then the call runs. A failure
 * leaves the dialog open so the error toast is read against the row.
 */
export function confirmDeleteCipher(permanent: boolean): void {
  if (isDeleting()) {
    return;
  }
  const cipher = mutableCipher();
  if (!cipher) {
    return;
  }
  isDeleting.set(true);
  defer(() => {
    try {
      const outcome: CipherMutationOutcomeView = OmawardenBridge.deleteCipher(cipher.id, permanent);
      if (outcome.ok) {
        notify(
          outcome.outcome || (permanent ? "Item deleted." : "Item deleted; pending sync."),
          "success",
        );
        inspector.set(null);
        selectedIndex.set(0);
        reloadVault();
        activeModal.set("none");
        clearActionFocus();
      } else {
        notify(outcome.error ?? "Could not delete the item.", "error");
      }
    } catch (error) {
      notify(`Delete failed: ${String(error)}`, "error");
    } finally {
      isDeleting.set(false);
    }
  });
}

/** Opens the permanent-delete confirmation for the selected Trash row. */
export function openTrashDelete(): void {
  if (vaultView() !== "trash") {
    return;
  }
  const row = selectedCipher();
  if (!row) {
    return;
  }
  cipherDeletePermanent.set(true);
  openModal("cipherDelete");
}

/**
 * Confirms a permanent delete of the selected Trash row.
 *
 * The purge blocks on the daemon, so it is deferred by a frame: the dialog
 * paints its "Deleting…" state first, then the call runs. A failure keeps the
 * row and the dialog so the error toast is read against it.
 */
export function confirmDeleteTrashCipher(): void {
  if (vaultView() !== "trash" || isDeleting()) {
    return;
  }
  const row = selectedCipher();
  if (!row) {
    return;
  }
  isDeleting.set(true);
  defer(() => {
    try {
      const outcome: CipherMutationOutcomeView = OmawardenBridge.deleteTrashCipher(row.id);
      if (outcome.ok) {
        notify(outcome.outcome || "Item permanently deleted.", "success");
        reloadTrash();
        activeModal.set("none");
        clearActionFocus();
      } else {
        notify(outcome.error ?? "Could not permanently delete the item.", "error");
      }
    } catch (error) {
      notify(`Delete failed: ${String(error)}`, "error");
    } finally {
      isDeleting.set(false);
    }
  });
}

/** Opens the soft-delete confirmation dialog for the selected active-vault cipher. */
export function openCipherDelete(): void {
  if (!mutableCipher()) {
    return;
  }
  cipherDeletePermanent.set(false);
  openModal("cipherDelete");
}
