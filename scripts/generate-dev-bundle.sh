#!/usr/bin/env bash

set -e
set -u

# Read the bundle version from the meteor shell script.
BUNDLE_VERSION=$(perl -ne 'print $1 if /BUNDLE_VERSION=(\S+)/' meteor)
if [ -z "$BUNDLE_VERSION" ]; then
    echo "BUNDLE_VERSION not found"
    exit 1
fi

source "$(dirname $0)/build-dev-bundle-common.sh"
echo CHECKOUT DIR IS "$CHECKOUT_DIR"
echo BUILDING DEV BUNDLE "$BUNDLE_VERSION" IN "$DIR"

cd "$DIR"

reuseNodeFromDir() {
    if [ -z "${DEV_BUNDLE_REUSE_DIR:-}" ]; then
        return 1
    fi
    if [ ! -x "${DEV_BUNDLE_REUSE_DIR}/bin/node" ] \
        || [ ! -d "${DEV_BUNDLE_REUSE_DIR}/include/node" ] \
        || [ ! -d "${DEV_BUNDLE_REUSE_DIR}/lib/node_modules/npm" ]; then
        return 1
    fi

    local cached_node_version
    cached_node_version=$("${DEV_BUNDLE_REUSE_DIR}/bin/node" -v 2>/dev/null || true)
    if [ "$cached_node_version" != "v${NODE_VERSION}" ]; then
        return 1
    fi

    mkdir -p "$DIR/bin" "$DIR/lib/node_modules"
    cp -RPp "${DEV_BUNDLE_REUSE_DIR}/bin/node" "$DIR/bin/"
    for cmd in npm npx corepack; do
        if [ -e "${DEV_BUNDLE_REUSE_DIR}/bin/${cmd}" ] || [ -L "${DEV_BUNDLE_REUSE_DIR}/bin/${cmd}" ]; then
            cp -RPp "${DEV_BUNDLE_REUSE_DIR}/bin/${cmd}" "$DIR/bin/"
        fi
    done
    cp -RPp "${DEV_BUNDLE_REUSE_DIR}/include" "$DIR/"
    if [ -d "${DEV_BUNDLE_REUSE_DIR}/share" ]; then
        cp -RPp "${DEV_BUNDLE_REUSE_DIR}/share" "$DIR/"
    fi
    cp -RPp "${DEV_BUNDLE_REUSE_DIR}/lib/node_modules/npm" "$DIR/lib/node_modules/"

    echo "Reusing Node v${NODE_VERSION} from ${DEV_BUNDLE_REUSE_DIR}" >&2
    return 0
}

extractNodeFromTarGz() {
    LOCAL_TGZ="${CHECKOUT_DIR}/node_${PLATFORM}_v${NODE_VERSION}.tar.gz"
    if [ -f "$LOCAL_TGZ" ]
    then
        echo "Skipping download and installing Node from $LOCAL_TGZ" >&2
        tar zxf "$LOCAL_TGZ"
        return 0
    fi
    return 1
}

downloadNodeFromS3() {
    test -n "${NODE_BUILD_NUMBER}" || return 1
    S3_HOST="s3.amazonaws.com/com.meteor.jenkins"
    S3_TGZ="node_${UNAME}_${ARCH}_v${NODE_VERSION}.tar.gz"
    NODE_URL="https://${S3_HOST}/dev-bundle-node-${NODE_BUILD_NUMBER}/${S3_TGZ}"
    echo "Downloading Node from ${NODE_URL}" >&2
    curl "${NODE_URL}" | tar zx --strip 1
}


downloadOfficialNode() {
    NODE_URL="https://nodejs.org/dist/v${NODE_VERSION}/${NODE_TGZ}"
    echo "Downloading Node from ${NODE_URL}" >&2
    curl "${NODE_URL}" | tar zx --strip-components 1
}

