#!/bin/sh
set -eu
test "$(hostname)" = nmt-preview-docker
if ! apk --no-network fix --simulate >/dev/null 2>&1; then
  echo 'Repair incomplete guest packages before releasing' >&2
  exit 1
fi
test "$(docker version -f '{{.Server.Version}}')" = 29.10.2
if ! apk info -e docker-cli-buildx >/dev/null; then
  apk add --no-cache docker-cli-buildx=0.39.1-r0
fi
docker buildx version | grep -F '0.39.1'
if ! docker network inspect app-network >/dev/null 2>&1; then
  docker network create app-network
fi
test "$(docker network inspect -f '{{.Driver}}' app-network)" = bridge

# Refuse an unexpected service instead of replacing state or claiming its name.
ensure_service() {
  name=$1
  image=$2
  digest=$3
  shift 3
  reference="$image@sha256:$digest"
  if ! docker image inspect "$reference" >/dev/null 2>&1; then
    docker pull "$reference"
  fi
  if ! docker container inspect "$name" >/dev/null 2>&1; then
    docker run -d --name "$name" --restart unless-stopped "$@"
  fi
  test "$(docker inspect -f '{{.Image}}' "$name")" = "$(docker image inspect -f '{{.Id}}' "$reference")"
  if test "$(docker inspect -f '{{.State.Running}}' "$name")" != true; then
    docker start "$name"
  fi
}

router=fd5932c796f7e2db9fd6bff485ef693d53797f0ee8ad03dc68aa424ea6f21958
registry=a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373
ensure_service preview-router traefik "$router" --network app-network -p 80:80 \
  -v /var/run/docker.sock:/var/run/docker.sock:ro "traefik@sha256:$router" \
  --providers.docker=true --providers.docker.exposedbydefault=false \
  --providers.docker.network=app-network --entrypoints.web.address=:80
ensure_service preview-registry registry "$registry" -p 127.0.0.1:5000:5000 \
  -v preview-storage:/var/lib/registry "registry@sha256:$registry"

test "$(docker port preview-registry 5000/tcp)" = 127.0.0.1:5000
for attempt in $(seq 1 30); do
  if wget -q -T 3 -O /dev/null http://127.0.0.1:5000/v2/ &&
     wget -S -T 3 -O /dev/null http://127.0.0.1/ 2>&1 | grep -q '404 Not Found'; then
    echo 'Private registry and router ready'
    exit 0
  fi
  sleep 1
done
echo 'Private services failed their HTTP checks' >&2
exit 1
