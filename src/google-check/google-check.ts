import {
  boundary,
  command,
  commonCauses,
  emptyInput,
  station,
  stationDefaults,
  unchangedEffects,
} from "agent-cli-kernel";
import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";
import {
  readAccount,
  settingsFolder,
  settingsVariable,
} from "../shared/account.ts";
import { checkGog } from "./gog.ts";
import { checkGwscli } from "../shared/gwscli.ts";
import type { Answer, Computer, RunProgram } from "../shared/program.ts";

const identity = "agent-tool-google.google-check";
const works = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const failed = "DOMAIN_PRECONDITION_UNMET" satisfies keyof typeof commonCauses;
const wrongSetting = "SCHEMA_INVALID_INPUT" satisfies keyof typeof commonCauses;
const settingRepair = `Set ${settingsVariable} to the full path of your settings folder, or unset it, then run mise run google:check again.`;
const failedRepair =
  "Do the step named for each tool, then run mise run google:check again.";

const checks = { gwscli: checkGwscli, gog: checkGog } as const;
const tools = ["gwscli", "gog"] as const;

function lineOf(tool: (typeof tools)[number], answer: Answer): string {
  switch (answer.kind) {
    case "works":
      return `${tool} ${answer.version}: works for mail.${answer.note}`;
    case "not installed":
      return `${tool}: not installed. Run mise run setup.`;
    case "sign in again":
      return `${tool}: sign in again, because ${answer.cause}. ${answer.repair}. See skills/google/SETUP.md.`;
    case "stopped":
      return `${tool}: stopped. ${answer.cause}. Show this to the account's owner, and stop.`;
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

const kernelRun =
  (start: (request: ProgramRequest) => Promise<ProgramResult>): RunProgram =>
  async ({ path, args, environment, timeLimitMilliseconds }) => {
    const result = await start({
      executable: boundary.path(path),
      args,
      environment,
      timeoutMilliseconds: timeLimitMilliseconds,
      outputLimitBytes: 1_048_576,
      shutdownMilliseconds: 2_000,
    });
    if (result.kind === "not-started")
      return { exitCode: null, stdout: "", stderr: "", timedOut: false };
    const { stdout, stderr, exitCode } = result;
    const whole = result.terminationConfirmed && !result.outputTruncated;
    return {
      exitCode: whole ? exitCode : null,
      stdout,
      stderr,
      timedOut: programDetails(result)?.timedOut ?? false,
    };
  };

export function googleCheck(computer: Computer) {
  return command({
    identity,
    route: ["google", "check"],
    summary:
      "Check that gwscli, gog or both can read mail; prints no mail. From 1 February 2027 the gog check is for a person, or a script no AI drives.",
    input: {
      ...emptyInput,
      arguments: [
        {
          name: "tool",
          summary: "The tool to check; leave it out to check both.",
          required: false,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 16,
            choices: tools,
            pattern: null,
          },
        },
      ],
    },
    capabilities: { programs: true },
    stations: [
      station(commonCauses, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: works,
        trigger: "Every checked tool can read mail.",
        repairAction: null,
        guidance: { next: { kind: "done" } },
        independentObservable: `${identity}:works`,
      }),
      station(commonCauses, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: failed,
        trigger:
          "A checked tool is not installed, needs a sign-in, or stopped the check.",
        repairAction: failedRepair,
        guidance: { next: { kind: "instruction", text: failedRepair } },
        independentObservable: `${identity}:failed`,
      }),
      station(commonCauses, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: wrongSetting,
        trigger: `${settingsVariable} is not a full path.`,
        repairAction: settingRepair,
        guidance: { next: { kind: "instruction", text: settingRepair } },
        independentObservable: `${identity}:wrong-setting`,
      }),
    ],
    run: async (input, context) => {
      const folder = settingsFolder(computer.environment);
      if (folder.kind === "relative")
        return context.result(
          { commandIdentity: identity, causeCode: wrongSetting },
          {
            message: `${settingsVariable} is not a full path.`,
            data: null,
            effects: unchangedEffects,
          },
        );
      const account =
        folder.kind === "folder" ? readAccount(folder.path) : undefined;
      const answers = await Promise.all(
        tools
          .filter((tool) => input.tool === undefined || input.tool === tool)
          .map(async (tool) => ({
            tool,
            answer: await checks[tool](
              kernelRun(context.programs.inspect),
              computer,
              account,
            ),
          })),
      );
      return context.result(
        {
          commandIdentity: identity,
          causeCode: answers.every(({ answer }) => answer.kind === "works")
            ? works
            : failed,
        },
        {
          message: answers
            .map(({ tool, answer }) => lineOf(tool, answer))
            .join(" "),
          data: null,
          effects: unchangedEffects,
        },
      );
    },
  });
}
