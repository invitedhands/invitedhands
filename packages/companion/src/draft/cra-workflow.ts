import path from 'node:path';
import { Folder } from '../discovery/folder.ts';
import { GITHUB_READS, NPM_LOCKS, UNREAD } from './component-files.ts';
import { jsonFields, NOT_ITS_OWN, ProjectFiles } from './files.ts';
import { namesComponents } from './needs.ts';

/**
 * A finished workflow for people who sell their project: it adds a list of components (an SBOM) to each release. The
 * maintainer reads and saves it, never we. It uses no action at all, so there is nothing in it to keep up to date, and
 * only what the machines of GitHub bring along: `gh`, `jq` and npm.
 */
export type ComponentsWorkflow =
  | { made_by: 'npm' | 'github'; path: string; text: string; notes: string[] }
  /** Why there is none. One sentence of ours. */
  | { problem: string };

const NAME = 'component-list.yml';
const PLACE = `.github/workflows/${NAME}`;
const LIST = 'components.spdx.json';
/** Stands in the field `comment` of the list, in front of the commit. */
const MADE_FROM = 'Made from commit ';

const DOTNET = /\.(?:csproj|vbproj|fsproj|vcxproj|nuspec)$/;
const PAGES = /(?:^|\/)(?:docs?|documentation|website|site)\//i;
/** Like the files of `UNREAD`, known by their ending or their folder. */
const UNREAD_ENDS = /\.(?:cabal|rockspec|opam|gemspec|podspec|dockerfile)$|(?:^|\/)requirements\/[^/]+\.txt$/;
const MOST_NAMED = 5;
/** Only names are read here, so this is far more than usual. Above it nobody can say what a list would leave out. */
const LIMITS = { files: 100_000, depth: 40 };
/** docs.github.com, "Troubleshooting the dependency graph". GitHub leaves out what is above, without a word. */
const GITHUB_FILES = 150;
const GITHUB_BYTES = 10 * 1024 * 1024;

const NOTES = {
  npm: 'npm writes the list from the lock file of the release. Parts that only developers use are left out, but some optional ones among them can still be in it.',
  github:
    'GitHub writes the list. It also names parts that only developers use, and some without their exact version.',
  newest:
    'GitHub can list only the newest state of your default branch. If a release is anything else, no list is added, and the workflow says so.',
  right:
    'It needs the right to write to your project, which could also change code. GitHub has no smaller one for adding a file to a release.',
  only: 'The list only names what a package manager knows. Code that somebody copied into the project is not in it, and neither is what your build fetches in another way.',
  special:
    'Two cases need one more step: your releases are locked once they are published (immutable releases), or another workflow makes them. The first lines of the file say what to do.',
};
const NOBODY =
  'No file was found from which npm or GitHub could write such a list. Perhaps the tool that builds your project can.';
const FOR_ALL = [NOTES.right, NOTES.special];

export function componentsWorkflow(folder: string): ComponentsWorkflow {
  const files = new ProjectFiles(new Folder(folder), LIMITS);
  if (files.has(PLACE)) return { problem: `\`${PLACE}\` exists already.` };
  const tree = files.walk();
  const isOwn = (name: string): boolean => !NOT_ITS_OWN.test(name) && !PAGES.test(name);
  const own = tree.files.filter(isOwn);
  if (!files.complete)
    return {
      problem: 'The project is too large to be read here, so nobody could say what a list leaves out.',
    };
  const known = own.filter((name) =>
    path.posix.basename(name) === 'package.json' ? namesComponents(files.text(name)) : isRead(name),
  );
  const lock = npmLock(files, known);
  const unread = own.filter((name) => UNREAD.has(path.posix.basename(name)) || UNREAD_ENDS.test(name));
  const left = notInTheList([...tree.copied.map((name) => `${name}/`).filter(isOwn), ...unread]);
  if (lock !== null) return workflow('npm', byNpm(lock), [NOTES.npm, ...left, ...FOR_ALL]);
  if (!known.some((name) => path.posix.basename(name) !== 'npm-shrinkwrap.json')) return { problem: NOBODY };
  // It counts them in the whole project, also those of tests and examples.
  const read = tree.files.filter(isRead);
  if (read.length > GITHUB_FILES)
    return {
      problem: `GitHub reads at most ${GITHUB_FILES} files that name components, and this project has ${read.length}. Its list would leave some out without a word.`,
    };
  const large = read.find((name) => files.size(name) > GITHUB_BYTES);
  if (large !== undefined)
    return {
      problem: `GitHub does not read \`${large}\`, because it is larger than 10 MB, so its list would leave out what stands there.`,
    };
  return workflow('github', BY_GITHUB, [NOTES.github, NOTES.newest, ...left, ...FOR_ALL]);
}

