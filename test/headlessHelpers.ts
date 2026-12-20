/**
 * Shared fixtures and launch helpers for headless `nsh test` suites.
 *
 * `nsh test --jobs` (`nsh-testing-0.10.1`) spawns a separate OS runner process
 * per concurrent test file, so Rust process-wide `Engine Adapter` `Mock` statics
 * are isolated across test files without cross-file state leakage.
 */
import { open } from "nsh/test";

export type MockState = Record<string, unknown>;

// Every case that does not say otherwise runs the collapsed workspace, which is
// the layout the app has always had. The expanded layout has its own cases.
export const COLLAPSED = { sidebarCollapsed: true };

/**
 * The host every mock view pretends to run on.
 *
 * `open()` already asks for the Linux NSH platform, so the Rust-side mock is
 * told the same thing. Without it the dependency and Diagnose views follow
 * whichever OS compiled the test binary, and the suite asserted Linux rows on a
 * Mac while the app correctly rendered macOS ones.
 */
export const MOCK_HOST = "linux";

export function withCollapsed(mockState: MockState): MockState {
  const prefs = (mockState.uiPrefs ?? {}) as Record<string, unknown>;
  return { ...mockState, host: mockState.host ?? MOCK_HOST, uiPrefs: { ...COLLAPSED, ...prefs } };
}

function openApp(
  mockState: MockState,
  options: {
    width?: number;
    height?: number;
    clock?: Record<string, never>;
    params?: Record<string, unknown>;
  } = {},
) {
  return open("./App.tsx", {
    width: options.width ?? 1440,
    height: options.height ?? 960,
    platform: "linux",
    ...(options.clock ? { clock: options.clock } : {}),
    host: { params: { mock: true, mockState, ...options.params } },
  });
}

export function openMock(mockState: MockState, params: Record<string, unknown> = {}) {
  return openApp(withCollapsed(mockState), { params });
}

export function openMockWithClock(mockState: MockState, params: Record<string, unknown> = {}) {
  return openApp(withCollapsed(mockState), { clock: {}, params });
}

export function openMockAt(width: number, height: number, mockState: MockState) {
  return openApp(withCollapsed(mockState), { width, height });
}

/**
 * Opens the app with the sidebar expanded, which needs a window wide enough for
 * it: 1440 clears `NAV_SIDEBAR_MIN_WINDOW_WIDTH`.
 */
export function openExpanded(mockState: MockState, params: Record<string, unknown> = {}) {
  const prefs = (mockState.uiPrefs ?? {}) as Record<string, unknown>;
  return openApp(
    {
      ...mockState,
      host: mockState.host ?? MOCK_HOST,
      uiPrefs: { ...prefs, sidebarCollapsed: false },
    },
    { params },
  );
}

export const LOGIN_ITEM: Record<string, unknown> = {
  id: "login1",
  title: "GitHub",
  category: "login",
  username: "octocat",
  password: "hunter2",
  totp: "JBSWY3DPEHPK3PXP",
  uris: ["https://github.com/login"],
  favorite: true,
  organization: "Acme",
  folder: "Work",
  passwordHistory: [
    { password: "old-password", changedAt: "2026-01-01" },
    { password: "older-password", changedAt: "2025-06-01" },
  ],
  fields: [
    { name: "API Token", value: "token-abc-123", kind: "hidden" },
    { name: "Region", value: "us-east-1", kind: "text" },
  ],
  attachments: [{ id: "att1", filename: "notes.txt", size: 2048 }],
};

export const MAIL_ITEM: Record<string, unknown> = {
  id: "login2",
  title: "Personal Mail",
  category: "login",
  username: "me@example.com",
  password: "mail-pass",
};

export const CARD_ITEM: Record<string, unknown> = {
  id: "card1",
  title: "Travel Card",
  category: "card",
  card: {
    cardholderName: "Ada Lovelace",
    brand: "Visa",
    number: "4111111111111111",
    expMonth: "5",
    expYear: "2030",
    code: "123",
  },
};

