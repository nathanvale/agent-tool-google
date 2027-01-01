# `agent-tool-google`

Sets up two command-line tools for Google Workspace, Google's own `gwscli` and the community tool `gog`, and tells agents how to use them.

Agents read [the page](skills/google/SKILL.md). The steps only the account's owner can do are in [SETUP.md](skills/google/SETUP.md).

Source packet: `https://github.com/nathanvale/agent-tool-google`

On a new Mac, run `xcode-select --install` first and let it finish, because git needs it.

```sh
curl -fsSL https://mise.run | sh
export PATH="$HOME/.local/bin:$PATH"
git clone https://github.com/nathanvale/agent-tool-google
cd agent-tool-google
mise run setup
```

## `mise run setup`

It installs this repository's packages, `gog` and `gwscli`, and signs in to nothing.

- `gog` is pinned in `.config/mise.toml`.
- `gwscli` can't be pinned, because Google offers only its latest version. Setup downloads it from Google to `~/.local/bin` when it is missing, and leaves one that is there alone. It knows the download for a Mac with Apple silicon only.
- When one part fails, setup still installs the rest. It then names what failed and exits 1.

## `mise run google:check <tool>`

It checks that `gwscli` or `gog` can read mail. With no tool named, it checks both. It asks for one message in the inbox, throws it away, and prints no mail and no address.

First copy `account.example.toml` to `account.toml` in your settings folder and fill it in. The folder is `~/.config/agent-tool-google`, or `agent-tool-google` inside `XDG_CONFIG_HOME` when that is set. To use another folder, set `AGENT_TOOL_GOOGLE_CONFIG_HOME` to its full path. A path that is not full is refused.

| Answer | What to do | Exit |
| --- | --- | --- |
| Works for mail | Nothing. For `gog` it names the client to use | 0 |
| Not installed | Run `mise run setup` | 1 |
| Sign in again | The account's owner signs in, as the answer says | 1 |
| Stopped | Show the answer to the account's owner, and stop | 1 |

From another folder, run `mise -C <this folder> run google:check`.

## Read new mail from another repository

For a program that runs without an agent. It reads through `gwscli` only, and it can't send, change or delete mail. Add this repository as a package from GitHub, pinned to a commit, then:

```ts
import { newMail, type RunProgram } from "agent-tool-google/new-mail";

export async function readNew(run: RunProgram, known: ReadonlySet<string>) {
  const mail = await newMail({
    address: "you@example.com",
    since: new Date("2026-12-20T09:30:00Z"),
    known,
    signal: AbortSignal.timeout(300_000),
    run,
  });
  if (mail.kind !== "read") console.error(`Mail: ${mail.reason}`);
  return mail;
}
```

- **`run`** is your own way to start a program. It must use only the environment it is given, close the input, stop the program at the time limit it is given and set `timedOut`, and give a null exit code when the program did not start or its output was cut.
- **`read`** means every page was read. **`stopped early`** has what was found so far and a reason. **`refused`** has only a reason; `mise run google:check gwscli` names the cause and the step to take.
- Save each message ID and pass them all back as `known`. The next read then fetches only the rest. Keep `since` where it is until a result says `read`, then move `since` to the time that read started or earlier, never to when it ended. A message whose reply has no received time is returned even when its own date is before `since`. Drafts, spam, trash and sent mail outside the inbox are left out.
- `unreadable` lists messages that failed twice or were refused for missing permission. `heldBack` counts mail Google won't show, and `shortConversations` counts conversations Google did not show in full or whose full read was refused for missing permission or failed twice. When any of the three is not empty or zero, tell the owner: once `since` moves, later reads may not go back for that mail.
- Every `sender` says `proven: false`: nothing checks yet that the mail came from that domain.
- `checkLogin({ address, run })` checks the login alone. `newMail` always does that first.
- `gwscli` is looked up on the `PATH`. Pass `path` to name it, or `environment` to replace `process.env`.

In tests, import from `agent-tool-google/new-mail/testing`. Spread `fakeGwscli({ address, messages })` into either call for made-up mail (add `internalDate: true` for replies that carry that field), and expect `await wrapperFaults(run)` to be `[]` to prove your `run`.

## Google scripts

Small scripts that run inside your own Google Apps Script account with no AI in them. The first one, **Save mail**, saves matching Gmail messages whole as `.eml` files in one Drive folder and bins saved copies older than `days` (1 to 365, usually 60).

Run `mise run script:check save-mail` to run the built `Code.js` on made-up services and list every access it asks for, marking with `CAREFUL` any access that can send, change, delete or share.

Only the account's owner sends a Google script up, by hand in a terminal. Agents never run `mise run script:send-up`.

The one real lock is the owner's own browser sign-in, made fresh for each send up. An agent that ignored this page could imitate the terminal and the typed `yes`, and could read the client file, so none of those is a lock. Never approve a Google sign-in you did not start.

The command removes the sign-in from the computer when it finishes, fails or is stopped. If it is force-killed or the power goes, the sign-in stays in the temporary folder. Remove the permission at `https://myaccount.google.com/connections`; the next send up stops and names the folder to delete.

To send **Save mail** up and switch it on:

1. Turn on the Apps Script API at `https://script.google.com/home/usersettings` and in your Google Cloud project.
2. In that Cloud project, make a second OAuth client of type **Desktop app**, not marked for an AI agent, and download its client file. The client file is a secret: keep it outside any repository.
3. Copy `save-mail.example.toml` to `<settings folder>/scripts/save-mail.toml` and fill in `search`, `folder` and `days`.
4. Run `mise run script:check save-mail` and check what it prints.
5. Run `mise run script:send-up save-mail <client file>` with the full path to your client file (because `mise` runs the task from another folder), read the accesses and settings it prints, type `yes`, and sign in through the browser. It saves the script ID under `<state folder>/scripts/save-mail.json` (`~/.local/state/agent-tool-google`, or `agent-tool-google` inside `XDG_STATE_HOME`, or `AGENT_TOOL_GOOGLE_STATE_HOME`).
6. Open the script address it prints, run `saveMail` once and allow the two accesses, then open **Triggers**, click **Add Trigger**, and choose `saveMail`, time-driven, every hour.

Contributors: `mise exec -- bun run start --help` lists the commands; run `mise exec -- bun run check` before you push.

Commit every path Bootstrap wrote, the `.claude/skills/` links included; "First commit" in `AGENTS.md` has the staging line.

## Adding a command

Declare it in `src/commands.ts` and add it to the `commands` list there.
`src/cli.ts` hands that list to the kernel, which parses input, routes, and
prints the result.

## The kernel

The kernel repository owns the kernel. `package.json` pins it to one kernel
commit, and an install places it under `node_modules/`. Do not edit it there:
change the kernel in the kernel repository.

A command gets an add-on's capability only when `installedAddons` in
`src/cli.ts` lists it. The add-ons ship under `agent-cli-kernel/addons/`.
