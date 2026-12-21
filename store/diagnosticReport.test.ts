import { expect, test } from "nsh/test";
import { buildDiagnosticReport, DIAGNOSTIC_SCOPE } from "./diagnosticReport";

const BASE_DIAGNOSTICS = {
  serverUrlSanitized: "https://vault.example.com",
  logs: ["[2026-12-05T10:00:00.000Z] [INFO] [app:auth] vault unlocked"],
  appVersion: "0.6.0",
  engineVersion: "0.20.0",
  gitCommit: "abcdef0",
  buildDate: "2026-12-05",
  memoryRssMb: 42.5,
};

test("diagnostic report includes health check detail and macOS Keychain OSStatus summary", () => {
  const report = buildDiagnosticReport({
    diagnostics: BASE_DIAGNOSTICS,
    health: {
      checks: [
        { name: "Engine Installed", ok: true, detail: "0.20.0" },
        {
          name: "macOS Keychain",
          ok: false,
          detail:
            "Interaction not allowed — macOS blocks Keychain unlock prompts in non-interactive background sessions (OSStatus -25308: User interaction is not allowed.).",
        },
        { name: "Clipboard", ok: true, detail: "the pasteboard is available" },
        { name: "Memory Locked", ok: true, detail: "" },
      ],
    },
    generatedAt: "2026-12-05T12:00:00.000Z",
  });

  expect(report).toContain(DIAGNOSTIC_SCOPE);
  expect(report).toContain("- Engine Installed: OK — 0.20.0");
  expect(report).toContain(
    "- macOS Keychain: FAIL — Interaction not allowed — macOS blocks Keychain unlock prompts in non-interactive background sessions (OSStatus -25308: User interaction is not allowed.).",
  );
  expect(report).toContain("- Clipboard: OK — the pasteboard is available");
  expect(report).toContain("- Memory Locked: OK");
  expect(report).not.toContain("- Memory Locked: OK —");
});

test("diagnostic report includes ready macOS Keychain status cleanly", () => {
  const report = buildDiagnosticReport({
    diagnostics: BASE_DIAGNOSTICS,
    health: {
      checks: [
        {
          name: "macOS Keychain",
          ok: true,
          detail: "Ready — macOS login Keychain is unlocked and ready.",
        },
      ],
    },
    generatedAt: "2026-12-05T12:00:00.000Z",
  });

  expect(report).toContain(
    "- macOS Keychain: OK — Ready — macOS login Keychain is unlocked and ready.",
  );
});
