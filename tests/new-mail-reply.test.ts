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
});
