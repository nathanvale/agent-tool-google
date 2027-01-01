import { describe, expect, test } from "bun:test";
import {
  checkLogin,
  type Message,
  type NewMailRequest,
  newMail,
  type RunResult,
} from "agent-tool-google/new-mail";
import {
  type FakeMailbox,
  type FakeMessage,
  fakeGwscli,
} from "agent-tool-google/new-mail/testing";

const address = "you@example.com";
const since = new Date("2026-12-20T09:30:00.000Z");
const after = (milliseconds: number): Date =>
  new Date(since.getTime() + milliseconds);
const mail = (id: string, changed: Partial<FakeMessage> = {}): FakeMessage => ({
  id,
  receivedAt: after(1),
  from: "friend@example.com",
  ...changed,
});

async function read(
  mailbox: Omit<FakeMailbox, "address">,
  changed: Partial<NewMailRequest> = {},
) {
  const { path, run, calls } = fakeGwscli({ address, ...mailbox });
  const result = await newMail({
    address,
    since,
    known: [],
    signal: new AbortController().signal,
    path,
    run,
    ...changed,
  });
  return { result, calls };
}

const idsOf = (messages: readonly Message[]) => messages.map(({ id }) => id);

async function idsRead(
  messages: readonly FakeMessage[],
  known: readonly string[] = [],
) {
  const { result } = await read({ messages }, { known });
  return result.kind === "read" ? idsOf(result.messages) : result;
}

const nothing = {
  messages: [],
  unreadable: [],
  heldBack: 0,
  shortConversations: 0,
  widerAccess: false,
};
const json = (reply: object): Partial<RunResult> => ({
  stdout: JSON.stringify(reply),
});
const failing = (stderr: string): Partial<RunResult> => ({
  exitCode: 1,
  stderr,
});
const answerWhen =
  (part: string, reply: Partial<RunResult>) => (call: string) =>
    call.includes(part) ? reply : undefined;

describe("what is new", () => {
  test("a message comes back with every field, and its sender is not proven", async () => {
    const { result } = await read({
      messages: [
        mail("m1", {
          from: "Friend@Mail.Example.com",
          name: "A Friend",
          subject: "Lunch",
          text: "At noon?",
          attachments: ["menu.pdf", "map.png"],
        }),
      ],
    });
    expect(result).toEqual({
      kind: "read",
      ...nothing,
      messages: [
        {
          id: "m1",
          receivedAt: after(1),
          from: { address: "Friend@Mail.Example.com", name: "A Friend" },
          subject: "Lunch",
          text: "At noon?",
          attachments: ["menu.pdf", "map.png"],
          sender: { domain: "mail.example.com", proven: false },
        },
      ],
    });
  });

  test("the search starts two days before, and an empty reply means no mail", async () => {
    const { result, calls } = await read({});
    expect(result).toEqual({ kind: "read", ...nothing });
    expect(calls).toEqual([
      "auth status",
      "gmail search_threads --query=after:2026/12/18 --pageSize=50",
    ]);
  });

  test("an empty page before a full one does not end the read, and held back mail is added up", async () => {
    const omittedContent = {
      omittedReasonCounts: [
        { reason: "SPAM", omittedCount: 2 },
        { reason: "ENCRYPTED", omittedCount: 1 },
      ],
    };
    const { result, calls } = await read({
      messages: [mail("m1"), mail("m2")],
      conversationsPerPage: 1,
      answer: (call) =>
        call.startsWith("gmail search_threads") && !call.includes("pageToken")
          ? json({ nextPageToken: "0", omittedContent })
          : undefined,
    });
    expect(result).toMatchObject({
      kind: "read",
      heldBack: 3,
      messages: [{ id: "m1" }, { id: "m2" }],
    });
    expect(calls.slice(2)).toEqual([
      "gmail search_threads --query=after:2026/12/18 --pageSize=50 --pageToken=0",
      "gmail get_message --messageId=m1 --messageFormat=PLAIN_TEXT",
      "gmail search_threads --query=after:2026/12/18 --pageSize=50 --pageToken=1",
      "gmail get_message --messageId=m2 --messageFormat=PLAIN_TEXT",
    ]);
  });

  test("a page marker seen before ends the read early", async () => {
    const { result } = await read({
      answer: answerWhen("search_threads", json({ nextPageToken: "again" })),
    });
    expect(result).toEqual({
      kind: "stopped early",
      reason: "unreadable reply",
      ...nothing,
    });
  });

  test("the millisecond decides what is new", async () => {
    const { result } = await read({
      internalDate: true,
      messages: [
        mail("before", { receivedAt: after(-1) }),
        mail("same", { receivedAt: after(0) }),
        mail("after", { receivedAt: after(1) }),
      ],
    });
    expect(result.kind === "read" ? idsOf(result.messages) : result).toEqual([
      "same",
      "after",
    ]);
  });

  test("drafts and sent mail are left out, and mail sent to oneself stays", async () => {
    expect(
      await idsRead([
        mail("draft", { labels: ["DRAFT", "INBOX"] }),
        mail("sent", { labels: ["SENT"] }),
        mail("to-oneself", { labels: ["SENT", "INBOX"] }),
        mail("archived", { labels: [] }),
      ]),
    ).toEqual(["to-oneself", "archived"]);
  });

  test("the words of a known message are not fetched", async () => {
    const { result, calls } = await read(
      { messages: [mail("known"), mail("new")] },
      { known: ["known"] },
    );
    expect(result).toMatchObject({ kind: "read", messages: [{ id: "new" }] });
    expect(calls.filter((call) => call.includes("get_message"))).toEqual([
      "gmail get_message --messageId=new --messageFormat=PLAIN_TEXT",
    ]);
  });
});

