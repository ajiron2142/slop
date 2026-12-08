# Source this from inside the sqltest folder:  . ./env.sh
# Keeps Go's downloads, build cache and any newer Go toolchain inside this folder.
export GOPATH="$PWD/.go"
export GOMODCACHE="$PWD/.go/mod"
export GOCACHE="$PWD/.go/cache"
export GOFLAGS=-modcacherw   # lets rm -rf delete the module cache later
export KRB5CCNAME="FILE:$PWD/krb5cc"
