import { googleCheck } from "./google-check/google-check.ts";
import { scriptCheck } from "./google-scripts/script-check.ts";

const computer = {
  environment: process.env,
  timeLimitMilliseconds: 20_000,
};

export const commands = [googleCheck(computer), scriptCheck()] as const;
