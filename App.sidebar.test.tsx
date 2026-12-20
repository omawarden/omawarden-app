import { expect, open, test, type App } from "nsh/test";
import { OmawardenBridge } from "omawarden-app/native";
import {
  LOGIN_ITEM,
  MAIL_ITEM,
  TRASHED_ITEM,
  VAULT_ITEMS,
  openExpanded,
  openMock,
  openMockAt,
  type MockState,
} from "./test/headlessHelpers";

test("organization and collection scopes key by id, enforce permission flags, and support share/collections", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    organizations: [
      { id: "org-1", name: "Acme" },
      { id: "org-2", name: "Acme" },
    ],
    collections: [
      { id: "col-1", organizationId: "org-1", name: "Engineering" },
      { id: "col-2", organizationId: "org-1", name: "Ops" },
      { id: "col-3", organizationId: "org-2", name: "Finance" },
    ],
    items: [
      {
        id: "personal-1",
        title: "Personal Login",
        category: "login",
        username: "me",
        password: "secret",
      },
      {
        id: "org-item-1",
        title: "Org Policy Login",
        category: "login",
        username: "svc",
        organization: "Acme",
        organizationId: "org-1",
        collectionIds: ["col-1"],
        edit: false,
        viewPassword: false,
        canDelete: false,
      },
    ],
  });

  // Two orgs with the same display name stay distinct by engine id.
  expect(app.shows("id:nav-vault-org:org-1")).toBe(true);
  expect(app.shows("id:nav-vault-org:org-2")).toBe(true);
  expect(app.shows("id:nav-vault-collection:col-1")).toBe(false);
  expect(app.shows("id:nav-collection-col-1")).toBe(true);

  // Permission flags on read-only / view_password: false org cipher.
  await app.press("id:cipher-row-org-item-1");
  expect(app.texts()).toContain("Read-only");
  expect(app.shows("id:inspector-password-policy-notice")).toBe(true);
  expect(app.shows("id:edit-cipher")).toBe(false);
  expect(app.shows("id:delete-cipher")).toBe(false);
  expect(app.shows("id:share-cipher-btn")).toBe(false);

  // Share personal cipher into org-1 / col-1 with confirmation naming target & personal vault exit.
  await app.press("id:cipher-row-personal-1");
  expect(app.shows("id:share-cipher-btn")).toBe(true);
  await app.press("id:share-cipher-btn");
  await app.waitFor("id:cipher-share-panel");
  const warnText = app.texts().join(" ");
  expect(warnText).toContain("Acme");
  expect(warnText).toContain("Engineering");
  expect(warnText).toContain("leave your personal vault");
  await app.press("id:cipher-share-confirm");
  await app.waitFor("id:cipher-share-panel", { state: "gone" });

  // Now personal-1 belongs to org-1 and offers Collections assignment in replace mode.
  await app.waitFor("id:assign-collections-btn");
  await app.press("id:assign-collections-btn");
  await app.waitFor("id:cipher-collections-panel");
  await app.press("id:share-collection-col-2");
  await app.press("id:cipher-collections-confirm");
  await app.waitFor("id:cipher-collections-panel", { state: "gone" });

  // Absent org_write hides Share & Collections entries.
  const restricted = await openExpanded({
    phase: "unlocked",
    organizations: [{ id: "org-1", name: "Acme" }],
    collections: [{ id: "col-1", organizationId: "org-1", name: "Engineering" }],
    items: [LOGIN_ITEM],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });
  await restricted.press("id:cipher-row-login1");
  expect(restricted.shows("id:share-cipher-btn")).toBe(false);
  expect(restricted.shows("id:assign-collections-btn")).toBe(false);
});


test("folders are managed by engine id, hidden without folder_crud, and items can move between folders", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    folders: [
      { id: "fid-1", name: "Shared Name" },
      { id: "fid-2", name: "Shared Name" },
    ],
  });

  // Two folders with the same display name stay distinct by engine id.
  expect(app.shows("id:nav-folder-fid-1")).toBe(true);
  expect(app.shows("id:nav-folder-fid-2")).toBe(true);

  // Create a folder.
  await app.press("id:nav-folder-create");
  await app.waitFor("id:folder-form");
  await app.type("id:folder-form-name", "Banking");
  await app.press("id:folder-form-submit");
  await app.waitFor("id:nav-folder-folder-id-3");

  // Move LOGIN_ITEM into Banking via Inspector Form.
  await app.press("id:cipher-row-login1");
  await app.press("id:edit-cipher");
  await app.waitFor("id:inspector-form-folder-picker");
  await app.press("id:inspector-form-folder-folder-id-3");
  await app.press("id:inspector-form-submit");
  await app.waitFor("id:inspector-form", { state: "gone" });

  // Rename Banking -> Finance.
  await app.press("id:nav-folder-rename-folder-id-3");
  await app.waitFor("id:folder-form");
  await app.clear("id:folder-form-name");
  await app.type("id:folder-form-name", "Finance");
  await app.press("id:folder-form-submit");
  await app.waitFor("text:Finance");

  // Delete Finance asks confirmation naming the folder and unfiling items.
  await app.press("id:nav-folder-delete-folder-id-3");
  await app.waitFor("id:folder-delete-confirm-box");
  const confirmText = app.texts().join(" ");
  expect(confirmText).toContain("Finance");
  expect(confirmText).toContain("not deleted and will become unfiled");
  await app.press("id:folder-delete-confirm");
  await app.waitFor("id:nav-folder-folder-id-3", { state: "gone" });
  expect(app.shows("id:cipher-row-login1")).toBe(true);
});


