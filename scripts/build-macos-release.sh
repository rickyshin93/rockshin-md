#!/bin/bash
set -euo pipefail

[[ ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || {
  echo 'macOS release signing requires a disposable GitHub-hosted runner.' >&2
  exit 1
}
: "${MACOS_RELEASE_P12:?Missing macOS release identity}"
: "${MACOS_RELEASE_P12_PASSWORD:?Missing macOS release identity password}"
: "${MYGO_UPDATER_PRIVATE_KEY:?Missing update signing key}"
target=${1:?Pass the macOS build target}
fingerprint=$(cat macos-release-fingerprint.txt)
work=$(mktemp -d "${RUNNER_TEMP:?}/rockshin-md-signing.XXXXXX")
keychain="$work/release.keychain-db"
keychain_password=$(/usr/bin/openssl rand -hex 32)
umask 077

/usr/bin/security create-keychain -p "$keychain_password" "$keychain"
trap '/usr/bin/security delete-keychain "$keychain"' EXIT
/usr/bin/security set-keychain-settings -lut 3600 "$keychain"
/usr/bin/security unlock-keychain -p "$keychain_password" "$keychain"
printf '%s' "$MACOS_RELEASE_P12" | /usr/bin/base64 -D > "$work/release.p12"
/usr/bin/security import "$work/release.p12" -k "$keychain" -t cert -f pkcs12 \
  -P "$MACOS_RELEASE_P12_PASSWORD" -T /usr/bin/codesign
unlink "$work/release.p12"
unset MACOS_RELEASE_P12 MACOS_RELEASE_P12_PASSWORD
/usr/bin/security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null

/usr/bin/security find-certificate -p -c 'Rockshin MD Public Release Code Signing' "$keychain" > "$work/release.pem"
actual=$(/usr/bin/openssl x509 -in "$work/release.pem" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)
[[ "$actual" == "$fingerprint" ]] || { echo 'Unexpected macOS release certificate fingerprint.' >&2; exit 1; }

# Trust the verified self-signed identity for code signing on this runner.
sudo /usr/bin/security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$work/release.pem"
/usr/bin/security list-keychains -d user -s "$keychain"
identities=$(/usr/bin/security find-identity -v -p codesigning "$keychain")
[[ "$identities" == *" $fingerprint "* ]] || { echo 'The macOS release signing identity is unavailable or expired.' >&2; exit 1; }
cp /usr/bin/true "$work/signing-probe"
/usr/bin/codesign --force --timestamp=none --sign "$fingerprint" "$work/signing-probe"

# Leave file permissions for the build and packaged resources at their normal defaults.
umask 022
PATH="$PWD/scripts/mygo-release-bin:$PATH" bun run build -platform "$target" -sign "$fingerprint"
