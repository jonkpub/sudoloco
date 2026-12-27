#!/bin/bash
# Shared upgrade identity check for macos/install-system.sh.
# Usage: check_upgrade_identity BASE UID DOMAIN MIGRATE
# MIGRATE=1 allows owner/domain changes; otherwise both persisted values must match.
check_upgrade_identity() {
  local base=$1 uid=$2 domain=$3 migrate=${4:-0}
  [[ -f $base/owner && ! -L $base/owner && -f $base/domain && ! -L $base/domain ]] || {
    echo 'Existing installation is missing owner or domain identity.' >&2
    return 1
  }
  local owner persisted_domain
  owner=$(tr -d '\n' <"$base/owner")
  persisted_domain=$(tr -d '\n' <"$base/domain")
  if [[ $migrate != 1 ]]; then
    if [[ $owner != "$uid" ]]; then
      echo "Refusing upgrade: persisted owner $owner does not match invoking UID $uid." >&2
      return 1
    fi
    if [[ $persisted_domain != "$domain" ]]; then
      echo "Refusing upgrade: persisted domain $persisted_domain does not match $domain." >&2
      return 1
    fi
  fi
  return 0
}
