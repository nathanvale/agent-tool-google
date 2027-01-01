import type { Account } from "./account.ts";
import {
  type Answer,
  type Computer,
  accountAnswer,
  approvalIn,
  jsonIn,
  type Program,
  programAt,
  programPath,
  type Reason,
  readAt,
  type Reply,
  refusal,
  type RunProgram,
  programVersion,
} from "./program.ts";

const readMail = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.messages.readonly",
];
const allowedAccess: ReadonlySet<string> = new Set([
  ...readMail,
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
]);

const tooMuchAccess = "its login has more access than allowed";
const signInCommands = "gmail search_threads, people get_user_profile";
const accessShape =
  /https:\/\/(?:www\.googleapis\.com\/auth\/|mail\.google\.com\b)[\w./-]*/g;
const addressShape = /[^\s@"'<>(),:;=]+@[^\s@"'<>(),:;=]+/g;
const signedOutShape =
  /\bno logged in user\b|\bnot (?:signed|logged) in\b|\b(?:signed|logged) out\b|\bnot authenticated\b|\bno valid cached token found\b/i;

function signIn(cause: string): Answer {
  return {
    kind: "sign in again",
    cause,
    repair: `The account's owner signs gwscli in for these commands and no others: ${signInCommands}`,
  };
}

type Failure = Reason | "gone" | "item permission";

const failures: readonly (readonly [Failure, RegExp])[] = [
  [
    "limit reached",
    /\b429\b|rate.?limit|daily.?limit.?exceeded|quota|resource.?exhausted|too many requests/i,
  ],
  ["signed out", signedOutShape],
  ["signed out", /invalid.?grant|unauthenticated|\b401\b|invalid token/i],
  ["permission missing", /insufficient authentication scopes/i],
  ["item permission", /permission.?denied|\b403\b/i],
  [
    "could not reach Google",
    /no such host|connection|network|timed? ?out|deadline.?exceeded|unavailable|internal server error|backend.?error|\b50[0234]\b/i,
  ],
  ["gone", /requested entity was not found|\bNOT_FOUND\b/i],
];

function failureOf(reply: Reply): Failure {
  if (reply.kind === "unanswered") return reply.reason;
  if (reply.exitCode === 0) return "unreadable reply";
  if (approvalIn(reply.said)) return "approval asked";
  return (
    failures.find(([, shape]) => shape.test(reply.said))?.[0] ??
    "unreadable reply"
  );
}

const reasonOf = (failure: Failure): Reason => {
  if (failure === "gone") return "unreadable reply";
  if (failure === "item permission") return "permission missing";
  return failure;
};

type Login =
  | { readonly kind: "ready"; readonly widerAccess: boolean }
  | {
      readonly kind: "refused";
      readonly reason: Reason;
      readonly cause: string | null;
    };

const refused = (reason: Reason, cause: string | null): Login => ({
  kind: "refused",
  reason,
  cause,
});

const mailAccess = /\/\/mail\.google\.com|\/auth\/gmail\b/;

function loginIn(
  { stdout, said }: { readonly stdout: string; readonly said: string },
  address: string,
): Login {
  const access: readonly string[] = stdout.match(accessShape) ?? [];
  const addresses = (stdout.match(addressShape) ?? []).map((each) =>
    each.toLowerCase(),
  );
  if (access.length === 0)
    return addresses.length === 0 && signedOutShape.test(said)
      ? refused("signed out", "it is signed out")
      : refused("unreadable reply", null);
  if (access.some((each) => mailAccess.test(each) && !readMail.includes(each)))
    return refused("permission too wide", tooMuchAccess);
  if (!access.some((each) => readMail.includes(each)))
    return refused("permission missing", "its login cannot read mail");
  if (addresses.length === 0)
    return refused("unreadable reply", "its login does not show the account");
  if (!addresses.includes(address))
    return refused("wrong account", "it is signed in to another account");
  return addresses.every((each) => each === address)
    ? {
        kind: "ready",
        widerAccess: access.some((each) => !allowedAccess.has(each)),
      }
    : refused("unreadable reply", null);
}

function loginOf(status: Reply, address: string): Login {
  if (status.kind === "unanswered") return refused(status.reason, null);
  const login = loginIn(status, address);
  const readable = login.kind === "ready" || login.cause === null;
  return readable && status.exitCode !== 0
    ? refused(reasonOf(failureOf(status)), null)
    : login;
}

function textAt(value: unknown, key: string): string | undefined {
  const text = readAt(value, key) ?? "";
  return typeof text === "string" ? text : undefined;
}

function listAt<T>(
  value: unknown,
  key: string,
  read: (entry: unknown) => T | undefined,
): readonly T[] | undefined {
  const list = readAt(value, key) ?? [];
  if (!Array.isArray(list)) return undefined;
  const entries: readonly unknown[] = list;
  const found = entries.flatMap((entry) => {
    const each = read(entry);
    return each === undefined ? [] : [each];
  });
  return found.length === entries.length ? found : undefined;
}

export type ListedMessage =
  | {
      readonly kind: "received";
      readonly id: string;
      readonly receivedAt: Date;
      readonly labels: readonly string[];
    }
  | {
      readonly kind: "dated";
      readonly id: string;
      readonly datedAt: Date;
      readonly labels: readonly string[];
    };

function listedDateIn(value: unknown): Date | undefined {
  const text = readAt(value, "date");
  if (typeof text !== "string" || text.trim() === "") return undefined;
  const milliseconds = Date.parse(text);
  return Number.isNaN(milliseconds) ? undefined : new Date(milliseconds);
}

function listedMessageIn(value: unknown): ListedMessage | undefined {
  const id = textAt(value, "id");
  const labels = listAt(value, "labelIds", (label) =>
    typeof label === "string" ? label : undefined,
  );
  if (!id || labels === undefined) return undefined;
  const internalDate = readAt(value, "internalDate");
  if (internalDate !== undefined) {
    return typeof internalDate === "string" && /^\d{1,15}$/.test(internalDate)
      ? {
          kind: "received",
          id,
          receivedAt: new Date(Number(internalDate)),
          labels,
        }
      : undefined;
  }
  const datedAt = listedDateIn(value);
  return datedAt === undefined
    ? undefined
    : { kind: "dated", id, datedAt, labels };
}

export type Conversation = {
  readonly id: string;
  readonly messages: readonly ListedMessage[];
  readonly whole: boolean;
};

const shownInSearch = 5;

function wholeNumberIn(value: unknown): number | undefined {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function conversationIn(
  value: unknown,
  shownAtMost: number,
): Conversation | undefined {
  const id = textAt(value, "id");
  const messages = listAt(value, "messages", listedMessageIn);
  if (!id || messages === undefined) return undefined;
  const rawCount = readAt(value, "messageCount");
  const count = wholeNumberIn(rawCount);
  const whole =
    rawCount === undefined
      ? messages.length > 0 && messages.length < shownAtMost
      : count !== undefined && messages.length >= count;
  return { id, messages, whole };
}

type SearchPage = {
  readonly conversations: readonly Conversation[];
  readonly nextPage: string;
  readonly heldBack: number;
};

const pageKeys = new Set([
  "threads",
  "nextPageToken",
  "resultCountEstimate",
  "omittedContent",
]);

function searchPageIn(value: unknown): SearchPage | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const error = readAt(value, "error");
  if (error !== undefined && error !== null) return undefined;
  const keys = Object.keys(value);
  if (keys.length > 0 && !keys.some((key) => pageKeys.has(key)))
    return undefined;
  const conversations = listAt(value, "threads", (thread) =>
    conversationIn(thread, shownInSearch),
  );
  const nextPage = textAt(value, "nextPageToken");
  const held = listAt(
    readAt(value, "omittedContent"),
    "omittedReasonCounts",
    (entry) => wholeNumberIn(readAt(entry, "omittedCount")),
  );
  if (
    conversations === undefined ||
    nextPage === undefined ||
    held === undefined
  )
    return undefined;
  const heldBack = held.reduce((total, count) => total + count, 0);
  return { conversations, nextPage, heldBack };
}

export type Message = {
  readonly id: string;
  readonly receivedAt: Date;
  readonly from: { readonly address: string; readonly name: string };
  readonly subject: string;
  readonly text: string;
  readonly attachments: readonly string[];
  readonly sender: { readonly domain: string; readonly proven: false };
};

function messageIn(value: unknown, listed: ListedMessage): Message | undefined {
  const { id } = listed;
  const receivedAt =
    listed.kind === "received" ? listed.receivedAt : listed.datedAt;
  const address = textAt(value, "sender") ?? "";
  const domain = /^[^\s@<>]+@([^\s@<>]+)$/.exec(address)?.[1];
  const subject = textAt(value, "subject");
  const text = textAt(value, "plaintextBody");
  const attachments = listAt(value, "attachments", (attachment) =>
    textAt(attachment, "filename"),
  );
  const names = listAt(value, "addressDisplayNames", (entry) => {
    const named = textAt(entry, "emailAddress");
    const name = textAt(entry, "displayName");
    return named === undefined || name === undefined
      ? undefined
      : { named, name };
  });
  if (
    readAt(value, "id") !== id ||
    domain === undefined ||
    subject === undefined ||
    text === undefined ||
    attachments === undefined ||
    names === undefined
  )
    return undefined;
  const name =
    names.find(({ named }) => named.toLowerCase() === address.toLowerCase())
      ?.name ?? "";
  return {
    id,
    receivedAt,
    from: { address, name },
    subject,
    text,
    attachments,
    sender: { domain: domain.toLowerCase(), proven: false },
  };
}

export type MailReply<T> =
  | { readonly kind: "fetched"; readonly value: T }
  | { readonly kind: "gone" }
  | { readonly kind: "failed"; readonly reason: Reason };

type ItemReply<T> = MailReply<T> | { readonly kind: "refused" };

const dayMilliseconds = 86_400_000;

export function mailReader(gwscli: Program, signal: AbortSignal) {
  async function ask<T>(
    [command, ...options]: readonly [
      "search_threads" | "get_thread" | "get_message",
      ...string[],
    ],
    read: (value: unknown) => T | undefined,
  ): Promise<ItemReply<T>> {
    if (signal.aborted) return { kind: "failed", reason: "stopped" };
    const reply = await gwscli("gmail", command, ...options);
    const value =
      reply.kind === "ended" && reply.exitCode === 0
        ? read(jsonIn(reply.stdout))
        : undefined;
    if (value !== undefined) return { kind: "fetched", value };
    const failure = failureOf(reply);
    if (failure === "gone") return { kind: "gone" };
    if (failure === "item permission") return { kind: "refused" };
    return { kind: "failed", reason: failure };
  }
  return {
    search: async (
      since: Date,
      page: string,
    ): Promise<MailReply<SearchPage>> => {
      const firstDay = new Date(since.getTime() - 2 * dayMilliseconds)
        .toISOString()
        .slice(0, 10)
        .replaceAll("-", "/");
      const reply = await ask(
        [
          "search_threads",
          `--query=after:${firstDay}`,
          "--pageSize=50",
          ...(page === "" ? [] : [`--pageToken=${page}`]),
        ],
        searchPageIn,
      );
      return reply.kind === "refused"
        ? { kind: "failed", reason: "permission missing" }
        : reply;
    },
    conversation: async (id: string): Promise<ItemReply<Conversation>> =>
      await ask(
        ["get_thread", `--threadId=${id}`, "--messageFormat=METADATA_ONLY"],
        (value) => conversationIn(value, Number.POSITIVE_INFINITY),
      ),
    message: async (listed: ListedMessage): Promise<ItemReply<Message>> =>
      await ask(
        [
          "get_message",
          `--messageId=${listed.id}`,
          "--messageFormat=PLAIN_TEXT",
        ],
        (value) => messageIn(value, listed),
      ),
  };
}

export async function readLogin(
  gwscli: Program,
  address: string,
): Promise<{ readonly status: Reply; readonly login: Login }> {
  const status = await gwscli("auth", "status");
  return { status, login: loginOf(status, address.toLowerCase()) };
}

export async function checkGwscli(
  run: RunProgram,
  computer: Computer,
  account: Account | undefined,
): Promise<Answer> {
  const path = programPath("gwscli", computer);
  if (path === null) return { kind: "not installed" };
  if (account === undefined) return accountAnswer;
  const gwscli = programAt(path, run, computer);

  const versionReply = await gwscli("version");
  const version = programVersion(versionReply);
  if (version === undefined) return refusal(versionReply, "its version");

  const { status, login } = await readLogin(gwscli, account.address);
  if (login.kind === "refused")
    return login.cause === null
      ? refusal(status, "about its login")
      : signIn(login.cause);
  if (login.widerAccess) return signIn(tooMuchAccess);

  const search = await gwscli(
    "gmail",
    "search_threads",
    "--query=in:inbox",
    "--pageSize=1",
  );
  const inbox =
    search.kind === "ended" && search.exitCode === 0
      ? searchPageIn(jsonIn(search.stdout))
      : undefined;
  if (inbox === undefined) return refusal(search, "for one message");
  return {
    kind: "works",
    version,
    note: inbox.conversations.length === 0 ? " There was no mail." : "",
  };
}
