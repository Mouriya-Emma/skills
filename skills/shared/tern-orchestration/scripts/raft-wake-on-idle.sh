#!/bin/sh
pane=$1
anchor=$2
channel=$3
label=${4:-tern pane}
interval=${TERN_WAKE_INTERVAL:-5}
since=${TERN_WAKE_SINCE:-$(( $(date +%s) - 30 ))}
timeout=${TERN_WAKE_TIMEOUT:-0}
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out=$("$script_dir/tern-watch-pane.sh" "$pane" --mode auto --since "$since" --interval "$interval" --settle 2 --timeout "$timeout")
status=$(printf '%s\n' "$out" | python3 -I -c 'import json,sys
try:
    print(json.load(sys.stdin).get("status","inspect_failed"))
except Exception:
    print("inspect_failed")')
printf 'pane %s -> %s\n' "$pane" "$status"
title=$(python3 -I -c 'import sys; h="pane "+sys.argv[2]+" -> "+sys.argv[3]+": "; print(h+sys.argv[1][:500-len(h)])' "$label" "$pane" "$status")
raft reminder schedule --delay-seconds 1 --message-id "$anchor" --channel "$channel" --title "$title"
