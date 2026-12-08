#!/bin/bash
# Removes what run.sh made here: Go's downloads and caches, the ticket copy
# and krb5.conf. The code stays. To remove everything, delete the folder.
set -euo pipefail
cd "$(dirname "$0")"

if [ -f krb5cc ]; then
  kdestroy -c "FILE:$PWD/krb5cc" 2>/dev/null || true
fi
if [ -d .go ]; then
  chmod -R u+w .go
fi
rm -rf .go krb5cc krb5.conf
echo "Removed .go, krb5cc and krb5.conf."
