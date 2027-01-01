import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  writeFileSync,
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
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
  for (const root of roots.splice(0)) {
    const scriptsState = join(root, "state", "scripts");
    if (existsSync(scriptsState)) chmodSync(scriptsState, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

const stoppedMessage =
  "Stopped. Something may already be in your Google account. Look at https://script.google.com before you run this again.";
const failedCreateMessage =
  "Google did not confirm the new script, but it may have been made. Look at https://script.google.com before you run this again.";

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

  test("refuses unknown script name, relative client path, and missing client file without running programs", async () => {
    const harness = createSendUpRun(roots, { clientFileContent: null });
    const unknown = await runInTerminal(
      ["unknown-script", harness.clientFile],
      harness.environment,
    );
    expect(unknown.exitCode, unknown.output).toBe(1);
    expect(unknown.output).toContain("save-mail");
    expect(harness.calls()).toEqual([]);

    const relativeClient = await runInTerminal(
      ["save-mail", "relative/client.json"],
      harness.environment,
    );
    expect(relativeClient.exitCode, relativeClient.output).toBe(1);
    expect(relativeClient.output).toContain("full path");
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

  test("2b. prints accesses, settings and built code path before asking for confirmation", async () => {
    const harness = createSendUpRun(roots);
    const result = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      { onPrompt: { kind: "line", value: "no" } },
    );
    expect(result.exitCode, result.output).toBe(1);
    expect(result.outputBeforePrompt).toContain(
      "Read all your mail. Cannot send, change or delete it.",
    );
    expect(result.outputBeforePrompt).toContain(
      "CAREFUL: Make, change and delete files in Drive, but only files it made itself.",
    );
    expect(result.outputBeforePrompt).toContain("Settings:");
    expect(result.outputBeforePrompt).toContain(
      "search: from:billing@example.com has:attachment",
    );
    expect(result.outputBeforePrompt).toContain("folder: Saved Mail");
    expect(result.outputBeforePrompt).toContain("days: 60");
    expect(result.outputBeforePrompt).toContain("Built code:");
  });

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
    expect(result.output).toContain("Built code:");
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
    ["create exits 1", { create: "exit 1" }, failedCreateMessage],
    [
      "create exits 0 with bad json",
      { create: 'printf "not json\\n"; exit 0' },
      failedCreateMessage,
    ],
    [
      "create exits 0 with invalid id",
      { create: 'printf \'{"scriptId":"bad/id"}\\n\'; exit 0' },
      failedCreateMessage,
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

  test("5b. Ctrl-C during login fails with Cancelled and leaves no temporary folder", async () => {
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
        onSignal: {
          pattern: /LOGIN_PID=(\d+)/,
          send: (childPid, shellPid) => {
            process.kill(shellPid, "SIGINT");
            process.kill(childPid, "SIGINT");
          },
        },
      },
    );
    expect(result.exitCode, result.output).toBe(130);
    expect(result.output).toContain("Cancelled. Nothing was sent.");
    expect(harness.leftoverTmp()).toEqual([]);
  });

  test.each([
    [
      "Ctrl-C during create",
      { clasp: { create: 'printf "STOP_PID=%s\\n" "$$" >&2; exec sleep 30' } },
      "SIGINT",
      130,
    ],
    [
      "Ctrl-C during push",
      {
        existingState: JSON.stringify({
          scriptId: "existing_id_99",
          sentUpAt: "2026-12-20T00:00:00.000Z",
        }),
        clasp: { push: 'printf "STOP_PID=%s\\n" "$$" >&2; exec sleep 30' },
      },
      "SIGINT",
      130,
    ],
    [
      "SIGHUP during create",
      { clasp: { create: 'printf "STOP_PID=%s\\n" "$$" >&2; exec sleep 30' } },
      "SIGHUP",
      129,
    ],
  ] as const)(
    "5c. %s warns something may be in Google account and cleans up",
    async (_label, options, signal, expectedCode) => {
      const harness = createSendUpRun(roots, options);
      const result = await runInTerminal(
        ["save-mail", harness.clientFile],
        harness.environment,
        {
          onPrompt: { kind: "line", value: "yes" },
          onSignal: {
            pattern: /STOP_PID=(\d+)/,
            send: (childPid, shellPid) => {
              process.kill(shellPid, signal);
              process.kill(childPid, signal);
            },
          },
        },
      );
      expect(result.exitCode, result.output).toBe(expectedCode);
      expect(result.output).toContain(stoppedMessage);
      expect(result.output).not.toContain("Cancelled. Nothing was sent.");
      expect(harness.leftoverTmp()).toEqual([]);
    },
  );

  test("5e. a send up killed outright leaves a sign-in that the next one removes", async () => {
    const harness = createSendUpRun(roots, {
      clasp: {
        push: 'printf "STOP_PID=%s\\n" "$$" >&2; exec sleep 30',
      },
    });
    const killed = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      {
        onPrompt: { kind: "line", value: "yes" },
        onSignal: {
          pattern: /STOP_PID=(\d+)/,
          send: (childPid, shellPid) => {
            process.kill(shellPid, "SIGKILL");
            process.kill(childPid, "SIGKILL");
          },
        },
      },
    );
    expect(killed.exitCode, killed.output).not.toBe(0);
    expect(harness.leftoverTmp()).toHaveLength(1);
    const next = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      { onPrompt: { kind: "line", value: "no" } },
    );
    expect(next.output).toContain("Removed what an earlier send up left");
    expect(harness.leftoverTmp()).toEqual([]);
  });

  test("5g. a send up leaves alone a folder in use, one it did not make, and one with no readable owner", async () => {
    const harness = createSendUpRun(roots, {
      clasp: {
        push: 'printf "STOP_PID=%s\\n" "$$" >&2; exec sleep 30',
      },
    });
    const { TMPDIR: temporary = "" } = harness.environment;
    const notMade = join(temporary, "agent-tool-google.notmade");
    const noOwner = join(temporary, "agent-tool-google.noowner");
    mkdirSync(notMade);
    mkdirSync(noOwner);
    writeFileSync(join(noOwner, "send-up.pid"), "not a number\n");
    const second = Promise.withResolvers<{
      readonly output: string;
      readonly left: readonly string[];
    }>();
    const first = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      {
        onPrompt: { kind: "line", value: "yes" },
        onSignal: {
          pattern: /STOP_PID=(\d+)/,
          send: (childPid) => {
            void runInTerminal(
              ["save-mail", harness.clientFile],
              harness.environment,
              { onPrompt: { kind: "line", value: "no" } },
            ).then(({ output }) => {
              second.resolve({ output, left: harness.leftoverTmp() });
              process.kill(childPid, "SIGKILL");
            }, second.reject);
          },
        },
      },
    );
    const { output, left } = await second.promise;
    expect(output).toContain("Cancelled. Nothing was sent.");
    expect(output).not.toContain("Removed what an earlier send up left");
    expect(left).toHaveLength(3);
    expect(first.exitCode, first.output).toBe(1);
    expect(harness.leftoverTmp().toSorted()).toEqual([
      "agent-tool-google.noowner",
      "agent-tool-google.notmade",
    ]);
  });

  test("5f. unwritable state folder fails before sign-in", async () => {
    const harness = createSendUpRun(roots, { unwritableState: true });
    const result = await runInTerminal(
      ["save-mail", harness.clientFile],
      harness.environment,
      { onPrompt: { kind: "line", value: "yes" } },
    );
    expect(result.exitCode, result.output).toBe(1);
    expect(result.output).toContain("State folder");
    expect(harness.calls().some((line) => line.startsWith("clasp "))).toBe(
      false,
    );
    expect(harness.calls().some((line) => line.startsWith("browser "))).toBe(
      false,
    );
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
