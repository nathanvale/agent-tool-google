import { join } from "node:path";
import {
  command,
  commonCauses,
  emptyInput,
  station,
  stationDefaults,
  unchangedEffects,
} from "agent-cli-kernel";
import { readRootedFile } from "agent-cli-kernel/rooted-file";
import {
  readSettings,
  settingsFolder,
  settingsVariable,
} from "../shared/account.ts";
import { readAt } from "../shared/program.ts";
import { buildSaveMail } from "./build-script.ts";
import { saveMailAccess } from "./save-mail.ts";
import type { SaveMailSettings } from "./save-mail-types.ts";
import { accessWords, scriptNames } from "./script-access.ts";

const identity = "agent-tool-google.script-prepare";
const works = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const failed = "DOMAIN_PRECONDITION_UNMET" satisfies keyof typeof commonCauses;
const limitBytes = 65_536;
const failedRepair =
  "Fix the settings file named in the message, then run script prepare again.";

type Environment = Readonly<Record<string, string | undefined>>;

type ReadSettingsResult =
  | { readonly ok: true; readonly settings: SaveMailSettings }
  | { readonly ok: false; readonly message: string };

function parseSaveMailSettings(raw: unknown): SaveMailSettings | undefined {
  const search = readAt(raw, "search");
  const folder = readAt(raw, "folder");
  const days = readAt(raw, "days");
  if (
    typeof search !== "string" ||
    search.trim() === "" ||
    typeof folder !== "string" ||
    folder.trim() === "" ||
    typeof days !== "number" ||
    !Number.isSafeInteger(days) ||
    days < 1 ||
    days > 365
  )
    return undefined;
  return { search, folder, days };
}

function readSaveMailSettings(environment: Environment): ReadSettingsResult {
  const folder = settingsFolder(environment);
  if (folder.kind === "relative")
    return {
      ok: false,
      message: `${settingsVariable} must be a full path.`,
    };
  if (folder.kind === "unknown")
    return {
      ok: false,
      message: `Cannot find the settings folder. Set HOME or ${settingsVariable} to a full path.`,
    };
  const file = join(folder.path, "scripts", "save-mail.toml");
  const read = readRootedFile(folder.path, file, limitBytes);
  if (read.kind === "missing")
    return {
      ok: false,
      message: `Settings file not found: ${file}. Copy save-mail.example.toml there and fill it in.`,
    };
  if (read.kind === "refused")
    return {
      ok: false,
      message: `Settings file refused: ${file} (${read.reason}). Replace it with a regular TOML file.`,
    };
  const settings = parseSaveMailSettings(readSettings(read.bytes));
  if (settings === undefined)
    return {
      ok: false,
      message: `Settings file is invalid: ${file}. Set non-empty search and folder strings and whole-number days from 1 to 365.`,
    };
  return { ok: true, settings };
}

function plainLines(data: unknown): string[] {
  if (typeof data !== "object" || data === null) return [];
  const lines: string[] = [];
  const access: unknown = Reflect.get(data, "access");
  if (Array.isArray(access))
    for (const line of access) if (typeof line === "string") lines.push(line);
  const settings: unknown = Reflect.get(data, "settings");
  if (typeof settings === "object" && settings !== null) {
    const search = readAt(settings, "search");
    const folder = readAt(settings, "folder");
    const days = readAt(settings, "days");
    if (
      typeof search === "string" &&
      typeof folder === "string" &&
      typeof days === "number"
    ) {
      lines.push("Settings:");
      lines.push(`  search: ${search}`);
      lines.push(`  folder: ${folder}`);
      lines.push(`  days: ${String(days)}`);
    }
  }
  return lines;
}

type ScriptPrepareOptions = {
  readonly environment: Environment;
};

export function scriptPrepare(options: ScriptPrepareOptions) {
  return command({
    identity,
    route: ["script", "prepare"],
    summary:
      "Read a Google script's settings, build Code.js and appsscript.json, and list its accesses and settings.",
    input: {
      ...emptyInput,
      arguments: [
        {
          name: "name",
          summary: `The Google script to prepare (${scriptNames.join(", ")}).`,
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
    plain: (envelope) => plainLines(envelope.result.data),
    stations: [
      station(commonCauses, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: works,
        trigger: "The Google script was built from its settings.",
        repairAction: null,
        guidance: { next: { kind: "done" } },
        independentObservable: `${identity}:works`,
      }),
      station(commonCauses, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: failed,
        trigger: "The settings file did not meet the preconditions.",
        repairAction: failedRepair,
        guidance: { next: { kind: "instruction", text: failedRepair } },
        independentObservable: `${identity}:failed`,
      }),
    ],
    run: (_input, context) => {
      const settingsResult = readSaveMailSettings(options.environment);
      if (!settingsResult.ok)
        return context.result(
          { commandIdentity: identity, causeCode: failed },
          {
            message: settingsResult.message,
            data: null,
            effects: unchangedEffects,
          },
        );
      const built = buildSaveMail(settingsResult.settings);
      return context.result(
        { commandIdentity: identity, causeCode: works },
        {
          message: "save-mail: prepared.",
          data: {
            script: "save-mail",
            access: saveMailAccess.map(accessWords),
            settings: {
              search: settingsResult.settings.search,
              folder: settingsResult.settings.folder,
              days: settingsResult.settings.days,
            },
            files: {
              codeJs: built.codeJs,
              manifestJson: built.manifestJson,
            },
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
