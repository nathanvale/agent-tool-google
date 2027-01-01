import { join } from "node:path";
import { readRootedFile } from "agent-cli-kernel/rooted-file";
import {
  checkSaveMailSettings,
  runSaveMail,
  saveMailAccess,
  saveMailServices,
} from "./save-mail.ts";
import type { SaveMailSettings } from "./save-mail-types.ts";
import { strictText } from "./strict-text.ts";

export type GoogleScriptFiles = {
  readonly codeJs: string;
  readonly manifestJson: string;
  readonly access: readonly string[];
};

const maxSourceBytes = 262_144;
const transpiler = new Bun.Transpiler({ loader: "ts" });

function encodeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function readSaveMailSource(): string {
  const file = join(import.meta.dir, "save-mail.ts");
  const read = readRootedFile(import.meta.dir, file, maxSourceBytes);
  if (read.kind !== "read")
    throw new Error("Could not read save-mail.ts source.");
  return strictText(read.bytes);
}

export function buildSaveMail(settings: SaveMailSettings): GoogleScriptFiles {
  checkSaveMailSettings(settings);
  const source = readSaveMailSource();
  const body = transpiler
    .transformSync(source)
    .replace(/^export /gm, "")
    .trimEnd();
  const embeddedSettings = encodeJsonForScript({
    search: settings.search,
    folder: settings.folder,
    days: settings.days,
  });
  const entry = [
    `const saveMailSettings = ${embeddedSettings};`,
    "",
    "function saveMail() {",
    `  return ${runSaveMail.name}({`,
    "    gmail: Gmail,",
    "    drive: Drive,",
    "    utilities: Utilities,",
    "    properties: PropertiesService.getScriptProperties(),",
    "    lock: LockService.getScriptLock(),",
    "    clock: { now: () => Date.now() },",
    "    settings: saveMailSettings,",
    "  });",
    "}",
  ].join("\n");
  const manifest = {
    runtimeVersion: "V8",
    exceptionLogging: "NONE",
    oauthScopes: [...saveMailAccess],
    dependencies: {
      enabledAdvancedServices: saveMailServices.map((service) => ({
        userSymbol: service.userSymbol,
        version: service.version,
        serviceId: service.serviceId,
      })),
    },
  };
  return {
    codeJs: `${body}\n\n${entry}\n`,
    manifestJson: `${JSON.stringify(manifest, null, 2)}\n`,
    access: [...saveMailAccess],
  };
}
