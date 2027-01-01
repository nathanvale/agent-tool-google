import type { Account } from "../shared/account.ts";
import {
  type Answer,
  type Computer,
  jsonIn,
  accountAnswer,
  programAt,
  programPath,
  readAt,
  type Reply,
  refusal,
  type RunProgram,
  programVersion,
} from "../shared/program.ts";

const safely = ["--readonly", "--gmail-no-send", "--no-input", "--json"];
const noMailExit = 3;
const signInExit = 4;

function signIn(cause: string): Answer {
  return {
    kind: "sign in again",
    cause,
    repair:
      "The account's owner signs gog in for reading mail, with the client in account.toml",
  };
}

type Login = "ready" | "signed out" | "another account" | "unreadable";

function loginIn(listing: string, account: Account): Login {
  const accounts = readAt(jsonIn(listing), "accounts");
  if (!Array.isArray(accounts)) return "unreadable";
  const entries: readonly unknown[] = accounts;
  const addresses: string[] = [];
  for (const entry of entries) {
    const email = readAt(entry, "email");
    const client = readAt(entry, "client");
    if (typeof email !== "string" || typeof client !== "string")
      return "unreadable";
    if (client === account.gogClient) addresses.push(email.toLowerCase());
  }
  if (addresses.includes(account.address)) return "ready";
  return addresses.length === 0 ? "signed out" : "another account";
}

function hasMessage(reply: string): boolean {
  const messages = readAt(jsonIn(reply), "messages");
  const first: unknown = Array.isArray(messages) ? messages[0] : undefined;
  const id = readAt(first, "id");
  return typeof id === "string" && id !== "";
}

function searchAnswer(search: Reply, version: string, client: string): Answer {
  if (search.kind === "unanswered") return refusal(search, "for one message");
  if (search.exitCode === signInExit)
    return signIn("Google no longer accepts its login");
  const empty = search.exitCode === noMailExit;
  if (!empty && !(search.exitCode === 0 && hasMessage(search.stdout)))
    return refusal(search, "for one message");
  return {
    kind: "works",
    version,
    note: `${empty ? " There was no mail." : ""} Use the client ${client} and the account in account.toml in every gog command. Its login may do more than read, which is expected until 31 January 2027.`,
  };
}

export async function checkGog(
  run: RunProgram,
  computer: Computer,
  account: Account | undefined,
): Promise<Answer> {
  const name = account?.gogProgram ?? "gog";
  const path = programPath(name, computer);
  if (path === null)
    return name === "gog"
      ? { kind: "not installed" }
      : {
          kind: "stopped",
          cause: "The gog_program in account.toml is not there",
        };
  if (account === undefined) return accountAnswer;
  const gog = programAt(path, run, computer);

  const versionReply = await gog("--version");
  const version = programVersion(versionReply);
  if (version === undefined) return refusal(versionReply, "its version");

  const listing = await gog(
    "auth",
    "list",
    "--client",
    account.gogClient,
    ...safely,
  );
  const login =
    listing.kind === "ended" && listing.exitCode === 0
      ? loginIn(listing.stdout, account)
      : "unreadable";
  if (login === "unreadable") return refusal(listing, "about its login");
  if (login !== "ready")
    return signIn(
      login === "signed out"
        ? "it is signed out"
        : "it is signed in to another account",
    );

  const search = await gog(
    "gmail",
    "messages",
    "search",
    "in:inbox",
    "--max",
    "1",
    "--ids-only",
    "--fail-empty",
    "--account",
    account.address,
    "--client",
    account.gogClient,
    ...safely,
  );
  return searchAnswer(search, version, account.gogClient);
}
