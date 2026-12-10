// Keeps every file tool inside the shared folder. The check runs on real
// paths, so a symlink inside the folder cannot lead outside it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class OutsideFolderError extends Error {}

const HOME_PREFIX = /^~(?=$|[\\/])/;

export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// lstat that treats any error (missing, a name too long, a file used as a
// folder) as "nothing there": the caller then walks up, or treats the word as text.
export function entryExists(p: string): boolean {
  try {
    return fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

export type Located = {
  root: string; // the folder's real path
  lexical: string; // absolute, before symlinks are resolved
  real: string | undefined; // undefined: a symlink whose target is missing
  inside: boolean;
};

// One path rule for the file tools and the command guard: resolve against
// base (the folder unless a command changed directory), expand ~, then take
// the real path of the deepest part that exists.
export function locate(folder: string, requested: string, opts: { base?: string; home?: string } = {}): Located {
  const root = fs.realpathSync.native(folder);
  const expanded = requested.replace(HOME_PREFIX, opts.home ?? os.homedir());
  const lexical = path.resolve(opts.base ?? root, expanded);

  let existing = lexical;
  const rest: string[] = [];
  while (!entryExists(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  let real: string | undefined;
  try {
    real = path.join(fs.realpathSync.native(existing), ...rest);
  } catch {
    real = undefined;
  }
  return { root, lexical, real, inside: real !== undefined && isInside(root, real) };
}

// Reads and writes follow one rule: the real path, symlinks resolved, must be inside.
export async function resolveInFolder(folder: string, requested: string): Promise<string> {
  const { root, real, inside } = locate(folder, requested);
  if (real === undefined) {
    // Writing through a dangling symlink could create a file anywhere.
    throw new OutsideFolderError(`${requested} is a broken symlink, so it is refused. The shared folder is ${root}.`);
  }
  if (!inside) {
    throw new OutsideFolderError(`${requested} is outside the shared folder ${root}. Use a path inside it.`);
  }
  return real;
}
