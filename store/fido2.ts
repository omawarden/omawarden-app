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
  publish: (status: string) => void,
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let revision = 0;
  let running: number | null = null;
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
      queued = running !== revision;
      return;
    }
    running = revision;
    let status: string;
    try {
      status = await read();
    } catch {
      status = "other_error";
    }
    const current = running === revision;
    running = null;
    if (current) {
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

  return { check, reset };
}
