#!/bin/sh
# Move files and directories to the OS trash using gio or trash-put.
# Usage: bash recycle.sh <path> [<path> ...]

set -eu

if [ "$#" -eq 0 ]; then
    echo "Usage: recycle.sh <path> [<path> ...]" >&2
    exit 2
fi

if ! command -v gio >/dev/null 2>&1 && ! command -v trash-put >/dev/null 2>&1; then
    echo "No trash helper found; install gio or trash-cli." >&2
    exit 127
fi

for target in "$@"; do
    case "$target" in
        ""|/)
            echo "Refusing dangerous path: $target" >&2
            exit 1
            ;;
    esac
    resolved=$(realpath -m -- "$target" 2>/dev/null || printf '%s' "$target")
    if [ "$resolved" = "/" ]; then
        echo "Refusing dangerous path: $target" >&2
        exit 1
    fi
    if [ ! -e "$target" ] && [ ! -L "$target" ]; then
        echo "Path not found: $target" >&2
        exit 1
    fi
done

if command -v gio >/dev/null 2>&1; then
    exec gio trash -- "$@"
fi
exec trash-put -- "$@"
