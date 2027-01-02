import { describe, expect, test } from "bun:test";
import { fakeGoogle } from "../src/google-scripts/fake-google.ts";
import { runSaveMail } from "../src/google-scripts/save-mail.ts";
import type { SaveMailSettings } from "../src/google-scripts/save-mail-types.ts";

const dayMs = 86_400_000;
const baseNowMs = Date.parse("2026-12-20T12:00:00Z");
const defaultSettings: SaveMailSettings = {
  search: "from:billing@example.com has:attachment",
  folder: "Saved Mail",
  days: 60,
};

function runWith(
  fake: ReturnType<typeof fakeGoogle>,
  settings: SaveMailSettings = defaultSettings,
) {
  return runSaveMail({
    gmail: fake.gmail,
    drive: fake.drive,
    utilities: fake.utilities,
    properties: fake.properties,
    lock: fake.lock,
    clock: fake.clock,
    settings,
  });
}

function emlWithPdfAndAllBytes(
  subject = "Invoice 1042",
  sender = "billing@example.com",
): Uint8Array {
  const header = [
    `From: ${sender}`,
    "To: owner@example.com",
    `Subject: ${subject}`,
    'Content-Type: multipart/mixed; boundary="BOUND"',
    "",
    "--BOUND",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "See attached PDF.",
    "--BOUND",
    'Content-Type: application/pdf; name="doc.pdf"',
    "Content-Transfer-Encoding: binary",
    "",
    "%PDF-1.4\n",
  ].join("\r\n");
  const trailer = "\r\n%%EOF\r\n--BOUND--\r\n";
  const encoder = new TextEncoder();
  const headBytes = encoder.encode(header);
  const allBytes = new Uint8Array(256);
  for (let byte = 0; byte < 256; byte += 1) allBytes[byte] = byte;
  const tailBytes = encoder.encode(trailer);
  const full = new Uint8Array(
    headBytes.length + allBytes.length + tailBytes.length,
  );
  full.set(headBytes, 0);
  full.set(allBytes, headBytes.length);
  full.set(tailBytes, headBytes.length + allBytes.length);
  return full;
}

