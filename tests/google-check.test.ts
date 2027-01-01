import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { contractFor } from "agent-cli-kernel";
import { programsAddon } from "agent-cli-kernel/addons/programs";
import { runProcessRecorded } from "agent-cli-kernel/testing";
import { googleCheck } from "../src/google-check/google-check.ts";
import {
  address,
  gogLogin,
  gwscliLogin,
  type MadeUpReplies,
  madeUpComputer,
  planted,
  type Tool,
} from "./support/programs.ts";

setDefaultTimeout(30_000);

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true });
});

function newComputer() {
  const computer = madeUpComputer();
  homes.push(computer.home);
  return computer;
}

async function check(
  computer: ReturnType<typeof madeUpComputer>,
  tool?: Tool,
  timeLimitMilliseconds = 10_000,
) {
  const contract = contractFor({
    cli: "agent-tool-google",
    commands: [googleCheck({ ...computer, timeLimitMilliseconds })],
    installedAddons: ["programs"],
  });
  const ran = await runProcessRecorded(contract, {
    addons: { programs: programsAddon() },
  })(["google", "check", ...(tool === undefined ? [] : [tool])]);
  return { exitCode: ran.exitCode, printed: `${ran.stdout}${ran.stderr}` };
}

async function checkWith(tool: Tool, changed: MadeUpReplies = {}) {
  const computer = newComputer();
  computer.install(tool, changed);
  return await check(computer, tool);
}

const gwscliWorks = "gwscli 1.0.6.1026726559: works for mail.";
const gogNote =
  "Use the client personal and the account in account.toml in every gog command. Its login may do more than read, which is expected until 31 January 2027.";
const nextStep =
  " [DOMAIN_PRECONDITION_UNMET]\nRepair: Do the step named for each tool, then run mise run google:check again.\n";
const gwscliSignIn =
  "The account's owner signs gwscli in for these commands and no others: gmail search_threads, people get_user_profile. See skills/google/SETUP.md.";
const gogSignIn =
  "The account's owner signs gog in for reading mail, with the client in account.toml. See skills/google/SETUP.md.";
const showOwner = "Show this to the account's owner, and stop.";

const works = (line: string) => ({ exitCode: 0, printed: `${line}\n` });
const needs = (line: string) => ({
  exitCode: 3,
  printed: `agent-tool-google: ${line}${nextStep}`,
});

