import {
  expect,
  open,
  test,
  type AccessibilityNode,
  type LayoutTreeNode,
  type ViewLayout,
} from "nsh/test";

type MockState = Record<string, unknown>;

const VIEWPORT = { width: 1440, height: 960 };

const SAMPLE_ITEMS: Record<string, unknown>[] = [
  {
    id: "login-1",
    title: "Example Login",
    category: "login",
    username: "user@example.com",
    password: "example-password",
    uris: ["https://vault.example.com/login"],
    favorite: true,
    organization: "Acme",
    folder: "Work",
  },
  {
    id: "login-2",
    title: "Personal Mail",
    category: "login",
    username: "mail@example.com",
    password: "mail-password",
  },
];

function openApp(
  mockState: MockState,
  options: { sidebarCollapsed?: boolean; width?: number; height?: number } = {},
) {
  const sidebarCollapsed = options.sidebarCollapsed ?? false;
  const prefs = (mockState.uiPrefs ?? {}) as Record<string, unknown>;
  return open("./App.tsx", {
    width: options.width ?? VIEWPORT.width,
    height: options.height ?? VIEWPORT.height,
    platform: "linux",
    host: {
      params: {
        mock: true,
        mockState: {
          host: "linux",
          serverUrl: "https://vault.example.com",
          email: "user@example.com",
          ...mockState,
          uiPrefs: { sidebarCollapsed, ...prefs },
        },
      },
    },
  });
}

function collectAccessibilityNodes(root: AccessibilityNode | null): AccessibilityNode[] {
  if (!root) {
    return [];
  }
  const nodes: AccessibilityNode[] = [root];
  for (const child of root.children) {
    nodes.push(...collectAccessibilityNodes(child));
  }
  return nodes;
}

function findAccessibilityNode(
  root: AccessibilityNode | null,
  predicate: (node: AccessibilityNode) => boolean,
): AccessibilityNode | undefined {
  return collectAccessibilityNodes(root).find(predicate);
}

function findLayoutNode(
  roots: LayoutTreeNode[],
  testID: string,
): LayoutTreeNode | undefined {
  for (const node of roots) {
    if (node.testID === testID) {
      return node;
    }
    const nested = findLayoutNode(node.children, testID);
    if (nested) {
      return nested;
    }
  }
  return undefined;
}

function expectVisibleInViewport(
  layout: ViewLayout | null,
  viewport: { width: number; height: number } = VIEWPORT,
): ViewLayout {
  expect(layout).not.toBeNull();
  const frame = layout!;
  expect(frame.hidden).toBe(false);
  expect(frame.clipped).toBe(false);
  expect(frame.width).toBeGreaterThan(0);
  expect(frame.height).toBeGreaterThan(0);
  expect(frame.x).toBeGreaterThanOrEqual(0);
  expect(frame.y).toBeGreaterThanOrEqual(0);
  expect(frame.x + frame.width).toBeLessThanOrEqual(viewport.width);
  expect(frame.y + frame.height).toBeLessThanOrEqual(viewport.height);
  return frame;
}

