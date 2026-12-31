import { contractFor, runProcess } from "agent-cli-kernel";
import { programsAddon } from "agent-cli-kernel/addons/programs";
import { commands } from "./commands.ts";

const contract = contractFor({
  cli: "agent-tool-google",
  commands,
  installedAddons: ["programs"],
});

const setup = { addons: { programs: programsAddon() } };

if (import.meta.main) await runProcess(contract, setup)(process.argv.slice(2));
