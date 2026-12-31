import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readAt } from "../../src/account.ts";
import { jsonIn } from "../../src/program.ts";
import { testFolder } from "./test-folder.ts";

type MadeUpReply = {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
  readonly waits?: boolean;
};

export type MadeUpReplies = {
  readonly version?: MadeUpReply;
  readonly login?: MadeUpReply;
  readonly search?: MadeUpReply;
};

export const planted = {
  token: "ya29.planted-token",
  subject: "Planted subject",
  id: "18f0planted0id",
  words: "planted message words",
} as const;

export const address = "you@example.com";
const plantedText = `${Object.values(planted).join(" ")} ${address}`;

const readMail = "https://www.googleapis.com/auth/gmail.messages.readonly";
const seeAccount = "https://www.googleapis.com/auth/userinfo.email";
export const gwscliLogin = (
  account: string,
  access: readonly string[] = [readMail, seeAccount],
): MadeUpReply => ({
  stdout: `Account: ${account}\nGranted permissions:\n${access.map((each) => `  - ${each}`).join("\n")}\n`,
});
export const gogLogin = (email: string, client = "personal"): MadeUpReply => ({
  stdout: JSON.stringify({ accounts: [{ email, client, auth: "oauth" }] }),
});

const working = {
  gwscli: {
    version: { stdout: "gwscli version 1.0.6.1026726559\n" },
    login: gwscliLogin(address),
    search: {
      stdout: JSON.stringify({
        threads: [{ id: planted.id, snippet: planted.words }],
      }),
    },
  },
  gog: {
    version: { stdout: "v0.48.1 (44364d31 2026-11-16T05:55:59Z)\n" },
    login: gogLogin(address),
    search: {
      stdout: JSON.stringify({
        messages: [{ id: planted.id, subject: planted.subject }],
      }),
    },
  },
} as const satisfies Record<string, MadeUpReplies>;

export type Tool = keyof typeof working;

const searchCall = {
  gwscli: "'gmail search_threads --query=in:inbox --pageSize=1'",
  gog: "gmail*",
} as const satisfies Record<Tool, string>;

const quoted = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

const answerScript = (reply: MadeUpReply): string =>
  [
    `printf %s ${quoted(reply.stdout ?? "")}`,
    `printf %s ${quoted(reply.stderr ?? plantedText)} >&2`,
    reply.waits === true ? "exec sleep 60" : "",
    `exit ${String(reply.exitCode ?? 0)}`,
  ].join("\n");

function gogAuthScript(reply: MadeUpReply): string {
  const accounts = readAt(jsonIn(reply.stdout ?? ""), "accounts");
  if (!Array.isArray(accounts)) return answerScript(reply);
  const entries: readonly unknown[] = accounts;
  const byClient = new Map<string, unknown[]>();
  for (const entry of entries) {
    const client = readAt(entry, "client");
    if (typeof client !== "string") return answerScript(reply);
    const list = byClient.get(client) ?? [];
    list.push(entry);
    byClient.set(client, list);
  }
  const branches = [...byClient.entries()].map(
    ([client, matching]) =>
      `  ${quoted(client)})\n${answerScript({ ...reply, stdout: JSON.stringify({ accounts: matching }) })} ;;`,
  );
  return `client=$GOG_CLIENT
prev=
for arg in "$@"; do
  if [ "$prev" = "--client" ]; then client=$arg; fi
  case "$arg" in
    --client=*) client=\${arg#--client=} ;;
  esac
  prev=$arg
done
case "$client" in
  "")
${answerScript(reply)} ;;
${branches.join("\n")}
  *)
${answerScript({ ...reply, stdout: '{"accounts":[]}' })} ;;
esac`;
}

export function writeProgram(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

export function madeUpComputer() {
  const home = testFolder("google-check-");
  const programs = join(home, "programs");
  const log = join(home, "log");
  writeFileSync(log, "");
  const accountFile = join(
    home,
    ".config",
    "agent-tool-google",
    "account.toml",
  );
  const account = (text: string, file = accountFile): void => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  account(`address = "${address}"\ngog_client = "personal"\n`);
  return {
    home,
    accountFile,
    account,
    environment: {
      HOME: home,
      PATH: `${programs}:/usr/bin:/bin`,
      GWSCLI_OAUTH_TOKEN: planted.token,
      GOG_ACCESS_TOKEN: planted.token,
      GOG_AUTH_MODE: "other",
    },
    install(
      tool: Tool,
      changed: MadeUpReplies = {},
      { path = join(programs, tool), first = "" } = {},
    ): void {
      const replies = { ...working[tool], ...changed };
      writeProgram(
        path,
        `${first}
echo "${tool} $* login=[$GWSCLI_OAUTH_TOKEN$GOG_ACCESS_TOKEN$GOG_AUTH_MODE] input=[$(cat)]" >> ${quoted(log)}
case "$*" in
  version | --version)
${answerScript(replies.version)} ;;
  auth*)
${tool === "gog" ? gogAuthScript(replies.login) : answerScript(replies.login)} ;;
  ${searchCall[tool]})
${answerScript(replies.search)} ;;
  *) echo "unknown option" >&2; exit 1 ;;
esac`,
      );
    },
    calls: (): string[] =>
      readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}
