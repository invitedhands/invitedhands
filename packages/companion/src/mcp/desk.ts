import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Context } from '../context.ts';
import type { Folder } from '../discovery/folder.ts';
import type { CheckedDraft } from '../draft/index.ts';
import { copyProject, forAssistant, withSeen, writeCopy } from '../maintainer/copy.ts';
import { namedFolder, ProjectSetup } from '../maintainer/project.ts';
import { currentFile } from '../maintainer/save.ts';
import { lstatOrNull } from '../state/files.ts';
import { ToolProblem } from './tool.ts';

export interface SanitizedCopy {
  dir: string;
  files: number;
  notes: string[];
}

/**
 * Where an assistant puts its suggestions down for the person. Once the person has opened them, they belong to the
 * person: the assistant cannot change what is on the page any more.
 */
export class ProjectDesk {
  readonly #ctx: Context;
  readonly #show: (setup: ProjectSetup) => Promise<boolean>;
  readonly #busy: () => boolean;
  readonly #pageOpen: () => boolean;
  #setup: ProjectSetup | null = null;
  /** A page is being opened right now. */
  #opening = false;
  /** What the last page that opened shows. */
  #onPage: ProjectSetup | null = null;
  #copy: { root: string; data: SanitizedCopy } | null = null;

  constructor(
    ctx: Context,
    show: (setup: ProjectSetup) => Promise<boolean>,
    busy: () => boolean,
    pageOpen: () => boolean = () => false,
  ) {
    this.#ctx = ctx;
    this.#show = show;
    this.#busy = busy;
    this.#pageOpen = pageOpen;
  }

  /** Also a page that nobody pressed anything on is theirs, until they saved there or it closed. */
  #refuseWhileTheirs(): void {
    const shown = this.#onPage;
    const waiting = shown !== null && this.#pageOpen() && currentFile(shown.folder) === shown.before;
    if (this.#opening || this.#busy() || waiting)
      throw new ToolProblem(
        'The person is working on the policy of a project on the page right now. Nothing was changed. Wait until they are done.',
      );
  }

  /** The same one for each call about the same folder. */
  async begin(named: string | undefined): Promise<ProjectSetup> {
    this.#refuseWhileTheirs();
    const { cwd } = this.#ctx.deps;
    const folder = namedFolder(cwd, named);
    const inside = path.relative(namedFolder(cwd, undefined).root, folder.root);
    if (inside.startsWith('..') || path.isAbsolute(inside))
      throw new ToolProblem('The folder must be inside the folder where you work.');
    if (!lstatOrNull(path.join(folder.root, '.git')))
      throw new ToolProblem('This is not the top folder of a Git project. Name the folder of the project.');
    if (this.#setup?.folder.root !== folder.root) {
      this.clearCopy();
      const setup = await ProjectSetup.begin(folder);
      this.#refuseWhileTheirs();
      if (this.#setup?.folder.root !== folder.root) this.#setup = setup;
    }
    return this.#setup!;
  }

  /** What to look for, made from nothing but what the assistant gets to read. */
  prompt(setup: ProjectSetup): Promise<string> {
    return this.#seen(setup, (seen) => setup.prompt(seen));
  }

  /** Checks the suggestions against what the assistant could read, and puts them down. */
  async suggest(setup: ProjectSetup, draft: unknown): Promise<CheckedDraft> {
    const checked = await this.#seen(setup, (seen) => setup.check(draft, seen));
    // Looking took a while, and the person may have opened the page in the meantime.
    this.#refuseWhileTheirs();
    if (this.#setup !== setup)
      throw new ToolProblem('The page was opened in the meantime. Nothing was changed.');
    setup.suggest(checked);
    return checked;
  }

  /**
   * Writes a sanitised copy of the tracked project files (without secrets, symlinks, or agent settings) to a private
   * temporary directory so an MCP assistant does not read the live repository.
   */
  async sanitizedCopy(setup: ProjectSetup): Promise<SanitizedCopy> {
    if (this.#copy?.root === setup.folder.root && existsSync(this.#copy.data.dir)) {
      return this.#copy.data;
    }
    this.clearCopy();
    const copy = await copyProject(setup.folder, forAssistant);
    const dir = await writeCopy(copy, this.#ctx.deps.platform);
    const data: SanitizedCopy = { dir, files: copy.files, notes: copy.notes };
    this.#copy = { root: setup.folder.root, data };
    return data;
  }

  /** A copy of its own for this program, which the assistant is never told about, so that it cannot put anything into it. */
  async #seen<T>(setup: ProjectSetup, use: (seen: Folder) => T): Promise<T> {
    return withSeen(await copyProject(setup.folder, forAssistant), this.#ctx.deps.platform, use);
  }

  /** Removes the temporary sanitised copy if one exists. */
  clearCopy(): void {
    const existing = this.#copy;
    this.#copy = null;
    if (existing) rmSync(existing.data.dir, { recursive: true, force: true });
  }

  async open(setup: ProjectSetup): Promise<boolean> {
    // Before the first await, so that of two calls only one gets through.
    this.#refuseWhileTheirs();
    this.#opening = true;
    try {
      const opened = await this.#show(setup);
      // From now on it is theirs.
      if (opened) {
        this.#onPage = setup;
        this.clearCopy();
        this.#setup = null;
      }
      return opened;
    } finally {
      this.#opening = false;
    }
  }
}