test("folder write entries are hidden when folder_crud capability is absent", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [LOGIN_ITEM],
    folders: [{ id: "fid-1", name: "Work" }],
    capabilities: ["shared_lock_epoch", "vault_get"],
  });

  expect(app.shows("id:nav-folder-fid-1")).toBe(true);
  expect(app.shows("id:nav-folder-create")).toBe(false);
  expect(app.shows("id:nav-folder-rename-fid-1")).toBe(false);
  expect(app.shows("id:nav-folder-delete-fid-1")).toBe(false);
});


test("folders header keeps its height when the add-folder button hides and shows", async () => {
  for (const fontScale of [1, 2]) {
    const app = await openExpanded({
      phase: "unlocked",
      items: [LOGIN_ITEM],
      uiPrefs: { fontScale },
    });

    expect(app.shows("id:nav-folder-create")).toBe(true);
    const headingShown = app.layout("text:FOLDERS");
    const allShown = app.layout("id:nav-folder-all");

    await app.press("id:nav-vault-org:Acme");
    expect(app.shows("id:nav-folder-create")).toBe(false);
    const headingHidden = app.layout("text:FOLDERS");
    const allHidden = app.layout("id:nav-folder-all");

    expect(headingHidden?.y).toBe(headingShown?.y);
    expect(allHidden?.y).toBe(allShown?.y);

    await app.press("id:nav-vault-personal");
    expect(app.shows("id:nav-folder-create")).toBe(true);
    expect(app.layout("text:FOLDERS")?.y).toBe(headingShown?.y);
    expect(app.layout("id:nav-folder-all")?.y).toBe(allShown?.y);
  }
});


// ---------------------------------------------------------------------------
// Navigation Sidebar
// ---------------------------------------------------------------------------

test("the expanded workspace lists vaults, folders, the Trash and the account", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    email: "user@example.com",
    serverUrl: "https://vault.example.com",
    items: VAULT_ITEMS,
  });

  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.texts()).toContain("Omawarden");
  expect(app.texts()).toContain("VAULTS");
  expect(app.texts()).toContain("FOLDERS");

  // Every scope in projection order, organizations included, each with a count.
  expect(app.shows("id:nav-vault-all")).toBe(true);
  expect(app.shows("id:nav-vault-personal")).toBe(true);
  expect(app.shows("id:nav-vault-org:Acme")).toBe(true);

  // The folder group starts with its reset row, then the folder itself.
  expect(app.shows("id:nav-folder-all")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Work")).toBe(true);

  // The Trash closes the list of places and the account is the column's foot.
  expect(app.shows("id:nav-trash")).toBe(true);
  expect(app.shows("id:nav-user")).toBe(true);
  expect(app.texts()).toContain("user@example.com");
  expect(app.texts()).toContain("vault.example.com");
  expect(app.shows("id:nav-settings")).toBe(true);

  // Reading order runs vaults, folders, Trash, account: the Trash ends the
  // navigation and the account follows it, so neither is drawn among the
  // folders.
  const texts = app.texts();
  expect(texts.indexOf("Trash")).toBeGreaterThan(texts.indexOf("Work"));
  expect(texts.indexOf("Trash")).toBeLessThan(texts.indexOf("user@example.com"));

  // Expanded, the dropdown's trigger is gone: the sidebar is where a vault is
  // picked, so there is no second way to the same filter.
  expect(app.shows("id:scope-trigger")).toBe(false);
  expect(app.shows("id:scope-dropdown")).toBe(false);
});