describe("long conversations", () => {
  const ids = (count: number) =>
    Array.from({ length: count }, (_each, index) => `m${String(index + 1)}`);
  const long = (count: number) =>
    ids(count).map((id) => mail(id, { conversation: "long" }));

  test("one with more messages than the search shows is read whole", async () => {
    const five = await read({ messages: long(5) });
    expect(five.calls.some((call) => call.includes("get_thread"))).toBe(false);
    const { result, calls } = await read({ messages: long(7) });
    expect(calls[2]).toBe(
      "gmail get_thread --threadId=long --messageFormat=METADATA_ONLY",
    );
    expect(result).toMatchObject({
      kind: "read",
      shortConversations: 0,
      messages: ids(7).map((id) => ({ id })),
    });
  });

  const listed = {
    id: "m1",
    internalDate: String(after(1).getTime()),
  };
  test("one that is still short is counted, and the rest of it is read", async () => {
    const { result } = await read({
      messages: [mail("m1", { conversation: "long" })],
      answer: (call) =>
        call.includes("search_threads")
          ? json({ threads: [{ id: "long", messageCount: 3 }] })
          : answerWhen(
              "get_thread",
              json({ id: "long", messageCount: 3, messages: [listed] }),
            )(call),
    });
    expect(result).toMatchObject({
      kind: "read",
      shortConversations: 1,
      messages: [{ id: "m1" }],
    });
  });

  test("one that is still short reads fetched messages plus any shown in search", async () => {
    const { result } = await read({
      messages: [
        mail("m1", { conversation: "long" }),
        mail("m2", { conversation: "long" }),
      ],
      answer: (call) =>
        call.includes("search_threads")
          ? json({
              threads: [{ id: "long", messageCount: 3, messages: [listed] }],
            })
          : answerWhen(
              "get_thread",
              json({
                id: "long",
                messageCount: 3,
                messages: [{ ...listed, id: "m2" }],
              }),
            )(call),
    });
    expect(result).toMatchObject({
      kind: "read",
      shortConversations: 1,
      messages: [{ id: "m2" }, { id: "m1" }],
    });
    const fetchedAt = after(500);
    const sameId = await read({
      messages: [mail("m1", { conversation: "long" })],
      answer: (call) =>
        call.includes("search_threads")
          ? json({
              threads: [{ id: "long", messageCount: 3, messages: [listed] }],
            })
          : answerWhen(
              "get_thread",
              json({
                id: "long",
                messageCount: 3,
                messages: [
                  { id: "m1", internalDate: String(fetchedAt.getTime()) },
                ],
              }),
            )(call),
    });
    expect(sameId.result).toMatchObject({
      kind: "read",
      shortConversations: 1,
      messages: [{ id: "m1", receivedAt: fetchedAt }],
    });
  });

  test("five messages with no count are read whole, and four are not", async () => {
    const readsWhole = async (count: number) => {
      const messages = ids(count).map((id) => ({ ...listed, id }));
      const { calls } = await read({
        messages: long(6),
        answer: answerWhen(
          "search_threads",
          json({ threads: [{ id: "long", messages }] }),
        ),
      });
      return calls.some((call) => call.includes("get_thread"));
    };
    expect(await readsWhole(4)).toBe(false);
    expect(await readsWhole(5)).toBe(true);
  });

  test("spam and trash messages are left out of a conversation read in full", async () => {
    const { result, calls } = await read({
      messages: [
        mail("m1", { conversation: "long", labels: ["INBOX"] }),
        mail("m2", { conversation: "long", labels: ["SPAM"] }),
        mail("m3", { conversation: "long", labels: ["TRASH"] }),
        mail("m4", { conversation: "long", labels: ["DRAFT"] }),
        mail("m5", { conversation: "long", labels: ["SPAM", "INBOX"] }),
        mail("m6", { conversation: "long", labels: ["TRASH", "INBOX"] }),
        mail("m7", { conversation: "long", labels: ["INBOX"] }),
      ],
    });
    expect(calls.some((call) => call.includes("get_thread"))).toBe(true);
    expect(result).toMatchObject({
      kind: "read",
      shortConversations: 0,
      messages: [{ id: "m1" }, { id: "m7" }],
    });
    expect(calls.filter((call) => call.includes("get_message"))).toEqual([
      "gmail get_message --messageId=m1 --messageFormat=PLAIN_TEXT",
      "gmail get_message --messageId=m7 --messageFormat=PLAIN_TEXT",
    ]);
  });
});

