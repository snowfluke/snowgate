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

// Reads and writes follow one rule: the real path, symlinks resolved, must be inside.
export async function resolveInFolder(folder: string, requested: string): Promise<string> {
  const root = fs.realpathSync.native(folder);
  const expanded = requested.replace(HOME_PREFIX, os.homedir());
  const absolute = path.resolve(root, expanded);

  // Real path of the deepest part that exists, then the parts still to be created.
  let existing = absolute;
  const rest: string[] = [];
  while (!fs.lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  let real: string;
  try {
    real = path.join(fs.realpathSync.native(existing), ...rest);
  } catch {
    // A symlink whose target is missing: writing through it could create a file anywhere.
    throw new OutsideFolderError(`${requested} is a broken symlink, so it is refused. The shared folder is ${root}.`);
  }
  if (!isInside(root, real)) {
    throw new OutsideFolderError(`${requested} is outside the shared folder ${root}. Use a path inside it.`);
  }
  return real;
}
