export const scriptNames = ["save-mail"] as const;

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

export function accessWords(scope: string): string {
  const known = knownAccess.get(scope);
  if (known === undefined) return `CAREFUL: Unknown access (${scope}).`;
  return known.careful ? `CAREFUL: ${known.text}` : known.text;
}

export function readScriptAccess(
  manifestJson: string,
): readonly string[] | null {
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
