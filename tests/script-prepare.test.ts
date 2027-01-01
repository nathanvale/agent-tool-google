import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { contractFor } from "agent-cli-kernel";
import { runProcessRecorded } from "agent-cli-kernel/testing";
import { scriptPrepare } from "../src/google-scripts/script-prepare.ts";
import { testFolder } from "./support/test-folder.ts";

const repository = resolve(import.meta.dir, "..");
const cli = join(repository, "src", "cli.ts");
const exampleFile = join(repository, "save-mail.example.toml");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function workspace() {
  const root = testFolder("script-prepare-");
  roots.push(root);
  const configHome = join(root, "config");
  const scriptsConfig = join(configHome, "scripts");
  mkdirSync(scriptsConfig, { recursive: true });
  const settingsFile = join(scriptsConfig, "save-mail.toml");
  const environment = {
    HOME: root,
    AGENT_TOOL_GOOGLE_CONFIG_HOME: configHome,
  };
  return { root, configHome, settingsFile, environment };
}

async function runPrepare(
  args: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
) {
  const contract = contractFor({
    cli: "agent-tool-google",
    commands: [scriptPrepare({ environment })],
    installedAddons: [],
  });
  const ran = await runProcessRecorded(
    contract,
    {},
  )(["script", "prepare", ...args]);
  return { exitCode: ran.exitCode, stdout: ran.stdout, stderr: ran.stderr };
}