test("an empty folder group keeps its heading and its reset row", async () => {
  const app = await openExpanded({ phase: "unlocked", items: [MAIL_ITEM] });

  // The layout must not move after a sync that brings folders, so the heading
  // is there from the start. `All Folders` alone is the group's body: it is
  // already the fallback, so an empty vault shows no hint beside it.
  expect(app.texts()).toContain("FOLDERS");
  expect(app.texts()).not.toContain("No folders");
  expect(app.shows("id:nav-folder-all")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Work")).toBe(false);
});


test("a vault row and a folder row filter independently and highlight together", async () => {
  // Three rows over two dimensions: `GitHub` is Acme/Work, `Personal Mail` is
  // personal/no folder, and `Work Mail` is personal/Work — the one row that is
  // in both the vault and the folder the case picks.
  const app = await openExpanded({
    phase: "unlocked",
    items: [
      ...VAULT_ITEMS,
      { id: "login3", title: "Work Mail", category: "login", username: "me@example.com", folder: "Work" },
    ],
  });

  // A vault row narrows the list to that vault.
  await app.press("id:nav-vault-personal");
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login3")).toBe(true);
  expect(app.viewStyle("id:nav-vault-personal")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-vault-all")?.backgroundColor).toBeUndefined();

  // A folder row is a second, independent dimension: the list shows the
  // intersection, and the vault row keeps its highlight.
  await app.press("id:nav-folder-folder:Work");
  expect(app.shows("id:cipher-row-login1")).toBe(false);
  expect(app.shows("id:cipher-row-login2")).toBe(false);
  expect(app.shows("id:cipher-row-login3")).toBe(true);
  expect(app.viewStyle("id:nav-vault-personal")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-folder-folder:Work")?.backgroundColor).toBeTruthy();

  // The reset row drops the folder filter and leaves the vault one alone.
  await app.press("id:nav-folder-all");
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login3")).toBe(true);
  expect(app.viewStyle("id:nav-vault-personal")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();
});


test("the folder list follows the selected vault", async () => {
  // Two vaults with disjoint folders: Acme holds Work and Infra, the personal
  // vault holds Home. A folder belongs to the vaults whose rows carry it, so
  // the folder group must re-read when the vault does.
  const app = await openExpanded({
    phase: "unlocked",
    items: [
      LOGIN_ITEM, // Acme / Work
      { id: "login4", title: "Acme Server", category: "login", organization: "Acme", folder: "Infra" },
      MAIL_ITEM, // personal / no folder
      { id: "login5", title: "Home Router", category: "login", folder: "Home" },
    ],
  });

  // All Vaults: every folder either vault holds.
  expect(app.shows("id:nav-folder-folder:Work")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Infra")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Home")).toBe(true);

  // The Acme vault lists Acme's folders only.
  await app.press("id:nav-vault-org:Acme");
  expect(app.shows("id:nav-folder-folder:Work")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Infra")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Home")).toBe(false);

  // The personal vault lists its own folder only.
  await app.press("id:nav-vault-personal");
  expect(app.shows("id:nav-folder-folder:Home")).toBe(true);
  expect(app.shows("id:nav-folder-folder:Work")).toBe(false);
  expect(app.shows("id:nav-folder-folder:Infra")).toBe(false);
});


test("a folder the new vault does not hold is dropped with the vault", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [
      LOGIN_ITEM, // Acme / Work
      MAIL_ITEM, // personal / no folder
      { id: "login5", title: "Home Router", category: "login", folder: "Home" },
    ],
  });

  // Pick Acme's folder, then change vault: `Work` is not a personal folder, so
  // keeping it would show an empty list under a row that is no longer drawn.
  await app.press("id:nav-vault-org:Acme");
  await app.press("id:nav-folder-folder:Work");
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(false);

  await app.press("id:nav-vault-personal");
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login5")).toBe(true);
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();
  expect(app.shows("id:nav-folder-folder:Work")).toBe(false);
});


test("the Trash row dims both groups and a folder row leaves the Trash", async () => {
  const app = await openExpanded({
    phase: "unlocked",
    items: [...VAULT_ITEMS, TRASHED_ITEM],
  });

  await app.press("id:nav-trash");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);

  // The Trash is a view, not a scope: neither group highlights, both dim, and
  // the rows still work because only their opacity changed.
  expect(app.viewStyle("id:nav-vault-all")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-vault-all")?.effectiveOpacity).toBeLessThan(1);
  expect(app.viewStyle("id:nav-folder-all")?.effectiveOpacity).toBeLessThan(1);
  expect(app.viewStyle("id:nav-trash")?.backgroundColor).toBeTruthy();

  // A folder row is clickable in the Trash and leaves it.
  await app.press("id:nav-folder-folder:Work");
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  expect(app.shows("id:cipher-row-login1")).toBe(true);
  expect(app.shows("id:cipher-row-login2")).toBe(false);
  expect(app.viewStyle("id:nav-vault-all")?.effectiveOpacity).toBe(1);
  expect(app.viewStyle("id:nav-folder-folder:Work")?.backgroundColor).toBeTruthy();
});


