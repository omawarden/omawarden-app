import { effect } from "nsh";
import { Application, isAvailable, Tray, Window, type WindowRef } from "nsh/desktop";
import * as store from "./appStore";
import { buildTrayOptions, type TrayHandlers } from "./tray";

/** The part of a window the tray drives; a `WindowRef` is one. */
export interface TrayWindow {
  state(): { visible: boolean } | null;
  hide(): void;
  focus(): void;
}

/** The part of `Application` that delivers OS reopen requests. */
export interface ReopenSource {
  on(event: "reopen", listener: () => void): () => void;
}

/**
 * Shows the window when it is hidden, hides it when it is on screen. `focus`
 * rather than `show`: a window brought back from the tray should take the
 * keyboard, not just appear.
 */
export function toggleWindow(win: TrayWindow): void {
  if (win.state()?.visible) {
    win.hide();
  } else {
    win.focus();
  }
}

/**
 * Brings the main window forward when the OS asks the app to show itself
 * (clicking the macOS Dock icon or launching a second instance on Linux).
 * Unlike `toggleWindow`, a reopen never hides an already-visible window.
 */
export function reopenWindow(win: TrayWindow | null): void {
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
    mainWindow()?.focus();
    store.openSettings();
  },
  onQuit: () => Application.quit(),
};

let installed = false;
let closeListenerInstalled = false;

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

  effect(() => {
    const win = mainWindow();
    if (win && !closeListenerInstalled) {
      // With `closeOnPress: false` in nsh.json the button only asks: hiding
      // keeps the process, the vault session and the tray alive.
      closeListenerInstalled = true;
      win.on("closePress", () => win.hide());
    }

    Tray.set(
      buildTrayOptions(
        {
          phase: store.phase(),
          sshPrompt: store.sshPrompt() ?? null,
          windowVisible: win?.state()?.visible ?? false,
        },
        handlers,
      ),
    );
  });
}