describe("a read that fails", () => {
  const reasons = [
    ["signed out", failing("No logged in user found.")],
    ["signed out", failing("No valid cached token found.")],
    ["signed out", failing("oauth2: invalid_grant")],
    ["permission missing", failing("insufficient authentication scopes")],
    ["approval asked", failing("Needs approval")],
    ["approval asked", { timedOut: true, stderr: "Approve this?" }],
    ["limit reached", failing("Error 403: rateLimitExceeded")],
    ["could not reach Google", failing("dial tcp: no such host")],
    ["could not reach Google", { timedOut: true }],
    ["unreadable reply", { stdout: "All good." }],
    ["unreadable reply", json({ error: "x" })],
    ["unreadable reply", json({ threads: [{ id: "t", messages: [{}] }] })],
    ["unreadable reply", failing("Something else")],
    ["unreadable reply", { exitCode: null }],
  ] as const;

  test.each(reasons)("says %s when the search does", async (reason, reply) => {
    const { result } = await read({
      messages: [mail("m1")],
      answer: answerWhen("search_threads", reply),
    });
    expect(result).toEqual({ kind: "stopped early", reason, ...nothing });
  });

  test("on page two gives page one's messages, and the next read fetches the rest", async () => {
    const messages = [mail("m1"), mail("m2"), mail("m3")];
    const first = await read({
      messages,
      conversationsPerPage: 1,
      answer: answerWhen("--pageToken=1", failing("connection reset")),
    });
    expect(first.result).toMatchObject({
      kind: "stopped early",
      reason: "could not reach Google",
      messages: [{ id: "m1" }],
    });
    const second = await read(
      { messages, conversationsPerPage: 1 },
      { known: ["m1"] },
    );
    expect(second.result).toMatchObject({
      kind: "read",
      messages: [{ id: "m2" }, { id: "m3" }],
    });
    expect(second.calls.join("\n")).not.toContain("--messageId=m1 ");
  });

  test("because the caller stops it makes no further call", async () => {
    const stop = new AbortController();
    const { result, calls } = await read(
      {
        messages: [mail("m1"), mail("m2")],
        answer: (call) => {
          if (call.includes("get_message")) stop.abort();
          return undefined;
        },
      },
      { signal: stop.signal },
    );
    expect(result).toMatchObject({
      kind: "stopped early",
      reason: "stopped",
      messages: [{ id: "m1" }],
    });
    expect(calls).toHaveLength(3);
  });

  const triesOf = async (reply: Partial<RunResult>, failures: number) => {
    let left = failures;
    const { result, calls } = await read({
      messages: [mail("bad"), mail("good")],
      answer: (call) =>
        call.includes("--messageId=bad") && left-- > 0 ? reply : undefined,
    });
    const tries = calls.filter((call) => call.includes("=bad")).length;
    return { result, tries };
  };

  test("for one message only is tried twice, then names that message", async () => {
    for (const reply of [
      failing("INVALID_ARGUMENT"),
      failing("404"),
      json({ id: "other", sender: address }),
    ]) {
      expect(await triesOf(reply, 1)).toMatchObject({
        tries: 2,
        result: { messages: [{ id: "bad" }, { id: "good" }], unreadable: [] },
      });
      expect(await triesOf(reply, 2)).toMatchObject({
        tries: 2,
        result: {
          kind: "read",
          messages: [{ id: "good" }],
          unreadable: ["bad"],
        },
      });
    }
  });

  test("because a message was deleted in between is no failure", async () => {
    for (const stderr of ["Requested entity was not found.", "NOT_FOUND"]) {
      expect(await triesOf(failing(stderr), 2)).toEqual({
        tries: 1,
        result: {
          kind: "read",
          ...nothing,
          messages: [expect.objectContaining({ id: "good" })],
        },
      });
    }
  });
});