export const IDENTITY_ITEM: Record<string, unknown> = {
  id: "identity1",
  title: "Passport",
  category: "identity",
  identity: {
    fullName: "Ada Lovelace",
    username: "ada",
    company: "Analytical Engines",
    email: "ada@example.com",
    phone: "+44 20 7946 0000",
    ssn: "111-22-3333",
    passportNumber: "P1234567",
    licenseNumber: "L7654321",
    address1: "1 St James's Square",
    city: "London",
    postalCode: "SW1Y 4LE",
    country: "United Kingdom",
  },
};

export const NOTE_ITEM: Record<string, unknown> = {
  id: "note1",
  title: "Recovery Codes",
  category: "secureNote",
  notes: "code-one\ncode-two",
};

export const SSH_ITEM: Record<string, unknown> = {
  id: "ssh1",
  title: "Work Key",
  category: "sshKey",
  ssh: {
    keyType: "ED25519",
    fingerprint: "SHA256:abcdefghijklmnop",
    publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample",
    privateKey:
      "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret-material\n-----END OPENSSH PRIVATE KEY-----",
  },
};

// A real, parseable OpenSSH ed25519 key (a throwaway fixture) so the import
// path's preview and the saved item's inspector carry the same material.
export const IMPORTED_SSH_KEY_PEM =
  "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n" +
  "QyNTUxOQAAACDR7YcuJorl4z0GjvlCRHFjaf/GkQesvcExg/Q9U4avpAAAAJhp9jsXafY7\n" +
  "FwAAAAtzc2gtZWQyNTUxOQAAACDR7YcuJorl4z0GjvlCRHFjaf/GkQesvcExg/Q9U4avpA\n" +
  "AAAECK8QucQD6uVKWOM8q8h5etLaPHPAQe/Oqkb2ChGWF5UtHthy4miuXjPQaO+UJEcWNp\n" +
  "/8aRB6y9wTGD9D1Thq+kAAAADm9tYXdhcmRlbi10ZXN0AQIDBAUGBw==\n" +
  "-----END OPENSSH PRIVATE KEY-----";

// A trashed login with a deletion date.
export const TRASHED_ITEM: Record<string, unknown> = {
  id: "trashed1",
  title: "Old GitHub",
  category: "login",
  username: "octocat",
  password: "hunter2",
  deletedAt: "2026-01-15T10:30:00Z",
  organization: "Acme",
  folder: "Work",
};

// An older trashed item, to verify newest-deleted-first sort.
export const OLDER_TRASHED_ITEM: Record<string, unknown> = {
  id: "trashed2",
  title: "Ancient Login",
  category: "login",
  deletedAt: "2026-01-01T00:00:00Z",
};

// A trashed secure note, for category tab filtering in Trash.
export const TRASHED_NOTE: Record<string, unknown> = {
  id: "trashed3",
  title: "Old Notes",
  category: "secureNote",
  notes: "some notes",
  deletedAt: "2026-02-01T12:00:00Z",
};

export const TRASH_ITEMS: Array<Record<string, unknown>> = [
  TRASHED_ITEM,
  OLDER_TRASHED_ITEM,
  TRASHED_NOTE,
];

export const VAULT_ITEMS: Array<Record<string, unknown>> = [
  LOGIN_ITEM,
  MAIL_ITEM,
  CARD_ITEM,
  IDENTITY_ITEM,
  NOTE_ITEM,
  SSH_ITEM,
];

export const IMAGE_ATTACHMENT_ITEM: Record<string, unknown> = {
  id: "img1",
  title: "Photos",
  category: "login",
  username: "ada",
  password: "photo-pass",
  attachments: [{ id: "imgatt", filename: "photo.png", size: 4096 }],
};

export const REPROMPT_ITEM: Record<string, unknown> = {
  ...LOGIN_ITEM,
  id: "secure1",
  title: "Protected Login",
  organization: null,
  folder: null,
  reprompt: 1,
};
