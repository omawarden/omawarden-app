import { effect, platform, signal, untracked } from "nsh";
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
  set(attributes: { titleBar: { style: "default" | "hidden" } }): void;
}

/**
 * Enables a hidden title bar on macOS so `<TitleBar>` owns the top row and
 * pads around the traffic lights; leaves Linux and other platforms on the
 * system default so tiling WMs like Hyprland stay borderless without CSD
 * window buttons.
 */
export function configureWindowTitleBar(win: TitleBarWindow | null, os: string): void {
  if (win && os === "macos") {
    win.set({ titleBar: { style: "hidden" } });
  }
}

/** Window action requested by a CLI launch or OS reopen. */
export type WindowCommand = "toggle" | "show" | "hide" | "tray" | "reopen";

const WINDOW_COMMAND_FLAGS: Record<string, WindowCommand> = {
  "--toggle": "toggle",
  "--show": "show",
  "--hide": "hide",
  "--tray": "tray",
};

/**
 * Parses CLI arguments from a launch into a `WindowCommand`. Unknown arguments
 * are ignored, multiple valid flags resolve to the last one, and no valid flag
 * defaults to `"reopen"`.
 */
export function parseWindowCommand(args: readonly string[]): WindowCommand {
  let command: WindowCommand = "reopen";
  for (const arg of args) {
    const parsed = WINDOW_COMMAND_FLAGS[arg];
    if (parsed !== undefined) {
      command = parsed;
    }
  }
  return command;
}

/** The part of `Application` used to decide whether a cold launch should exit immediately. */
export interface ColdLaunchApp {
  launch(): { args: readonly string[] };
  quit(): void;
}

let startHiddenOnFirstWindow = false;

/**
 * Handles a cold launch before the tray is installed or the root UI is mounted.
 * Cold-starting with `--hide` quits immediately without mounting or installing
 * the tray; `--tray` starts with the main window hidden to the tray; `--toggle`,
 * `--show`, no arguments, and unknown arguments proceed by running `onStart`.
 * Returns `true` when the app continues launching.
 */
export function handleColdLaunch(
  app: ColdLaunchApp,
  onStart: () => void,
): boolean {
  const command = parseWindowCommand(app.launch().args);
  if (command === "hide") {
    startHiddenOnFirstWindow = false;
    app.quit();
    return false;
  }
  startHiddenOnFirstWindow = command === "tray";
  if (startHiddenOnFirstWindow) {
    hiddenByApp.set(true);
  }
  onStart();
  return true;
}

/**
 * Hides the main window as soon as it appears when the app was cold-launched
 * with `--tray`, then disarms itself so later windows are unaffected.
 */
export function bindStartHidden(
  getWindow: () => Pick<TrayWindow, "hide"> | null,
): void {
  effect(() => {
    if (!startHiddenOnFirstWindow) {
      return;
    }
    const win = getWindow();
    if (!win) {
      return;
    }
    startHiddenOnFirstWindow = false;
    win.hide();
  });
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
 * Applies a `WindowCommand` to `win`, keeping `"hide"` a safe no-op when
 * already hidden and `"show"` / `"reopen"` focused without hiding.
 */
export function applyWindowCommand(
  command: WindowCommand,
  win: TrayWindow | null,
  hidden: boolean = hiddenByApp(),
): void {
  if (!win) {
    return;
  }
  switch (command) {
    case "toggle":
      toggleWindow(win, hidden);
      return;
    case "hide":
    case "tray":
      if (isWindowVisible(win, hidden)) {
        hideWindow(win);
      }
      return;
    case "show":
    case "reopen":
      reopenWindow(win);
      return;
  }
}

/** The part of `Application` that delivers OS reopen and second-instance requests. */
export interface ApplicationWindowSource {
  on(event: "reopen", listener: () => void): () => void;
  on(event: "secondInstance", listener: (launch: { args: readonly string[] }) => void): () => void;
}

/**
 * Coordinates `reopen` and `secondInstance` so explicit CLI window commands
 * (`--toggle`, `--show`, `--hide`) suppress the paired `reopen` regardless of
 * event order, while standalone `reopen` or unknown/empty args focus the window.
 */
export function bindApplicationWindowCommands(
  app: ApplicationWindowSource,
  getWindow: () => TrayWindow | null,
): () => void {
  let pendingReopenTimer: ReturnType<typeof setTimeout> | null = null;
  let suppressReopenTimer: ReturnType<typeof setTimeout> | null = null;
  let suppressNextReopen = false;

  const clearTimer = (timer: ReturnType<typeof setTimeout> | null): null => {
    if (timer !== null) {
      clearTimeout(timer);
    }
    return null;
  };

  const stopReopen = app.on("reopen", () => {
    if (suppressNextReopen) {
      suppressNextReopen = false;
      suppressReopenTimer = clearTimer(suppressReopenTimer);
      return;
    }
    if (pendingReopenTimer === null) {
      pendingReopenTimer = setTimeout(() => {
        pendingReopenTimer = null;
        reopenWindow(getWindow());
      }, 0);
    }
  });

  const stopSecondInstance = app.on("secondInstance", ({ args }) => {
    const command = parseWindowCommand(args);
    pendingReopenTimer = clearTimer(pendingReopenTimer);
    if (command !== "reopen") {
      suppressNextReopen = true;
      suppressReopenTimer = clearTimer(suppressReopenTimer);
      suppressReopenTimer = setTimeout(() => {
        suppressReopenTimer = null;
        suppressNextReopen = false;
      }, 0);
    }
    applyWindowCommand(command, getWindow());
  });

  return () => {
    pendingReopenTimer = clearTimer(pendingReopenTimer);
    suppressReopenTimer = clearTimer(suppressReopenTimer);
    suppressNextReopen = false;
    stopReopen();
    stopSecondInstance();
  };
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
  // fires `reopen` (and `secondInstance` with CLI flags on Linux/Windows);
  // coordinate both so explicit window commands suppress the paired reopen.
  bindApplicationWindowCommands(Application, mainWindow);

  // Own `effect` tracking only `Window.get("main")`: `win.on()` registers its
  // unsubscribe with the enclosing reactive owner, so sharing the tray effect
  // caused the first `phase`/`state` update to unregister `closePress`.
  bindCloseToTray(mainWindow);

  // If cold-launched with `--tray`, hide the main window once it appears.
  bindStartHidden(mainWindow);

  // Configure a hidden title bar on macOS only; Linux stays on the default.
  effect(() => {
    configureWindowTitleBar(mainWindow(), platform.os);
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
    const visible = isWindowVisible(win);
    if (win) untracked(() => store.setMainWindowVisible(visible));
    Tray.set(
      buildTrayOptions(
        {
          phase: store.phase(),
          sshPrompt: store.sshPrompt() ?? null,
          windowVisible: visible,
        },
        handlers,
      ),
    );
  });
}
