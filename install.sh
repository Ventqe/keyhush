#!/bin/sh
# keyhush installer for macOS and Linux.
# Uses Node.js 20.3+ if it is already installed. If it is missing, it downloads
# a private Node.js LTS copy into ~/.local/share/keyhush/node (no sudo and no
# system changes), gets keyhush, installs its dependencies, and starts it.
#
# Optional: set KEYHUSH_REF to a branch or tag (default: main).

set -eu

REF="${KEYHUSH_REF:-main}"
BASE_DIR="$HOME/.local/share/keyhush"
NODE_DIR="$BASE_DIR/node"
APP_DIR="$BASE_DIR/app"
NODE_DOWNLOAD_PAGE="https://nodejs.org/en/download"
TMP_DIR=""

info() {
    printf '%s\n' "$*"
}

fail() {
    printf '\nkeyhush installer: %s\n' "$*" >&2
    exit 1
}

cleanup() {
    if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
        rm -rf "$TMP_DIR"
    fi
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

need_tmp() {
    if [ -z "$TMP_DIR" ]; then
        TMP_DIR=$(mktemp -d 2>/dev/null) || fail "Could not create a temporary folder. Check that TMPDIR is writable and try again."
    fi
}

download() {
    url=$1
    out=$2
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$url" -o "$out" || return 1
    elif command -v wget >/dev/null 2>&1; then
        wget -q "$url" -O "$out" || return 1
    else
        fail "Need curl or wget to download files. Install curl (or wget) and try again."
    fi
}

# Check that the given node executable runs and is version 20.3 or newer.
version_ok() {
    output=$("$1" --version 2>/dev/null) || return 1
    version=${output#v}
    major=${version%%.*}
    rest=${version#*.}
    minor=${rest%%.*}
    case "$major" in
        ''|*[!0-9]*) return 1 ;;
    esac
    case "$minor" in
        ''|*[!0-9]*) return 1 ;;
    esac
    if [ "$major" -gt 20 ]; then
        return 0
    fi
    if [ "$major" -eq 20 ] && [ "$minor" -ge 3 ]; then
        return 0
    fi
    return 1
}

install_node() {
    os=$(uname -s 2>/dev/null || printf 'unknown')
    arch=$(uname -m 2>/dev/null || printf 'unknown')

    case "$os" in
        Linux) platform=linux ;;
        Darwin) platform=darwin ;;
        *)
            fail "Automatic Node.js install is not supported on this system ($os). Download Node.js 20.3 or newer from $NODE_DOWNLOAD_PAGE and run this installer again."
            ;;
    esac

    case "$arch" in
        x86_64|amd64) cpu=x64 ;;
        arm64|aarch64) cpu=arm64 ;;
        *)
            fail "Automatic Node.js install is not supported on this system ($os $arch). Download Node.js 20.3 or newer from $NODE_DOWNLOAD_PAGE and run this installer again."
            ;;
    esac

    info "Node.js 20.3 or newer was not found. Getting a private Node.js LTS copy..."
    need_tmp

    index_file="$TMP_DIR/node-index.json"
    if ! download "https://nodejs.org/dist/index.json" "$index_file"; then
        fail "Could not download the Node.js version list from https://nodejs.org/dist/index.json. Check your internet connection and try again."
    fi

    # index.json has one release per line. The first line with a quoted "lts"
    # value (not false) is the newest LTS release.
    node_version=$(grep '"lts":"' "$index_file" | head -n 1 | sed -E 's/.*"version":"([^"]+)".*/\1/')
    case "$node_version" in
        v[0-9]*) ;;
        *)
            fail "Could not find the latest Node.js LTS version. Download Node.js 20.3 or newer from $NODE_DOWNLOAD_PAGE and run this installer again."
            ;;
    esac

    file_name="node-$node_version-$platform-$cpu.tar.gz"
    node_url="https://nodejs.org/dist/$node_version/$file_name"
    archive="$TMP_DIR/$file_name"

    info "Downloading Node.js $node_version ($platform-$cpu)..."
    if ! download "$node_url" "$archive"; then
        fail "Could not download Node.js from $node_url. Check your internet connection and try again."
    fi

    info "Extracting Node.js into $NODE_DIR (private to your user account)..."
    mkdir -p "$BASE_DIR" || fail "Could not create $BASE_DIR. Check that your home folder is writable and try again."
    rm -rf "$NODE_DIR"
    mkdir -p "$NODE_DIR" || fail "Could not create $NODE_DIR. Check that your home folder is writable and try again."

    if ! tar -xzf "$archive" -C "$NODE_DIR" --strip-components=1 \
        || [ ! -x "$NODE_DIR/bin/node" ] \
        || ! version_ok "$NODE_DIR/bin/node"; then
        rm -rf "$NODE_DIR"
        fail "Could not extract or run the downloaded Node.js copy. Check that tar is installed, check free disk space, and try again."
    fi
}

