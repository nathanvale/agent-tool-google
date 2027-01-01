import vm from "node:vm";
import {
  command,
  commonCauses,
  emptyInput,
  station,
  stationDefaults,
  unchangedEffects,
} from "agent-cli-kernel";
import { buildSaveMail, type GoogleScriptFiles } from "./build-script.ts";
import { fakeGoogle } from "./fake-google.ts";
import type { SaveMailSettings } from "./save-mail-types.ts";

const identity = "agent-tool-google.script-check";
const works = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const failed = "DOMAIN_PRECONDITION_UNMET" satisfies keyof typeof commonCauses;

const scriptNames = ["save-mail"] as const;
const failedRepair =
  "Fix the failing step in the Google script, then run mise run script:check again.";

const knownAccess = new Map<
  string,
  { readonly text: string; readonly careful: boolean }
>([
  [
    "https://www.googleapis.com/auth/gmail.readonly",
    {
      text: "Read all your mail. Cannot send, change or delete it.",
      careful: false,
    },
  ],
  [
    "https://www.googleapis.com/auth/drive.file",
    {
      text: "Make, change and delete files in Drive, but only files it made itself.",
      careful: true,
    },
  ],
]);

function describeAccess(scope: string): string {
  const known = knownAccess.get(scope);
  if (known === undefined) return `CAREFUL: Unknown access (${scope}).`;
  return known.careful ? `CAREFUL: ${known.text}` : known.text;
}

type ScriptCheckFailure = {
  readonly ok: false;
  readonly step: string;
  readonly reason: string;
};

type ScriptCheckOutcome =
  | { readonly ok: true; readonly accessLines: readonly string[] }
  | ScriptCheckFailure;

const dayMs = 86_400_000;
const checkStartMs = Date.parse("2026-12-20T12:00:00Z");
const checkPlanted = {
  subject: "CHECK-PLANTED-SUBJECT-4412",
  sender: "planted-sender-4412@example.com",
  search: "from:planted-sender-4412@example.com has:attachment",
} as const;

function sampleEmlBytes(): Uint8Array {
  const encoder = new TextEncoder();
  const head = encoder.encode(
    [
      `From: ${checkPlanted.sender}`,
      "To: owner@example.com",
      `Subject: ${checkPlanted.subject}`,
      'Content-Type: application/pdf; name="check.pdf"',
      "",
      "%PDF-1.4\n",
    ].join("\r\n"),
  );
  const allBytes = new Uint8Array(256);
  for (let byte = 0; byte < 256; byte += 1) allBytes[byte] = byte;
  const full = new Uint8Array(head.length + allBytes.length);
  full.set(head, 0);
  full.set(allBytes, head.length);
  return full;
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}

function parseManifestScopes(manifestJson: string): readonly string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestJson);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return null;
  if (
    Reflect.get(parsed, "runtimeVersion") !== "V8" ||
    Reflect.get(parsed, "exceptionLogging") !== "NONE"
  )
    return null;
  const scopes: unknown = Reflect.get(parsed, "oauthScopes");
  if (!Array.isArray(scopes) || scopes.length === 0) return null;
  const result: string[] = [];
  for (const item of scopes) {
    if (typeof item !== "string") return null;
    result.push(item);
  }
  return result;
}

function createSandbox(
  codeJs: string,
  fake: ReturnType<typeof fakeGoogle>,
): vm.Context | null {
  const sandbox = vm.createContext({
    ...fake.vmGlobals(),
    __clockNow: () => fake.clock.now(),
  });
  vm.runInContext(
    "((readNow) => { Date.now = () => readNow(); })(globalThis.__clockNow); delete globalThis.__clockNow;",
    sandbox,
    { timeout: 5_000 },
  );
  vm.runInContext(codeJs, sandbox, { timeout: 5_000 });
  return vm.runInContext("typeof saveMail === 'function'", sandbox, {
    timeout: 5_000,
  }) === true
    ? sandbox
    : null;
}

function failStep(step: string, reason: string): ScriptCheckFailure {
  return { ok: false, step, reason };
}

function loadSandbox(
  codeJs: string,
  fake: ReturnType<typeof fakeGoogle>,
): { readonly ok: true; readonly sandbox: vm.Context } | ScriptCheckFailure {
  try {
    const sandbox = createSandbox(codeJs, fake);
    if (sandbox === null)
      return failStep(
        "sandbox",
        "Code.js did not define a top-level saveMail function.",
      );
    return { ok: true, sandbox };
  } catch (error) {
    void error;
    return failStep("sandbox", "Code.js could not load in the sandbox.");
  }
}

function checkSaveStep(
  sandbox: vm.Context,
  fake: ReturnType<typeof fakeGoogle>,
  expectedBytes: Uint8Array,
): { readonly ok: true; readonly folderId: string } | ScriptCheckFailure {
  try {
    vm.runInContext("saveMail()", sandbox, { timeout: 5_000 });
  } catch (error) {
    void error;
    return failStep(
      "save-messages",
      "saveMail threw during the initial save run.",
    );
  }
  const folderId = fake.state.properties.get("saveMailFolderId");
  if (folderId === undefined)
    return failStep("save-messages", "No Drive folder ID was stored.");
  const savedEml = fake
    .filesInFolder(folderId)
    .find((file) => file.name === "check-msg-1.eml");
  if (savedEml === undefined || !bytesEqual(savedEml.bytes, expectedBytes))
    return failStep(
      "save-messages",
      "Saved .eml bytes did not match the input message.",
    );
  return { ok: true, folderId };
}

