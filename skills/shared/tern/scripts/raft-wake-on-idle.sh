#!/bin/sh
exec "$(dirname "$0")/../../tern-orchestration/scripts/raft-wake-on-idle.sh" "$@"
