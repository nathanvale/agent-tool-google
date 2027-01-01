# Repository glossary

This file owns this repository's domain words.
Follow [the glossary map](GLOSSARY-MAP.md) for context glossaries.
While designing, run `domain-modeling`: it finds the terms and records them here.

## Language

Add terms as `**Term**:` followed by their meaning.
Use `_Avoid_:` for words a name and agent-doc prose must refuse.

### Domain words

**Account**:
The Google account both tools must be signed in to, as `account.toml` names it.

**Answer**:
What the Google check says about one tool: works, not installed, sign in again,
or stopped.

**clasp**:
Google's Apps Script command-line tool, pinned in `.config/clasp/` and installed
only when the owner runs Send up.

**Client file**:
The Google OAuth Desktop app credentials JSON file that the account owner keeps
outside any repository and passes to Send up.

**Computer**:
What the Google check needs from the computer it runs on: the environment and
the time limit.

**Conversation**:
Messages that Gmail keeps together. Google calls it a thread.

**Example account**:
`account.example.toml`, the made-up Account file that a person copies.

**Fake gwscli**:
A made-up `gwscli` that runs no Program, for tests in any repository.

**Fake mailbox**:
The made-up Account, access and messages that a Fake gwscli answers from.

**gog**:
The community command-line tool for Google Workspace.

**Google check**:
The read test, `mise run google:check`: it asks a tool for one message and
gives an Answer.

**Google script**:
A small program that runs inside the account owner's own Google Apps Script
account with no AI in it, built into `Code.js` and `appsscript.json`.

**Google service**:
An Apps Script advanced service (such as Gmail v1 or Drive v3) declared by a
Google script and written into its `appsscript.json`.

**gwscli**:
Google's own command-line tool for Google Workspace.

**Last-run mark**:
`last-run.json`, written in a Google script's Drive folder at the end of a run
with its time, saved and failed counts, and whether it finished.

**Listed message**:
A message as a search or a Conversation lists it: its ID, received time and
labels, without its words.

**Login**:
What a Program's own status says: the Account it is signed in to, and what it
may do there.

**Mail reader**:
The three mail commands New mail may run.

**New mail**:
What a program in another repository reads through `agent-tool-google/new-mail`:
messages received since `since` that it does not have yet. A message whose reply
has no received time is returned even when its own date is before `since`.

**Page**:
`skills/google/SKILL.md`, which tells agents how to use both tools.

**Program**:
The file on the computer that starts `gwscli` or `gog`.

**Program version**:
The version number a Program reports, which the Google check prints.

**Reason**:
The fixed words that say why a read of New mail was refused or stopped early.

**Reply**:
What a Program gave back for one step, before the Google check turns it into an
Answer, or New mail into messages or a Reason.

**Run result**:
What a Wrapper gives back for one run of a Program: the exit code, both outputs,
and whether the time limit ended it.

**Save mail**:
The Google script that saves matching Gmail messages whole as `.eml` files in
one Drive folder and bins saved copies older than its `days` setting.

**Script check**:
The command `mise run script:check <name>` (`script check <name>`): it runs a
built Google script on made-up services and lists every access it asks for.

**Script prepare**:
The command `script prepare <name>`: it reads a Google script's settings, builds
`Code.js` and `appsscript.json` without writing files, and returns their text
along with its accesses and settings.

**Send up**:
The manual task `mise run script:send-up <name> <client file>`: it checks and
prepares a Google script, asks the owner to confirm, signs in through the
browser, pushes the script to Google Apps Script, and signs out. Signing out
removes the login from the computer; the permission itself can be removed at
`https://myaccount.google.com/connections`.

**Settings folder**:
The folder that holds `account.toml` and `scripts/<name>.toml`.

**Settings variable**:
`AGENT_TOOL_GOOGLE_CONFIG_HOME`, the environment variable that names the Settings
folder.

**State folder**:
The folder that holds a Google script's saved script ID (`scripts/<name>.json`),
usually `~/.local/state/agent-tool-google`, or `agent-tool-google` inside
`XDG_STATE_HOME`, or set by `AGENT_TOOL_GOOGLE_STATE_HOME`.

**Wrapper**:
The caller's own function that starts a Program for New mail.

**Wrapper fault**:
One rule that a Wrapper breaks, as `wrapperFaults` names it.

## Words that need a qualifier

<!-- BEGIN:agent-repo-template-glossary -->

## Template words

Bootstrap wrote these words, and the Template upgrade rewrites them; a check refuses a hand edit inside this Marked block. Write this repository's own words above it.

**ADR**:
A decision record: one hard-to-reverse design decision and its trade-offs.

**Repository hook**:
This repository's own pre-commit step: an executable file the repository owns
and the template never writes, at the path the first comment in
`.githooks/pre-commit` names. The template's commit hook runs it first; a
non-zero exit stops the commit, and after a zero exit the template's checks
still run.

<!-- END:agent-repo-template-glossary -->
