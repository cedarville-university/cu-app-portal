#!/bin/sh
set -eu

cd "$(dirname "$0")/../.."

if [ "$#" -eq 0 ]; then
  set -- repository-import publish
elif [ "$#" -eq 1 ] && [ "$1" = "--all" ]; then
  set -- repository-import publish mcp-enrollment database-backup
fi

for worker do
  case "$worker" in
    repository-import|publish|mcp-enrollment|database-backup) ;;
    *)
      printf 'Usage: npm run preflight:workers -- [--all | repository-import|publish|mcp-enrollment|database-backup ...]\n' >&2
      exit 2
      ;;
  esac
done

printf 'Selected worker images: %s\n' "$*"

if ! docker info >/dev/null 2>&1; then
  printf 'Start Docker and make sure the current account can access it before running the worker preflight.\n' >&2
  exit 1
fi

scan_dir=$(mktemp -d "${TMPDIR:-/tmp}/cu-launch-worker-preflight.XXXXXX")
# Use the physical path for Docker Desktop bind mounts and keep the archive out of the build context.
scan_dir=$(cd "$scan_dir" && pwd -P)
tag=$(basename "$scan_dir" | tr '[:upper:]' '[:lower:]')
image="cu-launch-worker-preflight:$tag"
# Match the Trivy version used by the worker deployment workflows.
trivy_image='ghcr.io/aquasecurity/trivy:0.70.0@sha256:be1190afcb28352bfddc4ddeb71470835d16462af68d310f9f4bca710961a41e'

cleanup() {
  docker image rm "$image" >/dev/null 2>&1 || :
  rm -f "$scan_dir/worker.tar"
  rmdir "$scan_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

failed=0
for worker do
  printf '\nBuilding %s for linux/amd64 with fresh Debian package indexes.\n' "$worker"
  if docker buildx build --platform linux/amd64 --pull --no-cache --load \
    --file "workers/$worker/Dockerfile" --tag "$image" . &&
    docker image save --output "$scan_dir/worker.tar" "$image" &&
    docker run --rm \
      --mount "type=bind,source=$scan_dir,target=/scan,readonly" \
      --mount type=volume,source=cu-launch-trivy-cache,target=/cache \
      "$trivy_image" image --cache-dir /cache --input /scan/worker.tar \
      --format table --exit-code 1 --ignore-unfixed --severity CRITICAL,HIGH; then
    printf 'Passed: %s\n' "$worker"
  else
    printf 'Failed: %s. See the build or scan output above.\n' "$worker" >&2
    failed=1
  fi
  rm -f "$scan_dir/worker.tar"
done

exit "$failed"
