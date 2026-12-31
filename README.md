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
