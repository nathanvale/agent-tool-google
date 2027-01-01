# Google scripts

Small scripts that run inside your own Google Apps Script account with no AI in them. The first one, **Save mail**, saves matching Gmail messages whole as `.eml` files in one Drive folder and bins saved copies older than `days` (1 to 365, usually 60).

Run `mise run script:check save-mail` to run the built `Code.js` on made-up services and list every access it asks for, marking with `CAREFUL` any access that can send, change, delete or share.

Only the account's owner sends a Google script up, by hand in a terminal. Agents never run `mise run script:send-up`.

The one real lock is the owner's own browser sign-in, made fresh for each send up. An agent that ignored this rule could imitate the terminal and the typed `yes`, and could read the client file, so none of those is a lock. Never approve a Google sign-in you did not start.

The command removes the sign-in from the computer when it finishes, fails or is stopped. If it is force-killed or the power goes, the sign-in stays in the temporary folder. Remove the permission at `https://myaccount.google.com/connections`; the next send up stops and names the folder to delete.

To send **Save mail** up and switch it on:

1. Turn on the Apps Script API at `https://script.google.com/home/usersettings` and in your Google Cloud project.
2. In that Cloud project, make a second OAuth client of type **Desktop app**, not marked for an AI agent, and download its client file. The client file is a secret: keep it outside any repository.
3. Copy `save-mail.example.toml` to `<settings folder>/scripts/save-mail.toml` and fill in `search`, `folder` and `days`. Once the script has made its folder, a new `folder` value has no effect: rename the folder in Drive instead.
4. Run `mise run script:check save-mail` and check what it prints.
5. Run `mise run script:send-up save-mail <client file>` with the full path to your client file (because `mise` runs the task from another folder), read the accesses and settings it prints, type `yes`, and sign in through the browser. It saves the script ID under `<state folder>/scripts/save-mail.json` (`~/.local/state/agent-tool-google`, or `agent-tool-google` inside `XDG_STATE_HOME`, or `AGENT_TOOL_GOOGLE_STATE_HOME`).
6. Open the script address it prints, run `saveMail` once and allow the two accesses, then open **Triggers**, click **Add Trigger**, and choose `saveMail`, time-driven, every hour.