describe("each tool gives one of four answers", () => {
  test("gwscli works, with mail and without", async () => {
    expect(await checkWith("gwscli")).toEqual(works(gwscliWorks));
    expect(await checkWith("gwscli", { search: { stdout: "{}" } })).toEqual(
      works(`${gwscliWorks} There was no mail.`),
    );
  });

  test("gwscli works when a listed message has date and no internalDate", async () => {
    const reply = JSON.stringify({
      threads: [
        {
          id: planted.id,
          messages: [
            {
              id: "m1",
              date: "2026-12-20T09:30:01Z",
              sender: "friend@example.com",
              labelIds: ["INBOX"],
            },
          ],
        },
      ],
    });
    expect(await checkWith("gwscli", { search: { stdout: reply } })).toEqual(
      works(gwscliWorks),
    );
  });

  test("gwscli works with either access that only reads mail", async () => {
    for (const access of ["gmail.readonly", "gmail.messages.readonly"])
      expect(
        await checkWith("gwscli", {
          login: gwscliLogin(address, [
            `https://www.googleapis.com/auth/${access}`,
          ]),
        }),
        access,
      ).toEqual(works(gwscliWorks));
  });

  test("gog works, with mail and without, and names the client to use", async () => {
    expect(await checkWith("gog")).toEqual(
      works(`gog 0.48.1: works for mail. ${gogNote}`),
    );
    expect(await checkWith("gog", { search: { exitCode: 3 } })).toEqual(
      works(`gog 0.48.1: works for mail. There was no mail. ${gogNote}`),
    );
  });

  test("gog works even when GOG_CLIENT in the environment names another client", async () => {
    const computer = newComputer();
    computer.install("gog");
    const environment = { ...computer.environment, GOG_CLIENT: "other" };
    expect(await check({ ...computer, environment }, "gog")).toEqual(
      works(`gog 0.48.1: works for mail. ${gogNote}`),
    );
  });

  test("a tool that is not there is not installed, even with no account.toml", async () => {
    const computer = newComputer();
    rmSync(computer.accountFile);
    for (const tool of ["gwscli", "gog"] as const)
      expect(await check(computer, tool)).toEqual(
        needs(`${tool}: not installed. Run mise run setup.`),
      );
  });

  const read = "https://www.googleapis.com/auth/gmail.readonly";
  test.each([
    [
      "signed out",
      { exitCode: 1, stderr: "No logged in user found." },
      "it is signed out",
    ],
    [
      "another account",
      gwscliLogin("other@example.com"),
      "it is signed in to another account",
    ],
    [
      "too much access",
      gwscliLogin(address, [
        read,
        "https://www.googleapis.com/auth/gmail.modify",
      ]),
      "its login has more access than allowed",
    ],
    [
      "all mail access",
      gwscliLogin(address, [read, "https://mail.google.com/"]),
      "its login has more access than allowed",
    ],
    [
      "no mail access",
      gwscliLogin(address, ["https://www.googleapis.com/auth/userinfo.email"]),
      "its login cannot read mail",
    ],
    [
      "no account shown",
      { stdout: read },
      "its login does not show the account",
    ],
  ])("gwscli with %s says sign in again", async (_name, login, cause) => {
    expect(await checkWith("gwscli", { login })).toEqual(
      needs(`gwscli: sign in again, because ${cause}. ${gwscliSignIn}`),
    );
  });

  test.each([
    [
      "nothing signed in",
      { login: { stdout: '{"accounts":[]}' } },
      "it is signed out",
    ],
    [
      "only another client signed in",
      { login: gogLogin(address, "work") },
      "it is signed out",
    ],
    [
      "another account",
      { login: gogLogin("other@example.com") },
      "it is signed in to another account",
    ],
    [
      "an expired login",
      { search: { exitCode: 4 } },
      "Google no longer accepts its login",
    ],
  ])("gog with %s says sign in again", async (_name, changed, cause) => {
    expect(await checkWith("gog", changed)).toEqual(
      needs(`gog: sign in again, because ${cause}. ${gogSignIn}`),
    );
  });

  const unreadable = "it gave a reply this check cannot read";
  const refused = "it refused or failed";
  const approval = "it asked for approval";
  const quiet = { stderr: "" };
  test.each([
    [
      "gwscli",
      "a version",
      { version: { stdout: "hello" } },
      "its version",
      unreadable,
    ],
    [
      "gwscli",
      "a login",
      { login: { stdout: "All good." } },
      "about its login",
      unreadable,
    ],
    [
      "gwscli",
      "a second address",
      { login: gwscliLogin(`${address} other@example.com`) },
      "about its login",
      unreadable,
    ],
    [
      "gwscli",
      "a failed login step",
      { login: { ...gwscliLogin(address), exitCode: 1 } },
      "about its login",
      refused,
    ],
    [
      "gwscli",
      "a search",
      { search: { stdout: '{"error":"x"}' } },
      "for one message",
      unreadable,
    ],
    [
      "gwscli",
      "a refused search",
      { search: { stdout: "{}", exitCode: 1 } },
      "for one message",
      refused,
    ],
    [
      "gwscli",
      "an approval",
      { search: { stderr: "Needs approval", exitCode: 1 } },
      "for one message",
      approval,
    ],
    [
      "gog",
      "a version",
      { version: { stdout: "hello" } },
      "its version",
      unreadable,
    ],
    [
      "gog",
      "a login",
      { login: { stdout: '{"accounts":[{"email":1}]}' } },
      "about its login",
      unreadable,
    ],
    [
      "gog",
      "a login list",
      { login: { stdout: "All good." } },
      "about its login",
      unreadable,
    ],
    [
      "gog",
      "a failed login step",
      { login: { ...gogLogin(address), exitCode: 1 } },
      "about its login",
      refused,
    ],
    [
      "gog",
      "a search",
      { search: { stdout: "{}" } },
      "for one message",
      unreadable,
    ],
    [
      "gog",
      "a refused search",
      { search: { ...quiet, exitCode: 6 } },
      "for one message",
      refused,
    ],
  ] as const)(
    "%s stops at %s it cannot trust",
    async (tool, _name, changed, step, cause) => {
      expect(await checkWith(tool, changed)).toEqual(
        needs(`${tool}: stopped. When asked ${step}, ${cause}. ${showOwner}`),
      );
    },
  );

  test("a missing or wrong account.toml stops both tools", async () => {
    const stoppedLine = (tool: Tool) =>
      `${tool}: stopped. account.toml is missing from your settings folder, or a value in it is wrong. See skills/google/SETUP.md. ${showOwner}`;
    for (const text of [
      undefined,
      "address = ",
      `address = "${address}"`,
      'address = "you"\ngog_client = "personal"',
      `address = "${address}"\ngog_client = "${address}"`,
      `address = "${address}"\ngog_client = "personal"\ngog_program = 1`,
    ]) {
      const computer = newComputer();
      if (text === undefined) rmSync(computer.accountFile);
      else computer.account(text);
      computer.install("gwscli");
      computer.install("gog");
      expect(await check(computer), text).toEqual(
        needs(`${stoppedLine("gwscli")} ${stoppedLine("gog")}`),
      );
    }
  });
});

