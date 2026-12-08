# sqltest

Throwaway check that a Go program can sign in to SQL Server with your
Kerberos ticket (no SQL password) and run one read-only query. It proves the
idea for slop's SQL helper and nothing more.

## Run it

```
git clone -b sqltest --single-branch https://github.com/ajiron2142/slop ~/code/sqltest
cd ~/code/sqltest
./run.sh sqlhost.example.com MyDb dbo.MyTable
```

Use a server, database and table you can already read in VS Code, with the
server's full host name. Add `PORT=1234` in front if it isn't on 1433.

`run.sh` does the setup for you, all inside this folder:

1. Reads your Kerberos name from `klist` (or set `PRINCIPAL=you@REALM` in front).
2. Points Go's downloads and caches at `.go/` here (`env.sh`).
3. Makes `krb5.conf` here for your realm, if it isn't there yet.
4. Copies your ticket into `./krb5cc` with `kinit`, which asks for your
   network password. Go can't read the Mac's normal ticket store, so it needs
   this file copy. Later runs reuse it until it expires.
5. Runs the check.

Success looks like:

```
OK  1 ticket: you@EXAMPLE.COM, valid until Dec 8 5:30 PM
OK  2 login: SQL Server sees you as EXAMPLE\you
--- row 1
  Id: 1
  ...
    5 row(s)
OK  3 read-only: query ran with ApplicationIntent=ReadOnly
All three passed. The helper can be built.
```

## If a stage fails

- **1 ticket:** no ticket copy, or it expired. Run `./cleanup.sh`, then `./run.sh` again.
- **2 login:** a Kerberos error usually means the server name; use the same
  full host name VS Code uses. Error 18456 means SQL Server got your ticket
  but refused the account. A certificate error means the server uses a
  self-signed certificate; run the last line of `run.sh` by hand with `-trustcert`.
- **3 read-only:** the table name, or your rights on it.

## Clean up

```
./cleanup.sh
```

Removes `.go/`, `krb5cc` and `krb5.conf`; the code stays. To remove
everything, `cd ~/code && rm -rf sqltest`.

Go also keeps a small local usage-counter folder at
`~/Library/Application Support/go/telemetry`. If Go was never used on this Mac
before, you can remove that too: `rm -rf ~/Library/Application\ Support/go`.
