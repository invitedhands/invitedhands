import {
  applyFileChange,
  type Changeset,
  ChangesetSchema,
  foldName,
  PLATFORM_LIMITS,
} from '@invitedhands/protocol/basics';
import { asText, TREE_LIMITS, type TreeWalk, WorkspaceError } from './files.ts';

/** The files of a project, for whoever only reads them. */
export interface Tree {
  walk(): Promise<TreeWalk>;
  /** Fails when there is no plain file with this name. */
  read(path: string, maxBytes?: number): Promise<Buffer>;
}

export interface MemoryFile {
  bytes: Buffer;
  executable: boolean;
}

/** Nothing of this project can be started, linked to or left behind, because it is on no disk. */
export class MemoryTree implements Tree {
  #files: Map<string, MemoryFile>;

  constructor(files: Iterable<[string, MemoryFile]>) {
    this.#files = new Map(files);
  }

  /** The same files, as a project of its own that can be changed. Their content is there only once. */
  copy(keep: (path: string) => boolean = () => true): MemoryTree {
    return new MemoryTree([...this.#files].filter(([path]) => keep(path)));
  }

  async walk(): Promise<TreeWalk> {
    const files = [...this.#files].map(
      ([path, { bytes, executable }]) => [path, { size: bytes.length, executable }] as const,
    );
    return { files: new Map(files) };
  }

  async read(path: string, maxBytes: number = TREE_LIMITS.file_bytes): Promise<Buffer> {
    const file = this.#files.get(path);
    if (!file) throw new WorkspaceError(`${path}: there is no such file`);
    if (file.bytes.length > maxBytes) throw new WorkspaceError(`${path}: larger than ${maxBytes} bytes`);
    return file.bytes;
  }

  /** Everything is checked before the first file is changed. */
  async apply(changeset: Changeset): Promise<void> {
    const taken = this.#places();
    const files = new Map(this.#files);
    for (const change of ChangesetSchema.parse(changeset).files) {
      const { path, op } = change;
      if (op === 'add') {
        checkFree(path, taken);
        // Also against the other new files of this change.
        claim(path, taken);
      }
      const before = op === 'add' ? null : asText(await this.read(path, PLATFORM_LIMITS.fileBytes * 2));
      if (op !== 'add' && before === null) throw new WorkspaceError(`${path}: is not a text file`);
      const content = await applyFileChange(change, before);
      if (content === null) files.delete(path);
      else
        files.set(path, {
          bytes: Buffer.from(content),
          executable: this.#files.get(path)?.executable ?? false,
        });
    }
    this.#files = files;
  }

  /** All files and folders by the name that some disks would take for the same one. */
  #places(): Places {
    const places: Places = new Map();
    for (const path of this.#files.keys()) claim(path, places);
    return places;
  }
}

function claim(path: string, places: Places): void {
  places.set(foldName(path), { path, is: 'file' });
  for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
    const folder = path.slice(0, end);
    const folded = foldName(folder);
    if (places.has(folded)) break;
    places.set(folded, { path: folder, is: 'folder' });
  }
}

type Places = Map<string, { path: string; is: 'file' | 'folder' }>;

function checkFree(path: string, places: Places): void {
  if (places.has(foldName(path)))
    throw new WorkspaceError(`${path}: something with this name already exists`);
  for (let end = path.indexOf('/'); end > 0; end = path.indexOf('/', end + 1)) {
    const folder = path.slice(0, end);
    const there = places.get(foldName(folder));
    if (!there) return;
    if (there.path !== folder) throw new WorkspaceError(`${path}: something with this name already exists`);
    if (there.is === 'file') throw new WorkspaceError(`${path}: parent is not a plain directory`);
  }
}
