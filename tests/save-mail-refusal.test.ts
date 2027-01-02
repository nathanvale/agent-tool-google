import { expect, test } from "bun:test";
import { fakeGoogle } from "../src/google-scripts/fake-google.ts";
import { runSaveMail } from "../src/google-scripts/save-mail.ts";

const nowMs = Date.parse("2026-12-20T12:00:00Z");
const internalDateMs = nowMs - 86_400_000;

test.each(["base64url", "signed-bytes"] as const)(
  "saves no file for a message whose %s body is empty, counts it as failed, and asks again on the next run",
  (rawFormat) => {
    const fake = fakeGoogle({
      nowMs,
      messages: [
        {
          id: "msg-empty",
          internalDateMs,
          rawBytes: new Uint8Array(),
          rawFormat,
        },
        {
          id: "msg-good",
          internalDateMs,
          rawBytes: new TextEncoder().encode("Subject: Invoice 1042\r\n\r\n"),
        },
      ],
    });
    const settings = { search: "has:attachment", folder: "Saved", days: 60 };

    expect(runSaveMail({ ...fake, settings })).toMatchObject({
      saved: 1,
      failed: 1,
    });
    expect(runSaveMail({ ...fake, settings })).toMatchObject({
      saved: 0,
      failed: 1,
    });
    expect(
      fake.state.files
        .map((file) => file.name)
        .filter((name) => name.endsWith(".eml")),
    ).toEqual(["msg-good.eml"]);
  },
);
