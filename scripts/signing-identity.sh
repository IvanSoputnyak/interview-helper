#!/usr/bin/env bash
# Prints the code-signing identity for apps built here: $CODESIGN_IDENTITY, else the first Apple Development
# certificate, else "-" (ad hoc). A real certificate keeps an app's identity across rebuilds, so macOS permissions
# (Screen Recording, Desktop folder access) are granted once; ad hoc ties them to one exact build.
set -euo pipefail

identity="${CODESIGN_IDENTITY:-$(security find-identity -v -p codesigning | awk '/Apple Development/ { print $2; exit }')}"
echo "${identity:--}"