test("unlock screen exposes accessible controls, keyboard focus, and non-overlapping layout", async () => {
  const app = await openApp({
    phase: "locked",
    quickUnlockReady: true,
    quickUnlockAvailable: true,
    quickUnlock: true,
    items: SAMPLE_ITEMS,
  });

  const tree = app.accessibility();
  expect(tree).not.toBeNull();

  const passwordInput = findAccessibilityNode(
    tree,
    (node) => node.role === "textbox" && node.name === "Master password",
  );
  expect(passwordInput).toBeDefined();
  expect(passwordInput!.disabled).toBe(false);

  const quickUnlockButton = findAccessibilityNode(
    tree,
    (node) => node.role === "button" && node.name === "Unlock with System Authentication",
  );
  expect(quickUnlockButton).toBeDefined();
  expect(quickUnlockButton!.disabled).toBe(false);

  const unlockButton = findAccessibilityNode(
    tree,
    (node) => node.role === "button" && node.name === "Unlock Vault",
  );
  expect(unlockButton).toBeDefined();
  expect(unlockButton!.disabled).toBe(false);

  const logoutButton = findAccessibilityNode(
    tree,
    (node) => node.role === "button" && node.name === "Log out from account",
  );
  expect(logoutButton).toBeDefined();

  // Unlock form controls stack vertically without overlapping inside the viewport.
  const passwordLayout = expectVisibleInViewport(app.layout("id:unlock-password"));
  const quickUnlockLayout = expectVisibleInViewport(app.layout("id:quick-unlock"));
  const unlockSubmitLayout = expectVisibleInViewport(app.layout("id:unlock-submit"));
  expect(passwordLayout.y + passwordLayout.height).toBeLessThanOrEqual(quickUnlockLayout.y);
  expect(quickUnlockLayout.y + quickUnlockLayout.height).toBeLessThanOrEqual(unlockSubmitLayout.y);

  // Focusing the password field and submitting unlocks the vault.
  await app.type("id:unlock-password", "master-secret");
  await app.submit("id:unlock-password");
  await app.waitFor("id:vault-workspace");
  expect(app.shows("id:vault-workspace")).toBe(true);
});

test("modal dialog exposes dialog role and hides background workspace from assistive technologies", async () => {
  const app = await openApp(
    {
      phase: "unlocked",
      items: SAMPLE_ITEMS,
    },
    { sidebarCollapsed: false },
  );

  // Baseline: workspace navigation is visible in the accessibility tree and no dialog is open.
  const beforeTree = app.accessibility();
  expect(
    findAccessibilityNode(beforeTree, (node) => node.role === "dialog"),
  ).toBeUndefined();
  expect(
    findAccessibilityNode(
      beforeTree,
      (node) => node.role === "button" && node.name === "Toggle the sidebar",
    ),
  ).toBeDefined();

  // Open Password Generator modal via keyboard shortcut.
  await app.keyboard.press("mod+g");
  await app.waitFor("id:password-generator-modal");

  const modalTree = app.accessibility();
  const dialogNode = findAccessibilityNode(
    modalTree,
    (node) => node.role === "dialog" && node.name === "Password Generator",
  );
  expect(dialogNode).toBeDefined();

  // Dialog exposes its own close control to assistive technologies.
  const closeButton = findAccessibilityNode(
    dialogNode!,
    (node) => node.role === "button" && node.name === "Close dialog",
  );
  expect(closeButton).toBeDefined();

  // Background workspace controls are hidden from assistive technologies while the modal is open.
  expect(
    findAccessibilityNode(
      modalTree,
      (node) => node.role === "button" && node.name === "Toggle the sidebar",
    ),
  ).toBeUndefined();
  expect(
    findAccessibilityNode(modalTree, (node) => node.role === "navigation"),
  ).toBeUndefined();

  // Closing the modal restores workspace accessibility and removes the dialog role.
  await app.keyboard.press("escape");
  await app.waitFor("id:password-generator-modal", { state: "gone" });

  const afterTree = app.accessibility();
  expect(
    findAccessibilityNode(afterTree, (node) => node.role === "dialog"),
  ).toBeUndefined();
  expect(
    findAccessibilityNode(
      afterTree,
      (node) => node.role === "button" && node.name === "Toggle the sidebar",
    ),
  ).toBeDefined();
});