describe("Save mail", () => {
  test.each([true, false])(
    "a first run saves into its new empty folder when an empty Drive list has files: %p",
    (emptyDriveListHasFiles) => {
      const fake = fakeGoogle({
        nowMs: baseNowMs,
        emptyDriveListHasFiles,
        messages: [
          {
            id: "msg-first",
            internalDateMs: baseNowMs - dayMs,
            rawBytes: emlWithPdfAndAllBytes(),
            rawFormat: "base64url",
          },
        ],
      });
      runWith(fake);
      runWith(fake);
      const saved = fake.state.files.filter(
        (file) => file.appProperties?.["messageId"] === "msg-first",
      );
      expect(saved).toHaveLength(1);
    },
  );

  test("1. saves a message with a PDF attachment and every byte 0..255 byte-for-byte once, for base64url and signed-byte raw", () => {
    const expected = emlWithPdfAndAllBytes();
    for (const rawFormat of ["base64url", "signed-bytes"] as const) {
      const fake = fakeGoogle({
        nowMs: baseNowMs,
        messages: [
          {
            id: "msg-bin-1",
            internalDateMs: baseNowMs - dayMs,
            rawBytes: expected,
            rawFormat,
          },
        ],
      });

      const first = runWith(fake);

      expect(first, rawFormat).toEqual({
        at: "2026-12-20T12:00:00.000Z",
        saved: 1,
        failed: 0,
        finished: true,
      });

      const folderId = fake.state.properties.get("saveMailFolderId");
      expect(folderId, rawFormat).toBeDefined();
      const savedFiles = fake
        .filesInFolder(folderId ?? "")
        .filter((file) => file.name === "msg-bin-1.eml");
      expect(savedFiles.length, rawFormat).toBe(1);
      expect(Array.from(savedFiles[0]?.bytes ?? []), rawFormat).toEqual(
        Array.from(expected),
      );
      expect(savedFiles[0]?.appProperties, rawFormat).toEqual({
        messageId: "msg-bin-1",
        receivedAt: String(baseNowMs - dayMs),
      });

      const second = runWith(fake);
      expect(second, rawFormat).toEqual({
        at: "2026-12-20T12:00:00.000Z",
        saved: 0,
        failed: 0,
        finished: true,
      });
      const secondFiles = fake
        .filesInFolder(folderId ?? "")
        .filter((file) => file.name === "msg-bin-1.eml");
      expect(secondFiles.length, rawFormat).toBe(1);
      expect(secondFiles[0]?.trashed, rawFormat).toBe(false);
    }
  });

  test("2. bins a saved message 61 days old with days: 60, keeps newer ones unbinned, and neither restores nor re-saves it on the next run", () => {
    const rawBytes = emlWithPdfAndAllBytes();
    const receivedMs = baseNowMs - 59 * dayMs;
    const freshMs = baseNowMs - 10 * dayMs;
    const fake = fakeGoogle({
      nowMs: baseNowMs,
      messages: [
        {
          id: "msg-age-1",
          internalDateMs: receivedMs,
          rawBytes,
        },
        {
          id: "msg-fresh-1",
          internalDateMs: freshMs,
          rawBytes,
        },
      ],
    });

    const first = runWith(fake, { ...defaultSettings, days: 60 });
    expect(first).toEqual({
      at: "2026-12-20T12:00:00.000Z",
      saved: 2,
      failed: 0,
      finished: true,
    });

    fake.advanceClock(2 * dayMs);
    const second = runWith(fake, { ...defaultSettings, days: 60 });
    expect(second?.saved).toBe(0);

    const folderId = fake.state.properties.get("saveMailFolderId") ?? "";
    const afterBin = fake
      .filesInFolder(folderId)
      .filter((file) => file.name === "msg-age-1.eml");
    expect(afterBin.length).toBe(1);
    expect(afterBin[0]?.trashed).toBe(true);
    const freshAfterBin = fake
      .filesInFolder(folderId)
      .filter((file) => file.name === "msg-fresh-1.eml");
    expect(freshAfterBin.length).toBe(1);
    expect(freshAfterBin[0]?.trashed).toBe(false);

    const third = runWith(fake, { ...defaultSettings, days: 60 });
    expect(third?.saved).toBe(0);
    const afterThird = fake
      .filesInFolder(folderId)
      .filter((file) => file.name === "msg-age-1.eml");
    expect(afterThird.length).toBe(1);
    expect(afterThird[0]?.trashed).toBe(true);
    const freshAfterThird = fake
      .filesInFolder(folderId)
      .filter((file) => file.name === "msg-fresh-1.eml");
    expect(freshAfterThird.length).toBe(1);
    expect(freshAfterThird[0]?.trashed).toBe(false);
  });

  test("3. sees both a message on page 2 of Gmail and a saved file on page 2 of Drive", () => {
    const raw = emlWithPdfAndAllBytes();
    const fake = fakeGoogle({
      nowMs: baseNowMs,
      gmailPageSize: 1,
      drivePageSize: 1,
      properties: { saveMailFolderId: "folder-1" },
      files: [
        {
          id: "folder-1",
          name: "Saved Mail",
          mimeType: "application/vnd.google-apps.folder",
          parents: [],
          bytes: new Uint8Array(0),
          trashed: false,
        },
        {
          id: "saved-1",
          name: "msg-1.eml",
          mimeType: "message/rfc822",
          parents: ["folder-1"],
          appProperties: {
            messageId: "msg-1",
            receivedAt: String(baseNowMs - dayMs),
          },
          bytes: raw,
          trashed: false,
        },
        {
          id: "saved-2",
          name: "msg-2.eml",
          mimeType: "message/rfc822",
          parents: ["folder-1"],
          appProperties: {
            messageId: "msg-2",
            receivedAt: String(baseNowMs - dayMs),
          },
          bytes: raw,
          trashed: false,
        },
      ],
      messages: [
        { id: "msg-1", internalDateMs: baseNowMs - dayMs, rawBytes: raw },
        { id: "msg-2", internalDateMs: baseNowMs - dayMs, rawBytes: raw },
        { id: "msg-3", internalDateMs: baseNowMs - dayMs, rawBytes: raw },
      ],
    });

    const mark = runWith(fake);
    expect(mark).toEqual({
      at: "2026-12-20T12:00:00.000Z",
      saved: 1,
      failed: 0,
      finished: true,
    });
    const emlNames = fake
      .filesInFolder("folder-1")
      .filter((file) => file.name.endsWith(".eml"))
      .map((file) => file.name);
    expect(emlNames).toEqual(["msg-1.eml", "msg-2.eml", "msg-3.eml"]);
  });

  test("4. counts one failing message, saves the next, and retries the failed message on the next run", () => {
    const raw = emlWithPdfAndAllBytes();
    const fake = fakeGoogle({
      nowMs: baseNowMs,
      messages: [
        {
          id: "msg-flaky",
          internalDateMs: baseNowMs - dayMs,
          rawBytes: raw,
          failTimes: 1,
        },
        {
          id: "msg-good",
          internalDateMs: baseNowMs - dayMs,
          rawBytes: raw,
        },
      ],
    });

    const first = runWith(fake);
    expect(first).toEqual({
      at: "2026-12-20T12:00:00.000Z",
      saved: 1,
      failed: 1,
      finished: true,
    });
    const folderId = fake.state.properties.get("saveMailFolderId") ?? "";
    expect(fake.readLastRunMark(folderId)).toEqual(first);

    const second = runWith(fake);
    expect(second).toEqual({
      at: "2026-12-20T12:00:00.000Z",
      saved: 1,
      failed: 0,
      finished: true,
    });
    expect(fake.readLastRunMark(folderId)).toEqual(second);
  });

  test.each(["base64url", "signed-bytes"] as const)(
    "saves no file for a message whose %s body is empty, counts it as failed, and asks again on the next run",
    (rawFormat) => {
      const fake = fakeGoogle({
        nowMs: baseNowMs,
        messages: [
          {
            id: "msg-empty",
            internalDateMs: baseNowMs - dayMs,
            rawBytes: new Uint8Array(),
            rawFormat,
          },
          {
            id: "msg-good",
            internalDateMs: baseNowMs - dayMs,
            rawBytes: emlWithPdfAndAllBytes(),
          },
        ],
      });

      expect(runWith(fake)).toMatchObject({ saved: 1, failed: 1 });
      expect(runWith(fake)).toMatchObject({ saved: 0, failed: 1 });
      expect(
        fake.state.files
          .map((file) => file.name)
          .filter((name) => name.endsWith(".eml")),
      ).toEqual(["msg-good.eml"]);
    },
  );

  test("5. never changes a file the script did not make in the same folder", () => {
    const foreignBytes = new TextEncoder().encode("owner notes");
    const fake = fakeGoogle({
      nowMs: baseNowMs,
      properties: { saveMailFolderId: "folder-1" },
      files: [
        {
          id: "folder-1",
          name: "Saved Mail",
          mimeType: "application/vnd.google-apps.folder",
          parents: [],
          bytes: new Uint8Array(0),
          trashed: false,
        },
        {
          id: "foreign-1",
          name: "my-notes.txt",
          mimeType: "text/plain",
          parents: ["folder-1"],
          bytes: foreignBytes,
          trashed: false,
        },
      ],
      messages: [],
    });

    runWith(fake);

    const foreign = fake.state.files.find((file) => file.id === "foreign-1");
    expect(foreign?.trashed).toBe(false);
    expect(foreign?.updates).toBe(0);
    expect(Array.from(foreign?.bytes ?? [])).toEqual(Array.from(foreignBytes));
  });

  test("6. stops at 4 minutes with finished: false, and the next run finishes the rest", () => {
    const raw = emlWithPdfAndAllBytes();
    const fake = fakeGoogle({
      nowMs: baseNowMs,
      messages: [
        { id: "msg-1", internalDateMs: baseNowMs - dayMs, rawBytes: raw },
        { id: "msg-2", internalDateMs: baseNowMs - dayMs, rawBytes: raw },
        { id: "msg-3", internalDateMs: baseNowMs - dayMs, rawBytes: raw },
      ],
      onGetMessage: () => {
        fake.advanceClock(150_000);
      },
    });

    const first = runWith(fake);
    expect(first).toEqual({
      at: "2026-12-20T12:05:00.000Z",
      saved: 2,
      failed: 0,
      finished: false,
    });
    const folderId = fake.state.properties.get("saveMailFolderId") ?? "";
    expect(fake.readLastRunMark(folderId)).toEqual(first);

    const second = runWith(fake);
    expect(second).toEqual({
      at: "2026-12-20T12:07:30.000Z",
      saved: 1,
      failed: 0,
      finished: true,
    });
    expect(fake.readLastRunMark(folderId)).toEqual(second);
  });

  test("7. changes nothing when another run holds the script lock", () => {
    const fake = fakeGoogle({
      nowMs: baseNowMs,
      lockHeld: true,
      messages: [
        {
          id: "msg-1",
          internalDateMs: baseNowMs - dayMs,
          rawBytes: emlWithPdfAndAllBytes(),
        },
      ],
    });

    const result = runWith(fake);
    expect(result).toBeNull();
    expect(fake.state.files).toEqual([]);
    expect(fake.state.gmailQueries).toEqual([]);
    expect(fake.state.properties.size).toBe(0);
  });

  test("8. makes a new folder and keeps its ID when the stored folder is in the bin", () => {
    const fake = fakeGoogle({
      nowMs: baseNowMs,
      properties: { saveMailFolderId: "folder-old" },
      files: [
        {
          id: "folder-old",
          name: "Saved Mail",
          mimeType: "application/vnd.google-apps.folder",
          parents: [],
          bytes: new Uint8Array(0),
          trashed: true,
        },
      ],
      messages: [],
    });

    const mark = runWith(fake);
    expect(mark?.finished).toBe(true);
    const newFolderId = fake.state.properties.get("saveMailFolderId");
    expect(newFolderId).toBeDefined();
    expect(newFolderId).not.toBe("folder-old");
    expect(fake.readLastRunMark(newFolderId ?? "")).toEqual(mark);
  });

  test("fails when Drive replies omit required fields and leaves the last-run mark old", () => {
    const oldMark = {
      at: "2026-12-19T12:00:00.000Z",
      saved: 3,
      failed: 0,
      finished: true,
    };
    const fake = fakeGoogle({
      nowMs: baseNowMs,
      properties: { saveMailFolderId: "folder-1" },
      files: [
        {
          id: "folder-1",
          name: "Saved Mail",
          mimeType: "application/vnd.google-apps.folder",
          parents: [],
          bytes: new Uint8Array(0),
          trashed: false,
        },
        {
          id: "mark-1",
          name: "last-run.json",
          mimeType: "application/json",
          parents: ["folder-1"],
          appProperties: { lastRunMark: "1" },
          bytes: new TextEncoder().encode(JSON.stringify(oldMark)),
          trashed: false,
        },
      ],
      overrideDriveList: () => ({}),
    });
    expect(() => runWith(fake)).toThrow("missing files array");
    expect(fake.readLastRunMark("folder-1")).toEqual(oldMark);
    expect(fake.state.lockStats).toEqual({ acquired: 1, released: 1 });
  });

  test("treats a Gmail page with no messages and a numeric resultSizeEstimate as empty, follows nextPageToken, and fails with neither", () => {
    const raw = emlWithPdfAndAllBytes();
    const fake = fakeGoogle({
      nowMs: baseNowMs,
      messages: [
        { id: "msg-page-2", internalDateMs: baseNowMs - dayMs, rawBytes: raw },
      ],
      overrideGmailList: (params) => {
        if (params.pageToken === undefined)
          return { resultSizeEstimate: 5, nextPageToken: "page-2" };
        if (params.pageToken === "page-2")
          return {
            messages: [{ id: "msg-page-2" }],
            resultSizeEstimate: 5,
            nextPageToken: "page-3",
          };
        return { resultSizeEstimate: 5 };
      },
    });

    const mark = runWith(fake);
    expect(mark).toEqual({
      at: "2026-12-20T12:00:00.000Z",
      saved: 1,
      failed: 0,
      finished: true,
    });
    const folderId = fake.state.properties.get("saveMailFolderId") ?? "";
    expect(
      fake
        .filesInFolder(folderId)
        .filter((file) => file.name === "msg-page-2.eml").length,
    ).toBe(1);

    const broken = fakeGoogle({
      nowMs: baseNowMs,
      overrideGmailList: () => ({}),
    });
    expect(() => runWith(broken)).toThrow("missing messages array");
  });
});