function isRead(name: string): boolean {
  const base = path.posix.basename(name);
  return GITHUB_READS.has(base) || NPM_LOCKS.includes(base) || DOTNET.test(base);
}

/** The lock file at the top, when npm can write a list from it that leaves nothing else in the project out. */
function npmLock(files: ProjectFiles, known: readonly string[]): string | null {
  const lock = NPM_LOCKS.find((name) => files.has(name));
  const top = jsonFields(files.text('package.json')) ?? {};
  // npm refuses to write a list for a package without them.
  if (!lock || typeof top.name !== 'string' || typeof top.version !== 'string') return null;
  const packages = jsonFields(files.lockFile(lock))?.packages;
  // Each package of the project stands there with its folder, and the one at the top without a name.
  const locked = new Set(typeof packages === 'object' && packages !== null ? Object.keys(packages) : []);
  const covered = (name: string): boolean =>
    NPM_LOCKS.includes(name) ||
    (path.posix.basename(name) === 'package.json' && locked.has(name.slice(0, -'/package.json'.length)));
  return ['package.json', ...known].every(covered) ? lock : null;
}

/** A company shows the list to others, so the maintainer has to know what it does not say. */
function notInTheList(places: readonly string[]): [string] {
  if (places.length === 0) return [NOTES.only];
  const named = places.slice(0, MOST_NAMED).map((name) => `\`${name}\``);
  const more = places.length - named.length;
  const all = more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', ');
  return [`${NOTES.only} Please look at these places yourself: ${all}.`];
}

const TOKEN = `        env:
          GH_TOKEN: \${{ github.token }}`;

const byNpm = (lock: string): string => `      - name: Get the two files that name the components
${TOKEN}
        run: |
          for file in package.json ${lock}; do
            gh api "repos/$GITHUB_REPOSITORY/contents/$file?ref=$COMMIT" \\
              --header 'Accept: application/vnd.github.raw+json' > "$file"
          done
      - name: Let npm write the list
        run: npm sbom --package-lock-only --omit dev --sbom-format spdx > ${LIST}`;

/** https://docs.github.com/en/rest/dependency-graph/sboms: the report is asked for first, and is empty until it is ready. */
const BY_GITHUB = `      - name: Let GitHub write the list
${TOKEN}
        run: |
          # GitHub knows only the components of the newest state of the default branch.
          newest=$(gh api "repos/$GITHUB_REPOSITORY/commits/HEAD" --jq .sha)
          if [ "$newest" != "$COMMIT" ]; then
            echo '::error::This release is not the newest state of the default branch, so GitHub cannot list its components. No list was added. A release that you begin with this workflow always is.'
            exit 1
          fi
          report=$(gh api "repos/$GITHUB_REPOSITORY/dependency-graph/sbom/generate-report" --jq .sbom_url)
          for _ in {1..30}; do
            sleep 10
            gh api "$report" > ${LIST}
            if [ -s ${LIST} ]; then break; fi
          done
          # A list that names nothing but workflows would say that nothing is inside.
          if ! jq --exit-status 'any(.packages[].externalRefs[]?.referenceLocator; startswith("pkg:github") | not)' ${LIST}; then
            echo '::error::GitHub wrote no list with components, so none was added. Is the dependency graph switched on for this project?'
            exit 1
          fi`;

