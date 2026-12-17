export const FIDO2_PROVIDER_ID = 7;

export type Fido2Status = "available" | "no_device" | "tool_not_found" | "other_error";

/** Only a recognized positive result can enable a security key assertion. */
export function parseFido2Status(value: string): Fido2Status {
  switch (value) {
    case "available":
    case "no_device":
    case "tool_not_found":
      return value;
    default:
      return "other_error";
  }
}

// The pinned engine returns setup prompts in the same string field as auth
// failures. Only these device hints belong on the live card instead of a banner.
export function keyPrompt(error: string | null | undefined) {
  if (error?.startsWith("Security key error: libfido2 tools not found.") ||
      error?.startsWith("WebAuthn security key authentication required, but libfido2 tools were not found.")) {
    return "tool_not_found";
  }
  if (error?.startsWith("Security key error: No FIDO2 security key found.") ||
      error?.startsWith("WebAuthn security key authentication required. Please insert your security key,")) {
    return "no_device";
  }
  return null;
}

/** A new challenge, provider or visibility state invalidates any pending read.
 * Let an old subprocess finish before starting the latest requested check. */
export function createKeyPoller(
  read: () => Promise<string>,
  publish: (status: Fido2Status) => void,
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let revision = 0;
  let runningRevision = 0;
  let running: Promise<string> | null = null;
  let queued = false;

  function cancelTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function schedule(): void {
    timer = setTimeout(check, 2000);
  }

  async function check(): Promise<void> {
    cancelTimer();
    if (running !== null) {
      queued = runningRevision !== revision;
      return;
    }
    runningRevision = revision;
    let status: Fido2Status;
    try {
      running = read();
      status = parseFido2Status(await running);
    } catch {
      status = "other_error";
    }
    running = null;
    if (runningRevision === revision) {
      if (status !== "tool_not_found") schedule();
      publish(status);
    } else if (queued) {
      queued = false;
      void check();
    }
  }

  function reset(mode: "stop" | "now" | "later"): void {
    revision++;
    queued = false;
    cancelTimer();
    if (mode === "now") void check();
    if (mode === "later") schedule();
  }

  /** Retiring the result alone would still let discovery compete for the HID device. */
  async function pause(): Promise<void> {
    reset("stop");
    // check() handles read errors. Native code guards any delayed process exit.
    await running?.catch(() => undefined);
  }

  return { check, reset, pause };
}