test("unlocked workspace exposes navigation sidebar, item list, and inspector landmarks", async () => {
  const app = await openApp(
    {
      phase: "unlocked",
      items: SAMPLE_ITEMS,
    },
    { sidebarCollapsed: false },
  );

  await app.press("text:Example Login");
  await app.waitFor("id:item-inspector");

  const rootTree = app.accessibility();
  expect(rootTree).not.toBeNull();

  // Navigation Sidebar landmark with selectable vault/folder items.
  const navLandmark = findAccessibilityNode(
    rootTree,
    (node) => node.role === "navigation" && node.name === "Vault navigation",
  );
  expect(navLandmark).toBeDefined();
  expect(
    findAccessibilityNode(
      navLandmark!,
      (node) => node.role === "button" && node.name === "All Folders" && node.selected,
    ),
  ).toBeDefined();

  // Item List landmark exposing selectable vault items.
  const listLandmark = findAccessibilityNode(
    rootTree,
    (node) => node.role === "region" && node.name === "Vault items",
  );
  expect(listLandmark).toBeDefined();
  expect(
    findAccessibilityNode(
      listLandmark!,
      (node) => node.role === "button" && node.name.includes("Example Login"),
    ),
  ).toBeDefined();

  // Inspector landmark exposing item actions.
  const inspectorLandmark = findAccessibilityNode(
    rootTree,
    (node) => node.role === "region" && node.name === "Item inspector",
  );
  expect(inspectorLandmark).toBeDefined();
  expect(
    findAccessibilityNode(
      inspectorLandmark!,
      (node) => node.role === "button" && (node.name === "Favorite" || node.name === "Unfavorite"),
    ),
  ).toBeDefined();

  // Direct selector-scoped accessibility queries match the same landmarks.
  expect(app.accessibility("id:nav-sidebar")?.role).toBe("navigation");
  expect(app.accessibility("id:vault-item-list")?.role).toBe("region");
  expect(app.accessibility("id:item-inspector")?.role).toBe("region");
});

test("unlocked workspace lays out panes side by side without overlap in expanded and collapsed modes", async () => {
  const app = await openApp(
    {
      phase: "unlocked",
      items: SAMPLE_ITEMS,
    },
    { sidebarCollapsed: false },
  );

  await app.press("text:Example Login");
  await app.waitFor("id:item-inspector");

  const expandedTree = app.layoutTree();
  expect(expandedTree.length).toBeGreaterThan(0);

  // All three primary panes exist in the layout tree with positive, unclipped frames.
  const navTreeNode = findLayoutNode(expandedTree, "nav-sidebar");
  const listTreeNode = findLayoutNode(expandedTree, "vault-item-list");
  const inspectorTreeNode = findLayoutNode(expandedTree, "item-inspector");
  expect(navTreeNode).toBeDefined();
  expect(listTreeNode).toBeDefined();
  expect(inspectorTreeNode).toBeDefined();

  const navLayout = expectVisibleInViewport(app.layout("id:nav-sidebar"));
  const listLayout = expectVisibleInViewport(app.layout("id:vault-item-list"));
  const inspectorLayout = expectVisibleInViewport(app.layout("id:item-inspector"));
  const footerLayout = expectVisibleInViewport(app.layout("id:footer-bar"));

  // Strict left-to-right non-overlapping horizontal order: NavSidebar -> VaultItemList -> ItemInspector.
  expect(navLayout.x + navLayout.width).toBeLessThanOrEqual(listLayout.x);
  expect(listLayout.x + listLayout.width).toBeLessThanOrEqual(inspectorLayout.x);

  // Content panes stay above the footer bar without overlapping it.
  expect(listLayout.y + listLayout.height).toBeLessThanOrEqual(footerLayout.y);
  expect(inspectorLayout.y + inspectorLayout.height).toBeLessThanOrEqual(footerLayout.y);

  // Collapse the sidebar and verify two-pane non-overlapping layout.
  await app.press("id:nav-sidebar-toggle");
  expect(app.layout("id:nav-sidebar")).toBeNull();

  const collapsedList = expectVisibleInViewport(app.layout("id:vault-item-list"));
  const collapsedInspector = expectVisibleInViewport(app.layout("id:item-inspector"));
  expect(collapsedList.x + collapsedList.width).toBeLessThanOrEqual(collapsedInspector.x);
});
