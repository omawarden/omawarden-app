# Omawarden App: Tray Icon Specification

> **Target Repository**: `omawarden/omawarden-app`
> **Status**: Implemented
> **Primary Goal**: Keep the app reachable while the main window is closed,
> without making the tray a second owner of the vault session.

---

## Scope

The tray is a persistent, small presence in the desktop panel. It shows the
current vault state, offers the handful of actions that make sense away from the
main window, and is the way back into that window. It is not a second control
surface for the vault: every action it offers calls the same app path the window
would call.

Out of scope: colored title runs, launch-at-login, and any tray action that
starts, stops, locks or unlocks the daemon.

## State Model

The tray has three states. The state is derived from the app phase and the
pending SSH approval, never stored in the tray.

| State | Trigger | Meaning to the user |
| --- | --- | --- |
| `locked` | `dependencyCheck`, `login`, `twoFactor`, or `locked` | The vault is not readable. |
| `unlocked` | `unlocked`, with no pending SSH approval | The vault is readable. |
| `attention` | `unlocked`, with a pending SSH approval | The vault is readable and a signing request is waiting. |

An approval arriving or leaving moves the tray description between `unlocked`
and `attention` on the next update; no extra event is needed. The states are
carried by the tooltip and the menu, not by the icon.

## Icon and Tooltip

The icon is the app's own `assets/icon.png`, the same logo used on the login
screen, in every state. It is a recognizable presence in the panel rather than
a state indicator: using the asset keeps the tray consistent with the app and
avoids hand-drawn glyphs that drift from the logo.

The tooltip answers "what exactly is happening". It names the phase in words
(`checking dependencies`, `log in to unlock`, `vault locked`, `vault unlocked`)
or names the waiting SSH client and the number of further requests. The menu
adds the actionable part of the state: `Lock Vault` is enabled only when the
vault is unlocked, and `Log Out` only after sign-in.

The tray deliberately sets **no** `title` (colored text runs). Waybar and most
Linux panels show only the icon, so a run added for macOS would be invisible
where this app primarily runs; state must not depend on it.

## Menu

| Item | Enabled when | Action |
| --- | --- | --- |
| `Hide Omawarden` / `Show Omawarden` | always | Same toggle as a click on the icon. |
| `Lock Vault` | `unlocked` or `attention` | The app's own lock path. |
| `Log Out` | `locked`, `unlocked` or `attention` | The app's own logout path. |
| `Settings…` | always | Brings the window forward, then opens Settings. |
| `Quit` | always | The app's application-quit primitive. |

Before sign-in, `Lock Vault` and `Log Out` are disabled: there is no session to
act on. After locking, only `Log Out` stays available.

`Quit` uses an explicit handler rather than the platform's `quit` menu role, so
the app's exit path stays in charge. Exiting sends no lock, logout or daemon
`stop`: the daemon is a separate process and an answering daemon may be serving
another client.

## Close-to-Tray Semantics

The main window's close button is configured in the application manifest with
`window.closeOnPress: false`, and `application.quitMode: "explicit"` declares
that closing or hiding windows never ends the process — only an explicit
`Application.quit()` does. Pressing the close button therefore reports a close
press instead of closing the window; the app hides the window in response. The
process, the tray icon, the vault session and the daemon all keep running. The
window is still "open" to the app, just not on screen.

A left click on the icon, or the `Show Omawarden` item, calls the one toggle:
hide a visible window, bring a hidden one forward with `focus()` so it also
takes the keyboard. The menu label follows the window's reported visibility,
so the two paths never disagree.

When the OS asks the app to reopen (`Application.on("reopen")` — clicking the
macOS Dock icon or launching a second instance on Linux under
`singleInstance: true`), the app calls `focus()` on the main window unconditionally
so a hidden or backgrounded window comes forward without ever toggling an
already-visible window off.

## CLI Window Commands

The app accepts optional window-control flags (`--toggle`, `--show`, `--hide`,
`--tray`) so external launchers, window-manager keybinds, and scripts can drive
the main window without going through the tray icon. Unknown flags are ignored;
if more than one valid flag is passed, the last valid flag wins; no valid flag
defaults to reopen behavior.

### Running Instance (`singleInstance: true`)

When an instance is already running, the second launch forwards its arguments
and exits:

| Flag | Action on running instance |
| --- | --- |
| `--toggle` | Hides the main window if visible; brings it forward with `focus()` if hidden. |
| `--show` | Brings the main window forward with `focus()`, never hiding an already-visible window. |
| `--hide` | Hides the main window to the tray if visible; no-op if already hidden. |
| `--tray` | Hides the main window to the tray if visible; no-op if already hidden. |
| _(none or unknown)_ | Reopens and focuses the main window without hiding it. |

Explicit `--toggle`, `--show`, `--hide`, and `--tray` commands suppress the
paired OS `reopen` event regardless of delivery order, preventing a brief focus
flash when hiding or toggling off.

### Cold Start (No Running Instance)

When no instance is running:

- `Omawarden --hide` exits immediately via `Application.quit()` before mounting
  the main window or installing the tray icon, without flashing a window or
  leaving a background process.
- `Omawarden --tray` starts the app, installs the tray icon, and hides the main
  window to the tray as soon as it is created.
- `Omawarden --toggle`, `Omawarden --show`, no arguments, or unknown arguments
  start normally and present the main window.

## Session Boundary

The tray is a view of state, not an owner of it. Hiding the window sends no
session request. Locking and logging out are explicit user actions that go
through the app's existing lock/logout path. The daemon's idle auto-lock remains
the authority on when a session ends; a background tray update never touches
its timer. Quit ends the GUI only.

## Linux and Hyprland

**Hyprland does not read XDG autostart `.desktop` entries.** Its autostart is
configured in `hyprland.conf` with `exec-once`. A future "launch at login"
switch must therefore say in the UI that it does not take effect under
Hyprland; otherwise it would be a switch that appears to do nothing. The switch
itself is deferred and is not part of this specification.

To toggle the main window from a Hyprland keybind, bind `exec` to
`Omawarden --toggle` in `hyprland.conf`:

```ini
exec-once = Omawarden --tray
bind = SUPER SHIFT, P, exec, Omawarden --toggle
```

`exec-once = Omawarden --tray` keeps the tray icon ready in the background
without opening a window at login. If Omawarden is not running yet, the first
press of `Omawarden --toggle` launches it and shows the main window; subsequent
presses hide or focus the existing window without starting a second instance.

## Test Boundary

The mapping from app state to tooltip and menu is a pure builder and is
unit-tested, including all three states, the phase-to-enabled matrix and the
handler dispatch. Tests also assert that the icon is the app asset in every
state. Window actions have a small tested seam for show/hide. The tray wiring
itself is a no-op in headless `nsh test`: there is no desktop tray there to
assert against, so tests do not try to inspect a live icon.
