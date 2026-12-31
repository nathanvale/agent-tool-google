import { boundary } from "agent-cli-kernel";
import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";

export type RunProgram = (request: ProgramRequest) => Promise<ProgramResult>;

export type Computer = {
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly timeLimitMilliseconds: number;
};

export type Answer =
  | { readonly kind: "works"; readonly version: string; readonly note: string }
  | { readonly kind: "not installed" }
  | {
      readonly kind: "sign in again";
      readonly cause: string;
      readonly repair: string;
    }
  | { readonly kind: "stopped"; readonly cause: string };

export type Reply =
  | {
      readonly kind: "ended";
      readonly exitCode: number;
      readonly stdout: string;
      readonly said: string;
    }
  | { readonly kind: "unanswered"; readonly cause: string };

type Program = (...args: readonly string[]) => Promise<Reply>;

const loginVariables = new Set([
  "GWSCLI_OAUTH_TOKEN",
  "GOG_ACCESS_TOKEN",
  "GOG_AUTH_MODE",
]);

const stopped = (cause: string): Answer => ({ kind: "stopped", cause });
export const accountAnswer = stopped(
  "account.toml is missing from your settings folder, or a value in it is wrong. See skills/google/SETUP.md",
);

export function programPath(name: string, computer: Computer): string | null {
  const path = Bun.which(name, { PATH: computer.environment.PATH ?? "" });
  return path?.startsWith("/") ? path : null;
}

function programEnvironment(computer: Computer): Record<string, string> {
  return Object.fromEntries(
    Object.entries(computer.environment).flatMap(([name, value]) =>
      value === undefined || loginVariables.has(name) ? [] : [[name, value]],
    ),
  );
}

const asksApproval = (said: string): boolean =>
  /\bapprov(?:e|al)\b/i.test(said);

function replyOf(result: ProgramResult, seconds: string): Reply {
  if (result.kind === "not-started")
    return { kind: "unanswered", cause: "it did not start" };
  const said = `${result.stdout}\n${result.stderr}`;
  if (programDetails(result)?.timedOut)
    return {
      kind: "unanswered",
      cause: asksApproval(said)
        ? "it asked for approval and waited"
        : `it did not finish in ${seconds} seconds`,
    };
  if (
    result.exitCode === null ||
    result.outputTruncated ||
    !result.terminationConfirmed
  )
    return { kind: "unanswered", cause: "it did not end cleanly" };
  return {
    kind: "ended",
    exitCode: result.exitCode,
    stdout: result.stdout,
    said,
  };
}

export function programAt(
  path: string,
  run: RunProgram,
  computer: Computer,
): Program {
  return async (...args) =>
    replyOf(
      await run({
        executable: boundary.path(path),
        args,
        environment: programEnvironment(computer),
        timeoutMilliseconds: computer.timeLimitMilliseconds,
        outputLimitBytes: 1_048_576,
        shutdownMilliseconds: 2_000,
      }),
      String(computer.timeLimitMilliseconds / 1000),
    );
}

export function programVersion(reply: Reply): string | undefined {
  return reply.kind === "ended" && reply.exitCode === 0
    ? /(?<![\w.@])v?(\d{1,4}(?:\.\d{1,4}){1,2}(?:\.\d{1,12})?)(?![\w.@])/.exec(
        reply.stdout,
      )?.[1]
    : undefined;
}

export function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

type Step = "its version" | "about its login" | "for one message";

export function refusal(reply: Reply, step: Step): Answer {
  const asked = `When asked ${step},`;
  if (reply.kind === "unanswered") return stopped(`${asked} ${reply.cause}`);
  if (asksApproval(reply.said))
    return stopped(`${asked} it asked for approval`);
  return stopped(
    reply.exitCode === 0
      ? `${asked} it gave a reply this check cannot read`
      : `${asked} it refused or failed`,
  );
}
