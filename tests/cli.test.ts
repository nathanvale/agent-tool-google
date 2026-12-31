import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { testFolder } from "./support/test-folder.ts";

const cli = join(import.meta.dir, "../src/cli.ts");

test("google check runs from any folder, reads the account from the home folder and says what is not installed", () => {
  const elsewhere = testFolder("cli-");
  try {
    const child = Bun.spawnSync(
      [process.execPath, "run", cli, "google", "check", "gwscli", "--json"],
      {
        cwd: elsewhere,
        env: { HOME: elsewhere, PATH: elsewhere },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect({
      exitCode: child.exitCode,
      stderr: child.stderr.toString(),
    }).toEqual({ exitCode: 3, stderr: "" });
    expect(JSON.parse(child.stdout.toString())).toMatchObject({
      message: "gwscli: not installed. Run mise run setup.",
      result: {
        commandIdentity: "agent-tool-google.google-check",
        causeCode: "DOMAIN_PRECONDITION_UNMET",
      },
    });
  } finally {
    rmSync(elsewhere, { recursive: true });
  }
});

test("src/cli.ts builds a contract the kernel accepts, and exports nothing", async () => {
  const entry: object = await import("../src/cli.ts");
  expect(Object.keys(entry)).toEqual([]);
});

test("importing src/cli.ts with a command's arguments prints nothing and exits 0, where running it runs that command", () => {
  const elsewhere = testFolder("cli-");
  try {
    const run = (args: readonly string[]) => {
      const child = Bun.spawnSync([process.execPath, ...args], {
        cwd: elsewhere,
        env: {
          HOME: elsewhere,
          PATH: elsewhere,
          NO_COLOR: "1",
          FORCE_COLOR: "0",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      return {
        exitCode: child.exitCode,
        output: `${child.stdout.toString()}${child.stderr.toString()}`,
      };
    };
    const ran = run([cli, "google", "check", "--json"]);
    const imported = run([
      "--eval",
      `process.argv = [process.execPath, ${JSON.stringify(cli)}, "google", "check", "--json"]; await import(${JSON.stringify(cli)});`,
    ]);
    expect({
      ranCheck: ran.exitCode === 3 && ran.output.includes('.google-check"'),
      imported,
    }).toEqual({
      ranCheck: true,
      imported: { exitCode: 0, output: "" },
    });
  } finally {
    rmSync(elsewhere, { recursive: true });
  }
});
