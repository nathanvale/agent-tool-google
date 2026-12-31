# `agent-tool-google`

Sets up two command-line tools for Google Workspace, Google's own `gwscli` and the community tool `gog`, and tells agents how to use them.

This is the starting point. It installs `gog` so far.

Source packet: `https://github.com/nathanvale/agent-tool-google`

On a new Mac, run `xcode-select --install` first and let it finish, because git needs it.

```sh
curl -fsSL https://mise.run | sh
export PATH="$HOME/.local/bin:$PATH"
git clone https://github.com/nathanvale/agent-tool-google
cd agent-tool-google
mise run setup
```

Setup installs the pinned tools and packages. It signs in to nothing.
Run other tools through mise, as in `mise exec -- gog --version`.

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
