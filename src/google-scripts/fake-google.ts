import type { SaveMailRun } from "./save-mail-types.ts";
import { strictText } from "./strict-text.ts";

type FakeRawMessage = {
  readonly id: string;
  readonly internalDateMs: number;
  readonly rawBytes: Uint8Array;
  readonly rawFormat?: "base64url" | "signed-bytes";
  readonly failTimes?: number;
};

type FakeDriveFile = {
  id: string;
  name: string;
  mimeType: string;
  parents: readonly string[];
  appProperties?: Readonly<Record<string, string>>;
  bytes: Uint8Array;
  trashed: boolean;
  updates: number;
};

type FakeGoogleOptions = {
  readonly messages?: readonly FakeRawMessage[];
  readonly files?: readonly Omit<FakeDriveFile, "updates">[];
  readonly properties?: Readonly<Record<string, string>>;
  readonly lockHeld?: boolean;
  readonly nowMs?: number;
  readonly gmailPageSize?: number;
  readonly drivePageSize?: number;
  readonly onGetMessage?: (id: string) => void;
  readonly overrideGmailList?: (params: {
    readonly q: string;
    readonly maxResults: number;
    readonly pageToken?: string;
  }) => unknown;
  readonly emptyDriveListHasFiles?: boolean;
  readonly overrideDriveList?: () => unknown;
};

const utf8Encoder = new TextEncoder();

function toSignedBytes(bytes: Uint8Array): number[] {
  const result: number[] = [];
  for (const byte of bytes) result.push(byte > 127 ? byte - 256 : byte);
  return result;
}

function fromSignedBytes(bytes: readonly number[]): Uint8Array {
  const result = new Uint8Array(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) {
    const value = bytes[index];
    if (value !== undefined) result[index] = value & 0xff;
  }
  return result;
}

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function decodeBase64Url(encoded: string): number[] {
  const padded = encoded.replaceAll("-", "+").replaceAll("_", "/");
  const remainder = padded.length % 4;
  const full = remainder === 0 ? padded : padded + "=".repeat(4 - remainder);
  const raw = Buffer.from(full, "base64");
  return toSignedBytes(
    new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
  );
}

function blobBytes(
  blob: Parameters<SaveMailRun["drive"]["Files"]["create"]>[1] | null,
): Uint8Array {
  if (blob === undefined || blob === null || blob.getBytes === undefined)
    return new Uint8Array(0);
  return fromSignedBytes(blob.getBytes());
}

function matchDriveQuery(file: FakeDriveFile, q: string): boolean {
  if (q.includes("trashed = false") && file.trashed) return false;
  const folderMatch = /'([^']+)' in parents/.exec(q);
  if (folderMatch !== null) {
    const parentId = folderMatch[1];
    if (parentId === undefined || !file.parents.includes(parentId))
      return false;
  }
  if (
    q.includes("mimeType = 'application/vnd.google-apps.folder'") &&
    file.mimeType !== "application/vnd.google-apps.folder"
  )
    return false;
  return true;
}

function parsePageIndex(token: string | undefined): number {
  if (token === undefined) return 0;
  const parsed = Number.parseInt(token, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function pickDriveFileFields(
  file: FakeDriveFile,
  requested: ReadonlySet<string>,
): Record<string, unknown> {
  return {
    ...(requested.has("id") ? { id: file.id } : {}),
    ...(requested.has("name") ? { name: file.name } : {}),
    ...(requested.has("mimeType") ? { mimeType: file.mimeType } : {}),
    ...(requested.has("trashed") ? { trashed: file.trashed } : {}),
    ...(requested.has("appProperties") && file.appProperties !== undefined
      ? { appProperties: { ...file.appProperties } }
      : {}),
  };
}

function projectDriveListReply(
  fields: string,
  slice: readonly FakeDriveFile[],
  nextPageToken: string | undefined,
  emptyHasFiles: boolean,
): Record<string, unknown> {
  const filesMatch = /files\(([^)]*)\)/.exec(fields);
  const fileFields = new Set(
    (filesMatch?.[1] ?? "")
      .split(",")
      .map((field) => field.trim())
      .filter((field) => field.length > 0),
  );
  const topFields = new Set(
    fields
      .replace(/files\([^)]*\)/g, "files")
      .split(",")
      .map((field) => field.trim())
      .filter((field) => field.length > 0),
  );
  return {
    ...(topFields.has("kind") ? { kind: "drive#fileList" } : {}),
    ...(topFields.has("files") && (slice.length > 0 || emptyHasFiles)
      ? { files: slice.map((file) => pickDriveFileFields(file, fileFields)) }
      : {}),
    ...(topFields.has("nextPageToken") && nextPageToken !== undefined
      ? { nextPageToken }
      : {}),
  };
}

type FakeGoogle = {
  readonly gmail: SaveMailRun["gmail"];
  readonly drive: SaveMailRun["drive"];
  readonly utilities: SaveMailRun["utilities"];
  readonly properties: SaveMailRun["properties"];
  readonly lock: SaveMailRun["lock"];
  readonly clock: SaveMailRun["clock"];
  readonly advanceClock: (milliseconds: number) => void;
  readonly readLastRunMark: (folderId: string) => unknown;
  readonly filesInFolder: (folderId: string) => readonly FakeDriveFile[];
  readonly vmGlobals: () => Record<string, unknown>;
  readonly state: {
    readonly files: FakeDriveFile[];
    readonly properties: Map<string, string>;
    readonly gmailQueries: string[];
    readonly lockStats: { acquired: number; released: number };
  };
};

