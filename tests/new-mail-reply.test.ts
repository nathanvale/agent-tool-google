import { describe, expect, test } from "bun:test";
import {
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

describe("listed message dates and search reply shape", () => {
  test("a mailbox whose replies have only date returns messages dated before since", async () => {
    const earlier = after(-60_000);
    const fake = fakeGwscli({
      address,
      messages: [mail("earlier", { receivedAt: earlier }), mail("seen")],
    });
    const rawSearch = await fake.run({
      path: fake.path,
      args: ["gmail", "search_threads", "--query=after:2026/12/18"],
      environment: {},
      timeLimitMilliseconds: 10_000,
    });
    expect(rawSearch.stdout).not.toContain("internalDate");
    expect(rawSearch.stdout).toContain(earlier.toISOString());
    const { result } = await read(
      { messages: [mail("earlier", { receivedAt: earlier }), mail("seen")] },
      { known: ["seen"] },
    );
    expect(result).toMatchObject({
      kind: "read",
      messages: [{ id: "earlier", receivedAt: earlier }],
    });
  });

  test("an unreadable internalDate or date stops the read", async () => {
    for (const listedMessage of [
      {
        id: "m1",
        internalDate: "not-a-number",
        date: after(1).toISOString(),
        labelIds: ["INBOX"],
      },
      { id: "m1", date: "not-a-date", labelIds: ["INBOX"] },
      { id: "m1", labelIds: ["INBOX"] },
    ]) {
      const { result } = await read({
        answer: answerWhen(
          "search_threads",
          json({ threads: [{ id: "t1", messages: [listedMessage] }] }),
        ),
      });
      expect(result).toEqual({
        kind: "stopped early",
        reason: "unreadable reply",
        ...nothing,
      });
    }
  });

  test("a new top-level field in a search reply is accepted when a known field is present", async () => {
    const { result } = await read({
      messages: [mail("m1")],
      answer: answerWhen(
        "search_threads",
        json({
          threads: [
            {
              id: "m1",
              messageCount: 1,
              messages: [
                {
                  id: "m1",
                  sender: "friend@example.com",
                  date: after(1).toISOString(),
                  labelIds: ["INBOX"],
                },
              ],
            },
          ],
          newTopLevelField: { extra: true },
        }),
      ),
    });
    expect(result).toMatchObject({
      kind: "read",
      messages: [{ id: "m1" }],
    });
  });

  test("a search reply with a non-null error field is unreadable even with known fields", async () => {
    for (const error of [{ code: 500, message: "boom" }, "failed", "", false]) {
      const { result } = await read({
        messages: [mail("m1")],
        answer: answerWhen("search_threads", json({ threads: [], error })),
      });
      expect(result).toEqual({
        kind: "stopped early",
        reason: "unreadable reply",
        ...nothing,
      });
    }
    const { result } = await read({
      answer: answerWhen("search_threads", json({ threads: [], error: null })),
    });
    expect(result).toEqual({ kind: "read", ...nothing });
  });

  test("messageCount and omittedCount accept whole numbers or digits-only text", async () => {
    const listed = (id: string) => ({
      id,
      date: after(1).toISOString(),
      labelIds: ["INBOX"],
    });
    const wholeSearch = await read({
      messages: [mail("m1"), mail("m2")],
      answer: answerWhen(
        "search_threads",
        json({
          threads: [
            {
              id: "t1",
              messageCount: "2",
              messages: [listed("m1"), listed("m2")],
            },
          ],
          omittedContent: {
            omittedReasonCounts: [
              { reason: "SPAM", omittedCount: "2" },
              { reason: "ENCRYPTED", omittedCount: 1 },
            ],
          },
        }),
      ),
    });
    expect(wholeSearch.calls.some((call) => call.includes("get_thread"))).toBe(
      false,
    );
    expect(wholeSearch.result).toMatchObject({
      kind: "read",
      heldBack: 3,
      shortConversations: 0,
      messages: [{ id: "m1" }, { id: "m2" }],
    });

    for (const badCount of ["two", "-1", "1.5", 1.5, -1, "", null]) {
      const badMessageCount = await read({
        messages: [mail("m1")],
        answer: (call) =>
          call.includes("search_threads")
            ? json({
                threads: [
                  {
                    id: "t1",
                    messageCount: badCount,
                    messages: [listed("m1")],
                  },
                ],
              })
            : answerWhen(
                "get_thread",
                json({
                  id: "t1",
                  messageCount: badCount,
                  messages: [listed("m1")],
                }),
              )(call),
      });
      expect(
        badMessageCount.calls.some((call) => call.includes("get_thread")),
      ).toBe(true);
      expect(badMessageCount.result).toMatchObject({
        kind: "read",
        shortConversations: 1,
        messages: [{ id: "m1" }],
      });

      const badOmittedCount = await read({
        answer: answerWhen(
          "search_threads",
          json({
            omittedContent: {
              omittedReasonCounts: [{ reason: "SPAM", omittedCount: badCount }],
            },
          }),
        ),
      });
      expect(badOmittedCount.result).toEqual({
        kind: "stopped early",
        reason: "unreadable reply",
        ...nothing,
      });
    }
  });

  test("a whole fetched conversation still keeps search-shown messages it left out, and fetched wins on same ID", async () => {
    const fetchedAt = after(500);
    const listed = { id: "m1", internalDate: String(after(1).getTime()) };
    const { result } = await read({
      messages: [
        mail("m1", { conversation: "long" }),
        mail("m2", { conversation: "long" }),
        mail("m3", { conversation: "long" }),
      ],
      answer: (call) =>
        call.includes("search_threads")
          ? json({
              threads: [
                {
                  id: "long",
                  messageCount: 3,
                  messages: [listed, { ...listed, id: "m3" }],
                },
              ],
            })
          : answerWhen(
              "get_thread",
              json({
                id: "long",
                messageCount: 2,
                messages: [
                  { id: "m1", internalDate: String(fetchedAt.getTime()) },
                  { ...listed, id: "m2" },
                ],
              }),
            )(call),
    });
    expect(result).toMatchObject({
      kind: "read",
      shortConversations: 0,
      messages: [
        { id: "m1", receivedAt: fetchedAt },
        { id: "m2" },
        { id: "m3" },
      ],
    });
  });
});

describe("per-message and per-conversation refusals", () => {
  const ids = (count: number) =>
    Array.from({ length: count }, (_each, index) => `m${String(index + 1)}`);
  const long = (count: number) =>
    ids(count).map((id) => mail(id, { conversation: "long" }));

  test("with missing permission on one message puts it in unreadable and goes on", async () => {
    const readWith = async (stderr: string) =>
      await read({
        messages: [mail("bad"), mail("good")],
        answer: answerWhen("--messageId=bad", failing(stderr)),
      });
    const denied = await readWith("PERMISSION_DENIED");
    expect(denied.calls.filter((call) => call.includes("=bad"))).toHaveLength(
      1,
    );
    expect(denied.result).toEqual({
      kind: "read",
      ...nothing,
      unreadable: ["bad"],
      messages: [expect.objectContaining({ id: "good" })],
    });
    for (const [reason, stderr] of [
      ["signed out", "oauth2: invalid_grant"],
      ["limit reached", "Error 429: too many requests"],
      ["could not reach Google", "connection reset"],
    ] as const) {
      const stopped = await readWith(stderr);
      expect(stopped.result).toEqual({
        kind: "stopped early",
        reason,
        ...nothing,
      });
    }
  });

  test("one whose full read is refused or fails twice is counted as short and still reads shown messages", async () => {
    const messages = [...long(6), mail("next")];
    const permission = await read({
      messages,
      answer: answerWhen("get_thread", failing("PERMISSION_DENIED")),
    });
    expect(permission.result).toMatchObject({
      kind: "read",
      shortConversations: 1,
      messages: [...ids(5), "next"].map((id) => ({ id })),
    });
    expect(
      permission.calls.filter((call) => call.includes("get_thread")),
    ).toHaveLength(1);

    let left = 1;
    const retried = await read({
      messages,
      answer: (call) =>
        call.includes("get_thread") && left-- > 0
          ? failing("INVALID_ARGUMENT")
          : undefined,
    });
    expect(retried.result).toMatchObject({
      kind: "read",
      shortConversations: 0,
      messages: [...ids(6), "next"].map((id) => ({ id })),
    });
    expect(
      retried.calls.filter((call) => call.includes("get_thread")),
    ).toHaveLength(2);

    const unreadable = await read({
      messages,
      answer: answerWhen("get_thread", failing("INVALID_ARGUMENT")),
    });
    expect(unreadable.result).toMatchObject({
      kind: "read",
      shortConversations: 1,
      messages: [...ids(5), "next"].map((id) => ({ id })),
    });
    expect(
      unreadable.calls.filter((call) => call.includes("get_thread")),
    ).toHaveLength(2);
  });

  test("when every conversation fails get_thread, shortConversations shows it", async () => {
    const { result } = await read({
      answer: (call) =>
        call.includes("search_threads")
          ? json({ threads: [{ id: "long", messageCount: 3 }] })
          : answerWhen("get_thread", failing("PERMISSION_DENIED"))(call),
    });
    expect(result).toEqual({
      kind: "read",
      ...nothing,
      shortConversations: 1,
    });
  });

  test("a read-ending error on get_thread stops the read early", async () => {
    const { result } = await read({
      messages: [...long(6), mail("next")],
      answer: answerWhen("get_thread", failing("connection reset")),
    });
    expect(result).toEqual({
      kind: "stopped early",
      reason: "could not reach Google",
      ...nothing,
    });
  });

  test("insufficient authentication scopes ends the read on one message or conversation while plain 403 skips the item", async () => {
    const scopeError =
      "Error 403: PERMISSION_DENIED: Request had insufficient authentication scopes.";
    const plain403 = "Error 403: forbidden";

    const onMessageScope = await read({
      messages: [mail("bad"), mail("good")],
      answer: answerWhen("--messageId=bad", failing(scopeError)),
    });
    expect(onMessageScope.result).toEqual({
      kind: "stopped early",
      reason: "permission missing",
      ...nothing,
    });

    const onMessage403 = await read({
      messages: [mail("bad"), mail("good")],
      answer: answerWhen("--messageId=bad", failing(plain403)),
    });
    expect(onMessage403.result).toEqual({
      kind: "read",
      ...nothing,
      unreadable: ["bad"],
      messages: [expect.objectContaining({ id: "good" })],
    });

    const onThreadScope = await read({
      messages: [...long(6), mail("next")],
      answer: answerWhen("get_thread", failing(scopeError)),
    });
    expect(onThreadScope.result).toEqual({
      kind: "stopped early",
      reason: "permission missing",
      ...nothing,
    });

    const onThread403 = await read({
      messages: [...long(6), mail("next")],
      answer: answerWhen("get_thread", failing(plain403)),
    });
    expect(onThread403.result).toMatchObject({
      kind: "read",
      shortConversations: 1,
      messages: [...ids(5), "next"].map((id) => ({ id })),
    });

    for (const stderr of [scopeError, "PERMISSION_DENIED", plain403]) {
      const onSearch = await read({
        messages: [mail("m1")],
        answer: answerWhen("search_threads", failing(stderr)),
      });
      expect(onSearch.result).toEqual({
        kind: "stopped early",
        reason: "permission missing",
        ...nothing,
      });
    }
  });

  test("server 500 errors and daily or user rate limits end the read", async () => {
    const cases = [
      ["could not reach Google", "Error 500: something went wrong"],
      ["could not reach Google", "Internal Server Error"],
      ["could not reach Google", "backendError"],
      ["limit reached", "Error 403: dailyLimitExceeded"],
      ["limit reached", "Error 403: userRateLimitExceeded"],
    ] as const;
    for (const [reason, stderr] of cases) {
      for (const step of ["search_threads", "--messageId=m1"] as const) {
        const { result } = await read({
          messages: [mail("m1"), mail("m2")],
          answer: answerWhen(step, failing(stderr)),
        });
        expect(result).toEqual({
          kind: "stopped early",
          reason,
          ...nothing,
        });
      }
    }
  });
});
