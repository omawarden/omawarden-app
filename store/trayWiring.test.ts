import { effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import { isAvailable } from "nsh/desktop";
import {
  bindCloseToTray,
  bindReopen,
  configureWindowTitleBar,
  hideWindow,
  installTray,
  isWindowVisible,
  reopenWindow,
  toggleWindow,
  type ClosePressWindow,
  type ReopenSource,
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

test("bindReopen forwards OS reopen events to the current main window", () => {
  let listener: (() => void) | null = null;
  let unsubscribed = false;
  const fakeApp: ReopenSource = {
    on: (_event, cb) => {
      listener = cb;
      return () => {
        unsubscribed = true;
        listener = null;
      };
    },
  };

  const hidden = fakeWindow(false);
  const stop = bindReopen(fakeApp, () => hidden.win);
  expect(listener).not.toBeNull();

  listener!();
  expect(hidden.calls).toEqual(["focus"]);

  stop();
  expect(unsubscribed).toBe(true);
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
  const calls: Array<{ titleBar: { style: "default" | "hidden"; height?: number } }> = [];
  const win: TitleBarWindow = {
    set: (attrs) => calls.push(attrs),
  };

  configureWindowTitleBar(win, "linux", 52);
  configureWindowTitleBar(null, "macos", 52);
  expect(calls).toEqual([]);

  configureWindowTitleBar(win, "macos");
  configureWindowTitleBar(win, "macos", 52);
  expect(calls).toEqual([
    { titleBar: { style: "hidden" } },
    { titleBar: { style: "hidden", height: 52 } },
  ]);
});

test("installing the tray without a desktop does nothing", () => {
  expect(isAvailable).toBe(false);
  installTray();
  installTray();
});
