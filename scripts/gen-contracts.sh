#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo"

env -u GIT_CONFIG_GLOBAL UPDATE_CONTRACTS=1 cargo test --locked -p loka-shared --test dto_parity
