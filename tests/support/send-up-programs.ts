import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { writeProgram } from "./programs.ts";
import { testFolder } from "./test-folder.ts";

const repository = resolve(import.meta.dir, "../..");
const sendUpScript = join(repository, "scripts", "script-send-up.sh");
const exampleSettings = join(repository, "save-mail.example.toml");

export const clientSecret = "CLIENT-SECRET-DO-NOT-PRINT-8821";
export const expectedScopes = [
  "https://www.googleapis.com/auth/script.projects",
  "https://www.googleapis.com/auth/userinfo.email",
];

type ClaspBehavior = {
  readonly login?: string;
  readonly create?: string;
  readonly push?: string;
};

type HarnessOptions = {
  readonly settings?: string | null;
  readonly clientFileContent?: string | null;
  readonly existingState?: string;
  readonly unwritableState?: boolean;
  readonly clasp?: ClaspBehavior;
  readonly checkFails?: boolean;
};

type TerminalPrompt =
  | { readonly kind: "line"; readonly value: string }
  | { readonly kind: "eof" };

type SignalTrigger = {
  readonly pattern: RegExp;
  readonly send: (childPid: number, shellPid: number) => void;
};

export function createSendUpRun(roots: string[], options: HarnessOptions = {}) {
  const root = testFolder("script-send-up-");
  roots.push(root);
  const programs = join(root, "programs");
  const configHome = join(root, "config");
  const stateHome = join(root, "state");
  const tmpRoot = join(root, "tmp");
  const logFile = join(root, "calls.log");
  const pushFilesLog = join(root, "push-files.log");
  const loginManifestCopy = join(root, "login-manifest.json");
  const loginFlagsLog = join(root, "login-flags.log");
  const clientFile = join(root, "client.json");

  mkdirSync(programs, { recursive: true });
  mkdirSync(join(configHome, "scripts"), { recursive: true });
  mkdirSync(stateHome, { recursive: true });
  mkdirSync(tmpRoot, { recursive: true });
  writeFileSync(logFile, "");

  if (options.settings !== null) {
    writeFileSync(
      join(configHome, "scripts", "save-mail.toml"),
      options.settings ?? readFileSync(exampleSettings, "utf8"),
    );
  }
  if (options.clientFileContent !== null) {
    writeFileSync(
      clientFile,
      options.clientFileContent ??
        JSON.stringify({
          installed: {
            client_id: "made-up-client.apps.googleusercontent.com",
            client_secret: clientSecret,
          },
        }),
    );
  }
  if (options.existingState !== undefined) {
    mkdirSync(join(stateHome, "scripts"), { recursive: true });
    writeFileSync(
      join(stateHome, "scripts", "save-mail.json"),
      options.existingState,
    );
  }
  if (options.unwritableState === true) {
    const scriptsState = join(stateHome, "scripts");
    mkdirSync(scriptsState, { recursive: true });
    chmodSync(scriptsState, 0o500);
  }

  writeProgram(join(programs, "open"), `echo "browser $*" >> "${logFile}"`);
  writeProgram(join(programs, "xdg-open"), `echo "browser $*" >> "${logFile}"`);

  const loginBody =
    options.clasp?.login ??
    `open "https://accounts.example.com/auth"
printf '%s\\n' "$*" > "${loginFlagsLog}"
if [ -f appsscript.json ]; then cp appsscript.json "${loginManifestCopy}"; fi
printf '{"tokens":{"default":{"access_token":"made-up"}}}\\n' > "$clasp_config_auth"`;

  const createBody =
    options.clasp?.create ??
    `printf '{"scriptId":"script_id_12345","files":["Code.js","appsscript.json"]}\\n'`;

  const pushBody =
    options.clasp?.push ??
    `ls -A | sort > "${pushFilesLog}"
printf '["Code.js","appsscript.json"]\\n'`;

  const fakeClasp = join(programs, "fake-clasp");
  writeProgram(
    fakeClasp,
    `cmd=$1
shift
echo "clasp $cmd $*" >> "${logFile}"
case "$cmd" in
  login)
${loginBody}
    ;;
  create-script)
${createBody}
    ;;
  push)
${pushBody}
    ;;
  *)
    echo "unexpected clasp command: $cmd" >&2
    exit 1
    ;;
esac`,
  );

  const checkOverride =
    options.checkFails === true
      ? `if [ "$1" = "run" ] && [ "$4" = "script" ] && [ "$5" = "check" ]; then
  echo "check failed on purpose" >&2
  exit 3
fi`
      : "";

  writeProgram(
    join(programs, "bun"),
    `echo "bun $*" >> "${logFile}"
${checkOverride}
if [ "$1" = "install" ]; then
  exit 0
fi
if [ "$1" = "--bun" ]; then
  shift
  shift
  exec "${fakeClasp}" "$@"
fi
exec "${process.execPath}" "$@"`,
  );

  const environment: Record<string, string> = {
    HOME: root,
    PATH: `${programs}:/usr/bin:/bin`,
    TMPDIR: tmpRoot,
    AGENT_TOOL_GOOGLE_CONFIG_HOME: configHome,
    AGENT_TOOL_GOOGLE_STATE_HOME: stateHome,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
  };

  return {
    clientFile,
    settingsFile: join(configHome, "scripts", "save-mail.toml"),
    stateFile: join(stateHome, "scripts", "save-mail.json"),
    environment,
    calls: () => readFileSync(logFile, "utf8").split("\n").filter(Boolean),
    pushFiles: () =>
      existsSync(pushFilesLog)
        ? readFileSync(pushFilesLog, "utf8").split("\n").filter(Boolean)
        : [],
    loginManifest: (): unknown =>
      existsSync(loginManifestCopy)
        ? JSON.parse(readFileSync(loginManifestCopy, "utf8"))
        : undefined,
    loginFlags: () =>
      existsSync(loginFlagsLog) ? readFileSync(loginFlagsLog, "utf8") : "",
    leftoverTmp: () => readdirSync(tmpRoot),
  };
}

