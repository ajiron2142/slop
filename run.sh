#!/bin/bash
# Runs the whole check:  ./run.sh SERVER DATABASE TABLE
# Optional: PORT=1433 and PRINCIPAL=you@REALM in front of the command.
set -euo pipefail
cd "$(dirname "$0")"

if [ $# -ne 3 ]; then
  echo "usage: ./run.sh SERVER DATABASE TABLE"
  echo "  e.g. ./run.sh sqlhost.example.com MyDb dbo.MyTable"
  exit 2
fi
server=$1
database=$2
table=$3
port=${PORT:-1433}

# Your Kerberos name, read from the Mac's normal ticket before env.sh points
# Kerberos at this folder.
if [ -z "${PRINCIPAL:-}" ]; then
  PRINCIPAL=$(env -u KRB5CCNAME klist 2>/dev/null | awk '/[Pp]rincipal:/ {print $NF; exit}')
fi
if [ -z "$PRINCIPAL" ]; then
  echo "Couldn't read your name from klist. Run it as: PRINCIPAL=you@REALM ./run.sh ..."
  exit 1
fi
realm=$(echo "${PRINCIPAL#*@}" | tr '[:lower:]' '[:upper:]')
echo "Kerberos name: $PRINCIPAL"

# Go's files and the ticket copy stay in this folder.
. ./env.sh

if [ ! -f krb5.conf ]; then
  printf '[libdefaults]\n  default_realm = %s\n  dns_lookup_kdc = true\n' "$realm" > krb5.conf
  echo "Made krb5.conf for $realm"
fi

if ! klist -s 2>/dev/null; then
  echo "Copying your ticket into ./krb5cc. kinit will ask for your network password."
  kinit "$PRINCIPAL"
fi

go run . -server "$server" -port "$port" -database "$database" -table "$table" -krb5conf ./krb5.conf
