import { describe, expect, test } from "bun:test";
import vm from "node:vm";
import { buildSaveMail } from "../src/google-scripts/build-script.ts";
import { fakeGoogle } from "../src/google-scripts/fake-google.ts";
import {
  runSaveMail,
  saveMailAccess,
} from "../src/google-scripts/save-mail.ts";
import type { SaveMailSettings } from "../src/google-scripts/save-mail-types.ts";

const dayMs = 86_400_000;
const baseNowMs = Date.parse("2026-12-20T12:00:00Z");
const defaultSettings: SaveMailSettings = {
  search: "from:billing@example.com has:attachment",
  folder: "Saved Mail",
  days: 60,
};

function secretEml(subject: string, sender: string): Uint8Array {
  return new TextEncoder().encode(
    `From: ${sender}\r\nTo: owner@example.com\r\nSubject: ${subject}\r\n\r\nBody text.\r\n`,
  );
}

describe("Save mail build and manifest", () => {
  test("9. manifest asks for exactly the two accesses and required Apps Script fields", () => {
    const built = buildSaveMail(defaultSettings);
    const manifest: unknown = JSON.parse(built.manifestJson);
    expect(manifest).toEqual({
      runtimeVersion: "V8",
      exceptionLogging: "NONE",
      oauthScopes: [
        "https://www.googleapis.com/auth/gmail.readonly",
        "https://www.googleapis.com/auth/drive.file",
      ],
      dependencies: {
        enabledAdvancedServices: [
          { userSymbol: "Gmail", version: "v1", serviceId: "gmail" },
          { userSymbol: "Drive", version: "v3", serviceId: "drive" },
        ],
      },
    });
    expect(saveMailAccess).toEqual([
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/drive.file",
    ]);
  });

  test("10. adversarial search strings with quotes, backslashes, line breaks and </script> arrive unchanged and cannot run as code", () => {
    const adversarialSearches = [
      'from:"a@example.com" "quoted phrase"',
      'path\\with\\backslashes\\"',
      "line1\nline2\r\nline3",
      "</script><script>globalThis.pwned = true;</script>",
      '"; globalThis.pwned = true; //',
      "a\u2028b\u2029c",
    ];
    for (const search of adversarialSearches) {
      const built = buildSaveMail({ search, folder: "Saved Mail", days: 30 });
      expect(built.codeJs.includes("</script>"), search).toBe(false);
      const fake = fakeGoogle({ nowMs: baseNowMs, messages: [] });
      const sandbox = vm.createContext({
        ...fake.vmGlobals(),
        pwned: false,
      });
      vm.runInContext(built.codeJs, sandbox, { timeout: 5_000 });
      vm.runInContext("saveMail()", sandbox, { timeout: 5_000 });
      expect(Reflect.get(sandbox, "pwned"), search).toBe(false);
      expect(fake.state.gmailQueries, search).toEqual([
        `(${search}) newer_than:30d`,
      ]);
    }
  });

  test("11. planted subject, sender and search appear in no mark, file name or error", () => {
    const plantedSubject = "SECRET-SUBJECT-9941";
    const plantedSender = "secret-sender-9941@example.com";
    const plantedSearch = "SECRET-SEARCH-9941";
    const raw = secretEml(plantedSubject, plantedSender);

    const fake = fakeGoogle({
      nowMs: baseNowMs,
      messages: [
        {
          id: "msg-secret-1",
          internalDateMs: baseNowMs - dayMs,
          rawBytes: raw,
        },
      ],
    });
    const mark = runSaveMail({
      gmail: fake.gmail,
      drive: fake.drive,
      utilities: fake.utilities,
      properties: fake.properties,
      lock: fake.lock,
      clock: fake.clock,
      settings: { search: plantedSearch, folder: "Saved Mail", days: 60 },
    });
    const folderId = fake.state.properties.get("saveMailFolderId") ?? "";
    const publicText = JSON.stringify({
      mark,
      storedMark: fake.readLastRunMark(folderId),
      names: fake.filesInFolder(folderId).map((file) => file.name),
    });
    for (const secret of [plantedSubject, plantedSender, plantedSearch])
      expect(publicText.includes(secret), secret).toBe(false);

    const failingFake = fakeGoogle({
      nowMs: baseNowMs,
      overrideGmailList: () => ({}),
    });
    let thrownMessage = "";
    try {
      runSaveMail({
        gmail: failingFake.gmail,
        drive: failingFake.drive,
        utilities: failingFake.utilities,
        properties: failingFake.properties,
        lock: failingFake.lock,
        clock: failingFake.clock,
        settings: { search: plantedSearch, folder: "Saved Mail", days: 60 },
      });
    } catch (error) {
      thrownMessage = error instanceof Error ? error.message : String(error);
    }
    expect(thrownMessage).toContain("list-messages");
    for (const secret of [plantedSubject, plantedSender, plantedSearch])
      expect(thrownMessage.includes(secret), secret).toBe(false);
  });

  test("property: generated combinations of special characters in search always round-trip unchanged through Code.js", () => {
    const fragments = [
      '"',
      "'",
      "\\",
      "\n",
      "\r",
      "</script>",
      "${pwned}",
      ";pwned=true;//",
      "\u2028",
      "\u2029",
    ];
    for (let left = 0; left < fragments.length; left += 1) {
      const right = (left * 3 + 1) % fragments.length;
      const search = `from:a@example.com ${fragments[left]} middle ${fragments[right]}`;
      const built = buildSaveMail({ search, folder: "Saved Mail", days: 7 });
      const fake = fakeGoogle({ nowMs: baseNowMs, messages: [] });
      const sandbox = vm.createContext({
        ...fake.vmGlobals(),
        pwned: false,
      });
      vm.runInContext(built.codeJs, sandbox, { timeout: 5_000 });
      vm.runInContext("saveMail()", sandbox, { timeout: 5_000 });
      expect(Reflect.get(sandbox, "pwned"), search).toBe(false);
      expect(fake.state.gmailQueries, search).toEqual([
        `(${search}) newer_than:7d`,
      ]);
    }
  });
});
