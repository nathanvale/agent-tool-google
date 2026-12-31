import { homedir } from "node:os";
import { join } from "node:path";
import { googleCheck } from "./google-check.ts";

const computer = {
  environment: process.env,
  accountFile: join(homedir(), ".config", "agent-tool-google", "account.toml"),
  timeLimitMilliseconds: 20_000,
};

export const commands = [googleCheck(computer)] as const;