describe("the login comes first", () => {
  const scope = (name: string) => `https://www.googleapis.com/auth/${name}`;
  const reading = scope("gmail.readonly");
  test.each([
    ["permission too wide", { access: [reading, scope("gmail.modify")] }],
    [
      "permission too wide",
      { access: [reading, scope("gmail.settings.basic")] },
    ],
    ["permission too wide", { access: [reading, "https://mail.google.com"] }],
    ["permission missing", { access: [scope("calendar.readonly")] }],
    ["wrong account", { address: "other@example.com" }],
    [
      "unreadable reply",
      { answer: answerWhen("auth", { stdout: "All good." }) },
    ],
    ["unreadable reply", { answer: answerWhen("auth", { stdout: reading }) }],
    ["signed out", { answer: answerWhen("auth", failing("Not signed in")) }],
    [
      "signed out",
      { answer: answerWhen("auth", failing("No valid cached token found.")) },
    ],
    [
      "could not reach Google",
      { answer: answerWhen("auth", { timedOut: true }) },
    ],
  ] as const)(
    "%s is refused, and no mail is asked for",
    async (reason, wrong) => {
      const fake = fakeGwscli({ address, messages: [mail("m1")], ...wrong });
      const refused = { kind: "refused", reason } as const;
      expect(await checkLogin({ address, ...fake })).toEqual(refused);
      expect(
        await newMail({
          address,
          since,
          known: [],
          signal: new AbortController().signal,
          ...fake,
        }),
      ).toEqual(refused);
      expect(fake.calls).toEqual(["auth status", "auth status"]);
    },
  );

  test("calendar access is reported, and mail is still read", async () => {
    const access = [reading, scope("calendar.readonly")];
    const { result } = await read({ access, messages: [mail("m1")] });
    expect(result).toMatchObject({
      kind: "read",
      widerAccess: true,
      messages: [{ id: "m1" }],
    });
  });

  test("an address in capitals is the same account", async () => {
    const fake = fakeGwscli({ address });
    expect(
      await checkLogin({ ...fake, address: address.toUpperCase() }),
    ).toEqual({ kind: "ready", widerAccess: false });
  });
});