test("a gog that works only through a script works when account.toml names the script", async () => {
  const computer = newComputer();
  const plain = join(computer.home, "programs", "gog");
  const script = join(computer.home, "scripts", "gog-with-login");
  const named = `address = "${address}"\ngog_client = "personal"\ngog_program = "${script}"\n`;
  computer.install("gog", { login: { stdout: '{"accounts":[]}' } });
  expect(await check(computer, "gog")).toEqual(
    needs(`gog: sign in again, because it is signed out. ${gogSignIn}`),
  );
  computer.account(named);
  expect(await check(computer, "gog")).toEqual(
    needs(
      `gog: stopped. The gog_program in account.toml is not there. ${showOwner}`,
    ),
  );
  computer.install("gog", {}, { path: script });
  rmSync(plain);
  expect(await check(computer, "gog")).toEqual(
    works(`gog 0.48.1: works for mail. ${gogNote}`),
  );
});

describe("the settings folder", () => {
  const right = `address = "${address}"\ngog_client = "personal"\n`;
  const wrong = `address = "other@example.com"\ngog_client = "personal"\n`;
  const checkIn = async (
    accounts: Readonly<Record<string, string>>,
    variables: (home: string) => Readonly<Record<string, string>>,
  ) => {
    const computer = newComputer();
    computer.install("gwscli");
    rmSync(computer.accountFile);
    for (const [folder, text] of Object.entries(accounts))
      computer.account(text, join(computer.home, folder, "account.toml"));
    const environment = {
      ...computer.environment,
      ...variables(computer.home),
    };
    return await check({ ...computer, environment }, "gwscli");
  };
  const standard = ".config/agent-tool-google";

  test("is in ~/.config when XDG_CONFIG_HOME is unset, empty or relative", async () => {
    for (const variables of [
      {},
      { XDG_CONFIG_HOME: "", AGENT_TOOL_GOOGLE_CONFIG_HOME: "" },
      { XDG_CONFIG_HOME: "xdg" },
    ])
      expect(await checkIn({ [standard]: right }, () => variables)).toEqual(
        works(gwscliWorks),
      );
  });

  test("is in XDG_CONFIG_HOME when that is set", async () => {
    expect(
      await checkIn(
        { [standard]: wrong, "xdg/agent-tool-google": right },
        (home) => ({ XDG_CONFIG_HOME: join(home, "xdg") }),
      ),
    ).toEqual(works(gwscliWorks));
  });

  test("is AGENT_TOOL_GOOGLE_CONFIG_HOME itself when that is set, whatever the others say", async () => {
    expect(
      await checkIn(
        { [standard]: wrong, "xdg/agent-tool-google": wrong, chosen: right },
        (home) => ({
          XDG_CONFIG_HOME: join(home, "xdg"),
          AGENT_TOOL_GOOGLE_CONFIG_HOME: join(home, "chosen"),
        }),
      ),
    ).toEqual(works(gwscliWorks));
  });

  test("refuses a relative AGENT_TOOL_GOOGLE_CONFIG_HOME, with one cause and one repair", async () => {
    expect(
      await checkIn({ [standard]: right }, () => ({
        AGENT_TOOL_GOOGLE_CONFIG_HOME: "chosen",
      })),
    ).toEqual({
      exitCode: 4,
      printed:
        "agent-tool-google: AGENT_TOOL_GOOGLE_CONFIG_HOME is not a full path. [SCHEMA_INVALID_INPUT]\nRepair: Set AGENT_TOOL_GOOGLE_CONFIG_HOME to the full path of your settings folder, or unset it, then run mise run google:check again.\n",
    });
  });
});