test("the toggle collapses and expands the sidebar", async () => {
  const app = await openExpanded({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.shows("id:nav-sidebar")).toBe(true);
  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(false);
  // The collapsed workspace is the app's original one, dropdown and all.
  expect(app.shows("id:scope-trigger")).toBe(true);

  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-trigger")).toBe(false);
});


test("collapsing closes an open scope dropdown, and Escape does not reach it", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  // Expanded, there is no trigger: the sidebar is where the vault is picked.
  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-trigger")).toBe(false);

  // A dropdown left open when the sidebar takes over would have no trigger to
  // close it again once the trigger itself is unmounted.
  await app.press("id:nav-sidebar-toggle");
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-dropdown")).toBe(false);

  // `scopeOpen` is a store signal that outlives the component, so the collapse
  // has to clear it rather than only unmount the dropdown: brought back
  // collapsed, the dropdown must still be closed.
  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(false);
  expect(app.shows("id:scope-dropdown")).toBe(false);

  // And Escape finds nothing to close, so it leaves the layout alone.
  await app.keyboard.press("escape");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  expect(app.shows("id:nav-sidebar")).toBe(false);

  // `Ctrl+\` clears it the same way, since it runs the same function.
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-dropdown")).toBe(false);
});


test("the item list and the inspector share one draggable boundary", async () => {
  const app = await openExpanded({ phase: "unlocked", items: VAULT_ITEMS });

  // Expanded, the two content panes are one group with one handle; the sidebar
  // is a column beside them, so there is no second handle to drag. With nothing
  // selected the inspector pane draws its empty state, as it always has.
  expect(app.count("label:Resize the item list")).toBe(1);
  expect(app.shows("id:vault-item-list")).toBe(true);
  expect(app.shows("id:empty-inspector")).toBe(true);

  // The drag is the group's, and it leaves both panes laid out. Headless has no
  // seam for a frame's width, so what this asserts is that the boundary moves
  // without the layout losing a pane.
  await app.drag("label:Resize the item list", { x: 120, y: 0 });
  expect(app.shows("id:vault-item-list")).toBe(true);
  expect(app.shows("id:empty-inspector")).toBe(true);

  // Collapsed, there is no group to drag: the panes are the plain row, and a
  // window resize brings the expanded layout back with its handle.
  await app.press("id:nav-sidebar-toggle");
  expect(app.count("label:Resize the item list")).toBe(0);
  await app.press("id:nav-sidebar-toggle");
  expect(app.count("label:Resize the item list")).toBe(1);
});


test("the collapsed layout has no rail and no sidebar furniture", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  // Collapsed is the app's original layout, not a narrow version of the
  // expanded one: no column, no rail, no icon strip, no hover target. The only
  // trace of the sidebar is the toggle that brings it back.
  expect(app.shows("id:nav-sidebar")).toBe(false);
  expect(app.shows("id:nav-trash")).toBe(false);
  expect(app.shows("id:nav-user")).toBe(false);
  expect(app.shows("id:nav-vault-all")).toBe(false);
  expect(app.shows("id:nav-sidebar-toggle")).toBe(true);

  // The trigger, the tabs and the panes are the whole row again.
  expect(app.shows("id:scope-trigger")).toBe(true);
  expect(app.shows("id:category-all")).toBe(true);
  expect(app.shows("id:vault-item-list")).toBe(true);
});


test("Ctrl+\\ toggles the sidebar", async () => {
  const app = await openMock({ phase: "unlocked", items: VAULT_ITEMS });

  expect(app.shows("id:nav-sidebar")).toBe(false);
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(false);
});


test("Ctrl+\\ keeps an open draft and its typing", async () => {
  const app = await openMock({ phase: "unlocked", items: [LOGIN_ITEM] });

  await app.press("id:cipher-row-login1");
  await app.keyboard.press("mod+e");
  await app.type("id:inspector-form-name", " typed");
  expect(app.value("id:inspector-form-name")).toBe("GitHub typed");

  // Collapsing is a layout change, not a navigation: the draft is not a
  // navigation target, so the leave guard has nothing to ask and the form is
  // still mounted with its typing when the sidebar comes back.
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.value("id:inspector-form-name")).toBe("GitHub typed");
  await app.keyboard.press("ctrl+\\");
  expect(app.shows("id:nav-sidebar")).toBe(false);
  expect(app.value("id:inspector-form-name")).toBe("GitHub typed");
});


test("collapsing leaves the vault filters alone", async () => {
  const app = await openExpanded({ phase: "unlocked", items: VAULT_ITEMS });

  await app.press("id:nav-vault-personal");
  expect(app.shows("id:cipher-row-login2")).toBe(true);

  await app.press("id:nav-sidebar-toggle");
  // The same filter, now shown through the collapsed header: hiding the
  // sidebar is a layout change, not a filter change.
  expect(app.texts()).toContain("Scope: My Vault");
  expect(app.shows("id:cipher-row-login2")).toBe(true);
  expect(app.shows("id:cipher-row-login1")).toBe(false);
});


