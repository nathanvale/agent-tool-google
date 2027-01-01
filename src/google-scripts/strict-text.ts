const utf8 = new TextDecoder("utf-8", { fatal: true });

export function strictText(bytes: Uint8Array): string {
  return utf8.decode(bytes);
}
