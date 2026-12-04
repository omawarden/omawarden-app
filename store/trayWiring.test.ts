import { expect, test } from "nsh/test";
import { isAvailable } from "nsh/desktop";
import {
  bindReopen,
  installTray,
  reopenWindow,
  toggleWindow,
  type ReopenSource,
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
  toggleWindow(visible.win);
  expect(visible.calls).toEqual(["hide"]);

  const hidden = fakeWindow(false);
  toggleWindow(hidden.win);
  expect(hidden.calls).toEqual(["focus"]);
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

test("installing the tray without a desktop does nothing", () => {
  expect(isAvailable).toBe(false);
  installTray();
  installTray();
});
