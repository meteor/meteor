#!/usr/bin/env bash

set -euo pipefail

REPO_ROOT=$(pwd)
TARGET_DIR="${DEV_BUNDLE_TARGET_DIR:-${REPO_ROOT}/dev_bundle}"
REUSE_DIR="${DEV_BUNDLE_REUSE_DIR:-${TARGET_DIR}}"
GENERATE_SCRIPT="${DEV_BUNDLE_GENERATE_SCRIPT:-${REPO_ROOT}/scripts/generate-dev-bundle.sh}"
SKIP_VERIFY="${DEV_BUNDLE_SKIP_VERIFY:-0}"

METEOR_SCRIPT="${REPO_ROOT}/meteor"
if [ ! -f "$METEOR_SCRIPT" ]; then
    echo "Missing meteor launcher at ${METEOR_SCRIPT}" >&2
    exit 1
fi

BUNDLE_VERSION=$(perl -ne 'print $1 if /^BUNDLE_VERSION=(\S+)/' "$METEOR_SCRIPT")
if [ -z "$BUNDLE_VERSION" ]; then
    echo "BUNDLE_VERSION not found in ${METEOR_SCRIPT}" >&2
    exit 1
fi

INPUT_FILES=(
    "${REPO_ROOT}/scripts/build-dev-bundle-common.sh"
    "${REPO_ROOT}/scripts/generate-dev-bundle.sh"
    "${REPO_ROOT}/scripts/dev-bundle-tool-package.js"
    "${REPO_ROOT}/scripts/dev-bundle-server-package.js"
)

for input_file in "${INPUT_FILES[@]}"; do
    if [ ! -f "$input_file" ]; then
        echo "Missing dev_bundle input file: ${input_file}" >&2
        exit 1
    fi
done

hash_stream() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 | awk '{print $1}'
    else
        echo "Neither sha256sum nor shasum is available" >&2
        exit 1
    fi
}

INPUTS_HASH=$(
    {
        printf 'BUNDLE_VERSION=%s\n' "$BUNDLE_VERSION"
        for input_file in "${INPUT_FILES[@]}"; do
            printf 'FILE=%s\n' "$(basename "$input_file")"
            cat "$input_file"
            printf '\n'
        done
    } | hash_stream
)

CURRENT_VERSION=""
if [ -f "${TARGET_DIR}/.bundle_version.txt" ]; then
    CURRENT_VERSION=$(tr -d '[:space:]' < "${TARGET_DIR}/.bundle_version.txt")
fi

CURRENT_HASH=""
if [ -f "${TARGET_DIR}/.dev_bundle_inputs_hash" ]; then
    CURRENT_HASH=$(tr -d '[:space:]' < "${TARGET_DIR}/.dev_bundle_inputs_hash")
fi

if [ -x "${TARGET_DIR}/bin/node" ] \
    && [ "$CURRENT_VERSION" = "$BUNDLE_VERSION" ] \
    && [ "$CURRENT_HASH" = "$INPUTS_HASH" ]; then
    echo "dev_bundle matches current build inputs (${INPUTS_HASH}); skipping rebuild."
    exit 0
fi

echo "Rebuilding dev_bundle (current version='${CURRENT_VERSION}', expected='${BUNDLE_VERSION}', hash='${INPUTS_HASH}')."

DEV_BUNDLE_REUSE_DIR="$REUSE_DIR" \
DEV_BUNDLE_OUTPUT_DIR="$TARGET_DIR" \
bash "$GENERATE_SCRIPT"

if [ "$SKIP_VERIFY" != "1" ]; then
    "${TARGET_DIR}/bin/node" "${REPO_ROOT}/scripts/ci/verify-dev-bundle-smoke.js" \
        --dev-bundle "$TARGET_DIR" \
        --skip-meteor-boot
fi

printf '%s\n' "$INPUTS_HASH" > "${TARGET_DIR}/.dev_bundle_inputs_hash"
