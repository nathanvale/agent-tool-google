import {
  type Conversation,
  type MailReply,
  type ListedMessage,
  type Message,
  mailReader,
  readLogin,
} from "../shared/gwscli.ts";
import {
  type Program,
  programAt,
  programPath,
  type Reason,
  type RunProgram,
} from "../shared/program.ts";

export type { Message } from "../shared/gwscli.ts";
export type {
  Reason,
  RunProgram,
  RunRequest,
  RunResult,
} from "../shared/program.ts";

export type LoginRequest = {
  readonly address: string;
  readonly run: RunProgram;
  readonly path?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
};

export type NewMailRequest = LoginRequest & {
  readonly since: Date;
  readonly known: Iterable<string>;
  readonly signal: AbortSignal;
};

type Refused = { readonly kind: "refused"; readonly reason: Reason };

export type Login =
  | { readonly kind: "ready"; readonly widerAccess: boolean }
  | Refused;

type Found = {
  readonly messages: readonly Message[];
  readonly unreadable: readonly string[];
  readonly heldBack: number;
  readonly shortConversations: number;
  readonly widerAccess: boolean;
};

export type NewMail =
  | ({ readonly kind: "read" } & Found)
  | ({ readonly kind: "stopped early"; readonly reason: Reason } & Found)
  | Refused;

const timeLimitMilliseconds = 20_000;

type SignedIn =
  | {
      readonly kind: "ready";
      readonly widerAccess: boolean;
      readonly gwscli: Program;
    }
  | Refused;

async function signedIn(request: LoginRequest): Promise<SignedIn> {
  const computer = {
    environment: request.environment ?? process.env,
    timeLimitMilliseconds,
  };
  const path = request.path ?? programPath("gwscli", computer);
  if (path === null) return { kind: "refused", reason: "not installed" };
  const gwscli = programAt(path, request.run, computer);
  const { login } = await readLogin(gwscli, request.address);
  return login.kind === "ready"
    ? { kind: "ready", widerAccess: login.widerAccess, gwscli }
    : { kind: "refused", reason: login.reason };
}

export async function checkLogin(request: LoginRequest): Promise<Login> {
  const login = await signedIn(request);
  return login.kind === "ready"
    ? { kind: "ready", widerAccess: login.widerAccess }
    : login;
}

const skippedLabels = new Set(["DRAFT", "SPAM", "TRASH"]);

const isNew = (listed: ListedMessage, since: Date): boolean =>
  (listed.kind === "dated" || listed.receivedAt >= since) &&
  !listed.labels.some((label) => skippedLabels.has(label)) &&
  (!listed.labels.includes("SENT") || listed.labels.includes("INBOX"));

type ItemReply<T> = MailReply<T> | { readonly kind: "refused" };

async function twice<T>(
  fetch: () => Promise<ItemReply<T>>,
): Promise<ItemReply<T>> {
  const first = await fetch();
  return first.kind === "failed" && first.reason === "unreadable reply"
    ? await fetch()
    : first;
}

type Reading = {
  readonly mail: ReturnType<typeof mailReader>;
  readonly since: Date;
  readonly seen: Set<string>;
  readonly found: {
    readonly messages: Message[];
    readonly unreadable: string[];
    heldBack: number;
    shortConversations: number;
  };
};

async function readMessage(
  { mail, found }: Reading,
  listed: ListedMessage,
): Promise<Reason | undefined> {
  const message = await twice(() => mail.message(listed));
  if (message.kind === "gone") return undefined;
  if (message.kind === "fetched") {
    found.messages.push(message.value);
    return undefined;
  }
  if (message.kind === "refused" || message.reason === "unreadable reply") {
    found.unreadable.push(listed.id);
    return undefined;
  }
  return message.reason;
}

function listedIn(
  conversation: Conversation,
  shown: Conversation,
): readonly ListedMessage[] {
  if (conversation === shown) return conversation.messages;
  const ids = new Set(conversation.messages.map(({ id }) => id));
  return [
    ...conversation.messages,
    ...shown.messages.filter(({ id }) => !ids.has(id)),
  ];
}

async function readConversation(
  reading: Reading,
  shown: Conversation,
): Promise<Reason | undefined> {
  const { mail, since, seen, found } = reading;
  const reply = shown.whole
    ? ({ kind: "fetched", value: shown } as const)
    : await twice(() => mail.conversation(shown.id));
  if (reply.kind === "gone") return undefined;
  if (reply.kind === "failed" && reply.reason !== "unreadable reply")
    return reply.reason;
  const conversation = reply.kind === "fetched" ? reply.value : shown;
  if (!conversation.whole) found.shortConversations += 1;
  for (const listed of listedIn(conversation, shown)) {
    if (!isNew(listed, since) || seen.has(listed.id)) continue;
    seen.add(listed.id);
    const reason = await readMessage(reading, listed);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

async function readPages(reading: Reading): Promise<Reason | undefined> {
  const { mail, since, found } = reading;
  const pages = new Set<string>();
  let nextPage = "";
  do {
    pages.add(nextPage);
    const page = await mail.search(since, nextPage);
    if (page.kind === "gone") return "unreadable reply";
    if (page.kind === "failed") return page.reason;
    found.heldBack += page.value.heldBack;
    for (const shown of page.value.conversations) {
      const reason = await readConversation(reading, shown);
      if (reason !== undefined) return reason;
    }
    nextPage = page.value.nextPage;
    if (nextPage !== "" && pages.has(nextPage)) return "unreadable reply";
  } while (nextPage !== "");
  return undefined;
}

export async function newMail(request: NewMailRequest): Promise<NewMail> {
  const { since, known, signal } = request;
  const login = await signedIn(request);
  if (login.kind === "refused") return login;
  const reading: Reading = {
    mail: mailReader(login.gwscli, signal),
    since,
    seen: new Set(known),
    found: {
      messages: [],
      unreadable: [],
      heldBack: 0,
      shortConversations: 0,
    },
  };
  const reason = await readPages(reading);
  const found = { ...reading.found, widerAccess: login.widerAccess };
  return reason === undefined
    ? { kind: "read", ...found }
    : { kind: "stopped early", reason, ...found };
}
