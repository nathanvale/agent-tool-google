import { commands } from "./commands.ts";
import { contractFor, runProcess } from "agent-cli-kernel";

const contract = contractFor({
  cli: "agent-tool-google",
  commands,
  installedAddons: [],
});

if (import.meta.main) await runProcess(contract)(process.argv.slice(2));