export function runWithoutTerminal(
  args: readonly string[],
  environment: Record<string, string>,
) {
  const ran = Bun.spawnSync(["sh", sendUpScript, ...args], {
    cwd: repository,
    env: environment,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  return {
    exitCode: ran.exitCode,
    output: `${ran.stdout.toString()}${ran.stderr.toString()}`,
  };
}

export async function runInTerminal(
  args: readonly string[],
  environment: Record<string, string>,
  actions: {
    readonly onPrompt?: TerminalPrompt;
    readonly onSignal?: SignalTrigger;
  } = {},
) {
  const chunks: string[] = [];
  let promptSent = false;
  let outputBeforePrompt = "";
  let signalSent = false;
  let procPid: number | undefined;
  const decoder = new TextDecoder();
  const promptMarker = "Type yes to send this to your Google account:";
  const term = new Bun.Terminal({
    cols: 120,
    rows: 40,
    data(terminal, data) {
      const piece = decoder.decode(data, { stream: true });
      chunks.push(piece);
      const joined = chunks.join("");
      const promptIndex = joined.indexOf(promptMarker);
      if (!promptSent && promptIndex !== -1) {
        outputBeforePrompt = joined
          .slice(0, promptIndex)
          .replaceAll("\r\n", "\n");
        if (actions.onPrompt !== undefined) {
          promptSent = true;
          if (actions.onPrompt.kind === "eof") terminal.write("\x04");
          else terminal.write(`${actions.onPrompt.value}\n`);
        }
      }
      if (!signalSent && actions.onSignal !== undefined) {
        const match = actions.onSignal.pattern.exec(joined);
        if (match?.[1] !== undefined && procPid !== undefined) {
          signalSent = true;
          actions.onSignal.send(Number(match[1]), procPid);
        }
      }
    },
  });
  try {
    const proc = Bun.spawn(["sh", sendUpScript, ...args], {
      cwd: repository,
      env: environment,
      terminal: term,
    });
    procPid = proc.pid;
    const exitCode = await proc.exited;
    chunks.push(decoder.decode());
    return {
      exitCode,
      output: chunks.join("").replaceAll("\r\n", "\n"),
      outputBeforePrompt,
    };
  } finally {
    term.close();
  }
}