test("nothing a program prints, no address and no token reaches the output", async () => {
  const everything = `${Object.values(planted).join(" ")} ${address}`;
  const noisy = { stdout: everything, stderr: everything };
  const cases: readonly MadeUpReplies[] = [
    {},
    { version: noisy },
    { version: { ...noisy, exitCode: 1 } },
    { login: noisy },
    { login: { ...noisy, exitCode: 1 } },
    { search: noisy },
    { search: { ...noisy, exitCode: 1 } },
  ];
  for (const changed of cases) {
    const computer = newComputer();
    computer.install("gwscli", changed);
    computer.install("gog", changed);
    const { printed } = await check(computer);
    for (const secret of [...Object.values(planted), address])
      expect(printed).not.toContain(secret);
  }
});

test("only looking commands run, with closed input and no login variables", async () => {
  const computer = newComputer();
  computer.install("gwscli");
  computer.install("gog");
  await check(computer, "gwscli");
  await check(computer, "gog");
  const safely = "--readonly --gmail-no-send --no-input --json";
  expect(computer.calls()).toEqual(
    [
      "gwscli version",
      "gwscli auth status",
      "gwscli gmail search_threads --query=in:inbox --pageSize=1",
      "gog --version",
      `gog auth list --client personal ${safely}`,
      `gog gmail messages search in:inbox --max 1 --ids-only --fail-empty --account ${address} --client personal ${safely}`,
    ].map((call) => `${call} login=[] input=[]`),
  );
});

test("a missing or failing tool leaves the other's answer alone", async () => {
  const computer = newComputer();
  computer.install("gog");
  expect(await check(computer)).toEqual(
    needs(
      `gwscli: not installed. Run mise run setup. gog 0.48.1: works for mail. ${gogNote}`,
    ),
  );
  computer.install("gwscli");
  computer.install("gog", { version: { exitCode: 1 } });
  expect(await check(computer)).toEqual(
    needs(
      `${gwscliWorks} gog: stopped. When asked its version, it refused or failed. ${showOwner}`,
    ),
  );
});

test("a program that waits ends at the time limit, and the answer says when it waited for approval", async () => {
  const waitsWith = async (stderr: string) => {
    const computer = newComputer();
    computer.install("gwscli", { search: { stderr, waits: true } });
    return await check(computer, "gwscli", 2_000);
  };
  expect(await waitsWith("")).toEqual(
    needs(
      `gwscli: stopped. When asked for one message, it did not finish in 2 seconds. ${showOwner}`,
    ),
  );
  expect(await waitsWith("Approve this?")).toEqual(
    needs(
      `gwscli: stopped. When asked for one message, it asked for approval and waited. ${showOwner}`,
    ),
  );
});
