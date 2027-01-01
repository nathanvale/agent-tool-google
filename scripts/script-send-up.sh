#!/bin/sh
set -u

if [ ! -t 0 ] || [ ! -t 1 ]; then
  echo "script:send-up must be run by hand in a terminal. Run mise run script:send-up <name> <client file> interactively." >&2
  exit 1
fi

if [ "$#" -ne 2 ]; then
  echo "Usage: mise run script:send-up <name> <client file>" >&2
  exit 1
fi

name=$1
client_file=$2

case "$name" in
  save-mail)
    script_title="Save mail"
    ;;
  *)
    echo "Unknown Google script: $name. Use one of: save-mail." >&2
    exit 1
    ;;
esac

if [ ! -f "$client_file" ] || [ ! -r "$client_file" ]; then
  echo "Client file not found: $client_file. Download a Desktop app OAuth client JSON file and pass its path." >&2
  exit 1
fi

client_dir=$(dirname "$client_file")
client_base=$(basename "$client_file")
client_file_abs=$(cd "$client_dir" && printf '%s/%s' "$(pwd -P)" "$client_base") || {
  echo "Could not resolve client file path: $client_file." >&2
  exit 1
}

if [ -n "${AGENT_TOOL_GOOGLE_STATE_HOME:-}" ]; then
  case "$AGENT_TOOL_GOOGLE_STATE_HOME" in
    /*) state_dir=$AGENT_TOOL_GOOGLE_STATE_HOME ;;
    *)
      echo "AGENT_TOOL_GOOGLE_STATE_HOME must be a full path." >&2
      exit 1
      ;;
  esac
elif [ -n "${XDG_STATE_HOME:-}" ]; then
  case "$XDG_STATE_HOME" in
    /*) state_dir="$XDG_STATE_HOME/agent-tool-google" ;;
    *)
      echo "XDG_STATE_HOME must be a full path." >&2
      exit 1
      ;;
  esac
elif [ -n "${HOME:-}" ]; then
  case "$HOME" in
    /*) state_dir="$HOME/.local/state/agent-tool-google" ;;
    *)
      echo "HOME must be a full path." >&2
      exit 1
      ;;
  esac
else
  echo "Cannot find state folder. Set HOME or AGENT_TOOL_GOOGLE_STATE_HOME to a full path." >&2
  exit 1
fi

script_dir=$(cd "$(dirname "$0")" && pwd -P)
repo_root=$(cd "$script_dir/.." && pwd -P)
clasp_dir="$repo_root/.config/clasp"
clasp_bin="$clasp_dir/node_modules/.bin/clasp"
state_file="$state_dir/scripts/$name.json"

tmp_dir=
cleanup() {
  if [ -n "$tmp_dir" ] && [ -d "$tmp_dir" ]; then
    rm -rf "$tmp_dir"
    tmp_dir=
  fi
}
trap cleanup EXIT
trap 'cleanup; echo "Cancelled. Nothing was sent." >&2; exit 130' INT
trap 'cleanup; exit 143' HUP TERM

tmp_dir=$(mktemp -d) || {
  echo "Could not create a temporary folder." >&2
  exit 1
}
chmod 700 "$tmp_dir" || {
  echo "Could not restrict permissions on the temporary folder." >&2
  exit 1
}

(cd "$repo_root" && bun run --silent start script check "$name") >/dev/null || {
  echo "Script check failed. Fix the script before sending it up." >&2
  exit 1
}

push_dir="$tmp_dir/push"
mkdir -p "$push_dir" || {
  echo "Could not create the staging folder." >&2
  exit 1
}

(cd "$repo_root" && bun run --silent start script prepare "$name" "$push_dir") || exit 1

printf 'Type yes to send this to your Google account: '
if ! IFS= read -r answer; then
  answer=
fi
if [ "$answer" != "yes" ]; then
  echo "Cancelled. Nothing was sent." >&2
  exit 1
fi

existing_id=
if [ -e "$state_file" ]; then
  existing_id=$(bun --no-env-file -e '
    import { readFileSync } from "node:fs";
    const data = JSON.parse(readFileSync(process.argv[1], "utf8"));
    const id = typeof data === "object" && data !== null ? data.scriptId : undefined;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) process.exit(1);
    process.stdout.write(id);
  ' "$state_file" 2>/dev/null) || {
    echo "Saved script state is invalid: $state_file. Repair or remove it, then try again." >&2
    exit 1
  }
fi

(cd "$clasp_dir" && bun install --frozen-lockfile --ignore-scripts) >/dev/null || {
  echo "Could not install clasp. Check your network and try again." >&2
  exit 1
}

auth_file="$tmp_dir/clasprc.json"
login_dir="$tmp_dir/login"
mkdir -p "$login_dir" || {
  echo "Could not create the login folder." >&2
  exit 1
}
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
NO_UPDATE_NOTIFIER=1
export clasp_config_auth NO_UPDATE_NOTIFIER

if (cd "$login_dir" && exec bun --bun "$clasp_bin" login --creds "$client_file_abs" --use-project-scopes); then
  login_status=0
else
  login_status=$?
fi
if [ "$login_status" -ne 0 ] || [ ! -s "$auth_file" ]; then
  echo "Login failed. Nothing was sent." >&2
  exit 1
fi

script_id=$existing_id
if [ -z "$script_id" ]; then
  create_dir="$tmp_dir/create"
  mkdir -p "$create_dir" || {
    echo "Could not create the temporary create folder." >&2
    exit 1
  }
  create_out=$(cd "$create_dir" && bun --bun "$clasp_bin" create-script --type standalone --title "$script_title" --json) || {
    echo "Could not create the Google script." >&2
    exit 1
  }
  script_id=$(printf '%s' "$create_out" | bun --no-env-file -e '
    const text = await new Response(Bun.stdin.stream()).text();
    const data = JSON.parse(text);
    const id = typeof data === "object" && data !== null ? data.scriptId : undefined;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) process.exit(1);
    process.stdout.write(id);
  ' 2>/dev/null) || {
    echo "Could not read a valid script ID from clasp create-script." >&2
    exit 1
  }
  mkdir -p "$state_dir/scripts" || {
    echo "Could not create state folder: $state_dir/scripts." >&2
    exit 1
  }
  bun --no-env-file -e '
    import { renameSync, writeFileSync } from "node:fs";
    const file = process.argv[1];
    const scriptId = process.argv[2];
    const part = `${file}.tmp.${process.pid}`;
    writeFileSync(part, `${JSON.stringify({ scriptId, sentUpAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
    renameSync(part, file);
  ' "$state_file" "$script_id" || {
    echo "Could not save script ID to $state_file." >&2
    exit 1
  }
fi

printf '{"scriptId":"%s"}\n' "$script_id" > "$push_dir/.clasp.json"
push_out=$(cd "$push_dir" && bun --bun "$clasp_bin" push --force --json) || {
  echo "Could not push the Google script." >&2
  exit 1
}

printf '%s' "$push_out" | bun --no-env-file -e '
  import { basename } from "node:path";
  const text = await new Response(Bun.stdin.stream()).text();
  const data = JSON.parse(text);
  if (!Array.isArray(data)) process.exit(1);
  if (data.length === 0) process.exit(0);
  if (data.length !== 2) process.exit(1);
  const names = data.map((entry) => (typeof entry === "string" ? basename(entry) : "")).sort();
  if (names[0] !== "Code.js" || names[1] !== "appsscript.json") process.exit(1);
' 2>/dev/null || {
  echo "Push did not confirm both Code.js and appsscript.json." >&2
  exit 1
}

if [ -n "$existing_id" ]; then
  mkdir -p "$state_dir/scripts" || true
  bun --no-env-file -e '
    import { renameSync, writeFileSync } from "node:fs";
    const file = process.argv[1];
    const scriptId = process.argv[2];
    const part = `${file}.tmp.${process.pid}`;
    writeFileSync(part, `${JSON.stringify({ scriptId, sentUpAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
    renameSync(part, file);
  ' "$state_file" "$script_id" || true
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
