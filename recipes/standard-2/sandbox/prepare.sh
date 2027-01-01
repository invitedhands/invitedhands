# Runs the maintainer's `prepare` commands in the maintainer's image, then hands back everything they left behind.
# Usage: prepare.sh <command>...   The project arrives as a tar archive on stdin and leaves as one on stdout.
command -v tar >/dev/null 2>&1 || exit 97
umask 022
cd /work && mkdir -p project home && tar -xf - -C project || exit 98
exec 3>&1 1>&2 </dev/null
cd project || exit 98
PATH="$PATH:$HOME/.local/bin:$HOME/go/bin:$HOME/.cargo/bin:$HOME/.gem/bin:$HOME/.dotnet/tools:$HOME/.mix/escripts"
export PATH
# Images for Rust hold one full version. A project that asks for "stable" would make rustup download another one.
if [ -n "$RUST_VERSION" ]; then export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-$RUST_VERSION}"; fi
for command in "$@"; do
  echo "\$ $command"
  /bin/sh -c "$command" 3>&- || { echo "This command failed with exit code $?."; exit 99; }
done
cd /work || exit 98
# Nothing may still be writing. Process 1 is not reached by this.
kill -KILL -1 2>/dev/null
# Some tools make their caches read-only, and then not every tar can unpack them again.
chmod -R u+rw project home 2>/dev/null
exec tar -cf - project home >&3
