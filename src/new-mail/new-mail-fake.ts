import type { RunProgram, RunResult } from "../shared/program.ts";

export type FakeMessage = {
  readonly id: string;
  readonly receivedAt: Date;
  readonly from: string;
  readonly name?: string;
  readonly subject?: string;
  readonly text?: string;
  readonly attachments?: readonly string[];
  readonly labels?: readonly string[];
  readonly conversation?: string;
};

export type FakeMailbox = {
  readonly address: string;
  readonly messages?: readonly FakeMessage[];
  readonly access?: readonly string[];
  readonly conversationsPerPage?: number;
  readonly internalDate?: boolean;
  readonly answer?: (call: string) => Partial<RunResult> | undefined;
};

export type FakeGwscli = {
  readonly path: string;
  readonly run: RunProgram;
  readonly calls: readonly string[];
};

const readOnly = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/userinfo.profile",
];
const shownInSearch = 5;
const printed = (reply: object): Partial<RunResult> => ({
  stdout: JSON.stringify(reply),
});
const notFound = { exitCode: 1, stderr: "Requested entity was not found." };

const metadata = (message: FakeMessage, includeInternalDate: boolean) => ({
  id: message.id,
  sender: message.from,
  date: message.receivedAt.toISOString(),
  ...(includeInternalDate
    ? { internalDate: String(message.receivedAt.getTime()) }
    : {}),
  labelIds: message.labels ?? ["INBOX"],
});

const words = (message: FakeMessage, includeInternalDate: boolean) => ({
  ...metadata(message, includeInternalDate),
  subject: message.subject ?? "",
  plaintextBody: message.text ?? "",
  attachments: (message.attachments ?? []).map((filename) => ({ filename })),
  addressDisplayNames:
    message.name === undefined
      ? []
      : [{ emailAddress: message.from, displayName: message.name }],
});

export function fakeGwscli(mailbox: FakeMailbox): FakeGwscli {
  const {
    address,
    messages = [],
    access = readOnly,
    internalDate = false,
  } = mailbox;
  const perPage = mailbox.conversationsPerPage ?? 50;
  const conversations = [
    ...Map.groupBy(messages, ({ id, conversation }) => conversation ?? id),
  ].map(([id, all]) => ({
    id,
    messageCount: all.length,
    messages: all.map((message) => metadata(message, internalDate)),
  }));
  const calls: string[] = [];

  function search(page: string): Partial<RunResult> {
    const start = Number(page);
    const next = start + perPage;
    const threads = conversations.slice(start, next).map((conversation) => ({
      ...conversation,
      messages: conversation.messages.slice(0, shownInSearch),
    }));
    return printed({
      ...(threads.length === 0 ? {} : { threads }),
      ...(next < conversations.length ? { nextPageToken: String(next) } : {}),
    });
  }

  function reply(args: readonly string[]): Partial<RunResult> {
    const option = (name: string): string | undefined =>
      args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
    switch (args.slice(0, 2).join(" ")) {
      case "auth status":
        return { stdout: [`Account: ${address}`, ...access].join("\n") };
      case "gmail search_threads":
        return search(option("pageToken") ?? "0");
      case "gmail get_thread": {
        const id = option("threadId");
        const found = conversations.find((each) => each.id === id);
        return found === undefined ? notFound : printed(found);
      }
      case "gmail get_message": {
        const id = option("messageId");
        const found = messages.find((each) => each.id === id);
        return found === undefined
          ? notFound
          : printed(words(found, internalDate));
      }
      default:
        return { exitCode: 1, stderr: "unknown command" };
    }
  }

  return {
    path: "/made-up/gwscli",
    calls,
    run: ({ args }) => {
      const call = args.join(" ");
      calls.push(call);
      return Promise.resolve({
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        ...(mailbox.answer?.(call) ?? reply(args)),
      });
    },
  };
}

const longOutput = 1_000_000;
const wrapperProbes = [
  {
    fault:
      "It must pass the arguments and only the given environment, close the input, and give back both outputs and the exit code",
    path: "/bin/sh",
    args: [
      "-c",
      'printf %s "$1|$PROBE|${HOME-unset}|$(cat)"; printf problem >&2; exit 3',
      "sh",
      "two words",
    ],
    timeLimitMilliseconds: 10_000,
    expected: {
      exitCode: 3,
      stdout: "two words|given|unset|",
      stderr: "problem",
      timedOut: false,
    },
  },
  {
    fault: "It must give back a million characters whole",
    path: "/bin/sh",
    args: ["-c", `head -c ${String(longOutput)} /dev/zero | tr '\\0' x`],
    timeLimitMilliseconds: 10_000,
    expected: {
      exitCode: 0,
      stdout: "x".repeat(longOutput),
      stderr: "",
      timedOut: false,
    },
  },
  {
    fault:
      "It must stop a program at the time limit, say so, and give back what it printed",
    path: "/bin/sh",
    args: ["-c", "printf waiting >&2; exec sleep 30"],
    timeLimitMilliseconds: 1_000,
    expected: { stdout: "", stderr: "waiting", timedOut: true },
  },
  {
    fault: "It must give a null exit code for a program that is not there",
    path: "/made-up/not-there",
    args: [],
    timeLimitMilliseconds: 10_000,
    expected: { exitCode: null, timedOut: false },
  },
] as const;

export async function wrapperFaults(
  run: RunProgram,
): Promise<readonly string[]> {
  const faults: string[] = [];
  for (const { fault, expected, ...probe } of wrapperProbes) {
    const result = await run({
      ...probe,
      environment: { PATH: process.env.PATH ?? "", PROBE: "given" },
    });
    if (!Bun.deepEquals({ ...result, ...expected }, result))
      faults.push(`${fault}.`);
  }
  return faults;
}