# 1. Pick Node.js: system Node.js first, then the private copy, then download.
if command -v node >/dev/null 2>&1 && version_ok node; then
    NODE=node
    if ! command -v npm >/dev/null 2>&1; then
        fail "Found Node.js $(node --version), but npm is missing. Install a full Node.js 20.3+ build from $NODE_DOWNLOAD_PAGE and try again."
    fi
    info "Using Node.js $(node --version) from your system."
elif [ -x "$NODE_DIR/bin/node" ] && version_ok "$NODE_DIR/bin/node"; then
    NODE="$NODE_DIR/bin/node"
    PATH="$NODE_DIR/bin:$PATH"
    export PATH
    info "Using the private Node.js copy in $NODE_DIR."
else
    install_node
    NODE="$NODE_DIR/bin/node"
    PATH="$NODE_DIR/bin:$PATH"
    export PATH
    info "Using the private Node.js copy in $NODE_DIR."
fi

if [ "$NODE" != "node" ] && ! command -v npm >/dev/null 2>&1; then
    fail "npm was not found in $NODE_DIR/bin. Delete $NODE_DIR and run this installer again."
fi

# 2. Download keyhush and replace the private app folder.
need_tmp
app_archive="$TMP_DIR/keyhush.tar.gz"
app_url="https://github.com/Ventqe/keyhush/archive/$REF.tar.gz"

info "Downloading keyhush ($REF)..."
if ! download "$app_url" "$app_archive"; then
    fail "Could not download keyhush ('$REF') from $app_url. Check your internet connection and that the ref exists (for example main or a release tag), then try again."
fi

app_extract="$TMP_DIR/keyhush-extract"
mkdir -p "$app_extract" || fail "Could not create a folder in $TMP_DIR. Check free disk space and try again."

info "Extracting keyhush..."
if ! tar -xzf "$app_archive" -C "$app_extract"; then
    fail "Could not extract the keyhush download. Check free disk space and try again."
fi

source_dir=""
for entry in "$app_extract"/*; do
    if [ -d "$entry" ]; then
        source_dir="$entry"
        break
    fi
done
if [ -z "$source_dir" ]; then
    fail "The keyhush download had no source folder. Check that ref '$REF' exists and try again."
fi

mkdir -p "$BASE_DIR" || fail "Could not create $BASE_DIR. Check that your home folder is writable and try again."
rm -rf "$APP_DIR"
mv "$source_dir" "$APP_DIR" || fail "Could not move keyhush into $APP_DIR. Check that the folder is writable and try again."

# 3. Install dependencies. The prepare script builds dist/cli.js.
info "Installing keyhush dependencies..."
if ! (cd "$APP_DIR" && npm ci --no-audit --no-fund --include=dev); then
    fail "Could not install keyhush dependencies with npm. Check your internet connection and try again."
fi
if [ ! -f "$APP_DIR/dist/cli.js" ]; then
    fail "keyhush dependencies installed, but $APP_DIR/dist/cli.js is missing. Check the npm output above, then delete $APP_DIR and try again."
fi

# 4. Start keyhush. Clean up temporary files first because exec replaces this script.
cleanup
TMP_DIR=""
info "Starting keyhush..."
exec "$NODE" "$APP_DIR/dist/cli.js" "$@"
