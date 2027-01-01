# Set up Google access

For the account's owner, with an agent beside them. Do only the step the check names, then run the check again.

`mise run setup` installs both tools. Everything here is what a machine can't do.

## Which account

Your settings folder is `~/.config/agent-tool-google`, or `agent-tool-google` inside `XDG_CONFIG_HOME` when that is set. To use another folder, set `AGENT_TOOL_GOOGLE_CONFIG_HOME` to its full path.

Copy `account.example.toml` to `account.toml` in your settings folder and fill in the address, and the client name that `gog` uses. If agents on this computer start `gog` through a script of its own, name that script in `gog_program`. The check compares logins with the address and never prints it.

## gwscli, Google's own tool

It holds one login for each user of the computer.

1. Follow "Manual setup" on [Google's page](https://developers.google.com/workspace/guides/workspace-cli). In a Google Workspace you run, pick **Internal**. A personal Gmail address can use "Personal mode" on the same page instead.
2. Mark the client as used by an AI agent. Without that, every request fails with "invalid token".
3. Give the tool the client file, then sign in for the commands that `mise run google:check gwscli` lists, and no others. The browser must be on the same computer.

Run `gwscli auth logout` first when another account was signed in, or when the check says the login has more access than allowed: signing in again adds access and never takes it away. Google warns that an old account can otherwise come back.

In a Workspace, an administrator can block this in two places of the admin console: **API controls** and **Agent access controls**.

## gog, the community tool

Agents may use it until 31 January 2027. After that it is for a person, or a script no AI drives.

1. Make a client in the same Google Cloud project, or use the one you have.
2. Give `gog` the client file with `gog auth credentials`, under the client name in `account.toml`.
3. Sign in with `gog auth add`, using the same client name and asking for only what you need. Its help lists the choices.

## Google scripts

Small scripts that run in your own Google account with no AI in them. Only you send one up: follow [Google scripts](../../docs/google-scripts.md).

## Undo

- `gwscli auth logout`, or `gog auth remove`.
- Remove the app from the Google Account's connections page.
- Shut down the Cloud project if nothing else uses it.