export function fakeGoogle(options: FakeGoogleOptions = {}): FakeGoogle {
  const files: FakeDriveFile[] = (options.files ?? []).map((file) => ({
    ...file,
    updates: 0,
  }));
  const propertyMap = new Map<string, string>(
    Object.entries(options.properties ?? {}),
  );
  const messageMap = new Map<string, FakeRawMessage>();
  const remainingFailures = new Map<string, number>();
  for (const message of options.messages ?? []) {
    messageMap.set(message.id, message);
    if (message.failTimes !== undefined && message.failTimes > 0)
      remainingFailures.set(message.id, message.failTimes);
  }
  const messageList = [...(options.messages ?? [])];
  const gmailQueries: string[] = [];
  const lockStats = { acquired: 0, released: 0 };
  let lockHeld = options.lockHeld ?? false;
  let nowMs = options.nowMs ?? Date.parse("2026-12-20T12:00:00Z");
  let nextId = files.length + 1;

  const gmail: SaveMailRun["gmail"] = {
    Users: {
      Messages: {
        list: (_userId, params) => {
          gmailQueries.push(params.q);
          if (options.overrideGmailList !== undefined)
            return options.overrideGmailList(params);
          const pageSize = Math.min(
            params.maxResults,
            options.gmailPageSize ?? 500,
          );
          const start = parsePageIndex(params.pageToken);
          const slice = messageList.slice(start, start + pageSize);
          const next = start + slice.length;
          if (slice.length === 0 && start === 0)
            return { resultSizeEstimate: 0 };
          return {
            messages: slice.map((item) => ({ id: item.id })),
            resultSizeEstimate: messageList.length,
            ...(next < messageList.length
              ? { nextPageToken: String(next) }
              : {}),
          };
        },
        get: (_userId, id) => {
          options.onGetMessage?.(id);
          const failures = remainingFailures.get(id) ?? 0;
          if (failures > 0) {
            remainingFailures.set(id, failures - 1);
            throw new Error("Simulated Gmail get failure");
          }
          const found = messageMap.get(id);
          if (found === undefined) throw new Error("Message not found");
          return {
            id: found.id,
            internalDate: String(found.internalDateMs),
            raw:
              found.rawFormat === "signed-bytes"
                ? toSignedBytes(found.rawBytes)
                : toBase64Url(found.rawBytes),
          };
        },
      },
    },
  };

  const drive: SaveMailRun["drive"] = {
    Files: {
      list: (params) => {
        if (options.overrideDriveList !== undefined)
          return options.overrideDriveList();
        const matching = files.filter((file) =>
          matchDriveQuery(file, params.q),
        );
        const pageSize = Math.min(
          params.pageSize,
          options.drivePageSize ?? 1_000,
        );
        const start = parsePageIndex(params.pageToken);
        const slice = matching.slice(start, start + pageSize);
        const next = start + slice.length;
        return projectDriveListReply(
          params.fields,
          slice,
          next < matching.length ? String(next) : undefined,
          options.emptyDriveListHasFiles ?? true,
        );
      },
      create: (resource, mediaData) => {
        if (mediaData === undefined)
          throw new Error("Drive.Files.create requires mediaData or null.");
        const id = `drive-file-${nextId}`;
        nextId += 1;
        files.push({
          id,
          name: resource.name,
          mimeType: resource.mimeType ?? "application/octet-stream",
          parents: resource.parents ? [...resource.parents] : [],
          ...(resource.appProperties !== undefined
            ? { appProperties: { ...resource.appProperties } }
            : {}),
          bytes: blobBytes(mediaData),
          trashed: false,
          updates: 0,
        });
        return { id };
      },
      update: (resource, fileId, mediaData) => {
        const target = files.find((file) => file.id === fileId);
        if (target === undefined) throw new Error("Drive file not found");
        if (resource.name !== undefined) target.name = resource.name;
        if (resource.trashed !== undefined) target.trashed = resource.trashed;
        if (mediaData !== null) target.bytes = blobBytes(mediaData);
        target.updates += 1;
        return { id: target.id };
      },
    },
  };

  const utilities: SaveMailRun["utilities"] = {
    base64DecodeWebSafe: (encoded) => decodeBase64Url(encoded),
    newBlob: (data) => {
      const signed =
        typeof data === "string"
          ? toSignedBytes(utf8Encoder.encode(data))
          : [...data];
      return { getBytes: () => signed };
    },
  };

  const properties: SaveMailRun["properties"] = {
    getProperty: (key) => propertyMap.get(key) ?? null,
    setProperty: (key, value) => {
      propertyMap.set(key, value);
    },
  };

  const lock: SaveMailRun["lock"] = {
    tryLock: () => {
      if (lockHeld) return false;
      lockHeld = true;
      lockStats.acquired += 1;
      return true;
    },
    releaseLock: () => {
      lockHeld = false;
      lockStats.released += 1;
    },
  };

  const clock: SaveMailRun["clock"] = {
    now: () => nowMs,
  };

  return {
    gmail,
    drive,
    utilities,
    properties,
    lock,
    clock,
    advanceClock: (milliseconds) => {
      nowMs += milliseconds;
    },
    readLastRunMark: (folderId) => {
      const markFile = files.find(
        (file) =>
          file.parents.includes(folderId) &&
          !file.trashed &&
          file.name === "last-run.json",
      );
      if (markFile === undefined) return undefined;
      const parsed: unknown = JSON.parse(strictText(markFile.bytes));
      return parsed;
    },
    filesInFolder: (folderId) =>
      files.filter((file) => file.parents.includes(folderId)),
    vmGlobals: () => ({
      Gmail: gmail,
      Drive: drive,
      Utilities: utilities,
      PropertiesService: { getScriptProperties: () => properties },
      LockService: { getScriptLock: () => lock },
    }),
    state: {
      files,
      properties: propertyMap,
      gmailQueries,
      lockStats,
    },
  };
}
