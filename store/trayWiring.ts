import { effect, platform, signal } from "nsh";
import { Application, isAvailable, Tray, Window, type WindowRef } from "nsh/desktop";
import * as store from "./appStore";
import { buildTrayOptions, type TrayHandlers } from "./tray";

/** The part of a window the tray drives; a `WindowRef` is one. */
export interface TrayWindow {
  state(): { visible: boolean } | null;
  hide(): void;
  focus(): void;
}

/** The part of a window that accepts title-bar configuration. */
export interface TitleBarWindow {
  set(attributes: { titleBar: { style: "default" | "hidden"; height?: number } }): void;
}

/**
 * Enables a hidden title bar on macOS so `<TitleBar>` owns the top row and
 * pads around the traffic lights; leaves Linux and other platforms on the
 * system default so tiling WMs like Hyprland stay borderless without CSD
 * window buttons.
 *
 * Passing `height` centers the macOS traffic lights vertically inside that
 * band, keeping them aligned with `SearchHeader` whether the sidebar is
 * expanded or collapsed.
 */
export function configureWindowTitleBar(
  win: TitleBarWindow | null,
  os: string,
  height?: number,
): void {
  if (win && os === "macos") {
    win.set({
      titleBar: height !== undefined ? { style: "hidden", height } : { style: "hidden" },
    });
  }
}

/** The part of `Application` that delivers OS reopen requests. */
export interface ReopenSource {
  on(event: "reopen", listener: () => void): () => void;
}

/**
 * Tracks when this app explicitly hid the main window (close-to-tray or tray
 * toggle). On Linux GTK 4 / Wayland (e.g. Hyprland), `win.state()?.visible`
 * can stay `true` after `win.hide()`, which would otherwise keep the tray
 * stuck calling `hide()` instead of `focus()`.
 */
const hiddenByApp = signal(false);

/**
 * Effective visibility of the main window: hidden whenever the app explicitly
 * hid it (until reopened or refocused), otherwise whatever the platform reports.
 */
export function isWindowVisible(win: TrayWindow | null, hidden: boolean = hiddenByApp()): boolean {
  if (hidden) {
    return false;
  }
  return win?.state()?.visible ?? false;
}

/**
 * Hides the main window to the tray and records the hidden state reactively.
 */
export function hideWindow(win: Pick<TrayWindow, "hide"> | null): void {
  if (!win) {
    return;
  }
  hiddenByApp.set(true);
  win.hide();
}

/**
 * Shows the window when it is hidden, hides it when it is on screen. `focus`
 * rather than `show`: a window brought back from the tray should take the
 * keyboard, not just appear.
 */
export function toggleWindow(win: TrayWindow, hidden: boolean = hiddenByApp()): void {
  if (isWindowVisible(win, hidden)) {
    hideWindow(win);
  } else {
    reopenWindow(win);
  }
}

/**
 * Brings the main window forward when the OS asks the app to show itself
 * (clicking the macOS Dock icon or launching a second instance on Linux).
 * Unlike `toggleWindow`, a reopen never hides an already-visible window.
 */
export function reopenWindow(win: TrayWindow | null): void {
  hiddenByApp.set(false);
  win?.focus();
}

/**
 * Subscribes once to OS `reopen` requests and focuses the current main window.
 */
export function bindReopen(
  app: ReopenSource,
  getWindow: () => TrayWindow | null,
): () => void {
  return app.on("reopen", () => reopenWindow(getWindow()));
}

/** The part of a window that reports user close presses (`closeOnPress: false`). */
export interface ClosePressWindow {
  on(event: "closePress", listener: () => void): () => void;
  hide(): void;
}

/**
 * Subscribes to `closePress` on the current main window in its own `effect`,
 * decoupled from tray state (`phase`, `sshPrompt`, `windowVisible`).
 *
 * NSH's `WindowRef.on()` registers its unsubscribe callback with the enclosing
 * reactive owner (`reactive::add_cleanup`). Keeping this effect dependent only
 * on `getWindow()` prevents tray-state re-runs from unregistering `closePress`,
 * while still cleaning up and re-subscribing if the main window ever reopens.
 */
export function bindCloseToTray(
  getWindow: () => ClosePressWindow | null,
): void {
  effect(() => {
    const win = getWindow();
    if (!win) {
      return;
    }
    // With `closeOnPress: false` in nsh.json the button only asks: hiding
    // keeps the process, the vault session and the tray alive.
    return win.on("closePress", () => hideWindow(win));
  });
}

function mainWindow(): WindowRef | null {
  return Window.get("main");
}

const handlers: TrayHandlers = {
  onToggleWindow: () => {
    const win = mainWindow();
    if (win) {
      toggleWindow(win);
    }
  },
  onLockVault: () => store.lockOrLogout(false),
  onLogOut: () => store.lockOrLogout(true),
  onOpenSettings: () => {
    reopenWindow(mainWindow());
    store.openSettings();
  },
  onQuit: () => Application.quit(),
};

let installed = false;

/**
 * Puts the tray on screen and makes the main window's close button hide it.
 * Call once at module scope, never from a component: the effect follows the
 * app's signals and the window's state, so a re-render cannot add a second
 * listener or a second tray update.
 */
export function installTray(): void {
  if (installed || !isAvailable) {
    return;
  }
  installed = true;

  // Clicking the macOS Dock icon or launching a second instance on Linux
  // while hidden to the tray fires `reopen`; always bring the window forward.
  bindReopen(Application, mainWindow);

  // Own `effect` tracking only `Window.get("main")`: `win.on()` registers its
  // unsubscribe with the enclosing reactive owner, so sharing the tray effect
  // caused the first `phase`/`state` update to unregister `closePress`.
  bindCloseToTray(mainWindow);

  // Configure a hidden title bar on macOS whose height matches SearchHeader
  // so the traffic lights center on the same horizontal axis as the search row.
  // Linux stays on the default.
  effect(() => {
    configureWindowTitleBar(mainWindow(), platform.os, store.lengths().searchHeaderHeight);
  });

  // If the OS/WM brings the window back outside our tray/reopen paths,
  // clear the hidden flag so the next tray click hides it again.
  effect(() => {
    const win = mainWindow();
    if (!win) {
      return;
    }
    return win.on("focusChange", ({ focused }) => {
      if (focused) {
        hiddenByApp.set(false);
      }
    });
  });

  effect(() => {
    const win = mainWindow();
    Tray.set(
      buildTrayOptions(
        {
          phase: store.phase(),
          sshPrompt: store.sshPrompt() ?? null,
          windowVisible: isWindowVisible(win),
        },
        handlers,
      ),
    );
  });
}