test("a narrow window renders collapsed and disables the toggle without rewriting the preference", async () => {
  const app = await openMockAt(900, 620, {
    phase: "unlocked",
    uiPrefs: { sidebarCollapsed: false },
    items: VAULT_ITEMS,
  });

  // 900 is below NAV_SIDEBAR_MIN_WINDOW_WIDTH (1140): the workspace falls back
  // to the collapsed layout even though the preference asks for the sidebar.
  expect(app.shows("id:nav-sidebar")).toBe(false);
  expect(app.shows("id:scope-trigger")).toBe(true);
  expect(app.shows("id:nav-sidebar-toggle")).toBe(true);
  expect(app.enabled("id:nav-sidebar-toggle")).toBe(false);

  // Growing the window brings it back, so the preference was never rewritten.
  await app.setViewport(1440, 960);
  expect(app.shows("id:nav-sidebar")).toBe(true);
  expect(app.shows("id:scope-trigger")).toBe(false);
});


test("the sidebar's preference survives a relaunch", async () => {
  const app = await openExpanded({ phase: "unlocked", items: VAULT_ITEMS });

  await app.press("id:nav-sidebar-toggle");
  expect(app.shows("id:nav-sidebar")).toBe(false);

  // The choice is written behind the press so the collapse paints first. A
  // relaunch must not read it before the write lands.
  await app.waitUntil(() => OmawardenBridge.getUiPrefs().sidebarCollapsed);

  // A relaunch reads the same process-wide preferences a real launch reads
  // from `ui.json`; the collapsed choice must come back with it.
  const reloaded = await open("./App.tsx", {
    width: 1440,
    height: 960,
    platform: "linux",
    host: { params: { mock: true } },
  });
  await reloaded.waitFor("id:nav-sidebar", { state: "gone" });
  expect(reloaded.shows("id:scope-trigger")).toBe(true);
});


function collectionsFixture(
  options: {
    includeOpsItem?: boolean;
    includeGlobex?: boolean;
    includeWorkFolder?: boolean;
    includeTrash?: boolean;
    overrides?: MockState;
  } = {},
): MockState {
  const {
    includeOpsItem = true,
    includeGlobex = true,
    includeWorkFolder = false,
    includeTrash = false,
    overrides,
  } = options;
  const organizations = [
    { id: "org-1", name: "Acme" },
    ...(includeGlobex ? [{ id: "org-2", name: "Globex" }] : []),
  ];
  const collections = [
    { id: "col-1", organizationId: "org-1", name: "Engineering" },
    { id: "col-2", organizationId: "org-1", name: "Ops" },
    ...(includeGlobex ? [{ id: "col-3", organizationId: "org-2", name: "Finance" }] : []),
  ];
  const items: Array<Record<string, unknown>> = [
    includeWorkFolder
      ? {
          id: "work-item",
          title: "Work Folder Login",
          category: "login",
          username: "me",
          folder: "Work",
          folderId: "fid-1",
        }
      : {
          id: "personal-1",
          title: "Personal Login",
          category: "login",
          username: "me",
          password: "secret",
        },
    {
      id: "org-1-eng",
      title: "Acme Build Server",
      category: "login",
      username: "ci",
      organization: "Acme",
      organizationId: "org-1",
      collectionIds: ["col-1"],
    },
    ...(includeOpsItem
      ? [
          {
            id: "org-1-ops",
            title: "Acme Pager",
            category: "secureNote",
            organization: "Acme",
            organizationId: "org-1",
            collectionIds: ["col-2"],
          },
        ]
      : []),
    ...(includeGlobex
      ? [
          {
            id: "org-2-fin",
            title: "Globex Billing",
            category: "card",
            organization: "Globex",
            organizationId: "org-2",
            collectionIds: ["col-3"],
          },
        ]
      : []),
    ...(includeTrash ? [TRASHED_ITEM] : []),
  ];
  return {
    phase: "unlocked",
    organizations,
    collections,
    ...(includeWorkFolder ? { folders: [{ id: "fid-1", name: "Work" }] } : {}),
    items,
    ...overrides,
  };
}


