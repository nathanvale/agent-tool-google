export type RunRequest = {
  readonly path: string;
  readonly args: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly timeLimitMilliseconds: number;
};

export type RunResult = {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
};

export type RunProgram = (request: RunRequest) => Promise<RunResult>;

export type Reason =
  | "not installed"
  | "signed out"
  | "wrong account"
  | "permission missing"
  | "permission too wide"
  | "approval asked"
  | "limit reached"
  | "stopped"
  | "could not reach Google"
  | "unreadable reply";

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
  | {
      readonly kind: "unanswered";
      readonly cause: string;
      readonly reason: Reason;
    };

export type Program = (...args: readonly string[]) => Promise<Reply>;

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
  return {
    ...Object.fromEntries(
      Object.entries(computer.environment).flatMap(([name, value]) =>
        value === undefined || loginVariables.has(name) ? [] : [[name, value]],
      ),
    ),
    GWSCLI_TELEMETRY_ENABLED: "0",
  };
}

export const approvalIn = (said: string): boolean =>
  /\bapprov(?:e|al)\b/i.test(said);

function replyOf(result: RunResult, seconds: string): Reply {
  const { exitCode, stdout, stderr, timedOut } = result;
  const said = `${stdout}\n${stderr}`;
  if (timedOut)
    return approvalIn(said)
      ? {
          kind: "unanswered",
          cause: "it asked for approval and waited",
          reason: "approval asked",
        }
      : {
          kind: "unanswered",
          cause: `it did not finish in ${seconds} seconds`,
          reason: "could not reach Google",
        };
  if (exitCode === null)
    return {
      kind: "unanswered",
      cause: "it did not start, or did not end cleanly",
      reason: "unreadable reply",
    };
  return { kind: "ended", exitCode, stdout, said };
}

export function programAt(
  path: string,
  run: RunProgram,
  computer: Computer,
): Program {
  return async (...args) =>
    replyOf(
      await run({
        path,
        args,
        environment: programEnvironment(computer),
        timeLimitMilliseconds: computer.timeLimitMilliseconds,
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

export function readAt(value: unknown, key: string): unknown {
  return typeof value === "object" &&
    value !== null &&
    Object.hasOwn(value, key)
    ? Reflect.get(value, key)
    : undefined;
}

type Step = "its version" | "about its login" | "for one message";

export function refusal(reply: Reply, step: Step): Answer {
  const asked = `When asked ${step},`;
  if (reply.kind === "unanswered") return stopped(`${asked} ${reply.cause}`);
  if (approvalIn(reply.said)) return stopped(`${asked} it asked for approval`);
  return stopped(
    reply.exitCode === 0
      ? `${asked} it gave a reply this check cannot read`
      : `${asked} it refused or failed`,
  );
}