downloadReleaseCandidateNode() {
    NODE_URL="https://nodejs.org/download/rc/v${NODE_VERSION}/${NODE_TGZ}"
    echo "Downloading Node from ${NODE_URL}" >&2
    curl "${NODE_URL}" | tar zx --strip-components 1
}

# Try each strategy in the following order:
reuseNodeFromDir || extractNodeFromTarGz || downloadNodeFromS3 || downloadOfficialNode || downloadReleaseCandidateNode

# Download MongoDB from mongodb.com. On Linux we use official builds chosen for
# the lowest practical glibc baseline: x86_64 uses the rhel93 build (glibc 2.34,
# keeping RHEL 9 / Amazon Linux 2023 and similar distros working), and aarch64
# uses ubuntu2204 (the oldest official aarch64 build MongoDB publishes). If a
# 32-bit Linux is used, download a 32-bit legacy version instead.
MONGO_VERSION=$MONGO_VERSION_64BIT

if [ $ARCH = "i686" ] && [ $OS = "linux" ]; then
    MONGO_VERSION=$MONGO_VERSION_32BIT
fi

reuseMongoFromDir() {
    if [ -z "${DEV_BUNDLE_REUSE_DIR:-}" ]; then
        return 1
    fi
    if [ ! -x "${DEV_BUNDLE_REUSE_DIR}/mongodb/bin/mongod" ] \
        || [ ! -x "${DEV_BUNDLE_REUSE_DIR}/mongodb/bin/mongos" ]; then
        return 1
    fi

    local cached_mongo_version
    cached_mongo_version=$("${DEV_BUNDLE_REUSE_DIR}/mongodb/bin/mongod" --version 2>/dev/null || true)
    if ! printf '%s\n' "$cached_mongo_version" | grep -Fq "db version v${MONGO_VERSION}"; then
        return 1
    fi

    mkdir -p "$DIR/mongodb/bin"
    cp -p "${DEV_BUNDLE_REUSE_DIR}/mongodb/bin/mongod" "${DEV_BUNDLE_REUSE_DIR}/mongodb/bin/mongos" "$DIR/mongodb/bin/"

    echo "Reusing MongoDB v${MONGO_VERSION} from ${DEV_BUNDLE_REUSE_DIR}" >&2
    return 0
}

if ! reuseMongoFromDir; then
    case $OS in
        macos) MONGO_BASE_URL="https://fastdl.mongodb.org/osx" ;;
        linux) MONGO_BASE_URL="https://fastdl.mongodb.org/linux" ;;
    esac

    if [ $OS = "macos" ] && [ "$(uname -m)" = "arm64" ] ; then
      MONGO_NAME="mongodb-macos-arm64-${MONGO_VERSION}"
    elif [ $OS = "linux" ] && [ "$ARCH" = "x86_64" ] ; then
      MONGO_NAME="mongodb-linux-x86_64-rhel93-${MONGO_VERSION}"
    elif [ $OS = "linux" ] && [ "$ARCH" != "i686" ] ; then
      MONGO_NAME="mongodb-linux-${ARCH}-ubuntu2204-${MONGO_VERSION}"
    else
      MONGO_NAME="mongodb-${OS}-${ARCH}-${MONGO_VERSION}"
    fi

    MONGO_TGZ="${MONGO_NAME}.tgz"
    MONGO_URL="${MONGO_BASE_URL}/${MONGO_TGZ}"
    echo "Downloading Mongo from ${MONGO_URL}"

    # The directory inside the archive does not reliably match the archive name:
    # macOS tarballs say "aarch64" where the URL says "arm64", and as of MongoDB 8
    # they also carry a doubled dash ("mongodb-macos-aarch64--8.0.29"). Strip that
    # top-level directory while unpacking so its name never has to be guessed at.
    rm -rf mongo-download
    mkdir mongo-download
    curl -L "${MONGO_URL}" | tar zx -C mongo-download --strip-components 1

    if [ ! -x "mongo-download/bin/mongod" ] || [ ! -x "mongo-download/bin/mongos" ] ; then
        echo "${MONGO_TGZ} did not contain both mongod and mongos"
        exit 1
    fi

    # Put Mongo binaries in the right spot (mongodb/bin)
    mkdir -p "mongodb/bin"
    mv "mongo-download/bin/mongod" "mongodb/bin"
    mv "mongo-download/bin/mongos" "mongodb/bin"
    rm -rf mongo-download
