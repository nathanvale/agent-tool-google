import { isAbsolute, join } from "node:path";
import { readRootedFile } from "agent-cli-kernel/rooted-file";
import { xdgBaseFolder } from "agent-cli-kernel/xdg-base";

export type Account = {
  readonly address: string;
  readonly gogClient: string;
  readonly gogProgram: string;
};

const limitBytes = 65_536;
const addressShape = /^[^\s@]+@[^\s@]+$/;
const clientShape = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function parsed(bytes: Uint8Array): unknown {
  try {
    return Bun.TOML.parse(bytes);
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

type Environment = Readonly<Record<string, string | undefined>>;

type SettingsFolder =
  | { readonly kind: "folder"; readonly path: string }
  | { readonly kind: "relative" }
  | { readonly kind: "unknown" };

export const settingsVariable = "AGENT_TOOL_GOOGLE_CONFIG_HOME";

export function settingsFolder(environment: Environment): SettingsFolder {
  const chosen = environment[settingsVariable] ?? "";
  if (chosen !== "")
    return isAbsolute(chosen)
      ? { kind: "folder", path: chosen }
      : { kind: "relative" };
  const base = xdgBaseFolder(environment, "config");
  return base === undefined
    ? { kind: "unknown" }
    : { kind: "folder", path: join(base, "agent-tool-google") };
}

export function readAccount(folder: string): Account | undefined {
  const file = join(folder, "account.toml");
  const read = readRootedFile(folder, file, limitBytes);
  if (read.kind !== "read") return undefined;
  const settings = parsed(read.bytes);
  const address = readAt(settings, "address");
  const gogClient = readAt(settings, "gog_client");
  const gogProgram = readAt(settings, "gog_program") ?? "gog";
  if (
    typeof address !== "string" ||
    !addressShape.test(address) ||
    typeof gogClient !== "string" ||
    !clientShape.test(gogClient) ||
    typeof gogProgram !== "string"
  )
    return undefined;
  return { address: address.toLowerCase(), gogClient, gogProgram };
}
