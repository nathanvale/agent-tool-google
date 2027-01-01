import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  command,
  commonCauses,
  emptyInput,
  station,
  stationDefaults,
  unchangedEffects,
} from "agent-cli-kernel";
import { readRootedFile, writeRootedFile } from "agent-cli-kernel/rooted-file";
import { settingsFolder, settingsVariable } from "../shared/account.ts";
import { readAt } from "../shared/program.ts";
import { buildSaveMail } from "./build-script.ts";
import type { SaveMailSettings } from "./save-mail-types.ts";
import { accessWords, readScriptAccess, scriptNames } from "./script-access.ts";

const identity = "agent-tool-google.script-prepare";
const works = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const failed = "DOMAIN_PRECONDITION_UNMET" satisfies keyof typeof commonCauses;
const limitBytes = 65_536;
const failedRepair =
  "Fix the settings file or target folder named in the message, then run script prepare again.";
const encoder = new TextEncoder();

type Environment = Readonly<Record<string, string | undefined>>;

type ReadSettingsResult =
  | { readonly ok: true; readonly settings: SaveMailSettings }
  | { readonly ok: false; readonly message: string };

type EmptyFolderResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly message: string };

function parseToml(bytes: Uint8Array): unknown {
  try {
    return Bun.TOML.parse(bytes);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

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
  const settings = parseSaveMailSettings(parseToml(read.bytes));
  if (settings === undefined)
    return {
      ok: false,
      message: `Settings file is invalid: ${file}. Set non-empty search and folder strings and whole-number days from 1 to 365.`,
    };
  return { ok: true, settings };
}

function errorCode(error: unknown): string | undefined {
  const code: unknown = Reflect.get(Object(error), "code");
  return typeof code === "string" ? code : undefined;
}

function verifyEmptyFolder(target: string): EmptyFolderResult {
  try {
    const stat = lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      return {
        ok: false,
        message: `Target folder must be a real directory: ${target}. Pass an existing empty folder.`,
      };
    const resolved = realpathSync(target);
    if (readdirSync(resolved).length !== 0)
      return {
        ok: false,
        message: `Target folder must be empty: ${resolved}. Pass an empty folder.`,
      };
    return { ok: true, path: resolved };
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR")
      return {
        ok: false,
        message: `Target folder does not exist: ${target}. Create an empty folder and try again.`,
      };
    throw error;
  }
}

function writePreparedFile(
  root: string,
  name: string,
  text: string,
): string | undefined {
  const target = join(root, name);
  const written = writeRootedFile(root, target, encoder.encode(text), {
    createOnly: true,
  });
  if (written.kind === "written") return undefined;
  return `Could not write ${name} in ${root} (${written.kind}).`;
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
  const builtFolder = readAt(data, "folder");
  if (typeof builtFolder === "string")
    lines.push(`Built code: ${join(builtFolder, "Code.js")}`);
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
      "Read a Google script's settings, build Code.js and appsscript.json into an empty folder, and list its accesses and settings.",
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
        {
          name: "folder",
          summary:
            "An existing empty folder to write Code.js and appsscript.json into.",
          required: true,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 4096,
            choices: null,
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
        trigger:
          "The Google script was built and written into the empty folder.",
        repairAction: null,
        guidance: { next: { kind: "done" } },
        independentObservable: `${identity}:works`,
      }),
      station(commonCauses, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: failed,
        trigger:
          "The settings file or target folder did not meet the preconditions.",
        repairAction: failedRepair,
        guidance: { next: { kind: "instruction", text: failedRepair } },
        independentObservable: `${identity}:failed`,
      }),
    ],
    run: (input, context) => {
      const folderCheck = verifyEmptyFolder(input.folder);
      if (!folderCheck.ok)
        return context.result(
          { commandIdentity: identity, causeCode: failed },
          {
            message: folderCheck.message,
            data: null,
            effects: unchangedEffects,
          },
        );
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
      const scopes = readScriptAccess(built.manifestJson);
      if (scopes === null)
        return context.result(
          { commandIdentity: identity, causeCode: failed },
          {
            message: "appsscript.json is missing required fields or scopes.",
            data: null,
            effects: unchangedEffects,
          },
        );
      const writeError =
        writePreparedFile(folderCheck.path, "Code.js", built.codeJs) ??
        writePreparedFile(
          folderCheck.path,
          "appsscript.json",
          built.manifestJson,
        );
      if (writeError !== undefined)
        return context.result(
          { commandIdentity: identity, causeCode: failed },
          {
            message: writeError,
            data: null,
            effects: unchangedEffects,
          },
        );
      return context.result(
        { commandIdentity: identity, causeCode: works },
        {
          message: `save-mail: prepared in ${folderCheck.path}.`,
          data: {
            script: "save-mail",
            folder: folderCheck.path,
            files: ["Code.js", "appsscript.json"],
            access: scopes.map(accessWords),
            settings: {
              search: settingsResult.settings.search,
              folder: settingsResult.settings.folder,
              days: settingsResult.settings.days,
            },
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