function workflow(made_by: 'npm' | 'github', steps: string, notes: string[]): ComponentsWorkflow {
  const text = `# Adds a list of components (an SBOM in the SPDX format) to each release.
#
# - You publish releases by hand: do it as before. The list is added a minute later.
# - Your releases are locked once they are published ("immutable releases"): begin each one here. Under "Actions",
#   choose "component list" and "Run workflow", and type the new tag. You get a draft with the list in it. Publish it.
# - Another workflow makes your releases: add a job to it that calls this one. If they are locked, let that workflow make
#   a draft first, and publish it after this job:
#     permissions:
#       contents: write
#     uses: ./${PLACE}
#     with:
#       tag: <the tag>
name: component list

on:
  release:
    types: [published]
  workflow_dispatch:
    inputs:
      tag:
        description: The tag of the release, such as v1.2.0. If there is no such release yet, you get a draft.
        required: true
  workflow_call:
    inputs:
      tag:
        type: string
        required: true

permissions: {}

jobs:
  still-right:
    # A draft got its list before it was published. Something could have been merged in between.
    if: github.event_name == 'release' && contains(github.event.release.assets.*.name, '${LIST}')
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - name: Compare the commit in the list with the one of the release
${TOKEN}
          GH_REPO: \${{ github.repository }}
          TAG: \${{ github.event.release.tag_name }}
        run: |
          gh release download --pattern ${LIST} -- "$TAG"
          made_from=$(jq --raw-output '.comment // ""' ${LIST})
          case "$made_from" in
            "${MADE_FROM}$GITHUB_SHA") echo 'The list is about this release.' ;;
            "${MADE_FROM}"*)
              echo '::error::The list of components is about an older state of your project than this release, because something was merged after the list was made. Delete the list in the release and start this workflow with the same tag. If the release is locked, publish a new version.'
              exit 1
              ;;
            *) echo 'This list was not made by this workflow.' ;;
          esac
  component-list:
    # A draft that was made here has its list already when somebody publishes it.
    if: github.event_name != 'release' || !contains(github.event.release.assets.*.name, '${LIST}')
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      # This right could also change your code. GitHub has no smaller one for adding a file to a release.
      contents: write
    env:
      TAG: \${{ inputs.tag || github.event.release.tag_name }}
    steps:
      - name: Find the commit of the release
${TOKEN}
        run: |
          simple() { [[ "$1" =~ ^[A-Za-z0-9@][A-Za-z0-9@/._+-]*$ && "$1" != *..* ]]; }
          if ! simple "$TAG"; then
            echo '::error::Only letters, digits and the signs @ / . _ + - are possible in the tag.'
            exit 1
          fi
          found=$(gh api "repos/$GITHUB_REPOSITORY/releases" --paginate --jq '.[] | select(.tag_name == env.TAG) | "\\(.draft) \\(.target_commitish)"')
          if [ "$(wc -l <<< "$found")" -gt 1 ]; then
            echo '::error::There are several releases with this tag. Delete those that you do not need.'
            exit 1
          fi
          read -r draft target <<< "$found"
          there=$(gh api "repos/$GITHUB_REPOSITORY/git/matching-refs/tags/$TAG" --jq 'any(.[]; .ref == "refs/tags/" + env.TAG)')
          # GitHub makes a new tag when the draft is published. A draft that somebody wrote says from which commit or branch.
          commit=$GITHUB_SHA
          if [ "$there" = true ]; then
            commit=$(gh api "repos/$GITHUB_REPOSITORY/commits/tags/$TAG" --jq .sha)
          elif [ "$draft" = true ]; then
            if ! simple "$target"; then
              echo '::error::The draft does not say from which commit or branch it will be made. Choose one under "Target" there.'
              exit 1
            fi
            commit=$(gh api "repos/$GITHUB_REPOSITORY/commits/$target" --jq .sha)
            if [ "$commit" != "$target" ]; then echo "BRANCH=$target" >> "$GITHUB_ENV"; fi
          fi
          echo "DRAFT=$draft" >> "$GITHUB_ENV"
          echo "COMMIT=$commit" >> "$GITHUB_ENV"
${steps}
      - name: Add it to the release
${TOKEN}
          GH_REPO: \${{ github.repository }}
        run: |
          jq --arg commit "$COMMIT" '.comment = "${MADE_FROM}" + $commit' ${LIST} > with-commit.json
          mv with-commit.json ${LIST}
          if [ "$DRAFT" = false ]; then
            if ! gh release upload "$TAG" ${LIST}; then
              echo '::error::The list could not be added. If your releases are locked once they are published, begin the next one with this workflow. Its first lines say how.'
              exit 1
            fi
            exit 0
          fi
          if [ "$DRAFT" = true ]; then
            gh release upload "$TAG" ${LIST} --clobber
          else
            gh release create "$TAG" ${LIST} --draft --generate-notes --target "$COMMIT"
          fi
          echo "The draft of $TAG has its list. Publish it here: $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases" >> "$GITHUB_STEP_SUMMARY"
          if [ -n "$BRANCH" ]; then
            echo "The release will be made from the newest state of the branch $BRANCH. If something is merged there before you publish it, start this workflow again first." >> "$GITHUB_STEP_SUMMARY"
          fi
`;
  return { made_by, path: PLACE, text, notes };
}
