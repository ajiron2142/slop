// sqltest is a throwaway check that a Go program can sign in to SQL Server
// with your existing Kerberos ticket and run one read-only query.
//
// It does three things, in order, and stops at the first one that fails:
//
//  1. Ticket:    reads your Kerberos ticket from a file ticket cache.
//  2. Login:     signs in to SQL Server with that ticket (no password)
//     and prints SELECT SUSER_SNAME().
//  3. Read-only: with ApplicationIntent=ReadOnly, prints SELECT TOP 5 *
//     from the table you name.
package main

import (
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/go-krb5/krb5/credentials"
	mssql "github.com/microsoft/go-mssqldb"
	_ "github.com/microsoft/go-mssqldb/integratedauth/krb5"
)

func main() {
	server := flag.String("server", "", "SQL Server host name, e.g. sqlhost.example.com (required)")
	port := flag.Int("port", 1433, "SQL Server port")
	database := flag.String("database", "", "database name (required)")
	table := flag.String("table", "", "table to read, e.g. dbo.Orders (required)")
	krb5conf := flag.String("krb5conf", "/etc/krb5.conf", "path to krb5.conf")
	ccache := flag.String("ccache", os.Getenv("KRB5CCNAME"), "path to your file ticket cache (defaults to $KRB5CCNAME)")
	trustCert := flag.Bool("trustcert", false, "trust the server's TLS certificate without checking it (only if your server uses a self-signed one)")
	flag.Parse()

	if *server == "" || *database == "" || *table == "" {
		fmt.Fprintln(os.Stderr, "usage: go run . -server HOST -database DB -table SCHEMA.TABLE [-krb5conf PATH] [-ccache PATH]")
		os.Exit(2)
	}

	// Stage 1: ticket.
	cachePath, err := checkTicket(*ccache)
	if err != nil {
		fail("1 ticket", err)
	}
	if _, err := os.Stat(*krb5conf); err != nil {
		fail("1 ticket", fmt.Errorf("can't read krb5 config %s: %w (see the README for a two-line krb5.conf)", *krb5conf, err))
	}

	// Stage 2: login.
	q := url.Values{}
	q.Set("database", *database)
	q.Set("authenticator", "krb5")
	q.Set("krb5-configfile", *krb5conf)
	q.Set("krb5-credcachefile", cachePath)
	q.Set("applicationintent", "ReadOnly")
	q.Set("app name", "sqltest")
	if *trustCert {
		q.Set("trustservercertificate", "true")
	}
	dsn := (&url.URL{
		Scheme:   "sqlserver",
		Host:     fmt.Sprintf("%s:%d", *server, *port),
		RawQuery: q.Encode(),
	}).String()

	db, err := sql.Open("sqlserver", dsn)
	if err != nil {
		fail("2 login", err)
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	var who string
	if err := db.QueryRowContext(ctx, "SELECT SUSER_SNAME()").Scan(&who); err != nil {
		fail("2 login", err)
	}
	fmt.Println("OK  2 login: SQL Server sees you as", who)

	// Stage 3: read-only query.
	name, err := quoteTable(*table)
	if err != nil {
		fail("3 read-only", err)
	}
	rows, err := db.QueryContext(ctx, "SELECT TOP 5 * FROM "+name)
	if err != nil {
		fail("3 read-only", err)
	}
	defer rows.Close()
	if err := printRows(rows); err != nil {
		fail("3 read-only", err)
	}
	fmt.Println("OK  3 read-only: query ran with ApplicationIntent=ReadOnly")
	fmt.Println("All three passed. The helper can be built.")
}

// checkTicket finds the file ticket cache, reads it and prints who it's for.
func checkTicket(cache string) (string, error) {
	switch {
	case cache == "":
		return "", fmt.Errorf("no ticket cache given: run kinit -c FILE:$PWD/krb5cc and pass -ccache $PWD/krb5cc")
	case strings.HasPrefix(cache, "API:"), strings.HasPrefix(cache, "KCM:"), strings.HasPrefix(cache, "KEYRING:"):
		return "", fmt.Errorf("%s is the Mac's built-in ticket store, which this test can't read: run kinit -c FILE:$PWD/krb5cc and pass -ccache $PWD/krb5cc", cache)
	}
	path := strings.TrimPrefix(cache, "FILE:")

	cc, err := credentials.LoadCCache(path)
	if err != nil {
		return "", fmt.Errorf("can't read ticket cache %s: %w", path, err)
	}
	p := cc.DefaultPrincipal
	user := strings.Join(p.PrincipalName.NameString, "/") + "@" + p.Realm

	// Look for an unexpired ticket-granting ticket (krbtgt/REALM).
	for _, c := range cc.GetEntries() {
		if len(c.Server.PrincipalName.NameString) > 0 && c.Server.PrincipalName.NameString[0] == "krbtgt" {
			if time.Now().After(c.EndTime) {
				return "", fmt.Errorf("ticket for %s expired at %s: run kinit -c FILE:%s again", user, c.EndTime.Local().Format("Jan 2 3:04 PM"), path)
			}
			fmt.Printf("OK  1 ticket: %s, valid until %s\n", user, c.EndTime.Local().Format("Jan 2 3:04 PM"))
			return path, nil
		}
	}
	return "", fmt.Errorf("ticket cache %s has no ticket-granting ticket for %s: run kinit -c FILE:%s", path, user, path)
}

// quoteTable turns schema.table into [schema].[table] so the name can't
// carry extra SQL.
func quoteTable(t string) (string, error) {
	parts := strings.Split(t, ".")
	if len(parts) > 3 {
		return "", fmt.Errorf("table %q has too many dots; use table, schema.table or database.schema.table", t)
	}
	for i, p := range parts {
		if p == "" {
			return "", fmt.Errorf("table %q has an empty part", t)
		}
		parts[i] = "[" + strings.ReplaceAll(p, "]", "]]") + "]"
	}
	return strings.Join(parts, "."), nil
}

// printRows prints column names, then each row, one column per line.
func printRows(rows *sql.Rows) error {
	cols, err := rows.Columns()
	if err != nil {
		return err
	}
	vals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	n := 0
	for rows.Next() {
		if err := rows.Scan(ptrs...); err != nil {
			return err
		}
		n++
		fmt.Printf("--- row %d\n", n)
		for i, c := range cols {
			fmt.Printf("  %s: %s\n", c, show(vals[i]))
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	fmt.Printf("    %d row(s)\n", n)
	return nil
}

// show prints a value on one short line.
func show(v any) string {
	var s string
	switch x := v.(type) {
	case nil:
		s = "NULL"
	case []byte:
		s = fmt.Sprintf("0x%X", x)
	case time.Time:
		s = x.Format(time.RFC3339)
	default:
		s = fmt.Sprint(x)
	}
	s = strings.ReplaceAll(s, "\n", " ")
	if len(s) > 80 {
		s = s[:77] + "..."
	}
	return s
}

// fail prints which stage broke and why, then exits.
func fail(stage string, err error) {
	fmt.Fprintf(os.Stderr, "FAIL %s: %v\n", stage, err)
	var sqlErr mssql.Error
	if errors.As(err, &sqlErr) && sqlErr.Number == 18456 {
		fmt.Fprintln(os.Stderr, "     SQL Server reached your ticket but refused the login (error 18456): your account isn't allowed in.")
	}
	os.Exit(1)
}
