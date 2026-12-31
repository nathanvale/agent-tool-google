import { googleCheck } from "./google-check.ts";

const computer = {
  environment: process.env,
  timeLimitMilliseconds: 20_000,
};

export const commands = [googleCheck(computer)] as const;
