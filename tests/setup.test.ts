import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { readAt } from "../src/shared/program.ts";
import { madeUpComputer, writeProgram } from "./support/programs.ts";

setDefaultTimeout(60_000);

const repository = resolve(import.meta.dir, "..");
const miseFile = join(repository, ".config", "mise.toml");
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true });
});

function newComputer() {
  const computer = madeUpComputer();
  homes.push(computer.home);
  return computer;
}

function run(
  command: readonly string[],
  cwd: string,
  env: Record<string, string>,
) {
  const ran = Bun.spawnSync([...command], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 50_000,
    killSignal: "SIGKILL",
  });
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
  };
}

const goodDownload = "printf 'made-up gwscli' > \"$part\"";

function setup({
  curl = goodDownload,
  gog = 0,
  packages = 0,
  uname = "Darwin arm64",
  existing,
  executable = true,
}: {
  curl?: string;
  gog?: number;
  packages?: number;
  uname?: string;
  existing?: string;
  executable?: boolean;
} = {}) {
  const { home, environment } = newComputer();
  const programs = join(home, "programs");
  const calls = join(home, "calls");
  writeFileSync(calls, "");
  writeProgram(join(programs, "uname"), `echo "${uname}"`);
  writeProgram(
    join(programs, "mise"),
    `echo "mise $*" >> "${calls}"
case "$*" in
  *gogcli*) exit ${String(gog)} ;;
  exec*) exit ${String(packages)} ;;
esac`,
  );
  writeProgram(
    join(programs, "curl"),
    `for last in "$@"; do :; done
echo "curl $last" >> "${calls}"
while [ "$1" != --output ]; do shift; done
part=$2
${curl}`,
  );
  const folder = join(home, ".local", "bin");
  const program = join(folder, "gwscli");
  if (existing !== undefined) {
    if (executable) writeProgram(program, existing);
    else {
      mkdirSync(folder, { recursive: true });
      writeFileSync(program, existing, { mode: 0o644 });
    }
  }
  const script = join(home, "setup");
  const tasks = readAt(Bun.TOML.parse(readFileSync(miseFile, "utf8")), "tasks");
  const text = readAt(readAt(tasks, "setup"), "run");
  if (typeof text !== "string")
    throw new Error(`${miseFile} has no setup script to run.`);
  writeFileSync(script, text.trimStart(), { mode: 0o755 });
  const { exitCode, stderr } = run([script], home, environment);
  return {
    exitCode,
    said: stderr.split("\n").find((line) => line.startsWith("Not installed:")),
    calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
    files: existsSync(folder) ? readdirSync(folder) : [],
    program: existsSync(program) ? readFileSync(program, "utf8") : undefined,
    runs: Bun.which("gwscli", { PATH: folder }) !== null,
  };
}

const notInstalled = (names: string) =>
  `Not installed: ${names}. Repair: read the lines above, then run mise run setup again.`;
const miseCalls = [
  "mise install bun",
  "mise exec -- bun install --frozen-lockfile",
  "mise install github:openclaw/gogcli",
];
const download =
  "curl https://dl.google.com/workspace-cli/macos_silicon/gwscli";
const installed = {
  files: ["gwscli"],
  program: "made-up gwscli",
  runs: true,
};
const absent = { files: [], program: undefined, runs: false };

test("setup installs the packages, gog and gwscli", () => {
  expect(setup()).toEqual({
    exitCode: 0,
    said: undefined,
    calls: [...miseCalls, download],
    ...installed,
  });
});

test("setup still installs the rest when one part fails, and names that part", () => {
  expect(setup({ gog: 1 })).toEqual({
    exitCode: 1,
    said: notInstalled("gog"),
    calls: [...miseCalls, download],
    ...installed,
  });
  expect(setup({ packages: 1 })).toEqual({
    exitCode: 1,
    said: notInstalled("packages"),
    calls: [...miseCalls, download],
    ...installed,
  });
});

test.each([
  ["cut short", 'printf half > "$part"; exit 18'],
  ["empty", "exit 0"],
])(
  "a download that is %s leaves no file, and gog is still installed",
  (_name, curl) => {
    expect(setup({ curl })).toEqual({
      exitCode: 1,
      said: notInstalled("gwscli"),
      calls: [...miseCalls, download],
      ...absent,
    });
  },
);

test("setup leaves a gwscli that is there alone", () => {
  expect(setup({ existing: "exit 0" })).toEqual({
    exitCode: 0,
    said: undefined,
    calls: miseCalls,
    files: ["gwscli"],
    program: "#!/bin/sh\nexit 0\n",
    runs: true,
  });
});

test("setup replaces an existing gwscli that is not executable", () => {
  expect(setup({ existing: "not executable", executable: false })).toEqual({
    exitCode: 0,
    said: undefined,
    calls: [...miseCalls, download],
    ...installed,
  });
});

test("setup downloads nothing on a computer whose download it does not know", () => {
  expect(setup({ uname: "Linux x86_64" })).toEqual({
    exitCode: 1,
    said: notInstalled("gwscli"),
    calls: miseCalls,
    ...absent,
  });
});

function realMise(): string {
  const path = Bun.which("mise");
  if (path === null)
    throw new Error(
      "mise is not on PATH, so this test cannot run the task the way a person does. Repair: install mise, then run bun test tests/setup.test.ts.",
    );
  return path;
}

test("mise run google:check works from another folder with gog missing, and exits 0 or 1", () => {
  const computer = newComputer();
  const { home } = computer;
  computer.install("gwscli", {}, { path: join(home, ".local/bin/gwscli") });
  const pinned = readAt(
    readAt(
      Bun.TOML.parse(readFileSync(join(repository, "mise.toml"), "utf8")),
      "tools",
    ),
    "bun",
  );
  const bunFolder = join(home, "mise-data/installs/bun", String(pinned), "bin");
  mkdirSync(bunFolder, { recursive: true });
  symlinkSync(process.execPath, join(bunFolder, "bun"));
  const mise = realMise();
  const check = (...args: readonly string[]) => {
    const { exitCode, stdout, stderr } = run(
      [mise, "-C", repository, "run", "google:check", ...args],
      home,
      {
        ...computer.environment,
        MISE_DATA_DIR: join(home, "mise-data"),
        MISE_CONFIG_DIR: join(home, "mise-config"),
        MISE_SYSTEM_CONFIG_DIR: join(home, "mise-system"),
        MISE_STATE_DIR: join(home, "mise-state"),
        MISE_CACHE_DIR: join(home, "mise-cache"),
        MISE_TRUSTED_CONFIG_PATHS: repository,
        MISE_OFFLINE: "true",
      },
    );
    return { exitCode, printed: `${stdout}${stderr}` };
  };
  const works = "gwscli 1.0.6.1026726559: works for mail.";
  const missing = "gog: not installed. Run mise run setup.";

  const one = check("gwscli");
  expect(one.exitCode, one.printed).toBe(0);
  expect(one.printed).toContain(works);
  const both = check();
  expect(both.exitCode, both.printed).toBe(1);
  expect(both.printed).toContain(`${works} ${missing}`);
  const help = check("--help");
  expect(help.exitCode, help.printed).toBe(0);
  expect(help.printed).toContain("From 1 February 2027 the gog check");
});
