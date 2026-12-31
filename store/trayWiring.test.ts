import { effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import { isAvailable } from "nsh/desktop";
import {
  applyWindowCommand,
  bindApplicationWindowCommands,
  bindCloseToTray,
  bindStartHidden,
  configureWindowTitleBar,
  handleColdLaunch,
  hideWindow,
  installTray,
  isWindowVisible,
  parseWindowCommand,
  reopenWindow,
  toggleWindow,
  type ApplicationWindowSource,
  type ClosePressWindow,
  type ColdLaunchApp,
  type TitleBarWindow,
  type TrayWindow,
} from "./trayWiring";

function fakeWindow(visible: boolean | null) {
  const calls: string[] = [];
  const win: TrayWindow = {
    state: () => (visible === null ? null : { visible }),
    hide: () => calls.push("hide"),
    focus: () => calls.push("focus"),
  };
  return { win, calls };
}

test("a visible window is hidden, a hidden one comes to the front", () => {
  const visible = fakeWindow(true);
  toggleWindow(visible.win, false);
  expect(visible.calls).toEqual(["hide"]);

  const hidden = fakeWindow(false);
  toggleWindow(hidden.win, false);
  expect(hidden.calls).toEqual(["focus"]);
});

test("a window whose platform state stays visible after hide still reopens on the next toggle", () => {
  // Reproduces Hyprland / GTK 4 where `win.state()?.visible` stays `true`
  // after `win.hide()`: hiding records the app-side hidden flag, so the next
  // tray click calls `focus()` instead of calling `hide()` again.
  const staleVisible = fakeWindow(true);
  reopenWindow(staleVisible.win);
  staleVisible.calls.length = 0;

  expect(isWindowVisible(staleVisible.win)).toBe(true);
  hideWindow(staleVisible.win);
  expect(staleVisible.calls).toEqual(["hide"]);
  expect(isWindowVisible(staleVisible.win)).toBe(false);

  toggleWindow(staleVisible.win);
  expect(staleVisible.calls).toEqual(["hide", "focus"]);
  expect(isWindowVisible(staleVisible.win)).toBe(true);

  toggleWindow(staleVisible.win);
  expect(staleVisible.calls).toEqual(["hide", "focus", "hide"]);
  expect(isWindowVisible(staleVisible.win)).toBe(false);

  // Reset shared signal for subsequent tests.
  reopenWindow(staleVisible.win);
});

test("a window whose state is not known yet comes to the front", () => {
  const unknown = fakeWindow(null);
  toggleWindow(unknown.win);
  expect(unknown.calls).toEqual(["focus"]);
});

test("reopening always focuses the window, whether hidden or already visible", () => {
  const hidden = fakeWindow(false);
  reopenWindow(hidden.win);
  expect(hidden.calls).toEqual(["focus"]);

  const visible = fakeWindow(true);
  reopenWindow(visible.win);
  expect(visible.calls).toEqual(["focus"]);

  // A missing main window is a safe no-op.
  reopenWindow(null);
});

test("bindCloseToTray survives unrelated tray state updates and rebinds on window reopen", () => {
  const makeCloseWin = () => {
    let listener: (() => void) | null = null;
    let hides = 0;
    const win: ClosePressWindow = {
      on: (_event, cb) => {
        listener = cb;
        const stop = () => {
          if (listener === cb) listener = null;
        };
        return stop;
      },
      hide: () => {
        hides += 1;
      },
    };
    return {
      win,
      fireClose: () => listener?.(),
      hasListener: () => listener !== null,
      hides: () => hides,
    };
  };

  const currentWin = signal<ClosePressWindow | null>(null);
  const trayPhase = signal("loading");

  bindCloseToTray(() => currentWin());
  effect(() => {
    // Independent tray effect reading unrelated state must not disturb closePress.
    void trayPhase();
    void currentWin();
  });

  const first = makeCloseWin();
  currentWin.set(first.win);
  expect(first.hasListener()).toBe(true);

  // Trigger unrelated tray state updates (the exact sequence that used to kill closePress).
  trayPhase.set("locked");
  trayPhase.set("unlocked");
  expect(first.hasListener()).toBe(true);

  first.fireClose();
  expect(first.hides()).toBe(1);

  // When the window closes and reopens, the old listener is cleaned up and the new one binds.
  const second = makeCloseWin();
  currentWin.set(second.win);
  expect(first.hasListener()).toBe(false);
  expect(second.hasListener()).toBe(true);

  second.fireClose();
  expect(second.hides()).toBe(1);
});

test("configureWindowTitleBar hides the system title bar on macOS only", () => {
  const calls: Array<{ titleBar: { style: "default" | "hidden" } }> = [];
  const win: TitleBarWindow = {
    set: (attrs) => calls.push(attrs),
  };

  configureWindowTitleBar(win, "linux");
  configureWindowTitleBar(null, "macos");
  expect(calls).toEqual([]);

  configureWindowTitleBar(win, "macos");
  expect(calls).toEqual([{ titleBar: { style: "hidden" } }]);
});

test("installing the tray without a desktop does nothing", () => {
  expect(isAvailable).toBe(false);
  installTray();
  installTray();
});

test("parseWindowCommand parses --toggle, --show, --hide, ignores unknown args, and lets the last valid flag win", () => {
  expect(parseWindowCommand([])).toBe("reopen");
  expect(parseWindowCommand(["--unknown", "value"])).toBe("reopen");
  expect(parseWindowCommand(["--toggle"])).toBe("toggle");
  expect(parseWindowCommand(["--show"])).toBe("show");
  expect(parseWindowCommand(["--hide"])).toBe("hide");
  expect(parseWindowCommand(["--tray"])).toBe("tray");
  expect(parseWindowCommand(["--hide", "--toggle"])).toBe("toggle");
  expect(parseWindowCommand(["--toggle", "--unknown", "--show", "extra"])).toBe("show");
  expect(parseWindowCommand(["--show", "--hide", "--bogus"])).toBe("hide");
  expect(parseWindowCommand(["--show", "--tray"])).toBe("tray");
});

test("applyWindowCommand executes toggle, show, hide, and reopen with safe no-ops", () => {
  const visible = fakeWindow(true);
  reopenWindow(visible.win);
  visible.calls.length = 0;

  // --hide hides a visible window, and is a no-op once already hidden (even if platform state stays stale true).
  applyWindowCommand("hide", visible.win);
  expect(visible.calls).toEqual(["hide"]);
  applyWindowCommand("hide", visible.win);
  expect(visible.calls).toEqual(["hide"]);

  // --toggle focuses a hidden window, then hides it on the next toggle.
  applyWindowCommand("toggle", visible.win);
  expect(visible.calls).toEqual(["hide", "focus"]);
  applyWindowCommand("toggle", visible.win);
  expect(visible.calls).toEqual(["hide", "focus", "hide"]);

  // --show focuses a hidden window and keeps a visible window focused.
  applyWindowCommand("show", visible.win);
  expect(visible.calls).toEqual(["hide", "focus", "hide", "focus"]);
  applyWindowCommand("show", visible.win);
  expect(visible.calls).toEqual(["hide", "focus", "hide", "focus", "focus"]);

  // --hide on a platform-reported hidden window is a no-op.
  const hidden = fakeWindow(false);
  applyWindowCommand("hide", hidden.win);
  expect(hidden.calls).toEqual([]);

  // --tray hides a visible window and is a no-op when already hidden.
  applyWindowCommand("tray", visible.win);
  expect(visible.calls).toEqual(["hide", "focus", "hide", "focus", "focus", "hide"]);
  applyWindowCommand("tray", hidden.win);
  expect(hidden.calls).toEqual([]);

  // reopen focuses a hidden window and keeps a visible window focused.
  applyWindowCommand("reopen", hidden.win);
  expect(hidden.calls).toEqual(["focus"]);

  // Missing main window is a safe no-op for every command.
  applyWindowCommand("toggle", null);
  applyWindowCommand("show", null);
  applyWindowCommand("hide", null);
  applyWindowCommand("reopen", null);

  // Reset shared signal for subsequent tests.
  reopenWindow(visible.win);
});

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function fakeAppSource() {
  let reopenListener: (() => void) | null = null;
  let secondInstanceListener: ((launch: { args: readonly string[] }) => void) | null = null;
  let reopenUnsubscribed = false;
  let secondInstanceUnsubscribed = false;

  const app: ApplicationWindowSource = {
    on(event: "reopen" | "secondInstance", cb: any): () => void {
      if (event === "reopen") {
        reopenListener = cb;
        return () => {
          reopenUnsubscribed = true;
          reopenListener = null;
        };
      }
      secondInstanceListener = cb;
      return () => {
        secondInstanceUnsubscribed = true;
        secondInstanceListener = null;
      };
    },
  };

  return {
    app,
    fireReopen: () => reopenListener?.(),
    fireSecondInstance: (args: readonly string[]) => secondInstanceListener?.({ args }),
    unsubscribed: () => reopenUnsubscribed && secondInstanceUnsubscribed,
  };
}

test("bindApplicationWindowCommands focuses on standalone reopen and suppresses paired reopen for explicit commands in either order", async () => {
  const { app, fireReopen, fireSecondInstance, unsubscribed } = fakeAppSource();
  const win = fakeWindow(true);
  reopenWindow(win.win);
  win.calls.length = 0;

  const stop = bindApplicationWindowCommands(app, () => win.win);

  // Standalone reopen (e.g. macOS Dock click) focuses after the event turn.
  fireReopen();
  await tick();
  expect(win.calls).toEqual(["focus"]);
  win.calls.length = 0;

  // reopen -> secondInstance(--hide): reopen is suppressed, no focus flash.
  fireReopen();
  fireSecondInstance(["--hide"]);
  await tick();
  expect(win.calls).toEqual(["hide"]);
  win.calls.length = 0;

  // reopen -> secondInstance(--toggle) while hidden (stale visible: true): focuses once.
  fireReopen();
  fireSecondInstance(["--toggle"]);
  await tick();
  expect(win.calls).toEqual(["focus"]);
  expect(isWindowVisible(win.win)).toBe(true);
  win.calls.length = 0;

  // secondInstance(--toggle) -> reopen while visible: hides and suppresses the trailing reopen.
  fireSecondInstance(["--toggle"]);
  fireReopen();
  await tick();
  expect(win.calls).toEqual(["hide"]);
  expect(isWindowVisible(win.win)).toBe(false);
  win.calls.length = 0;

  // secondInstance(--hide) -> reopen while already hidden: no-op and suppresses trailing reopen.
  fireSecondInstance(["--hide"]);
  fireReopen();
  await tick();
  expect(win.calls).toEqual([]);

  // secondInstance(--show) -> reopen: focuses once.
  fireSecondInstance(["--show"]);
  fireReopen();
  await tick();
  expect(win.calls).toEqual(["focus"]);
  expect(isWindowVisible(win.win)).toBe(true);
  win.calls.length = 0;

  // secondInstance with no/unknown args performs reopen and never hides a visible window.
  fireReopen();
  fireSecondInstance(["--unknown"]);
  await tick();
  expect(win.calls).toEqual(["focus"]);
  win.calls.length = 0;

  // Explicit command without a paired reopen does not suppress a later standalone reopen.
  fireSecondInstance(["--hide"]);
  await tick();
  expect(win.calls).toEqual(["hide"]);
  win.calls.length = 0;

  fireReopen();
  await tick();
  expect(win.calls).toEqual(["focus"]);

  // Unsubscribing cleans up both listeners and cancels any pending reopen.
  win.calls.length = 0;
  fireReopen();
  stop();
  await tick();
  expect(win.calls).toEqual([]);
  expect(unsubscribed()).toBe(true);
});

test("handleColdLaunch quits before starting on --hide and starts normally for --toggle, --show, no args, or unknown args", () => {
  const runCase = (args: readonly string[]) => {
    const events: string[] = [];
    const app: ColdLaunchApp = {
      launch: () => ({ args }),
      quit: () => events.push("quit"),
    };
    const started = handleColdLaunch(app, () => events.push("start"));
    return { started, events };
  };

  expect(runCase(["--hide"])).toEqual({ started: false, events: ["quit"] });
  expect(runCase(["--show", "--hide"])).toEqual({ started: false, events: ["quit"] });
  expect(runCase(["--toggle"])).toEqual({ started: true, events: ["start"] });
  expect(runCase(["--show"])).toEqual({ started: true, events: ["start"] });
  expect(runCase([])).toEqual({ started: true, events: ["start"] });
  expect(runCase(["--unknown", "value"])).toEqual({ started: true, events: ["start"] });
  expect(runCase(["--hide", "--toggle"])).toEqual({ started: true, events: ["start"] });
});

test("handleColdLaunch with --tray starts the app and hides the main window when it appears", () => {
  const winSignal = signal<TrayWindow | null>(null);
  const events: string[] = [];
  const app: ColdLaunchApp = {
    launch: () => ({ args: ["--tray"] }),
    quit: () => events.push("quit"),
  };

  const started = handleColdLaunch(app, () => {
    events.push("start");
    bindStartHidden(() => winSignal());
  });
  expect(started).toBe(true);
  expect(events).toEqual(["start"]);

  const first = fakeWindow(true);
  expect(isWindowVisible(first.win)).toBe(false);
  winSignal.set(first.win);
  expect(first.calls).toEqual(["hide"]);

  // Disarmed after the first window is hidden.
  const second = fakeWindow(true);
  reopenWindow(second.win);
  second.calls.length = 0;
  winSignal.set(second.win);
  expect(second.calls).toEqual([]);
});
