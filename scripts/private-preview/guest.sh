#!/bin/sh
set -eu
cd "$HOME/.local/share/nmt-preview/replica/vm"
exec ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=12 \
  -o UserKnownHostsFile="$PWD/known_hosts" -o IdentitiesOnly=yes \
  -i "$PWD/controller" -p 18222 root@127.0.0.1 "$@"
