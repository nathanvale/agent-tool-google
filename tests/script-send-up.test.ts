import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import {
  clientSecret,
  createSendUpRun,
  expectedScopes,
  runInTerminal,
  runWithoutTerminal,
} from "./support/send-up-programs.ts";

setDefaultTimeout(60_000);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("script:send-up", () => {
  test("1. refuses when not in a terminal and runs no program", () => {
    const harness = createSendUpRun(roots);
    const result = runWithoutTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
    );
    expect(result.exitCode, result.output).toBe(1);
    expect(result.output).toContain("terminal");
    expect(harness.calls()).toEqual([]);
    expect(harness.leftoverTmp()).toEqual([]);
  });

  test("refuses unknown script name and missing client file without running programs", async () => {
    const harness = createSendUpRun(roots, { clientFileContent: null });
    const unknown = await runInTerminal(
      ["unknown-script", harness.clientFile],
      harness.environment,
    );
    expect(unknown.exitCode, unknown.output).toBe(1);
    expect(unknown.output).toContain("save-mail");
    expect(harness.calls()).toEqual([]);

    const missingClient = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
    );
    expect(missingClient.exitCode, missingClient.output).toBe(1);
    expect(missingClient.output).toContain(harness.clientFile);
    expect(harness.calls()).toEqual([]);
  });

  test.each([
    ["no", { kind: "line", value: "no" }],
    ["empty line", { kind: "line", value: "" }],
    ["y", { kind: "line", value: "y" }],
    ["end of input", { kind: "eof" }],
  ] as const)(
    "2. %s at confirmation signs in to nothing and sends nothing",
    async (_label, response) => {
      const harness = createSendUpRun(roots);
      const result = await runInTerminal(
        ["save-mail", harness.clientFile],
        harness.environment,
        { onPrompt: response },
      );
      expect(result.exitCode, result.output).toBe(1);
      expect(harness.calls().some((line) => line.startsWith("clasp "))).toBe(
        false,
      );
      expect(harness.calls().some((line) => line.startsWith("browser "))).toBe(
        false,
      );
      expect(existsSync(harness.stateFile)).toBe(false);
      expect(harness.leftoverTmp()).toEqual([]);
    },
  );

  test("3. yes on first run logs in, creates, pushes in order, saves ID, prints address, and pushes exact 3 files", async () => {
    const harness = createSendUpRun(roots);
    const result = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      { onPrompt: { kind: "line", value: "yes" } },
    );
    expect(result.exitCode, result.output).toBe(0);
    const claspOrder = harness
      .calls()
      .filter((line) => line.startsWith("clasp "))
      .map((line) => line.split(" ")[1]);
    expect(claspOrder).toEqual(["login", "create-script", "push"]);
    expect(harness.pushFiles()).toEqual([
      ".clasp.json",
      "Code.js",
      "appsscript.json",
    ]);
    const saved: unknown = JSON.parse(readFileSync(harness.stateFile, "utf8"));
    expect(saved).toMatchObject({ scriptId: "script_id_12345" });
    expect(result.output).toContain(
      "https://script.google.com/d/script_id_12345/edit",
    );
    expect(result.output).toContain("saveMail");
    expect(result.output).toContain("Add Trigger");
    expect(harness.leftoverTmp()).toEqual([]);
  });

  test("4. second run skips create-script and reuses the saved script ID", async () => {
    const harness = createSendUpRun(roots, {
      existingState: JSON.stringify({
        scriptId: "existing_id_99",
        sentUpAt: "2026-12-20T00:00:00.000Z",
      }),
    });
    const result = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      { onPrompt: { kind: "line", value: "yes" } },
    );
    expect(result.exitCode, result.output).toBe(0);
    const claspOrder = harness
      .calls()
      .filter((line) => line.startsWith("clasp "))
      .map((line) => line.split(" ")[1]);
    expect(claspOrder).toEqual(["login", "push"]);
    expect(result.output).toContain(
      "https://script.google.com/d/existing_id_99/edit",
    );
    const saved: unknown = JSON.parse(readFileSync(harness.stateFile, "utf8"));
    expect(saved).toMatchObject({ scriptId: "existing_id_99" });
    expect(harness.leftoverTmp()).toEqual([]);
  });

  test.each([
    ["login exits 1", { login: "exit 1" }, "Login failed."],
    ["login exits 0 with no auth file", { login: "exit 0" }, "Login failed."],
    [
      "create exits 1",
      { create: "exit 1" },
      "Could not create the Google script.",
    ],
    [
      "create exits 0 with bad json",
      { create: 'printf "not json\\n"; exit 0' },
      "Could not read a valid script ID",
    ],
    [
      "create exits 0 with invalid id",
      { create: 'printf \'{"scriptId":"bad/id"}\\n\'; exit 0' },
      "Could not read a valid script ID",
    ],
    ["push exits 1", { push: "exit 1" }, "Could not push the Google script."],
    [
      "push exits 0 with missing file",
      { push: "printf '[\"Code.js\"]\\n'; exit 0" },
      "Push did not confirm both Code.js and appsscript.json.",
    ],
  ] as const)(
    "5. %s fails with a plain message and leaves no temporary folder, login or settings",
    async (_label, claspBehavior, expectedMessage) => {
      const harness = createSendUpRun(roots, { clasp: claspBehavior });
      const result = await runInTerminal(
        ["save-mail", harness.clientFile],
        harness.environment,
        { onPrompt: { kind: "line", value: "yes" } },
      );
      expect(result.exitCode, result.output).not.toBe(0);
      expect(result.output).toContain(expectedMessage);
      expect(harness.leftoverTmp()).toEqual([]);
    },
  );

  test("5b. Ctrl-C during login fails and leaves no temporary folder, login or settings", async () => {
    const harness = createSendUpRun(roots, {
      clasp: {
        login:
          'printf \'{"tokens":{"default":{"access_token":"partial"}}}\\n\' > "$clasp_config_auth"; printf "LOGIN_PID=%s\\n" "$$"; exec sleep 30',
      },
    });
    const result = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      {
        onPrompt: { kind: "line", value: "yes" },
        onLoginPid: (childPid, shellPid) => {
          process.kill(shellPid, "SIGINT");
          process.kill(childPid, "SIGINT");
        },
      },
    );
    expect(result.exitCode, result.output).toBe(130);
    expect(result.output).toContain("Cancelled. Nothing was sent.");
    expect(harness.leftoverTmp()).toEqual([]);
  });

  test("6. failed push after create keeps the saved script ID", async () => {
    const harness = createSendUpRun(roots, {
      clasp: {
        push: "exit 1",
      },
    });
    const result = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      { onPrompt: { kind: "line", value: "yes" } },
    );
    expect(result.exitCode, result.output).toBe(1);
    expect(existsSync(harness.stateFile)).toBe(true);
    const saved: unknown = JSON.parse(readFileSync(harness.stateFile, "utf8"));
    expect(saved).toMatchObject({ scriptId: "script_id_12345" });
    expect(harness.leftoverTmp()).toEqual([]);
  });

  test("7. login passes --use-project-scopes and asks for exactly the two accesses", async () => {
    const harness = createSendUpRun(roots);
    const result = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      { onPrompt: { kind: "line", value: "yes" } },
    );
    expect(result.exitCode, result.output).toBe(0);
    expect(harness.loginFlags()).toContain("--use-project-scopes");
    expect(harness.loginManifest()).toMatchObject({
      oauthScopes: expectedScopes,
    });
  });

  test.each([
    ["missing settings", null],
    ["wrong type", 'search = 123\nfolder = "SECRET-FOLDER-99"\ndays = 30\n'],
    ["zero days", 'search = "SECRET-SEARCH-99"\nfolder = "Saved"\ndays = 0\n'],
  ] as const)(
    "8. %s is refused, names the file, and never prints its contents",
    async (_label, settings) => {
      const harness = createSendUpRun(roots, { settings });
      const result = await runInTerminal(
        ["save-mail", harness.clientFile],
        harness.environment,
      );
      expect(result.exitCode, result.output).not.toBe(0);
      expect(result.output).toContain(harness.settingsFile);
      expect(result.output).not.toContain("SECRET-FOLDER-99");
      expect(result.output).not.toContain("SECRET-SEARCH-99");
      expect(harness.leftoverTmp()).toEqual([]);
    },
  );

  test("9. client file contents never appear in output or any argument", async () => {
    const harness = createSendUpRun(roots);
    const result = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      { onPrompt: { kind: "line", value: "yes" } },
    );
    expect(result.exitCode, result.output).toBe(0);
    expect(result.output).not.toContain(clientSecret);
    expect(harness.calls().join("\n")).not.toContain(clientSecret);
  });

  test("failed script check stops send-up before confirmation or login, and empty push list succeeds", async () => {
    const failing = createSendUpRun(roots, { checkFails: true });
    const stopped = await runInTerminal(
      ["save-mail", failing.clientFile],
      failing.environment,
      { onPrompt: { kind: "line", value: "yes" } },
    );
    expect(stopped.exitCode, stopped.output).toBe(1);
    expect(stopped.output).toContain("Script check failed.");
    expect(failing.calls().some((line) => line.startsWith("clasp "))).toBe(
      false,
    );
    expect(failing.leftoverTmp()).toEqual([]);

    const unchanged = createSendUpRun(roots, {
      existingState: JSON.stringify({
        scriptId: "existing_id_99",
        sentUpAt: "2026-12-20T00:00:00.000Z",
      }),
      clasp: { push: "printf '[]\\n'" },
    });
    const ok = await runInTerminal(
      ["save-mail", unchanged.clientFile],
      unchanged.environment,
      { onPrompt: { kind: "line", value: "yes" } },
    );
    expect(ok.exitCode, ok.output).toBe(0);
    expect(unchanged.leftoverTmp()).toEqual([]);
  });
});
