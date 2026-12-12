#!/usr/bin/env bash
set -euo pipefail

IMAGE="${TEST_DB_IMAGE:-postgres:16-alpine}"
DB_USER="${TEST_DB_USER:-loka}"
DB_PASS="${TEST_DB_PASSWORD:-loka}"
DB_NAME="${TEST_DB_NAME:-loka_test}"
TMPFS_SIZE="${TEST_DB_TMPFS_SIZE:-512m}"

docker_cmd() {
  if [ -z "${DOCKER_CONFIG:-}" ] && [ ! -r "${HOME}/.docker/config.json" ]; then
    local cfg="${TMPDIR:-/tmp}/loka-docker-cfg"
    mkdir -p "$cfg"
    DOCKER_CONFIG="$cfg" docker "$@"
  else
    docker "$@"
  fi
}

container_url() {
  local name="$1"
  local port
  port="$(docker_cmd port "$name" 5432/tcp | head -n 1 | awk -F: '{print $NF}')"
  if [ -z "$port" ]; then
    echo "failed to resolve mapped port for container $name" >&2
    return 1
  fi
  printf 'postgres://%s:%s@127.0.0.1:%s/%s' "$DB_USER" "$DB_PASS" "$port" "$DB_NAME"
}

wait_ready() {
  local name="$1"
  local i
  for i in $(seq 1 100); do
    if docker_cmd exec "$name" pg_isready -h 127.0.0.1 -p 5432 -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.1
  done
  echo "postgres container $name did not become ready in time" >&2
  docker_cmd logs "$name" >&2 || true
  return 1
}

start_container() {
  local name="$1"
  local bind_port="${TEST_DB_PORT:-0}"
  docker_cmd rm -f "$name" >/dev/null 2>&1 || true
  docker_cmd run -d \
    --name "$name" \
    --tmpfs "/var/lib/postgresql/data:rw,size=${TMPFS_SIZE}" \
    -e "POSTGRES_USER=${DB_USER}" \
    -e "POSTGRES_PASSWORD=${DB_PASS}" \
    -e "POSTGRES_DB=${DB_NAME}" \
    -p "127.0.0.1:${bind_port}:5432" \
    "$IMAGE" \
    -c fsync=off \
    -c synchronous_commit=off \
    -c full_page_writes=off \
    -c max_connections=200 >/dev/null
  wait_ready "$name"
}

stop_container() {
  local name="$1"
  docker_cmd rm -f "$name" >/dev/null 2>&1 || true
}

migrate_container() {
  local name="$1"
  local root
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  docker_cmd exec -i "$name" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
SQL
  local f version
  for f in "$root"/migrations/[0-9]*.sql; do
    version="$(basename "$f")"
    if head -n 1 "$f" | grep -q '^-- no-transaction'; then
      docker_cmd exec -i "$name" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 < "$f" >/dev/null
      docker_cmd exec -i "$name" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -c "INSERT INTO schema_migrations (version) VALUES ('$version') ON CONFLICT DO NOTHING" >/dev/null
    else
      {
        cat "$f"
        printf '\nINSERT INTO schema_migrations (version) VALUES (%s) ON CONFLICT DO NOTHING;\n' "'$version'"
      } | docker_cmd exec -i "$name" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 --single-transaction >/dev/null
    fi
  done
}

usage() {
  cat >&2 <<'EOF'
Usage: scripts/test-db.sh <start|stop|migrate|run <command...>>
EOF
  exit 2
}

cmd="${1:-}"
[ -n "$cmd" ] || usage
shift

case "$cmd" in
  start)
    name="${TEST_DB_CONTAINER:-loka-test-db}"
    start_container "$name"
    url="$(container_url "$name")"
    printf '%s\n' "$url"
    ;;
  stop)
    name="${TEST_DB_CONTAINER:-loka-test-db}"
    stop_container "$name"
    ;;
  migrate)
    name="${TEST_DB_CONTAINER:-loka-test-db}"
    migrate_container "$name"
    ;;
  run)
    [ "$#" -gt 0 ] || usage
    name="${TEST_DB_CONTAINER:-loka-test-db-$$-$RANDOM}"
    cleanup() {
      stop_container "$name"
    }
    trap cleanup EXIT INT TERM
    start_container "$name"
    url="$(container_url "$name")"
    export TEST_DATABASE_URL="$url"
    export REQUIRE_TEST_DB=1
    "$@"
    ;;
  *)
    usage
    ;;
esac
