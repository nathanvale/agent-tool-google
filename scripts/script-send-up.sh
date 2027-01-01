#!/bin/sh
set -u

die() {
  echo "$1" >&2
  exit 1
}

[ -t 0 ] && [ -t 1 ] || die "script:send-up must be run by hand in a terminal. Run mise run script:send-up <name> <client file> interactively."
[ "$#" -eq 2 ] || die "Usage: mise run script:send-up <name> <client file>"

name=$1
client_file=$2

case "$name" in
  save-mail) script_title="Save mail" ;;
  *) die "Unknown Google script: $name. Use one of: save-mail." ;;
esac

case "$client_file" in
  /*) ;;
  *) die "Client file must be a full path: $client_file. Pass the full path to your Desktop app OAuth client JSON file." ;;
esac

[ -f "$client_file" ] && [ -r "$client_file" ] || die "Client file not found: $client_file. Download a Desktop app OAuth client JSON file and pass its full path."

if [ -n "${AGENT_TOOL_GOOGLE_STATE_HOME:-}" ]; then
  case "$AGENT_TOOL_GOOGLE_STATE_HOME" in
    /*) state_dir=$AGENT_TOOL_GOOGLE_STATE_HOME ;;
    *) die "AGENT_TOOL_GOOGLE_STATE_HOME must be a full path." ;;
  esac
elif [ -n "${XDG_STATE_HOME:-}" ]; then
  case "$XDG_STATE_HOME" in
    /*) state_dir="$XDG_STATE_HOME/agent-tool-google" ;;
    *) die "XDG_STATE_HOME must be a full path." ;;
  esac
elif [ -n "${HOME:-}" ]; then
  case "$HOME" in
    /*) state_dir="$HOME/.local/state/agent-tool-google" ;;
    *) die "HOME must be a full path." ;;
  esac
else
  die "Cannot find state folder. Set HOME or AGENT_TOOL_GOOGLE_STATE_HOME to a full path."
fi

script_dir=$(cd "$(dirname "$0")" && pwd -P)
repo_root=$(cd "$script_dir/.." && pwd -P)
clasp_dir="$repo_root/.config/clasp"
clasp_bin="$clasp_dir/node_modules/.bin/clasp"
state_scripts_dir="$state_dir/scripts"
state_file="$state_scripts_dir/$name.json"

tmp_dir=
sending=0
cleanup() {
  if [ -n "$tmp_dir" ] && [ -d "$tmp_dir" ]; then
    rm -rf "$tmp_dir"
    tmp_dir=
  fi
}
on_interrupt() {
  code=$1
  cleanup
  if [ "$sending" -eq 1 ]; then
    echo "Stopped. Something may already be in your Google account. Look at https://script.google.com before you run this again." >&2 || true
  elif [ "$code" -eq 130 ] || [ "$code" -eq 129 ]; then
    echo "Cancelled. Nothing was sent." >&2 || true
  fi
  exit "$code"
}
write_state_file() {
  bun --no-env-file -e '
    import { renameSync, writeFileSync } from "node:fs";
    const [file, scriptId] = process.argv.slice(1);
    const part = `${file}.tmp.${process.pid}`;
    writeFileSync(part, `${JSON.stringify({ scriptId, sentUpAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
    renameSync(part, file);
  ' "$state_file" "$1"
}
trap cleanup EXIT
trap 'on_interrupt 130' INT
trap 'on_interrupt 129' HUP
trap 'on_interrupt 143' TERM

for cut_off in "${TMPDIR:-/tmp}"/agent-tool-google.*; do
  [ -d "$cut_off" ] && [ ! -L "$cut_off" ] && [ -O "$cut_off" ] && [ -f "$cut_off/send-up.pid" ] || continue
  cut_off_pid=$(cat "$cut_off/send-up.pid") || continue
  case "$cut_off_pid" in
    "" | *[!0-9]*) continue ;;
  esac
  if kill -0 "$cut_off_pid" 2>/dev/null; then
    case "$(ps -p "$cut_off_pid" -o command= 2>/dev/null)" in
      "" | *script-send-up.sh*) continue ;;
    esac
  fi
  rm -rf "$cut_off" || die "Could not remove a sign-in left by an earlier send up: $cut_off. Delete that folder, then try again."
  echo "Removed what an earlier send up left when it was cut off. If you did not start it, remove its permission at https://myaccount.google.com/connections."
done

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/agent-tool-google.XXXXXX") || die "Could not create a temporary folder."
chmod 700 "$tmp_dir" || die "Could not restrict permissions on the temporary folder."
printf '%s\n' "$$" > "$tmp_dir/send-up.pid" || die "Could not mark the temporary folder."

(cd "$repo_root" && bun run --silent start script check "$name") >/dev/null || die "Script check failed. Fix the script before sending it up."

push_dir="$tmp_dir/push"
mkdir -p "$push_dir" || die "Could not create the staging folder."

if ! prepare_out=$(cd "$repo_root" && bun run --silent start script prepare "$name" --json); then
  printf '%s' "$prepare_out" | bun --no-env-file -e '
    const text = await new Response(Bun.stdin.stream()).text();
    try {
      const msg = JSON.parse(text)?.message;
      if (typeof msg === "string") { process.stderr.write(`${msg}\n`); process.exit(0); }
    } catch {}
    if (text.length > 0) process.stderr.write(text);
  '
  exit 1
fi

printf '%s' "$prepare_out" | bun --no-env-file -e '
  import { writeFileSync } from "node:fs";
  import { join } from "node:path";
  const pushDir = process.argv[1];
  const data = JSON.parse(await new Response(Bun.stdin.stream()).text())?.result?.data;
  const codeJs = data?.files?.codeJs;
  const manifestJson = data?.files?.manifestJson;
  const access = data?.access;
  const settings = data?.settings;
  if (typeof codeJs !== "string" || typeof manifestJson !== "string" || !Array.isArray(access) ||
      typeof settings?.search !== "string" || typeof settings?.folder !== "string" || typeof settings?.days !== "number")
    process.exit(1);
  const codePath = join(pushDir, "Code.js");
  writeFileSync(codePath, codeJs, { mode: 0o600 });
  writeFileSync(join(pushDir, "appsscript.json"), manifestJson, { mode: 0o600 });
  for (const line of access) console.log(String(line));
  console.log(`Settings:\n  search: ${settings.search}\n  folder: ${settings.folder}\n  days: ${String(settings.days)}\nBuilt code: ${codePath}`);
' "$push_dir" || die "Could not prepare the Google script files."

printf 'Type yes to send this to your Google account: '
if ! IFS= read -r answer; then
  answer=
fi
[ "$answer" = "yes" ] || die "Cancelled. Nothing was sent."

existing_id=
if [ -e "$state_file" ]; then
  existing_id=$(bun --no-env-file -e '
    import { readFileSync } from "node:fs";
    const id = JSON.parse(readFileSync(process.argv[1], "utf8"))?.scriptId;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) process.exit(1);
    process.stdout.write(id);
  ' "$state_file" 2>/dev/null) || die "Saved script state is invalid: $state_file. Repair or remove it, then try again."
fi

mkdir -p "$state_scripts_dir" || die "Could not create state folder: $state_scripts_dir."
state_probe="$state_scripts_dir/.write-check.$$"
( : > "$state_probe" ) 2>/dev/null || die "State folder is not writable: $state_scripts_dir."
rm -f "$state_probe"

(cd "$clasp_dir" && bun install --frozen-lockfile --ignore-scripts) >/dev/null || die "Could not install clasp. Check your network and try again."

auth_file="$tmp_dir/clasprc.json"
login_dir="$tmp_dir/login"
mkdir -p "$login_dir" || die "Could not create the login folder."
printf '{"scriptId":"login-scope-placeholder"}\n' > "$login_dir/.clasp.json"
cat > "$login_dir/appsscript.json" <<'EOF'
{
  "timeZone": "Etc/UTC",
  "runtimeVersion": "V8",
  "exceptionLogging": "NONE",
  "oauthScopes": [
    "https://www.googleapis.com/auth/script.projects",
    "https://www.googleapis.com/auth/userinfo.email"
  ]
}
EOF

clasp_config_auth=$auth_file
export clasp_config_auth

if (cd "$login_dir" && exec bun --bun "$clasp_bin" login --creds "$client_file" --use-project-scopes); then
  login_status=0
else
  login_status=$?
fi
[ "$login_status" -eq 0 ] && [ -s "$auth_file" ] || die "Login failed. Nothing was sent."

create_fail="Google did not confirm the new script, but it may have been made. Look at https://script.google.com before you run this again."
script_id=$existing_id
if [ -z "$script_id" ]; then
  create_dir="$tmp_dir/create"
  mkdir -p "$create_dir" || die "Could not create the temporary create folder."
  sending=1
  create_out=$(cd "$create_dir" && bun --bun "$clasp_bin" create-script --type standalone --title "$script_title" --json) || die "$create_fail"
  script_id=$(printf '%s' "$create_out" | bun --no-env-file -e '
    const id = JSON.parse(await new Response(Bun.stdin.stream()).text())?.scriptId;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) process.exit(1);
    process.stdout.write(id);
  ' 2>/dev/null) || die "$create_fail"
  write_state_file "$script_id" || die "Could not save script ID to $state_file."
fi

sending=1
printf '{"scriptId":"%s"}\n' "$script_id" > "$push_dir/.clasp.json"
push_out=$(cd "$push_dir" && bun --bun "$clasp_bin" push --force --json) || die "Could not push the Google script."

printf '%s' "$push_out" | bun --no-env-file -e '
  import { basename } from "node:path";
  const data = JSON.parse(await new Response(Bun.stdin.stream()).text());
  if (!Array.isArray(data)) process.exit(1);
  if (data.length === 0) process.exit(0);
  if (data.length !== 2) process.exit(1);
  const names = data.map((entry) => (typeof entry === "string" ? basename(entry) : "")).sort();
  if (names[0] !== "Code.js" || names[1] !== "appsscript.json") process.exit(1);
' 2>/dev/null || die "Push did not confirm both Code.js and appsscript.json."

if [ -n "$existing_id" ]; then
  write_state_file "$script_id" || true
fi

cleanup
trap - EXIT INT HUP TERM

address="https://script.google.com/d/$script_id/edit"
echo "Sent up $name."
echo "Address: $address"
echo "To switch it on:"
echo "1. Open $address"
echo "2. Run saveMail once and allow the two accesses."
echo "3. Open Triggers, click Add Trigger, choose saveMail, time-driven, every hour."
