# sqltest

Throwaway check that a Go program can sign in to SQL Server with your
Kerberos ticket (no SQL password) and run one read-only query. It proves the
idea for slop's SQL helper and nothing more. Delete the folder when done.

It prints one line per stage and stops at the first failure:

```
OK  1 ticket: you@EXAMPLE.COM, valid until Dec 6 5:30 PM
OK  2 login: SQL Server sees you as EXAMPLE\you
--- row 1
  Id: 1
  ...
    5 row(s)
OK  3 read-only: query ran with ApplicationIntent=ReadOnly
All three passed. The helper can be built.
```

## Run it

1. Put the files in `~/code/sqltest` and open a Terminal there.

2. See your current ticket and note your name and realm (the part after @):

   ```
   klist
   ```

3. Keep Go's files inside this folder, and get a ticket into a file here. The
   Mac's normal ticket store (`API:...` in `klist`) can't be read by Go, so
   `kinit` makes a file copy. It's Apple's own tool and asks for your network
   password:

   ```
   . ./env.sh
   kinit you@EXAMPLE.COM
   klist
   ```

   This `klist` should show `FILE:.../krb5cc` with a `krbtgt/...` ticket.
   Run `. ./env.sh` again in any new Terminal window.

4. Find a krb5 config:

   ```
   ls /etc/krb5.conf /Library/Preferences/edu.mit.Kerberos
   ```

   If one exists, pass it as `-krb5conf`. If neither does, make one here
   (realm in capitals, from `klist`):

   ```
   printf '[libdefaults]\n  default_realm = EXAMPLE.COM\n  dns_lookup_kdc = true\n' > krb5.conf
   ```

5. Run it with a server, database and a table you can already read in VS Code:

   ```
   go run . -server sqlhost.example.com -database MyDb -table dbo.MyTable -krb5conf ./krb5.conf
   ```

   Other flags: `-port` (default 1433), `-ccache` (defaults to `$KRB5CCNAME`),
   `-trustcert` (only if the server uses a self-signed certificate and stage 2
   fails with a certificate error).

## If a stage fails

- **1 ticket:** no file ticket, or it expired. Redo step 3.
- **2 login:** a Kerberos error usually means the krb5 config or the server
  name. Use the full host name, the same one VS Code connects to. Error 18456
  means SQL Server got your ticket but refused the account.
- **3 read-only:** the table name, or your rights on it.

## Clean up

```
cd ~/code && rm -rf sqltest
```

That removes the code, the ticket file and every Go download. Two things live
outside the folder: Kerberos may still hold your normal ticket (that's yours
anyway), and Go keeps a small local usage-counter folder at
`~/Library/Application Support/go/telemetry`. If Go was never used on this Mac
before, you can remove that too: `rm -rf ~/Library/Application\ Support/go`.