function checkBinStep(
  sandbox: vm.Context,
  fake: ReturnType<typeof fakeGoogle>,
  folderId: string,
): ScriptCheckOutcome | null {
  fake.state.files.push({
    id: "foreign-check-file",
    name: "keep-me.txt",
    mimeType: "text/plain",
    parents: [folderId],
    bytes: new TextEncoder().encode("keep"),
    trashed: false,
    updates: 0,
  });
  fake.advanceClock(61 * dayMs);
  try {
    vm.runInContext("saveMail()", sandbox, { timeout: 5_000 });
    vm.runInContext("saveMail()", sandbox, { timeout: 5_000 });
  } catch (error) {
    void error;
    return failStep("bin-old-files", "saveMail threw while binning old files.");
  }
  const matchingEml = fake
    .filesInFolder(folderId)
    .filter((file) => file.name === "check-msg-1.eml");
  const foreign = fake.state.files.find(
    (file) => file.id === "foreign-check-file",
  );
  if (
    matchingEml.length !== 1 ||
    matchingEml[0]?.trashed !== true ||
    foreign?.trashed !== false ||
    foreign?.updates !== 0
  )
    return failStep(
      "bin-old-files",
      "Old file binning or foreign-file protection did not hold.",
    );
  return null;
}

function verifyRunSteps(
  codeJs: string,
  accessLines: readonly string[],
): ScriptCheckOutcome {
  const expectedBytes = sampleEmlBytes();
  const fake = fakeGoogle({
    nowMs: checkStartMs,
    messages: [
      {
        id: "check-msg-1",
        internalDateMs: checkStartMs - dayMs,
        rawBytes: expectedBytes,
      },
    ],
  });
  const loaded = loadSandbox(codeJs, fake);
  if (!loaded.ok) return loaded;
  const saved = checkSaveStep(loaded.sandbox, fake, expectedBytes);
  if (!saved.ok) return saved;
  const binned = checkBinStep(loaded.sandbox, fake, saved.folderId);
  if (binned !== null) return binned;
  return { ok: true, accessLines };
}

function runSaveMailCheck(
  build: (settings: SaveMailSettings) => GoogleScriptFiles,
): ScriptCheckOutcome {
  let built: GoogleScriptFiles;
  try {
    built = build({
      search: checkPlanted.search,
      folder: "Saved Mail",
      days: 60,
    });
  } catch (error) {
    void error;
    return failStep("build", "Could not build Code.js and appsscript.json.");
  }
  const scopes = parseManifestScopes(built.manifestJson);
  if (scopes === null)
    return {
      ok: false,
      step: "manifest",
      reason: "appsscript.json is missing required fields or scopes.",
    };
  return verifyRunSteps(built.codeJs, scopes.map(describeAccess));
}

type ScriptCheckOptions = {
  readonly buildSaveMail?: (settings: SaveMailSettings) => GoogleScriptFiles;
};

export function scriptCheck(options: ScriptCheckOptions = {}) {
  const build = options.buildSaveMail ?? buildSaveMail;
  return command({
    identity,
    route: ["script", "check"],
    summary:
      "Run a Google script on made-up services in a fresh sandbox and list every access it asks for.",
    input: {
      ...emptyInput,
      arguments: [
        {
          name: "name",
          summary: `The Google script to check (${scriptNames.join(", ")}).`,
          required: true,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 64,
            choices: scriptNames,
            pattern: null,
          },
        },
      ],
    },
    capabilities: {},
    plain: (envelope) => {
      const data = envelope.result.data;
      if (typeof data !== "object" || data === null) return [];
      const access: unknown = Reflect.get(data, "access");
      if (!Array.isArray(access)) return [];
      const lines: string[] = [];
      for (const line of access) if (typeof line === "string") lines.push(line);
      return lines;
    },
    stations: [
      station(commonCauses, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: works,
        trigger: "The Google script passed its check on made-up services.",
        repairAction: null,
        guidance: { next: { kind: "done" } },
        independentObservable: `${identity}:works`,
      }),
      station(commonCauses, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: failed,
        trigger: "The Google script failed a check step on made-up services.",
        repairAction: failedRepair,
        guidance: { next: { kind: "instruction", text: failedRepair } },
        independentObservable: `${identity}:failed`,
      }),
    ],
    run: (_input, context) => {
      const outcome = runSaveMailCheck(build);
      if (!outcome.ok)
        return context.result(
          { commandIdentity: identity, causeCode: failed },
          {
            message: `save-mail: check failed at ${outcome.step}. ${outcome.reason}`,
            data: null,
            effects: unchangedEffects,
          },
        );
      return context.result(
        { commandIdentity: identity, causeCode: works },
        {
          message: "save-mail: check passed.",
          data: { script: "save-mail", access: outcome.accessLines },
          effects: unchangedEffects,
        },
      );
    },
  });
}
