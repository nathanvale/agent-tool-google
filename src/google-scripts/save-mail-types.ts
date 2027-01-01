export type SaveMailSettings = {
  readonly search: string;
  readonly folder: string;
  readonly days: number;
};

export type LastRunMark = {
  readonly at: string;
  readonly saved: number;
  readonly failed: number;
  readonly finished: boolean;
};

type SaveMailBlob = {
  readonly getBytes?: () => readonly number[];
};

type SaveMailGmail = {
  readonly Users: {
    readonly Messages: {
      readonly list: (
        userId: string,
        params: {
          readonly q: string;
          readonly maxResults: number;
          readonly pageToken?: string;
        },
      ) => unknown;
      readonly get: (
        userId: string,
        id: string,
        params: { readonly format: "raw" },
      ) => unknown;
    };
  };
};

type SaveMailDrive = {
  readonly Files: {
    readonly list: (params: {
      readonly q: string;
      readonly fields: string;
      readonly pageSize: number;
      readonly pageToken?: string;
    }) => unknown;
    readonly create: (
      resource: {
        readonly name: string;
        readonly mimeType?: string;
        readonly parents?: readonly string[];
        readonly appProperties?: Readonly<Record<string, string>>;
      },
      mediaData?: SaveMailBlob | null,
      options?: { readonly fields: string },
    ) => unknown;
    readonly update: (
      resource: {
        readonly name?: string;
        readonly trashed?: boolean;
      },
      fileId: string,
      mediaData: SaveMailBlob | null,
      options?: { readonly fields: string },
    ) => unknown;
  };
};

type SaveMailUtilities = {
  readonly base64DecodeWebSafe: (encoded: string) => readonly number[];
  readonly newBlob: (
    data: readonly number[] | string,
    contentType: string,
    name: string,
  ) => SaveMailBlob;
};

type SaveMailProperties = {
  readonly getProperty: (key: string) => string | null;
  readonly setProperty: (key: string, value: string) => void;
};

type SaveMailLock = {
  readonly tryLock: (timeoutInMillis: number) => boolean;
  readonly releaseLock: () => void;
};

type SaveMailClock = {
  readonly now: () => number;
};

export type SaveMailRun = {
  readonly gmail: SaveMailGmail;
  readonly drive: SaveMailDrive;
  readonly utilities: SaveMailUtilities;
  readonly properties: SaveMailProperties;
  readonly lock: SaveMailLock;
  readonly clock: SaveMailClock;
  readonly settings: SaveMailSettings;
};
