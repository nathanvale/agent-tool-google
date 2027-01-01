import { googleCheck } from "./google-check/google-check.ts";
import { scriptCheck } from "./google-scripts/script-check.ts";
import { scriptPrepare } from "./google-scripts/script-prepare.ts";

const computer = {
  environment: process.env,
  timeLimitMilliseconds: 20_000,
};

export const commands = [
  googleCheck(computer),
  scriptCheck(),
  scriptPrepare(computer),
] as const;
