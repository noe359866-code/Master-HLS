#!/usr/bin/env bash
set -euo pipefail

# Beamup's CLI warns that pushing the same commit may not redeploy. Dokku only
# runs its receive/post-deploy hooks when Git updates master. Keep an empty
# commit local to the runner if the first push reports that master is unchanged.
push_log=$(mktemp "${RUNNER_TEMP:-/tmp}/beamup-push.XXXXXX")
trap 'rm -f "$push_log"' EXIT

push_to_beamup() {
  LC_ALL=C git push --porcelain --force beamup HEAD:master 2>&1 | tee "$push_log"
}

up_to_date() {
  grep -Eq '^[=][[:space:]]|Everything up-to-date' "$push_log"
}

push_to_beamup
if up_to_date; then
  echo '::notice::Beamup ya tiene este commit; crearé un commit vacío solo en el runner para forzar el redespliegue.'
  git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit --allow-empty \
    -m "Beamup redeploy: run ${GITHUB_RUN_ID:-local} attempt ${GITHUB_RUN_ATTEMPT:-1}" \
    -m "Source commit: ${GITHUB_SHA:-unknown}"
  push_to_beamup
  if up_to_date; then
    echo '::error::Beamup sigue reportando que master no cambió; no se pudo forzar el redespliegue.'
    exit 1
  fi
fi
