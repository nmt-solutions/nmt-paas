#!/bin/sh
set -eu
umask 077
base="$HOME/.local/share/nmt-preview"
scripts=$(cd "$(dirname "$0")" && pwd)
test "$scripts" = "$base/web/scripts/private-preview"
cd "$base"
grep -Eq '^nmt-paas preview [a-f0-9]{40}$' OWNER
test "$(id -u)" != 0
mkdir -p replica run
exec 9>run/release.lock
flock -n 9 || { echo "Another release is running" >&2; exit 1; }

export PATH="$base/libexec/usr/bin:$base/libexec:$PATH"
export LD_LIBRARY_PATH="$base/libexec/usr/lib/x86_64-linux-gnu"
pg="$base/libexec/usr/lib/postgresql/18/bin"
units="$HOME/.config/systemd/user"
for binary in systemctl systemd-notify bwrap ssh ssh-keygen qemu-system-x86_64 curl git python3 tar node; do
  command -v "$binary" >/dev/null || { echo "Missing host package: $binary" >&2; exit 1; }
done
for file in keys/pg-app keys/redis keys/private-app-host.pem keys/private-app-access; do
  test -s "$file"
  test "$(stat -c %a "$file")" = 600
  test "$(stat -c %u "$file")" = "$(id -u)"
done
test -s replica/connection.json
test -s private/apps.json
test "$(loginctl show-user "$(id -un)" -p Linger --value)" = yes
echo '0adde40d1b7dfa57c8bc83cbc319758c3ec6ebba21363bb2fa752ea6b267ad1b  libexec/node' | sha256sum -c -
echo '75dd9ec32ba3251dc02561916c1667fca8567e13f1de3a2e2597281f49af85ba  libexec/nmt-manager' | sha256sum -c -

# Database and queue data belong to the paired host. Never initialize a
# replacement cluster or point a failed connection at a different database.
test -s data/postgres/PG_VERSION
test -s keys/redis.conf
if ! test -x "$pg/postgres" || ! test -x libexec/usr/bin/redis-server; then
  (
    cd packages
    sha256sum -c "$scripts/packages.sha256"
    while read -r checksum package; do
      dpkg-deb -x "$package" "$base/libexec"
    done < "$scripts/packages.sha256"
  )
fi
"$pg/postgres" --version | grep -F 'PostgreSQL) 18.7 '
redis-server --version | grep -F 'v=8.0.5 '
systemctl --user enable --now nmt-preview-postgres nmt-preview-redis
db() {
  "$pg/psql" -X -q -v ON_ERROR_STOP=1 -h "$base/run" -p 15432 -d nmt_preview "$@"
}
for attempt in $(seq 1 30); do
  if "$pg/pg_isready" -q -h "$base/run" -p 15432 -d nmt_preview &&
     test "$(REDISCLI_AUTH=$(cat keys/redis) redis-cli -h 127.0.0.1 -p 16379 ping)" = PONG; then
    break
  fi
  test "$attempt" -lt 30 || exit 1
  sleep 1
done
test "$(db -Atc 'select current_database()')" = nmt_preview
db -1 -f "$scripts/engine.sql"
systemctl --user enable --now nmt-preview-node
curl -fsS --retry 5 --retry-connrefused --max-time 4 http://127.0.0.1:18081/api/v1/health >/dev/null
sh "$scripts/provision-vm.sh"
for file in "$scripts"/nmt-replica-*.service; do
  if ! cmp -s "$file" "$units/$(basename "$file")"; then
    install -m600 "$file" "$units/"
  fi
done
systemctl --user daemon-reload
systemctl --user enable --now nmt-replica-vm nmt-replica-engine
for attempt in $(seq 1 60); do
  if test "$(curl -fs --max-time 3 --unix-socket replica/engine.sock http://localhost/_ping)" = OK; then
    break
  fi
  test "$attempt" -lt 60 || exit 1
  sleep 3
done
replica/vm/guest sh -se < "$scripts/guest-services.sh"
node "$scripts/prepare-builder.mjs"

npm_host() {
  node "$base/private/npm/bin/npm-cli.js" "$@"
}
require_idle() {
  busy=$(db -Atc "SELECT count(*) FROM \"PreviewExecution\" WHERE
    (NOT complete AND phase <> 'failed') OR publication->>'status' IN ('pending','publishing')")
  test "$busy" = 0 || { echo 'Wait for in-flight deployments' >&2; exit 1; }
}
check_routes() {
  (cd "$base/web" && node --import tsx scripts/private-preview/check-routes.mjs "$1")
}
cd web
lock=$(sha256sum package-lock.json | cut -d' ' -f1)
if ! test -x node_modules/.bin/tsx ||
   { test -f ../replica/dependencies && test "$(cat ../replica/dependencies)" != "$lock"; } ||
   ! npm_host ls --workspaces --depth=0 >/dev/null 2>&1; then
  require_idle
  npm_host ci --ignore-scripts --no-audit --no-fund
fi
printf '%s\n' "$lock" > ../replica/dependencies
npm_host run build --workspace @repo/database --workspace @repo/redis --workspace @repo/queues
check_routes router
fingerprint=$(
  find apps/worker/src apps/api/src packages/database/src packages/redis/src packages/queues/src scripts/private-preview \
    -type f -print0 | sort -z | xargs -0 sha256sum
  sha256sum package-lock.json scripts/release-builder.mjs ../replica/connection.json ../private/apps.json
)
release=$(printf '%s' "$fingerprint" | sha256sum | cut -c1-16)
cd "$base"
if test -f replica/release && test "$(cat replica/release)" = "$release" &&
   systemctl --user is-active --quiet nmt-replica-worker &&
   systemctl --user is-active --quiet nmt-replica-ingress; then
  check_routes ingress
  echo "Release $release already active"
  exit 0
fi

# Never restart a worker in the middle of an app build or registry push.
require_idle
systemctl --user restart nmt-replica-worker
systemctl --user enable nmt-replica-worker
if systemctl --user is-active --quiet nmt-preview-apps; then
  # The retired runner owns the loopback port until its replacement responds.
  check_routes migrate
  systemctl --user stop nmt-preview-apps
  restore_legacy() {
    systemctl --user stop nmt-replica-ingress
    systemctl --user start nmt-preview-apps
  }
  trap restore_legacy EXIT
  systemctl --user start nmt-replica-ingress
  check_routes ingress
  systemctl --user disable nmt-preview-apps
  trap - EXIT
else
  systemctl --user restart nmt-replica-ingress
  check_routes ingress
fi
systemctl --user enable nmt-replica-ingress
systemctl --user is-active nmt-replica-worker nmt-replica-ingress
printf '%s\n' "$release" > replica/release.tmp
mv replica/release.tmp replica/release
echo "Activated preview release $release"