describe("script prepare", () => {
  test("save-mail.example.toml is valid, returns both files in json data, and plain output prints only accesses and settings", async () => {
    const space = workspace();
    writeFileSync(space.settingsFile, readFileSync(exampleFile, "utf8"));

    const plain = await runPrepare(["save-mail"], space.environment);
    expect(plain.exitCode, plain.stderr).toBe(0);
    expect(plain.stderr).toBe("");
    expect(plain.stdout).toContain(
      "Read all your mail. Cannot send, change or delete it.",
    );
    expect(plain.stdout).toContain(
      "CAREFUL: Make, change and delete files in Drive, but only files it made itself.",
    );
    expect(plain.stdout).toContain(
      "search: from:billing@example.com has:attachment",
    );
    expect(plain.stdout).toContain("folder: Saved Mail");
    expect(plain.stdout).toContain("days: 60");
    expect(plain.stdout).not.toContain("function saveMail");
    expect(plain.stdout).not.toContain("Built code:");

    const json = await runPrepare(["save-mail", "--json"], space.environment);
    expect(json.exitCode, json.stderr).toBe(0);
    expect(json.stderr).toBe("");
    const envelope: unknown = JSON.parse(json.stdout);
    expect(envelope).toMatchObject({
      result: {
        data: {
          script: "save-mail",
          access: [
            "Read all your mail. Cannot send, change or delete it.",
            "CAREFUL: Make, change and delete files in Drive, but only files it made itself.",
          ],
          settings: {
            search: "from:billing@example.com has:attachment",
            folder: "Saved Mail",
            days: 60,
          },
        },
      },
    });
    const data: unknown = Reflect.get(
      Object(Reflect.get(Object(envelope), "result")),
      "data",
    );
    const files: unknown = Reflect.get(Object(data), "files");
    const codeJs: unknown = Reflect.get(Object(files), "codeJs");
    const manifestJson: unknown = Reflect.get(Object(files), "manifestJson");
    expect(typeof codeJs).toBe("string");
    expect(String(codeJs)).toContain("function saveMail()");
    expect(typeof manifestJson).toBe("string");
    const manifest: unknown = JSON.parse(String(manifestJson));
    expect(manifest).toMatchObject({
      timeZone: "Etc/UTC",
      runtimeVersion: "V8",
      exceptionLogging: "NONE",
      oauthScopes: [
        "https://www.googleapis.com/auth/gmail.readonly",
        "https://www.googleapis.com/auth/drive.file",
      ],
    });
  });

  test("refuses missing settings and names the file", async () => {
    const space = workspace();
    const result = await runPrepare(["save-mail"], space.environment);
    expect(result.exitCode, result.stderr).toBe(3);
    expect(result.stderr).toContain(space.settingsFile);
    expect(result.stderr).toContain("save-mail.example.toml");
  });

  test.each([
    [
      "wrong type for search",
      'search = 42\nfolder = "PLANTED-SECRET-FOLDER"\ndays = 30\n',
    ],
    [
      "wrong type for folder",
      'search = "PLANTED-SECRET-SEARCH"\nfolder = true\ndays = 30\n',
    ],
    [
      "wrong type for days",
      'search = "PLANTED-SECRET-SEARCH"\nfolder = "Saved"\ndays = "60"\n',
    ],
    [
      "zero days",
      'search = "PLANTED-SECRET-SEARCH"\nfolder = "Saved"\ndays = 0\n',
    ],
    [
      "days above 365",
      'search = "PLANTED-SECRET-SEARCH"\nfolder = "Saved"\ndays = 366\n',
    ],
    [
      "fractional days",
      'search = "PLANTED-SECRET-SEARCH"\nfolder = "Saved"\ndays = 7.5\n',
    ],
    [
      "blank search",
      'search = "   "\nfolder = "PLANTED-SECRET-FOLDER"\ndays = 10\n',
    ],
    [
      "blank folder",
      'search = "PLANTED-SECRET-SEARCH"\nfolder = "  "\ndays = 10\n',
    ],
    [
      "broken TOML syntax",
      'search = "PLANTED-SECRET-SEARCH\nfolder = "Saved"\ndays = 10\n',
    ],
  ])(
    "refuses invalid settings (%s), names the file, and never prints its contents",
    async (_label, content) => {
      const space = workspace();
      writeFileSync(space.settingsFile, content);
      const result = await runPrepare(["save-mail"], space.environment);
      expect(result.exitCode, result.stderr).toBe(3);
      expect(result.stderr).toContain(space.settingsFile);
      expect(result.stderr).not.toContain("PLANTED-SECRET-SEARCH");
      expect(result.stderr).not.toContain("PLANTED-SECRET-FOLDER");
      expect(result.stdout).not.toContain("PLANTED-SECRET-SEARCH");
      expect(result.stdout).not.toContain("PLANTED-SECRET-FOLDER");
    },
  );

  test.each([1, 365])("accepts boundary days value %i", async (days) => {
    const space = workspace();
    writeFileSync(
      space.settingsFile,
      `search = "from:a@example.com"\nfolder = "Receipts"\ndays = ${String(days)}\n`,
    );
    const result = await runPrepare(["save-mail", "--json"], space.environment);
    expect(result.exitCode, `days=${String(days)}: ${result.stderr}`).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      result: { data: { settings: { days } } },
    });
  });

  test("refuses relative settings folder variable and unknown script name", async () => {
    const space = workspace();
    const rel = await runPrepare(["save-mail"], {
      HOME: space.root,
      AGENT_TOOL_GOOGLE_CONFIG_HOME: "relative/path",
    });
    expect(rel.exitCode, rel.stderr).toBe(3);
    expect(rel.stderr).toContain("AGENT_TOOL_GOOGLE_CONFIG_HOME");

    const unknown = await runPrepare(["not-a-script"], space.environment);
    expect(unknown.exitCode, unknown.stderr).toBe(2);
    expect(unknown.stderr).toContain(
      "The argument name must be one of: save-mail.",
    );
  });

  test("runs through the real src/cli.ts entry point", () => {
    const space = workspace();
    writeFileSync(space.settingsFile, readFileSync(exampleFile, "utf8"));
    const child = Bun.spawnSync(
      [process.execPath, "run", cli, "script", "prepare", "save-mail"],
      {
        env: space.environment,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    expect(child.stdout.toString()).toContain("folder: Saved Mail");
    expect(child.stdout.toString()).not.toContain("function saveMail");
  });
});
