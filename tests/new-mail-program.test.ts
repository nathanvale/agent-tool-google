import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  checkLogin,
  newMail,
  type RunProgram,
  type RunResult,
} from "agent-tool-google/new-mail";
import { fakeGwscli, wrapperFaults } from "agent-tool-google/new-mail/testing";
import { startChild } from "../scripts/process-runner.ts";
import { address, planted, writeProgram } from "./support/programs.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

const run: RunProgram = async (request) => {
  if (!(await Bun.file(request.path).exists()))
    return { exitCode: null, stdout: "", stderr: "", timedOut: false };
  const ended = await startChild([request.path, ...request.args], {
    env: request.environment,
    limitMilliseconds: request.timeLimitMilliseconds,
  }).finished;
  const { stdout, stderr } = ended;
  return ended.kind === "exited"
    ? { exitCode: ended.exitCode, stdout, stderr, timedOut: ended.timedOut }
    : { exitCode: null, stdout, stderr, timedOut: false };
};

const request = {
  address,
  since: new Date("2026-12-20T09:30:00.000Z"),
  known: [],
};
const signal = () => new AbortController().signal;

test("a right wrapper has no faults", async () => {
  expect(await wrapperFaults(run)).toEqual([]);
});

test.each([
  [
    "adds to the environment",
    "only the given environment",
    (each) =>
      run({
        ...each,
        environment: { ...each.environment, HOME: "/made-up" },
      }),
  ],
  [
    "cuts long output",
    "a million characters",
    async (each) => {
      const result = await run(each);
      return { ...result, stdout: result.stdout.slice(0, 65_536) };
    },
  ],
  [
    "hides the time limit",
    "say so",
    async (each) => ({ ...(await run(each)), timedOut: false }),
  ],
  [
    "makes up an exit code",
    "a null exit code",
    async (each) => {
      const result = await run(each);
      return { ...result, exitCode: result.exitCode ?? 1 };
    },
  ],
] satisfies readonly (readonly [string, string, RunProgram])[])(
  "a wrapper that %s has one fault",
  async (_name, fault, wrong) => {
    expect(await wrapperFaults(wrong)).toEqual([
      expect.stringContaining(fault),
    ]);
  },
);

test("a real program gets two fixed commands, closed input, telemetry off and no token", async () => {
  const home = testFolder("new-mail-");
  try {
    const log = join(home, "log");
    writeProgram(
      join(home, "gwscli"),
      `echo "$* tokens=[$GWSCLI_OAUTH_TOKEN$GOG_ACCESS_TOKEN] telemetry=[$GWSCLI_TELEMETRY_ENABLED] input=[$(cat)]" >> "$HOME/log"
case "$*" in
  "auth status") echo "${address} https://www.googleapis.com/auth/gmail.readonly" ;;
  *) echo "{}" ;;
esac`,
    );
    const environment = {
      HOME: home,
      PATH: `${home}:/usr/bin:/bin`,
      GWSCLI_OAUTH_TOKEN: planted.token,
      GOG_ACCESS_TOKEN: planted.token,
    };
    expect(
      await newMail({ ...request, run, environment, signal: signal() }),
    ).toMatchObject({ kind: "read", messages: [] });
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(
      [
        "auth status",
        "gmail search_threads --query=after:2026/12/18 --pageSize=50",
      ].map((call) => `${call} tokens=[] telemetry=[0] input=[]`),
    );
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("a computer without gwscli is not installed", async () => {
  const environment = { PATH: "" };
  const refused = { kind: "refused", reason: "not installed" } as const;
  expect(await checkLogin({ address, run, environment })).toEqual(refused);
  expect(
    await newMail({ ...request, run, environment, signal: signal() }),
  ).toEqual(refused);
});

test("nothing the program prints reaches a result that failed", async () => {
  const everything = `${Object.values(planted).join(" ")} ${address}`;
  const wrong: readonly Partial<RunResult>[] = [
    { stdout: everything, stderr: everything },
    { stdout: everything, stderr: everything, exitCode: 1 },
    { stderr: `${everything} no such host`, exitCode: 1 },
    { stdout: JSON.stringify({ error: everything }) },
    { stdout: everything, stderr: everything, timedOut: true },
  ];
  const kinds: string[] = [];
  for (const step of ["auth", "search_threads"])
    for (const reply of wrong) {
      const fake = fakeGwscli({
        address,
        answer: (call) => (call.includes(step) ? reply : undefined),
      });
      const result = await newMail({ ...request, ...fake, signal: signal() });
      kinds.push(result.kind);
      for (const secret of [...Object.values(planted), address])
        expect(JSON.stringify(result), step).not.toContain(secret);
    }
  expect(kinds).toEqual([
    ...wrong.map(() => "refused"),
    ...wrong.map(() => "stopped early"),
  ]);
});
