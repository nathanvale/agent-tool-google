import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readAt } from "../src/shared/program.ts";

const folder = resolve(import.meta.dir, "../skills/google");
const page = readFileSync(join(folder, "SKILL.md"), "utf8");
const setup = readFileSync(join(folder, "SETUP.md"), "utf8");

test("the page opens with the name and description an agent finds it by", () => {
  const [, head = ""] = page.split("---\n");
  const parsed: unknown = Bun.YAML.parse(head);
  expect(readAt(parsed, "name")).toBe("google");
  const description = readAt(parsed, "description");
  expect(typeof description).toBe("string");
  expect(String(description).length).toBeLessThanOrEqual(1024);
});

test("every file link in the page and SETUP.md names a file, and every other link is https", () => {
  const targets = [...`${page}${setup}`.matchAll(/\]\(([^)]+)\)/g)].map(
    ([, target = ""]) => target,
  );
  expect(targets).toContain("SETUP.md");
  expect(
    targets.filter(
      (target) =>
        !target.startsWith("https://") && !existsSync(join(folder, target)),
    ),
  ).toEqual([]);
});

test("the page shows no command of either tool, only their help", () => {
  const code = [...page.matchAll(/`([^`]+)`/g)].map(([, text = ""]) => text);
  expect(code).toContain("<tool> --help");
  expect(code.filter((text) => /^(?:gwscli|gog)\s/.test(text))).toEqual([]);
  expect(page).not.toContain("```");
});
