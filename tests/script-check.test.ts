import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { contractFor } from "agent-cli-kernel";
import { runProcessRecorded } from "agent-cli-kernel/testing";
import { buildSaveMail } from "../src/google-scripts/build-script.ts";
import { scriptCheck } from "../src/google-scripts/script-check.ts";

const cli = join(import.meta.dir, "../src/cli.ts");

async function runCheck(
  args: readonly string[],
  options: Parameters<typeof scriptCheck>[0] = {},
) {
  const contract = contractFor({
    cli: "agent-tool-google",
    commands: [scriptCheck(options)],
    installedAddons: [],
  });
  const ran = await runProcessRecorded(
    contract,
    {},
  )(["script", "check", ...args]);
  return { exitCode: ran.exitCode, stdout: ran.stdout, stderr: ran.stderr };
}

describe("script check", () => {
  test("passes save-mail and prints one plain-words line per access with CAREFUL on Drive only", async () => {
    const result = await runCheck(["save-mail"]);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    const lines = result.stdout.trimEnd().split("\n");
    expect(lines).toEqual([
      "save-mail: check passed.",
      "Read all your mail. Cannot send, change or delete it.",
      "CAREFUL: Make, change and delete files in Drive, but only files it made itself.",
    ]);
    expect(result.stdout).not.toContain("CHECK-PLANTED-SUBJECT-4412");
    expect(result.stdout).not.toContain("planted-sender-4412@example.com");
  });

  test("refuses an unknown script name and lists the known names", async () => {
    const result = await runCheck(["not-a-script"]);
    expect(result.exitCode, result.stderr).toBe(4);
    expect(result.stderr).toContain('Unknown Google script "not-a-script"');
    expect(result.stderr).toContain("Known scripts: save-mail.");
  });

  test("marks full mail access https://mail.google.com/ and any unknown access CAREFUL", async () => {
    const result = await runCheck(["save-mail"], {
      buildSaveMail: (settings) => {
        const built = buildSaveMail(settings);
        const manifestJson = built.manifestJson.replace(
          '"https://www.googleapis.com/auth/drive.file"',
          '"https://www.googleapis.com/auth/drive.file", "https://mail.google.com/"',
        );
        return {
          ...built,
          manifestJson,
          access: [...built.access, "https://mail.google.com/"],
        };
      },
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "CAREFUL: Unknown access (https://mail.google.com/).",
    );
  });

  test("reports the failing step and leaks no made-up message words when a step fails", async () => {
    const cases = [
      {
        step: "build",
        buildSaveMail: () => {
          throw new Error("CHECK-PLANTED-SUBJECT-4412");
        },
      },
      {
        step: "manifest",
        buildSaveMail: (settings: Parameters<typeof buildSaveMail>[0]) => ({
          ...buildSaveMail(settings),
          manifestJson: "{}",
        }),
      },
      {
        step: "sandbox",
        buildSaveMail: (settings: Parameters<typeof buildSaveMail>[0]) => ({
          ...buildSaveMail(settings),
          codeJs: "function notSaveMail() {}",
        }),
      },
      {
        step: "save-messages",
        buildSaveMail: (settings: Parameters<typeof buildSaveMail>[0]) => ({
          ...buildSaveMail(settings),
          codeJs: "function saveMail() { throw new Error('boom'); }",
        }),
      },
    ];

    for (const entry of cases) {
      const result = await runCheck(["save-mail"], {
        buildSaveMail: entry.buildSaveMail,
      });
      expect(result.exitCode, entry.step).toBe(3);
      expect(result.stderr, entry.step).toContain(
        `save-mail: check failed at ${entry.step}.`,
      );
      expect(result.stderr, entry.step).not.toContain(
        "CHECK-PLANTED-SUBJECT-4412",
      );
      expect(result.stderr, entry.step).not.toContain(
        "planted-sender-4412@example.com",
      );
    }
  });

  test("runs through the real src/cli.ts entry point", () => {
    const child = Bun.spawnSync(
      [process.execPath, "run", cli, "script", "check", "save-mail"],
      {
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    expect(child.stdout.toString().trimEnd().split("\n")).toEqual([
      "save-mail: check passed.",
      "Read all your mail. Cannot send, change or delete it.",
      "CAREFUL: Make, change and delete files in Drive, but only files it made itself.",
    ]);
  });
});
