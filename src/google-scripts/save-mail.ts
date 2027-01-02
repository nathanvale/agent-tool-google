import type {
  LastRunMark,
  SaveMailRun,
  SaveMailSettings,
} from "./save-mail-types.ts";

export const saveMailAccess = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/drive.file",
] as const;

export const saveMailServices = [
  { userSymbol: "Gmail", version: "v1", serviceId: "gmail" },
  { userSymbol: "Drive", version: "v3", serviceId: "drive" },
] as const;

const folderPropertyKey = "saveMailFolderId";
const folderMimeType = "application/vnd.google-apps.folder";
const dayMilliseconds = 86_400_000;
const runBudgetMilliseconds = 4 * 60 * 1_000;

function asObject(value: unknown): object | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value
    : null;
}

function readObjectField(value: unknown, key: string): unknown {
  const obj = asObject(value);
  return obj === null ? undefined : Reflect.get(obj, key);
}

function requireObject(value: unknown, step: string): object {
  const obj = asObject(value);
  if (obj === null)
    throw new Error(`Save mail failed at ${step}: expected an object reply.`);
  return obj;
}

function requireNonEmptyString(
  value: unknown,
  step: string,
  field: string,
): string {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`Save mail failed at ${step}: missing ${field}.`);
  return value;
}

function optionalNextPageToken(
  reply: object,
  step: string,
): string | undefined {
  const token: unknown = Reflect.get(reply, "nextPageToken");
  if (token === undefined || token === null || token === "") return undefined;
  if (typeof token !== "string")
    throw new Error(`Save mail failed at ${step}: invalid nextPageToken.`);
  return token;
}

function parseEpochMilliseconds(
  value: unknown,
  step: string,
  field: string,
): number {
  const parsed =
    typeof value === "string" && /^\d+$/.test(value)
      ? Number(value)
      : Number.NaN;
  if (!Number.isSafeInteger(parsed))
    throw new Error(`Save mail failed at ${step}: invalid ${field}.`);
  return parsed;
}

function parseStringProperties(value: unknown): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const obj = asObject(value);
  if (obj === null) return map;
  for (const [key, entry] of Object.entries(obj))
    if (typeof entry === "string") map.set(key, entry);
  return map;
}

export function checkSaveMailSettings(settings: SaveMailSettings): void {
  if (
    typeof settings.search !== "string" ||
    settings.search.trim() === "" ||
    typeof settings.folder !== "string" ||
    settings.folder.trim() === "" ||
    !Number.isSafeInteger(settings.days) ||
    settings.days < 1 ||
    settings.days > 365
  )
    throw new Error("Save mail failed at settings: invalid settings.");
}

type ListedDriveFile = {
  readonly id: string;
  readonly appProperties: ReadonlyMap<string, string>;
};

function parseDriveListReply(
  reply: unknown,
  step: string,
): {
  readonly files: readonly ListedDriveFile[];
  readonly nextPageToken: string | undefined;
} {
  const obj = requireObject(reply, step);
  const listed: unknown = Reflect.get(obj, "files");
  const rawFiles: unknown =
    listed === undefined && Reflect.get(obj, "kind") === "drive#fileList"
      ? []
      : listed;
  if (!Array.isArray(rawFiles))
    throw new Error(`Save mail failed at ${step}: missing files array.`);
  const files: ListedDriveFile[] = [];
  for (const entry of rawFiles) {
    const id = requireNonEmptyString(readObjectField(entry, "id"), step, "id");
    files.push({
      id,
      appProperties: parseStringProperties(
        readObjectField(entry, "appProperties"),
      ),
    });
  }
  return { files, nextPageToken: optionalNextPageToken(obj, step) };
}

