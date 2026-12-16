#!/usr/bin/env bash
set -euo pipefail

release_type=$1
prerelease_id=$2
artifact_dir=$3

case "$release_type" in
  patch|minor|major|prerelease) ;;
  *) echo 'Invalid version increment.' >&2; exit 1 ;;
esac
if [[ -n "$prerelease_id" && "$release_type" != prerelease ]]; then
  echo 'Select the prerelease increment to use an identifier.' >&2
  exit 1
fi

args=(--increment "$release_type")
if [[ -n "$prerelease_id" ]]; then
  args+=("--preRelease=$prerelease_id")
fi

base=$(git rev-parse HEAD)
pnpm exec release-it --ci "${args[@]}" \
  --no-npm.publish --no-github.release --no-git.commit --no-git.tag --no-git.push
if [[ "$(git rev-parse HEAD)" != "$base" ]]; then
  echo 'Release preparation must not create commits.' >&2
  exit 1
fi

version=$(jq -er .version package.json)
previous_version=$(git show HEAD:package.json | jq -er .version)
if [[ "$version" == "$previous_version" ]] ||
  git diff --quiet HEAD -- CHANGELOG.md ||
  ! grep -Fq "## [$version]" CHANGELOG.md; then
  echo 'The release must update both the version and its changelog notes.' >&2
  exit 1
fi

printf '%s\n' "$base" > "$artifact_dir/release-base.txt"
git diff --binary HEAD -- package.json CHANGELOG.md > "$artifact_dir/release.patch"
