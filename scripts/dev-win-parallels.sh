#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WIN_VM="${WIN_VM:-Windows 11}"
WIN_DEST="${WIN_DEST:-C:\\dev\\super-one}"
LOCK_STAMP="C:\\dev\\.super-one-lock.hash"
LAUNCHER_PS1="C:\\dev\\.super-one-launch.ps1"

resolve_win_src() {
  if [[ -n "${WIN_SRC:-}" ]]; then
    printf '%s' "$WIN_SRC"
    return
  fi
  local dev_root="$HOME/Developer/"
  if [[ "$ROOT_DIR" == "$dev_root"* ]]; then
    local rel="${ROOT_DIR#"$dev_root"}"
    printf 'Y:\\%s' "${rel//\//\\}"
    return
  fi
  printf 'Y:\\Projects\\super-one'
}

WIN_SRC_PATH="$(resolve_win_src)"

require_prlctl() {
  if ! command -v prlctl >/dev/null 2>&1; then
    echo "prlctl not found. Install Parallels Desktop Command Line Tools." >&2
    exit 1
  fi
}

ensure_vm_running() {
  local status
  status="$(prlctl status "$WIN_VM" 2>/dev/null || true)"
  if [[ -z "$status" ]]; then
    echo "Parallels VM '$WIN_VM' not found. Set WIN_VM to match \`prlctl list -a\`." >&2
    exit 1
  fi
  if [[ "$status" != *"running"* ]]; then
    echo "Starting Parallels VM '$WIN_VM'..."
    prlctl start "$WIN_VM"
  fi
}

win_exec() {
  prlctl exec "$WIN_VM" --current-user "$@"
}

sync_repo() {
  ensure_vm_running
  echo "Syncing $WIN_SRC_PATH -> $WIN_DEST ..."
  local rc=0
  win_exec robocopy "$WIN_SRC_PATH" "$WIN_DEST" /MIR /XJ /R:1 /W:1 /MT:8 \
    /XD node_modules .git out dist dist-terminal .turbo .next .expo .cache .dev-data .build .device-models .superone coverage storybook-static playwright-report test-results debug-data .artifacts .report Pods .gradle \
    "$WIN_SRC_PATH\\apps\\mobile\\ios" "$WIN_SRC_PATH\\apps\\mobile\\android" "$WIN_SRC_PATH\\apps\\desktop\\native" \
    /XF "*.sock" "*.log" "*.db-shm" "*.db-wal" ".DS_Store" \
    /NFL /NDL /NJH /NJS /NP || rc=$?
  if (( rc >= 8 )); then
    echo "robocopy failed with exit code $rc" >&2
    exit "$rc"
  fi
  echo "Sync complete (robocopy exit $rc)."
}

local_lock_hash() {
  shasum -a 256 "$ROOT_DIR/bun.lock" | awk '{print $1}'
}

needs_install() {
  local expected current has_nm
  expected="$(local_lock_hash)"
  has_nm="$(win_exec powershell -NoProfile -Command "if (Test-Path '$WIN_DEST\\node_modules') { 'yes' } else { 'no' }" | tr -d '\r\n')"
  if [[ "$has_nm" != "yes" ]]; then
    return 0
  fi
  current="$(win_exec powershell -NoProfile -Command "if (Test-Path '$LOCK_STAMP') { Get-Content '$LOCK_STAMP' -Raw } else { '' }" | tr -d '\r\n')"
  [[ "$current" != "$expected" ]]
}

launch_visible_window() {
  local run_install="$1"
  local run_dev="$2"
  local extra="$3"
  local hash
  hash="$(local_lock_hash)"
  local nl=$'\n'
  local script_body=""
  script_body+="\$ErrorActionPreference = 'Stop'${nl}"
  script_body+="\$Host.UI.RawUI.WindowTitle = 'SuperOne Windows Dev'${nl}"
  script_body+="\$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')${nl}"
  if [[ "$run_install" == "yes" ]]; then
    script_body+="Set-Location '${WIN_DEST}'${nl}"
    script_body+="Write-Host '==> bun install' -ForegroundColor Cyan${nl}"
    script_body+="bun install${nl}"
    script_body+="if (\$LASTEXITCODE -ne 0) { Write-Host 'bun install failed' -ForegroundColor Red; exit \$LASTEXITCODE }${nl}"
    script_body+="Set-Content -Path '${LOCK_STAMP}' -Value '${hash}' -NoNewline${nl}"
  fi
  if [[ "$run_dev" == "yes" ]]; then
    script_body+="Set-Location '${WIN_DEST}\\apps\\desktop'${nl}"
    script_body+="Write-Host '==> bun scripts/dev.ts${extra}' -ForegroundColor Cyan${nl}"
    script_body+="bun scripts/dev.ts${extra}${nl}"
  fi
  local b64
  b64="$(printf '%s' "$script_body" | base64 | tr -d '\n')"
  win_exec powershell -NoProfile -Command "\$bytes = [Convert]::FromBase64String('$b64'); [IO.File]::WriteAllBytes('$LAUNCHER_PS1', \$bytes); Start-Process powershell -ArgumentList '-NoExit','-ExecutionPolicy','Bypass','-File','$LAUNCHER_PS1'"
}

start_dev() {
  sync_repo
  local run_install="no"
  if needs_install; then
    run_install="yes"
  fi
  local extra=""
  for arg in "$@"; do
    if [[ "$arg" == "--devtools" ]]; then
      extra=" --devtools"
    fi
  done
  echo "Opening visible PowerShell window in '$WIN_VM'..."
  launch_visible_window "$run_install" "yes" "$extra"
}

cmd="${1:-start}"
shift || true

require_prlctl

case "$cmd" in
  sync)
    sync_repo
    ;;
  install)
    sync_repo
    echo "Opening visible PowerShell window for bun install in '$WIN_VM'..."
    launch_visible_window "yes" "no" ""
    ;;
  start)
    start_dev "$@"
    ;;
  *)
    echo "Usage: $0 [start|sync|install] [--devtools]" >&2
    exit 1
    ;;
esac
