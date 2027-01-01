import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
  const target = join(root, "prepared");
  mkdirSync(scriptsConfig, { recursive: true });
  mkdirSync(target, { recursive: true });
  const settingsFile = join(scriptsConfig, "save-mail.toml");
  const environment = {
    HOME: root,
    AGENT_TOOL_GOOGLE_CONFIG_HOME: configHome,
  };
  return { root, configHome, settingsFile, target, environment };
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
  test("save-mail.example.toml is valid, writes Code.js and appsscript.json, and prints accesses, settings and built path", async () => {
    const space = workspace();
    writeFileSync(space.settingsFile, readFileSync(exampleFile, "utf8"));

    const result = await runPrepare(
      ["save-mail", space.target],
      space.environment,
    );
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(readdirSync(space.target).sort()).toEqual([
      "Code.js",
      "appsscript.json",
    ]);
    expect(result.stdout).toContain(
      "Read all your mail. Cannot send, change or delete it.",
    );
    expect(result.stdout).toContain(
      "CAREFUL: Make, change and delete files in Drive, but only files it made itself.",
    );
    expect(result.stdout).toContain(
      "search: from:billing@example.com has:attachment",
    );
    expect(result.stdout).toContain("folder: Saved Mail");
    expect(result.stdout).toContain("days: 60");
    expect(result.stdout).toContain(join(space.target, "Code.js"));

    const manifest: unknown = JSON.parse(
      readFileSync(join(space.target, "appsscript.json"), "utf8"),
    );
    expect(manifest).toMatchObject({
      runtimeVersion: "V8",
      exceptionLogging: "NONE",
      oauthScopes: [
        "https://www.googleapis.com/auth/gmail.readonly",
        "https://www.googleapis.com/auth/drive.file",
      ],
    });
  });

  test("refuses missing settings, names the file, and leaves target folder empty", async () => {
    const space = workspace();
    const result = await runPrepare(
      ["save-mail", space.target],
      space.environment,
    );
    expect(result.exitCode, result.stderr).toBe(3);
    expect(result.stderr).toContain(space.settingsFile);
    expect(result.stderr).toContain("save-mail.example.toml");
    expect(readdirSync(space.target)).toEqual([]);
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
      const result = await runPrepare(
        ["save-mail", space.target],
        space.environment,
      );
      expect(result.exitCode, result.stderr).toBe(3);
      expect(result.stderr).toContain(space.settingsFile);
      expect(result.stderr).not.toContain("PLANTED-SECRET-SEARCH");
      expect(result.stderr).not.toContain("PLANTED-SECRET-FOLDER");
      expect(result.stdout).not.toContain("PLANTED-SECRET-SEARCH");
      expect(result.stdout).not.toContain("PLANTED-SECRET-FOLDER");
      expect(readdirSync(space.target)).toEqual([]);
    },
  );

  test("generated valid and invalid day/search settings obey the 1..365 contract", async () => {
    const validCases = [
      { search: "from:a@example.com", folder: "Receipts", days: 1 },
      { search: 'from:"b@example.com" has:attachment', folder: "Tax", days: 2 },
      { search: "label:important", folder: "Archive 2026", days: 365 },
    ];
    for (const entry of validCases) {
      const space = workspace();
      writeFileSync(
        space.settingsFile,
        `search = ${JSON.stringify(entry.search)}\nfolder = ${JSON.stringify(entry.folder)}\ndays = ${String(entry.days)}\n`,
      );
      const result = await runPrepare(
        ["save-mail", space.target],
        space.environment,
      );
      expect(result.exitCode, `${entry.search}: ${result.stderr}`).toBe(0);
      expect(readdirSync(space.target).sort()).toEqual([
        "Code.js",
        "appsscript.json",
      ]);
      const code = readFileSync(join(space.target, "Code.js"), "utf8");
      expect(code).toContain(JSON.stringify(entry.folder));
    }

    for (const badDays of [-10, -1, 0, 366, 1000]) {
      const space = workspace();
      writeFileSync(
        space.settingsFile,
        `search = "SECRET-GENERATED-SEARCH"\nfolder = "Saved"\ndays = ${String(badDays)}\n`,
      );
      const result = await runPrepare(
        ["save-mail", space.target],
        space.environment,
      );
      expect(result.exitCode, `days=${String(badDays)}`).toBe(3);
      expect(result.stderr).toContain(space.settingsFile);
      expect(result.stderr).not.toContain("SECRET-GENERATED-SEARCH");
    }
  });

  test("refuses a missing, file, symlinked, or non-empty target folder", async () => {
    const space = workspace();
    writeFileSync(space.settingsFile, readFileSync(exampleFile, "utf8"));

    const missing = await runPrepare(
      ["save-mail", join(space.root, "does-not-exist")],
      space.environment,
    );
    expect(missing.exitCode, missing.stderr).toBe(3);

    const filePath = join(space.root, "not-a-folder");
    writeFileSync(filePath, "hello");
    const notDir = await runPrepare(["save-mail", filePath], space.environment);
    expect(notDir.exitCode, notDir.stderr).toBe(3);

    const linkPath = join(space.root, "linked-folder");
    symlinkSync(space.target, linkPath);
    const linked = await runPrepare(["save-mail", linkPath], space.environment);
    expect(linked.exitCode, linked.stderr).toBe(3);

    writeFileSync(join(space.target, "existing.txt"), "keep");
    const nonEmpty = await runPrepare(
      ["save-mail", space.target],
      space.environment,
    );
    expect(nonEmpty.exitCode, nonEmpty.stderr).toBe(3);
    expect(readdirSync(space.target)).toEqual(["existing.txt"]);
  });

  test("refuses relative settings folder variable and unknown script name", async () => {
    const space = workspace();
    const rel = await runPrepare(["save-mail", space.target], {
      HOME: space.root,
      AGENT_TOOL_GOOGLE_CONFIG_HOME: "relative/path",
    });
    expect(rel.exitCode, rel.stderr).toBe(3);
    expect(rel.stderr).toContain("AGENT_TOOL_GOOGLE_CONFIG_HOME");

    const unknown = await runPrepare(
      ["not-a-script", space.target],
      space.environment,
    );
    expect(unknown.exitCode, unknown.stderr).toBe(2);
    expect(unknown.stderr).toContain(
      "The argument name must be one of: save-mail.",
    );
  });

  test("runs through the real src/cli.ts entry point", () => {
    const space = workspace();
    writeFileSync(space.settingsFile, readFileSync(exampleFile, "utf8"));
    const child = Bun.spawnSync(
      [
        process.execPath,
        "run",
        cli,
        "script",
        "prepare",
        "save-mail",
        space.target,
      ],
      {
        env: space.environment,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    expect(readdirSync(space.target).sort()).toEqual([
      "Code.js",
      "appsscript.json",
    ]);
  });
});
