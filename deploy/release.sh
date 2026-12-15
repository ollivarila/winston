#!/usr/bin/env bash
# Runs on the server, from an unpacked release: release.sh <release>. Swaps ~/winston/current to that release, restarts
# the services and checks that they come up and stay up. If not, puts the previous release back and fails.
# The output ends up in public CI logs, so it never includes the services' own logs.
set -euo pipefail

units=(winston winston-publisher@discord winston-publisher@webhook winston-publisher@news winston-publisher@spotify)
unit_files=(winston.service winston-publisher@.service)
up_timeout=${UP_TIMEOUT:-90} # seconds; leaves room for a failed start or two, retried by systemd
settle=${SETTLE:-15}         # seconds; longer than RestartSec, so a crash right after startup shows

root=$HOME/winston
unit_dir=$HOME/.config/systemd/user
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}

point_to() {
  ln -sfn "$1" "$root/current.tmp" && mv -T "$root/current.tmp" "$root/current"
}

# Changes every time a unit starts.
invocation() {
  systemctl --user show -p InvocationID --value "$1"
}

# Running, and logged that it is ready since it last started.
is_up() {
  systemctl --user is-active --quiet "$1" || return 1
  local logged
  logged=$(journalctl --user -q -o cat "_SYSTEMD_INVOCATION_ID=$(invocation "$1")") || return 1
  [[ $logged == *'"event":"winston.up"'* || $logged == *'"event":"publisher.up"'* ]]
}

start() {
  systemctl --user daemon-reload && systemctl --user enable --quiet "$@" && systemctl --user restart "$@"
}

stay_up() {
  local deadline=$((SECONDS + up_timeout)) unit
  local -A started
  for unit in "$@"; do
    until is_up "$unit"; do
      if ((SECONDS >= deadline)); then
        echo "$unit did not come up within ${up_timeout}s"
        return 1
      fi
      sleep 1
    done
    started[$unit]=$(invocation "$unit")
  done
  sleep "$settle"
  for unit in "$@"; do
    if ! is_up "$unit" || [[ $(invocation "$unit") != "${started[$unit]}" ]]; then
      echo "$unit came up, then stopped"
      return 1
    fi
  done
}

release=$root/releases/$1
previous=$(readlink "$root/current" || true)
backup=$(mktemp -d)
trap 'rm -rf "$backup"' EXIT

# Without a readable journal every release would look broken.
if [[ -n $previous && -z $(journalctl --user -q -n 1 -o cat) ]]; then
  echo "Cannot read the user journal; nothing changed"
  exit 1
fi

previous_units=()
for unit in "${units[@]}"; do
  if systemctl --user is-enabled --quiet "$unit" 2>/dev/null; then previous_units+=("$unit"); fi
done
mkdir -p "$unit_dir"
for file in "${unit_files[@]}"; do
  if [[ -e $unit_dir/$file ]]; then cp "$unit_dir/$file" "$backup/"; fi
  cp "$release/deploy/$file" "$unit_dir/"
done

point_to "$release"
if start "${units[@]}" && stay_up "${units[@]}"; then
  echo "Release $1 is up"
  # Keep the 5 newest. An unpacked release has the time it was built, so a redeployed old one is marked as new first.
  touch "$release"
  cd "$root/releases"
  ls -1t | tail -n +6 | xargs -r rm -rf
  exit 0
fi

echo "Release $1 failed; on the server, see: journalctl --user -t winston"
if [[ -z $previous || $previous == "$release" || ! -d $previous ]]; then
  echo "No previous release to put back"
  exit 1
fi

# The unit files too, and without services that are new in this release.
for unit in "${units[@]}"; do
  if [[ " ${previous_units[*]} " != *" $unit "* ]]; then systemctl --user disable --quiet --now "$unit" || true; fi
done
cp "$backup"/* "$unit_dir/"
point_to "$previous"
if start "${previous_units[@]}" && stay_up "${previous_units[@]}"; then
  echo "Put back ${previous##*/}"
else
  echo "Put back ${previous##*/}, but it does not stay up either"
fi
exit 1
