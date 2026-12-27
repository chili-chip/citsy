#!/usr/bin/env bash
# clang-tidy on the C++ files that changed since a commit, as advice (.clang-tidy).
#
#   scripts/clang_tidy_changed.sh [base] [build dir]
#
# Defaults: origin/main and build, configured with -DCMAKE_EXPORT_COMPILE_COMMANDS=ON.
# In GitHub Actions the findings become warnings on the pull request. Findings
# never fail; only a file clang-tidy cannot read does. CLANG_TIDY names the program.
set -euo pipefail

base="${1:-origin/main}"
build="${2:-build}"
tidy="${CLANG_TIDY:-clang-tidy}"
cd "$(git rev-parse --show-toplevel)"

mapfile -t changed < <(git diff --name-only --diff-filter=d "$base" HEAD -- src include backends examples | grep -E '\.(cpp|hpp)$' || true)
if [ "${#changed[@]}" -eq 0 ]; then
  echo "No C++ files changed."
  exit 0
fi

# A header is only read through the sources that include it, so a changed header
# means every source.
if printf '%s\n' "${changed[@]}" | grep -q '\.hpp$'; then
  mapfile -t sources < <(git ls-files 'src/*.cpp' 'examples/*.cpp')
else
  # backends/web needs Emscripten's headers.
  mapfile -t sources < <(printf '%s\n' "${changed[@]}" | grep -v '^backends/web/' || true)
fi
if [ "${#sources[@]}" -eq 0 ]; then
  echo "No C++ files to check."
  exit 0
fi

status=0
output="$(printf '%s\0' "${sources[@]}" | xargs -0 -n 1 -P "$(nproc)" "$tidy" -p "$build" --quiet 2>/dev/null)" || status=$?

# "/repo/src/a.cpp:3:7: warning: text [rule]", once per place, changed files only.
found="$(printf '%s\n' "$output" | sed "s#^$PWD/##" | grep -E '^[^ :]+:[0-9]+:[0-9]+: (warning|error): ' | sort -u |
  grep -F -f <(printf '%s:\n' "${changed[@]}") || true)"
if [ -n "$found" ]; then
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    printf '%s\n' "$found" | sed -E -e 's/%/%25/g' \
      -e 's/^([^:]+):([0-9]+):([0-9]+): (warning|error): (.*)$/::warning file=\1,line=\2,col=\3,title=clang-tidy::\5/'
  else
    printf '%s\n' "$found"
  fi
  echo "$(printf '%s\n' "$found" | wc -l) finding(s) in ${#changed[@]} changed file(s)."
else
  echo "No findings in ${#changed[@]} changed file(s)."
fi

if [ "$status" -ne 0 ]; then
  echo "clang-tidy could not check every file:"
  printf '%s\n' "$output" | grep -E 'error:' | sort -u | head -20
  exit 1
fi