test("sidebar renders COLLECTIONS below FOLDERS with live counts and hides it when empty or in Personal", async () => {
  const app = await openExpanded(collectionsFixture({ includeOpsItem: false }));

  // VAULTS contains only All Vaults, Personal, and organizations — no collection rows.
  expect(app.shows("id:nav-vault-all")).toBe(true);
  expect(app.shows("id:nav-vault-personal")).toBe(true);
  expect(app.shows("id:nav-vault-org:org-1")).toBe(true);
  expect(app.shows("id:nav-vault-org:org-2")).toBe(true);
  expect(app.shows("id:nav-vault-collection:col-1")).toBe(false);
  expect(app.shows("id:nav-vault-collection:col-2")).toBe(false);
  expect(app.shows("id:nav-vault-collection:col-3")).toBe(false);

  // COLLECTIONS renders below FOLDERS with no "All Collections" reset row.
  const texts = app.texts();
  const foldersIdx = texts.indexOf("FOLDERS");
  const collectionsIdx = texts.indexOf("COLLECTIONS");
  expect(foldersIdx).toBeGreaterThanOrEqual(0);
  expect(collectionsIdx).toBeGreaterThan(foldersIdx);
  expect(texts).not.toContain("All Collections");

  // All collections (including 0-item Ops) render keyed by stable engine id with live counts.
  expect(app.shows("id:nav-collection-col-1")).toBe(true);
  expect(app.shows("id:nav-collection-col-2")).toBe(true);
  expect(app.shows("id:nav-collection-col-3")).toBe(true);
  const trashIdx = texts.indexOf("Trash");
  expect(texts.slice(collectionsIdx, trashIdx)).toEqual([
    "COLLECTIONS",
    "Engineering",
    "1",
    "Ops",
    "0",
    "Finance",
    "1",
  ]);

  // Selecting Personal hides the entire COLLECTIONS section.
  await app.press("id:nav-vault-personal");
  expect(app.texts()).not.toContain("COLLECTIONS");
  expect(app.shows("id:nav-collection-col-1")).toBe(false);
  expect(app.shows("id:nav-collection-col-2")).toBe(false);
  expect(app.shows("id:nav-collection-col-3")).toBe(false);

  // An account with no collections omits COLLECTIONS completely.
  const personalOnly = await openExpanded({
    phase: "unlocked",
    items: [LOGIN_ITEM],
  });
  expect(personalOnly.texts()).not.toContain("COLLECTIONS");
});