function folderExists(drive: SaveMailRun["drive"], folderId: string): boolean {
  let pageToken: string | undefined;
  do {
    const reply = drive.Files.list({
      q: `mimeType = '${folderMimeType}' and trashed = false`,
      fields: "kind,nextPageToken,files(id)",
      pageSize: 100,
      ...(pageToken !== undefined ? { pageToken } : {}),
    });
    const page = parseDriveListReply(reply, "find-folder");
    if (page.files.some((file) => file.id === folderId)) return true;
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return false;
}

function findOrCreateFolder(
  drive: SaveMailRun["drive"],
  properties: SaveMailRun["properties"],
  folderName: string,
): string {
  const storedId = properties.getProperty(folderPropertyKey);
  if (storedId !== null && storedId !== "" && folderExists(drive, storedId))
    return storedId;
  const created = drive.Files.create(
    { name: folderName, mimeType: folderMimeType },
    null,
    { fields: "id" },
  );
  const folderId = requireNonEmptyString(
    readObjectField(created, "id"),
    "create-folder",
    "id",
  );
  properties.setProperty(folderPropertyKey, folderId);
  return folderId;
}

type SavedDriveMessage = {
  readonly fileId: string;
  readonly receivedAtMs: number;
};

type FolderInventory = {
  readonly savedByMessageId: Map<string, SavedDriveMessage>;
  readonly lastRunFileId: string | undefined;
};

function listFolderInventory(
  drive: SaveMailRun["drive"],
  folderId: string,
): FolderInventory {
  const savedByMessageId = new Map<string, SavedDriveMessage>();
  let lastRunFileId: string | undefined;
  let pageToken: string | undefined;
  do {
    const reply = drive.Files.list({
      q: `'${folderId}' in parents and trashed = false`,
      fields: "kind,nextPageToken,files(id,name,appProperties)",
      pageSize: 1_000,
      ...(pageToken !== undefined ? { pageToken } : {}),
    });
    const page = parseDriveListReply(reply, "list-files");
    for (const file of page.files) {
      const messageId = file.appProperties.get("messageId");
      if (messageId !== undefined && messageId !== "") {
        const receivedAtMs = parseEpochMilliseconds(
          file.appProperties.get("receivedAt"),
          "list-files",
          "receivedAt",
        );
        savedByMessageId.set(messageId, { fileId: file.id, receivedAtMs });
      } else if (file.appProperties.get("lastRunMark") === "1") {
        lastRunFileId = file.id;
      }
    }
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return { savedByMessageId, lastRunFileId };
}

function parseGmailListPage(reply: unknown): {
  readonly ids: readonly string[];
  readonly nextPageToken: string | undefined;
} {
  const obj = requireObject(reply, "list-messages");
  const rawMessages: unknown = Reflect.get(obj, "messages");
  if (rawMessages === undefined) {
    const estimate: unknown = Reflect.get(obj, "resultSizeEstimate");
    if (typeof estimate === "number" && Number.isFinite(estimate))
      return {
        ids: [],
        nextPageToken: optionalNextPageToken(obj, "list-messages"),
      };
    throw new Error(
      "Save mail failed at list-messages: missing messages array.",
    );
  }
  if (!Array.isArray(rawMessages))
    throw new Error(
      "Save mail failed at list-messages: invalid messages array.",
    );
  const ids: string[] = [];
  for (const item of rawMessages)
    ids.push(
      requireNonEmptyString(readObjectField(item, "id"), "list-messages", "id"),
    );
  return { ids, nextPageToken: optionalNextPageToken(obj, "list-messages") };
}

function listMatchingMessageIds(
  gmail: SaveMailRun["gmail"],
  settings: SaveMailSettings,
): readonly string[] {
  const q = `(${settings.search}) newer_than:${settings.days}d`;
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const reply = gmail.Users.Messages.list("me", {
      q,
      maxResults: 500,
      ...(pageToken !== undefined ? { pageToken } : {}),
    });
    const page = parseGmailListPage(reply);
    for (const id of page.ids) ids.push(id);
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return ids;
}

function rawMessageBytes(
  raw: unknown,
  utilities: SaveMailRun["utilities"],
): readonly number[] {
  if (typeof raw === "string") return utilities.base64DecodeWebSafe(raw);
  if (Array.isArray(raw)) {
    const bytes: number[] = [];
    for (const value of raw) {
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < -128 ||
        value > 255
      )
        throw new Error(
          "Save mail failed at get-message: invalid raw byte array.",
        );
      bytes.push(value);
    }
    return bytes;
  }
  throw new Error("Save mail failed at get-message: missing raw payload.");
}

function saveOneMessage(
  run: SaveMailRun,
  folderId: string,
  messageId: string,
  cutoffMs: number,
): "saved" | "skipped-old" {
  const reply = run.gmail.Users.Messages.get("me", messageId, {
    format: "raw",
  });
  const obj = requireObject(reply, "get-message");
  const receivedAtMs = parseEpochMilliseconds(
    Reflect.get(obj, "internalDate"),
    "get-message",
    "internalDate",
  );
  if (receivedAtMs < cutoffMs) return "skipped-old";
  const bytes = rawMessageBytes(Reflect.get(obj, "raw"), run.utilities);
  if (bytes.length === 0)
    throw new Error("Save mail failed at get-message: empty raw payload.");
  const blob = run.utilities.newBlob(
    bytes,
    "message/rfc822",
    `${messageId}.eml`,
  );
  const created = run.drive.Files.create(
    {
      name: `${messageId}.eml`,
      parents: [folderId],
      appProperties: { messageId, receivedAt: String(receivedAtMs) },
    },
    blob,
    { fields: "id" },
  );
  requireNonEmptyString(readObjectField(created, "id"), "save-message", "id");
  return "saved";
}

function binOldFiles(
  drive: SaveMailRun["drive"],
  savedByMessageId: ReadonlyMap<string, SavedDriveMessage>,
  cutoffMs: number,
): void {
  for (const saved of savedByMessageId.values()) {
    if (saved.receivedAtMs >= cutoffMs) continue;
    const updated = drive.Files.update({ trashed: true }, saved.fileId, null, {
      fields: "id",
    });
    requireNonEmptyString(readObjectField(updated, "id"), "bin-old-file", "id");
  }
}

function writeLastRunMark(
  drive: SaveMailRun["drive"],
  utilities: SaveMailRun["utilities"],
  folderId: string,
  lastRunFileId: string | undefined,
  mark: LastRunMark,
): void {
  const blob = utilities.newBlob(
    JSON.stringify(mark),
    "application/json",
    "last-run.json",
  );
  if (lastRunFileId !== undefined) {
    const updated = drive.Files.update(
      { name: "last-run.json" },
      lastRunFileId,
      blob,
      { fields: "id" },
    );
    requireNonEmptyString(readObjectField(updated, "id"), "write-mark", "id");
    return;
  }
  const created = drive.Files.create(
    {
      name: "last-run.json",
      parents: [folderId],
      appProperties: { lastRunMark: "1" },
    },
    blob,
    { fields: "id" },
  );
  requireNonEmptyString(readObjectField(created, "id"), "write-mark", "id");
}

export function runSaveMail(run: SaveMailRun): LastRunMark | null {
  checkSaveMailSettings(run.settings);
  if (!run.lock.tryLock(0)) return null;
  try {
    const startedAt = run.clock.now();
    const cutoffMs = startedAt - run.settings.days * dayMilliseconds;
    const folderId = findOrCreateFolder(
      run.drive,
      run.properties,
      run.settings.folder,
    );
    const inventory = listFolderInventory(run.drive, folderId);
    const messageIds = listMatchingMessageIds(run.gmail, run.settings);
    const seenIds = new Set(inventory.savedByMessageId.keys());
    let saved = 0;
    let failed = 0;
    let finished = true;
    for (const messageId of messageIds) {
      if (seenIds.has(messageId)) continue;
      if (run.clock.now() - startedAt >= runBudgetMilliseconds) {
        finished = false;
        break;
      }
      try {
        const outcome = saveOneMessage(run, folderId, messageId, cutoffMs);
        if (outcome === "saved") {
          saved += 1;
          seenIds.add(messageId);
        }
      } catch (error) {
        void error;
        failed += 1;
      }
    }
    binOldFiles(run.drive, inventory.savedByMessageId, cutoffMs);
    const mark: LastRunMark = {
      at: new Date(run.clock.now()).toISOString(),
      saved,
      failed,
      finished,
    };
    writeLastRunMark(
      run.drive,
      run.utilities,
      folderId,
      inventory.lastRunFileId,
      mark,
    );
    return mark;
  } finally {
    run.lock.releaseLock();
  }
}
