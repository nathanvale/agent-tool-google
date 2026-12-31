import { type Account, readAt } from "./account.ts";
import {
  type Answer,
  type Computer,
  jsonIn,
  accountAnswer,
  programAt,
  programPath,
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

const signInCommands = "gmail search_threads, people get_user_profile";
const accessShape =
  /https:\/\/(?:www\.googleapis\.com\/auth\/|mail\.google\.com\/)[\w./-]*/g;
const addressShape = /[^\s@"'<>(),:;=]+@[^\s@"'<>(),:;=]+/g;
const signedOutShape =
  /\bno logged in user\b|\bnot (?:signed|logged) in\b|\b(?:signed|logged) out\b|\bnot authenticated\b/i;

function signIn(cause: string): Answer {
  return {
    kind: "sign in again",
    cause,
    repair: `The account's owner signs gwscli in for these commands and no others: ${signInCommands}`,
  };
}

type Login =
  | { readonly kind: "ready" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "wrong"; readonly cause: string };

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
      ? { kind: "wrong", cause: "it is signed out" }
      : { kind: "unreadable" };
  if (access.some((each) => !allowedAccess.has(each)))
    return { kind: "wrong", cause: "its login has more access than allowed" };
  if (!access.some((each) => readMail.includes(each)))
    return { kind: "wrong", cause: "its login cannot read mail" };
  if (addresses.length === 0)
    return { kind: "wrong", cause: "its login does not show the account" };
  if (!addresses.includes(address))
    return { kind: "wrong", cause: "it is signed in to another account" };
  return addresses.every((each) => each === address)
    ? { kind: "ready" }
    : { kind: "unreadable" };
}

function inboxIn(reply: string): "mail" | "empty" | "unreadable" {
  const found = jsonIn(reply);
  if (typeof found !== "object" || found === null || Array.isArray(found))
    return "unreadable";
  if (Object.keys(found).length === 0) return "empty";
  const threads = readAt(found, "threads");
  const first: unknown = Array.isArray(threads) ? threads[0] : undefined;
  const id = readAt(first, "id");
  return typeof id === "string" && id !== "" ? "mail" : "unreadable";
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

  const status = await gwscli("auth", "status");
  if (status.kind === "unanswered") return refusal(status, "about its login");
  const login = loginIn(status, account.address);
  if (login.kind === "wrong") return signIn(login.cause);
  if (login.kind === "unreadable" || status.exitCode !== 0)
    return refusal(status, "about its login");

  const search = await gwscli(
    "gmail",
    "search_threads",
    "--query=in:inbox",
    "--pageSize=1",
  );
  const inbox =
    search.kind === "ended" && search.exitCode === 0
      ? inboxIn(search.stdout)
      : "unreadable";
  if (inbox === "unreadable") return refusal(search, "for one message");
  return {
    kind: "works",
    version,
    note: inbox === "empty" ? " There was no mail." : "",
  };
}