fi

# export path so we use the downloaded node and npm
export PATH="$DIR/bin:$PATH"

cd "$DIR/lib"
# Overwrite the bundled version only when it differs from $NPM_VERSION.
CURRENT_NPM_VERSION=$(node -e "console.log(JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).version)" "$DIR/lib/node_modules/npm/package.json" 2>/dev/null || true)
if [ "$CURRENT_NPM_VERSION" = "$NPM_VERSION" ]; then
    echo "Reusing bundled npm ${NPM_VERSION}" >&2
else
    npm install "npm@$NPM_VERSION"
fi
# Starting from npm v9.5.1 we can't set the python (and many others) config
# https://github.com/npm/cli/issues/6126
# for now we'll not set it anymore and see if it works
# if it doesn't, we can set python3 in other ways
#npm config set python `which python3`
which node
which npm
npm version

# Make node-gyp use Node headers and libraries from $DIR/include/node.
export HOME="$DIR"
export USERPROFILE="$DIR"
export npm_config_nodedir="$DIR"

INCLUDE_PATH="${DIR}/include/node"
echo "Contents of ${INCLUDE_PATH}:"
ls -al "$INCLUDE_PATH"

# When adding new node modules (or any software) to the dev bundle,
# remember to update LICENSE.txt! Also note that we include all the
# packages that these depend on, so watch out for new dependencies when
# you update version numbers.

# First, we install the modules that are dependencies of tools/server/boot.js:
# the modules that users of 'meteor bundle' will also have to install. We save a
# shrinkwrap file with it, too.  We do this in a separate place from
# $DIR/server-lib/node_modules originally, because otherwise 'npm shrinkwrap'
# will get confused by the pre-existing modules.
mkdir "${DIR}/build/npm-server-install"
cd "${DIR}/build/npm-server-install"
node "${CHECKOUT_DIR}/scripts/dev-bundle-server-package.js" > package.json
# XXX For no apparent reason this npm install will fail with an EISDIR
# error if we do not help it by creating the .npm/_locks directory.
mkdir -p "${DIR}/.npm/_locks"
npm install
npm shrinkwrap

mkdir -p "${DIR}/server-lib/node_modules"
# This ignores the stuff in node_modules/.bin, but that's OK.
cp -R node_modules/* "${DIR}/server-lib/node_modules/"

mkdir -p "${DIR}/etc"
mv package.json npm-shrinkwrap.json "${DIR}/etc/"

# Now, install the npm modules which are the dependencies of the command-line
# tool.
mkdir "${DIR}/build/npm-tool-install"
cd "${DIR}/build/npm-tool-install"
node "${CHECKOUT_DIR}/scripts/dev-bundle-tool-package.js" >package.json
npm install
cp -R node_modules/* "${DIR}/lib/node_modules/"

#Also copy package.json and package-lock.json to lib folder so that npm
# keep everything installed correctly
cp package.json "${DIR}/lib/"
cp package-lock.json "${DIR}/lib/"
# Also include node_modules/.bin, so that `meteor npm` can make use of
# commands like node-gyp and node-pre-gyp.
cp -R node_modules/.bin "${DIR}/lib/node_modules/"

cd "${DIR}/lib"

cd node_modules

## Clean up some bulky stuff.

# Used to delete bulky subtrees. It's an error (unlike with rm -rf) if they
# don't exist, because that might mean it moved somewhere else and we should
# update the delete line.
delete () {
    if [ ! -e "$1" ]; then
        echo "Missing (moved?): $1"
        exit 1
    fi
    rm -rf "$1"
}

delete wordwrap/test
delete moment/min

# Remove esprima tests to reduce the size of the dev bundle
find . -path '*/esprima-fb/test' | xargs rm -rf

