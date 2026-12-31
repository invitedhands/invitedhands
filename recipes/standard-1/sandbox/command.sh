# Unpacks a fresh copy of the project and runs one command of the maintainer. Its exit code is the result, and nothing
# that it prints counts.
# Usage: command.sh <folder of the project's own files> <command> [<folder of the packages that we fetched>]
command -v tar >/dev/null 2>&1 || exit 97
umask 022
cd /work && mkdir -p project home || exit 98

# After `prepare` there are two versions of the project: $own is as the project has it, and project/ is as `prepare`
# left it. This moves everything from project/ that $own does not have, so no file of the project is ever replaced.
# Usage: add <folder>, inside project/
add() {
  for path in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    if [ ! -e "$path" ] && [ ! -L "$path" ]; then continue; fi
    if [ ! -e "$own/$path" ]; then
      set -- "$@" "$path"
      # The names have to fit into one command line.
      if [ $# -gt 500 ]; then move "$@" || return 1; set -- "$1"; fi
    elif [ -d "$path" ] && [ ! -L "$path" ] && [ -d "$own/$path" ]; then
      add "$path" || return 1
    fi
  done
  if [ $# -gt 1 ]; then move "$@"; fi
}
move() {
  folder=$1
  shift
  mv "$@" "$own/$folder/"
}
if [ "$1" = project ]; then
  tar -xf - -C project || exit 98
  if [ -n "$3" ]; then mv "project/$3" site || exit 98; fi
else
  own=/work/$1
  tar -xf - && mkdir -p "$own" && (cd project && add .) || exit 98
  mv project "$own.left" && mv "$own" project || exit 98
  rm -rf "$own.left"
fi
cd project || exit 98
PATH="$PATH:$HOME/.local/bin:$HOME/go/bin:$HOME/.cargo/bin:$HOME/.gem/bin:$HOME/.dotnet/tools:$HOME/.mix/escripts"
export PATH
# Images for Rust hold one full version. A project that asks for "stable" would make rustup download another one.
if [ -n "$RUST_VERSION" ]; then export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-$RUST_VERSION}"; fi
# The first line of the output, written before anything from the project has run.
echo ready
exec 2>&1 </dev/null
# Not with exec: signals that the first process of a container sends to itself are ignored, so a command that ends
# itself that way would go on.
/bin/sh -c "$2"
exit $?
