#!/usr/bin/env bash
# Run Redis and MinIO directly on the host, for development without Docker.
#
#   npm run services:native start|stop|status
#
# Requires `redis-server` and `minio` on PATH (macOS: brew install redis minio
# ffmpeg). PostgreSQL is expected to be running already. Data and pid files
# live in .data/, which is git-ignored. MinIO credentials are read from .env.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$ROOT/.data"
mkdir -p "$DATA/redis" "$DATA/minio"

env_value() {
  # Read KEY from .env without sourcing it (values may contain shell syntax).
  grep -E "^$1=" "$ROOT/.env" 2>/dev/null | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'
}

is_running() {
  [[ -f "$1" ]] && kill -0 "$(cat "$1")" 2>/dev/null
}

start_redis() {
  if is_running "$DATA/redis.pid"; then echo "redis: already running"; return; fi
  command -v redis-server >/dev/null || { echo "redis-server not found (brew install redis)"; exit 1; }
  redis-server --port 6379 --bind 127.0.0.1 --dir "$DATA/redis" --daemonize yes \
    --pidfile "$DATA/redis.pid" --logfile "$DATA/redis.log" --save "" --appendonly no >/dev/null
  echo "redis: started on 127.0.0.1:6379"
}

start_minio() {
  if is_running "$DATA/minio.pid"; then echo "minio: already running"; return; fi
  command -v minio >/dev/null || { echo "minio not found (brew install minio)"; exit 1; }
  local user pass
  user="$(env_value STORAGE_ACCESS_KEY)"; pass="$(env_value STORAGE_SECRET_KEY)"
  [[ -n "$user" && -n "$pass" ]] || { echo "STORAGE_ACCESS_KEY / STORAGE_SECRET_KEY missing in .env (run: npm run setup -- --native)"; exit 1; }
  MINIO_ROOT_USER="$user" MINIO_ROOT_PASSWORD="$pass" \
    nohup minio server "$DATA/minio" --address 127.0.0.1:9000 --console-address 127.0.0.1:9001 \
    >"$DATA/minio.log" 2>&1 &
  echo $! >"$DATA/minio.pid"
  echo "minio: started on 127.0.0.1:9000 (console :9001)"
}

stop_one() {
  local name="$1" pid_file="$DATA/$1.pid"
  if is_running "$pid_file"; then
    kill "$(cat "$pid_file")" && echo "$name: stopped"
  else
    echo "$name: not running"
  fi
  rm -f "$pid_file"
}

case "${1:-start}" in
  start)
    [[ -f "$ROOT/.env" ]] || { echo "No .env yet. Run: npm run setup -- --native"; exit 1; }
    start_redis
    start_minio
    ;;
  stop)
    stop_one redis
    stop_one minio
    ;;
  status)
    for svc in redis minio; do
      if is_running "$DATA/$svc.pid"; then echo "$svc: running (pid $(cat "$DATA/$svc.pid"))"; else echo "$svc: stopped"; fi
    done
    ;;
  *)
    echo "usage: native-services.sh start|stop|status"; exit 2 ;;
esac