# Sanity check to see if we're not breaking anything by replacing npm
INSTALLED_NPM_VERSION=$(cat "$DIR/lib/node_modules/npm/package.json" |
xargs -0 node -e "console.log(JSON.parse(process.argv[1]).version)")
if [ "$INSTALLED_NPM_VERSION" != "$NPM_VERSION" ]; then
  echo "Error: Unexpected NPM version in lib/node_modules: $INSTALLED_NPM_VERSION"
  echo "Update this check if you know what you're doing."
  exit 1
fi

echo BUNDLING

cd "$DIR"
echo "${BUNDLE_VERSION}" > .bundle_version.txt
rm -rf build CHANGELOG.md ChangeLog LICENSE README.md .npm

if [ -n "${DEV_BUNDLE_OUTPUT_DIR:-}" ]; then
    TARGET_OUTPUT_DIR=$(node -e "const path = require('path'); console.log(path.resolve(process.argv[1], process.argv[2]))" "$CHECKOUT_DIR" "$DEV_BUNDLE_OUTPUT_DIR")
    if [ -z "$TARGET_OUTPUT_DIR" ] || [ "$TARGET_OUTPUT_DIR" = "/" ] || [ "$TARGET_OUTPUT_DIR" = "$CHECKOUT_DIR" ]; then
        echo "Refusing unsafe DEV_BUNDLE_OUTPUT_DIR: ${DEV_BUNDLE_OUTPUT_DIR}" >&2
        exit 1
    fi
    if [ -e "$TARGET_OUTPUT_DIR" ]; then
        if [ -L "$TARGET_OUTPUT_DIR" ] || [ ! -d "$TARGET_OUTPUT_DIR" ]; then
            echo "Refusing non-directory DEV_BUNDLE_OUTPUT_DIR: ${TARGET_OUTPUT_DIR}" >&2
            exit 1
        fi
        if [ -n "$(ls -A "$TARGET_OUTPUT_DIR" 2>/dev/null || true)" ] \
            && [ ! -f "$TARGET_OUTPUT_DIR/.bundle_version.txt" ] \
            && [ ! -x "$TARGET_OUTPUT_DIR/bin/node" ]; then
            echo "Refusing to overwrite unrecognized non-empty DEV_BUNDLE_OUTPUT_DIR: ${TARGET_OUTPUT_DIR}" >&2
            exit 1
        fi
    fi

    echo "Writing dev_bundle directly to ${TARGET_OUTPUT_DIR}"
    cd "$CHECKOUT_DIR"
    mkdir -p "$(dirname "${TARGET_OUTPUT_DIR}")"
    STAGED_OUTPUT_DIR="${TARGET_OUTPUT_DIR}.new.$$"
    BACKUP_OUTPUT_DIR="${TARGET_OUTPUT_DIR}.old.$$"
    rm -rf -- "$STAGED_OUTPUT_DIR" "$BACKUP_OUTPUT_DIR"
    mv "${DIR}" "$STAGED_OUTPUT_DIR"
    if [ -e "$TARGET_OUTPUT_DIR" ]; then
        mv "$TARGET_OUTPUT_DIR" "$BACKUP_OUTPUT_DIR"
    fi
    if ! mv "$STAGED_OUTPUT_DIR" "$TARGET_OUTPUT_DIR"; then
        if [ -e "$BACKUP_OUTPUT_DIR" ] && [ ! -e "$TARGET_OUTPUT_DIR" ]; then
            mv "$BACKUP_OUTPUT_DIR" "$TARGET_OUTPUT_DIR" || true
        fi
        exit 1
    fi
    rm -rf -- "$BACKUP_OUTPUT_DIR"
else
    tar czf "${CHECKOUT_DIR}/dev_bundle_${PLATFORM}_${BUNDLE_VERSION}.tar.gz" .
fi

echo DONE
