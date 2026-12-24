#!/usr/bin/env bash
set -euo pipefail

# Publishes signed apt, rpm, and pacman repositories plus the universal
# installer into a checked-out gh-pages directory.
#
# Required environment variables:
#   DIST_DIR          Directory containing built release artifacts (.deb, .rpm, .pkg.tar.zst)
#   PAGES_DIR         Path to the checked-out gh-pages directory
#   VERSION           Release version without leading 'v' (e.g. 0.7.0)
#   INSTALL_SCRIPT    Path to packaging/install.sh
#   GPG_KEY_ID        Key ID or fingerprint of the imported secret GPG key
# Optional:
#   REPO_GPG_PASSPHRASE  Passphrase for the GPG key (if encrypted)
#   KEEP_VERSIONS        Number of versions to keep per package format (default: 3)

: "${DIST_DIR:?DIST_DIR is required}"
: "${PAGES_DIR:?PAGES_DIR is required}"
: "${VERSION:?VERSION is required}"
: "${INSTALL_SCRIPT:?INSTALL_SCRIPT is required}"
: "${GPG_KEY_ID:?GPG_KEY_ID is required}"

KEEP_VERSIONS="${KEEP_VERSIONS:-3}"
REPO_URL="https://katsari.github.io/tote"

gpg_sign() {
  if [[ -n "${REPO_GPG_PASSPHRASE:-}" ]]; then
    gpg --batch --yes --pinentry-mode loopback \
      --passphrase-fd 3 3<<<"${REPO_GPG_PASSPHRASE}" \
      --local-user "${GPG_KEY_ID}" "$@"
  else
    gpg --batch --yes --pinentry-mode loopback \
      --local-user "${GPG_KEY_ID}" "$@"
  fi
}

prune_dir() {
  local dir="$1"
  local pattern="$2"
  mapfile -t files < <(find "${dir}" -maxdepth 1 -type f -name "${pattern}" | sort -V)
  local count="${#files[@]}"
  if (( count > KEEP_VERSIONS )); then
    local remove_count=$(( count - KEEP_VERSIONS ))
    for (( i = 0; i < remove_count; i++ )); do
      rm -f "${files[$i]}" "${files[$i]}.sig"
    done
  fi
}

FPR="$(gpg --with-colons --fingerprint "${GPG_KEY_ID}" | awk -F: '$1 == "fpr" { print $10; exit }')"
if [[ -z "${FPR}" ]]; then
  echo "Could not determine GPG key fingerprint for ${GPG_KEY_ID}" >&2
  exit 1
fi
echo "Publishing repositories signed with key ${FPR}"

mkdir -p \
  "${PAGES_DIR}/apt/pool/main" \
  "${PAGES_DIR}/apt/dists/stable/main/binary-amd64" \
  "${PAGES_DIR}/rpm/packages" \
  "${PAGES_DIR}/arch/x86_64"

# Export public key in both armored (.asc) and binary (.gpg) forms.
gpg --armor --export "${GPG_KEY_ID}" > "${PAGES_DIR}/gpg.asc"
gpg --export "${GPG_KEY_ID}" > "${PAGES_DIR}/gpg.gpg"

# Copy new packages and prune older versions.
cp "${DIST_DIR}"/*.deb "${PAGES_DIR}/apt/pool/main/"
cp "${DIST_DIR}"/*.rpm "${PAGES_DIR}/rpm/packages/"
cp "${DIST_DIR}"/*.pkg.tar.zst "${PAGES_DIR}/arch/x86_64/"

prune_dir "${PAGES_DIR}/apt/pool/main" "*.deb"
prune_dir "${PAGES_DIR}/rpm/packages" "*.rpm"
prune_dir "${PAGES_DIR}/arch/x86_64" "*.pkg.tar.zst"

# --- APT repository ---
echo "Building APT repository metadata..."
(
  cd "${PAGES_DIR}/apt"
  dpkg-scanpackages --multiversion pool/main > dists/stable/main/binary-amd64/Packages
  gzip -k -9 -f dists/stable/main/binary-amd64/Packages
  apt-ftparchive \
    -o APT::FTPArchive::Release::Origin="Tote" \
    -o APT::FTPArchive::Release::Label="Tote" \
    -o APT::FTPArchive::Release::Suite="stable" \
    -o APT::FTPArchive::Release::Codename="stable" \
    -o APT::FTPArchive::Release::Architectures="amd64" \
    -o APT::FTPArchive::Release::Components="main" \
    release dists/stable > dists/stable/Release
  gpg_sign --armor --detach-sign --output dists/stable/Release.gpg dists/stable/Release
  gpg_sign --clearsign --output dists/stable/InRelease dists/stable/Release
)

# --- RPM repository (dnf / zypper) ---
echo "Building RPM repository metadata..."
createrepo_c --update "${PAGES_DIR}/rpm"
gpg_sign --armor --detach-sign --output "${PAGES_DIR}/rpm/repodata/repomd.xml.asc" \
  "${PAGES_DIR}/rpm/repodata/repomd.xml"

cat > "${PAGES_DIR}/rpm/tote.repo" <<EOF
[tote]
name=Tote
baseurl=${REPO_URL}/rpm
enabled=1
gpgcheck=0
repo_gpgcheck=1
gpgkey=${REPO_URL}/gpg.asc
EOF

# --- Arch / Pacman repository ---
echo "Building Arch pacman repository metadata..."
(
  cd "${PAGES_DIR}/arch/x86_64"
  for pkg in *.pkg.tar.zst; do
    if [[ ! -f "${pkg}.sig" ]]; then
      gpg_sign --detach-sign --output "${pkg}.sig" "${pkg}"
    fi
  done
  rm -f tote.db tote.db.sig tote.db.tar.gz tote.db.tar.gz.sig \
        tote.files tote.files.sig tote.files.tar.gz tote.files.tar.gz.sig
  docker run --rm -v "$(pwd):/repo" -w /repo archlinux:latest \
    bash -c 'repo-add tote.db.tar.gz *.pkg.tar.zst'
  # Replace symlinks with regular files for reliable static hosting on GitHub Pages.
  rm -f tote.db tote.files
  gpg_sign --detach-sign --output tote.db.tar.gz.sig tote.db.tar.gz
  gpg_sign --detach-sign --output tote.files.tar.gz.sig tote.files.tar.gz
  cp tote.db.tar.gz tote.db
  cp tote.db.tar.gz.sig tote.db.sig
  cp tote.files.tar.gz tote.files
  cp tote.files.tar.gz.sig tote.files.sig
)

# --- Universal installer script ---
sed "s|@TOTE_GPG_FINGERPRINT@|${FPR}|g" "${INSTALL_SCRIPT}" > "${PAGES_DIR}/install"
chmod 644 "${PAGES_DIR}/install"
touch "${PAGES_DIR}/.nojekyll"

echo "GitHub Pages repository updated for Tote v${VERSION}."