test("collections filter items within the active Vault, narrow by organization, and reset on incompatible Vault switch", async () => {
  const app = await openExpanded(collectionsFixture());

  // In All Vaults, selecting Engineering filters to its items only.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  expect(app.shows("id:cipher-row-org-2-fin")).toBe(false);
  expect(app.shows("id:cipher-row-personal-1")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();

  // Switching to Acme (which owns col-1) narrows COLLECTIONS to Acme's collections
  // and keeps col-1 active.
  await app.press("id:nav-vault-org:org-1");
  expect(app.shows("id:nav-collection-col-1")).toBe(true);
  expect(app.shows("id:nav-collection-col-2")).toBe(true);
  expect(app.shows("id:nav-collection-col-3")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);

  // Switching to Globex (which does NOT own col-1) clears the collection filter
  // and narrows COLLECTIONS to Globex's collections.
  await app.press("id:nav-vault-org:org-2");
  expect(app.shows("id:nav-collection-col-1")).toBe(false);
  expect(app.shows("id:nav-collection-col-2")).toBe(false);
  expect(app.shows("id:nav-collection-col-3")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-3")?.backgroundColor).toBeUndefined();
  expect(app.shows("id:cipher-row-org-2-fin")).toBe(true);

  // Selecting col-3 then switching to Personal clears the collection filter and hides COLLECTIONS.
  await app.press("id:nav-collection-col-3");
  expect(app.viewStyle("id:nav-collection-col-3")?.backgroundColor).toBeTruthy();
  await app.press("id:nav-vault-personal");
  expect(app.shows("id:nav-collection-col-3")).toBe(false);
  expect(app.shows("id:cipher-row-personal-1")).toBe(true);
});


test("COLLECTIONS is mutually exclusive with FOLDERS, toggles off on re-click/reset, and dims/leaves in Trash", async () => {
  const app = await openExpanded(
    collectionsFixture({ includeGlobex: false, includeWorkFolder: true, includeTrash: true }),
  );

  // Initially All Folders is highlighted.
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();

  // Pick a folder, then pick a collection: folder clears, All Folders unhighlights.
  await app.press("id:nav-folder-fid-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(false);
  expect(app.viewStyle("id:nav-folder-fid-1")?.backgroundColor).toBeTruthy();

  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-work-item")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-folder-fid-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeUndefined();

  // Picking a folder clears the active collection.
  await app.press("id:nav-folder-fid-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();

  // Picking a collection then clicking All Folders clears the collection.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:nav-folder-all");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();

  // Re-clicking the currently selected collection clears it.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();

  // Clicking the active Vault row clears the collection filter.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:nav-vault-all");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-folder-all")?.backgroundColor).toBeTruthy();

  // In Trash, COLLECTIONS rows dim and do not highlight; clicking a collection
  // (even the one previously active) leaves Trash and activates that collection.
  await app.press("id:nav-collection-col-1");
  await app.press("id:nav-trash");
  expect(app.shows("id:cipher-row-trashed1")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();
  expect(app.viewStyle("id:nav-collection-col-1")?.effectiveOpacity).toBeLessThan(1);

  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:cipher-row-trashed1")).toBe(false);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.effectiveOpacity).toBe(1);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();
});


test("collapsed Scope Dropdown displays live Vault Scopes and conditional Collections with live counts", async () => {
  const app = await openMock(collectionsFixture({ includeOpsItem: false, includeTrash: true }));

  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-dropdown")).toBe(true);

  // Vault Scope reflects live scopeOptions (organizations, no collection:* entries).
  expect(app.shows("id:scope-all")).toBe(true);
  expect(app.shows("id:scope-personal")).toBe(true);
  expect(app.shows("id:scope-org:org-1")).toBe(true);
  expect(app.shows("id:scope-org:org-2")).toBe(true);
  expect(app.shows("id:scope-collection:col-1")).toBe(false);

  // Collections section renders with live counts (including 0-item Ops) and no All Collections row.
  const texts = app.texts();
  const collectionsIdx = texts.indexOf("Collections");
  expect(collectionsIdx).toBeGreaterThanOrEqual(0);
  expect(texts).not.toContain("All Collections");
  expect(app.shows("id:scope-collection-col-1")).toBe(true);
  expect(app.shows("id:scope-collection-col-2")).toBe(true);
  expect(app.shows("id:scope-collection-col-3")).toBe(true);
  const hintIdx = texts.indexOf(
    "Scope filters apply together with the category tabs and the search text.",
  );
  expect(texts.slice(collectionsIdx, hintIdx)).toEqual([
    "Collections",
    "Engineering",
    "1",
    "Ops",
    "0",
    "Finance",
    "1",
  ]);

  // Switching to Personal hides the Collections section.
  await app.press("id:scope-personal");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  await app.press("id:scope-trigger");
  expect(app.texts()).not.toContain("Collections");
  expect(app.shows("id:scope-collection-col-1")).toBe(false);
  expect(app.shows("id:scope-collection-col-2")).toBe(false);
  expect(app.shows("id:scope-collection-col-3")).toBe(false);

  // Returning to All Vaults then opening Trash hides Collections in Trash view.
  await app.press("id:scope-all");
  await app.press("id:scope-trigger");
  await app.press("id:scope-trash");
  await app.press("id:scope-trigger");
  expect(app.texts()).not.toContain("Collections");
  expect(app.shows("id:scope-collection-col-1")).toBe(false);

  // An account with no collections omits Collections completely.
  const personalOnly = await openMock({
    phase: "unlocked",
    items: [LOGIN_ITEM],
  });
  await personalOnly.press("id:scope-trigger");
  expect(personalOnly.texts()).not.toContain("Collections");
});


test("collapsed Scope Dropdown supports Vault-scoped Collections and Folder/Collection mutual exclusion", async () => {
  const app = await openMock(collectionsFixture({ includeWorkFolder: true }));

  // Open dropdown and capture active vs inactive row background colors.
  await app.press("id:scope-trigger");
  const activeBg = app.viewStyle("id:scope-folder-all")?.backgroundColor;
  const inactiveBg = app.viewStyle("id:scope-fid-1")?.backgroundColor;
  expect(activeBg).toBeTruthy();
  expect(inactiveBg).toBeTruthy();
  expect(activeBg).not.toBe(inactiveBg);

  // Pick a folder, then pick a collection: closes dropdown, filters items, clears folder, unhighlights All Folders.
  await app.press("id:scope-fid-1");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(false);

  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  expect(app.shows("id:scope-dropdown")).toBe(false);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-work-item")).toBe(false);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);

  await app.press("id:scope-trigger");
  expect(app.viewStyle("id:scope-collection-col-1")?.backgroundColor).toBe(activeBg);
  expect(app.viewStyle("id:scope-fid-1")?.backgroundColor).toBe(inactiveBg);
  expect(app.viewStyle("id:scope-folder-all")?.backgroundColor).toBe(inactiveBg);

  // Switching to Acme (owns col-1) narrows Collections and keeps col-1 active.
  await app.press("id:scope-org:org-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-collection-col-1")).toBe(true);
  expect(app.shows("id:scope-collection-col-2")).toBe(true);
  expect(app.shows("id:scope-collection-col-3")).toBe(false);
  expect(app.viewStyle("id:scope-collection-col-1")?.backgroundColor).toBe(activeBg);

  // Clicking the active Vault (Acme) clears the collection filter.
  await app.press("id:scope-org:org-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  await app.press("id:scope-trigger");
  expect(app.viewStyle("id:scope-collection-col-1")?.backgroundColor).toBe(inactiveBg);
  expect(app.viewStyle("id:scope-folder-all")?.backgroundColor).toBe(activeBg);

  // Switching to Globex while col-1 is active clears the collection filter and narrows to Globex's collections.
  await app.press("id:scope-collection-col-1");
  await app.press("id:scope-trigger");
  await app.press("id:scope-org:org-2");
  expect(app.shows("id:cipher-row-org-2-fin")).toBe(true);
  await app.press("id:scope-trigger");
  expect(app.shows("id:scope-collection-col-1")).toBe(false);
  expect(app.shows("id:scope-collection-col-3")).toBe(true);
  expect(app.viewStyle("id:scope-collection-col-3")?.backgroundColor).toBe(inactiveBg);

  // Return to All Vaults to test folder, All Folders, and re-click resets.
  await app.press("id:scope-all");
  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-work-item")).toBe(false);

  // Selecting a folder clears the collection filter.
  await app.press("id:scope-trigger");
  await app.press("id:scope-fid-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(false);

  // Selecting All Folders clears the collection filter.
  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  await app.press("id:scope-trigger");
  await app.press("id:scope-folder-all");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);

  // Re-clicking the active collection clears the collection filter.
  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(false);
  await app.press("id:scope-trigger");
  await app.press("id:scope-collection-col-1");
  expect(app.shows("id:cipher-row-work-item")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-org-1-ops")).toBe(true);
  await app.press("id:scope-trigger");
  expect(app.viewStyle("id:scope-collection-col-1")?.backgroundColor).toBe(inactiveBg);
  expect(app.viewStyle("id:scope-folder-all")?.backgroundColor).toBe(activeBg);
});


test("collections sharing a display name render as distinct rows keyed by engine id", async () => {
  const app = await openExpanded(
    collectionsFixture({
      overrides: {
        collections: [
          { id: "col-a", organizationId: "org-1", name: "Shared" },
          { id: "col-b", organizationId: "org-2", name: "Shared" },
        ],
        items: [
          {
            id: "org-1-shared",
            title: "Acme Shared Secret",
            category: "login",
            username: "acme",
            organization: "Acme",
            organizationId: "org-1",
            collectionIds: ["col-a"],
          },
          {
            id: "org-2-shared",
            title: "Globex Shared Secret",
            category: "login",
            username: "globex",
            organization: "Globex",
            organizationId: "org-2",
            collectionIds: ["col-b"],
          },
        ],
      },
    }),
  );

  // Both rows render distinctly by engine id despite sharing the display name "Shared".
  expect(app.shows("id:nav-collection-col-a")).toBe(true);
  expect(app.shows("id:nav-collection-col-b")).toBe(true);

  await app.press("id:nav-collection-col-a");
  expect(app.shows("id:cipher-row-org-1-shared")).toBe(true);
  expect(app.shows("id:cipher-row-org-2-shared")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-a")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-collection-col-b")?.backgroundColor).toBeUndefined();

  await app.press("id:nav-collection-col-b");
  expect(app.shows("id:cipher-row-org-1-shared")).toBe(false);
  expect(app.shows("id:cipher-row-org-2-shared")).toBe(true);
  expect(app.viewStyle("id:nav-collection-col-b")?.backgroundColor).toBeTruthy();
  expect(app.viewStyle("id:nav-collection-col-a")?.backgroundColor).toBeUndefined();
});


test("clicking a collection row while editing a cipher with unsaved changes triggers the leave guard", async () => {
  const app = await openExpanded(collectionsFixture());

  await app.press("id:cipher-row-personal-1");
  await app.keyboard.press("mod+e");
  expect(app.shows("id:inspector-form")).toBe(true);
  await app.type("id:inspector-form-name", " edited");
  expect(app.value("id:inspector-form-name")).toBe("Personal Login edited");

  // Pressing a collection row asks before discarding and keeps the draft on Keep Editing.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  expect(app.shows("id:inspector-form")).toBe(true);
  await app.press("id:inspector-form-keep");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(false);
  expect(app.value("id:inspector-form-name")).toBe("Personal Login edited");
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeUndefined();

  // Pressing again and confirming Discard drops the draft and activates the collection filter.
  await app.press("id:nav-collection-col-1");
  expect(app.shows("id:inspector-form-discard-confirm")).toBe(true);
  await app.press("id:inspector-form-discard");
  expect(app.shows("id:inspector-form")).toBe(false);
  expect(app.shows("id:cipher-row-org-1-eng")).toBe(true);
  expect(app.shows("id:cipher-row-personal-1")).toBe(false);
  expect(app.viewStyle("id:nav-collection-col-1")?.backgroundColor).toBeTruthy();
});

