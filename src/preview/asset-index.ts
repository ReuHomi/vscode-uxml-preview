/**
 * Purpose:  find project files by GUID or by Resources name, for images and fonts alike.
 * Ensures:  each index is built at most once per project root and panel. Nothing watches the
 *           project, so an index stays as it was when it was built.
 */
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { buildGuidIndex } from 'uxml-preview/unity-project';
import type { GuidIndex } from 'uxml-preview/unity-project';

export interface ResourceCandidate {
  readonly filePath: string;
  readonly depth: number;
}

export interface ResourceIndex {
  readonly folders: number;
  readonly assets: ReadonlyMap<string, readonly ResourceCandidate[]>;
}

export interface AssetIndexCache {
  guidProjectRoot?: string;
  guidIndex?: Promise<GuidIndex>;
  resourceProjectRoot?: string;
  resourceIndex?: Promise<ResourceIndex>;
}

/** Deps/Effects: scans the project on first use, and again when the project root changes. */
export async function guidIndexFor(
  cache: AssetIndexCache,
  projectRoot: string,
  build: typeof buildGuidIndex = buildGuidIndex,
): Promise<{ index: GuidIndex; reused: boolean }> {
  const reused = cache.guidProjectRoot === projectRoot && cache.guidIndex !== undefined;
  if (!reused) {
    cache.guidProjectRoot = projectRoot;
    cache.guidIndex = build(projectRoot);
  }
  return { index: await cache.guidIndex!, reused };
}

/** Deps/Effects: scans the project on first use, and again when the project root changes. */
export async function resourceIndexFor(
  cache: AssetIndexCache,
  projectRoot: string,
  build: typeof buildResourceIndex = buildResourceIndex,
): Promise<ResourceIndex> {
  if (cache.resourceProjectRoot !== projectRoot || cache.resourceIndex === undefined) {
    cache.resourceProjectRoot = projectRoot;
    cache.resourceIndex = build(projectRoot);
  }
  return cache.resourceIndex;
}

export function resourceName(value: string): string {
  return value.replaceAll('\\', '/').replace(/^\/+/, '');
}

export async function buildResourceIndex(projectRoot: string): Promise<ResourceIndex> {
  const assetsRoot = path.join(projectRoot, 'Assets');
  const resourceRoots = new Set<string>();
  const mutable = new Map<string, ResourceCandidate[]>();
  const add = (name: string, candidate: ResourceCandidate): void => {
    const candidates = mutable.get(name) ?? [];
    candidates.push(candidate);
    mutable.set(name, candidates);
  };
  const visit = async (directory: string, resourceRoot?: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        const nextRoot = entry.name === 'Resources' ? filePath : resourceRoot;
        if (entry.name === 'Resources') resourceRoots.add(filePath);
        await visit(filePath, nextRoot);
      } else if (entry.isFile() && resourceRoot !== undefined) {
        const relativePath = path.relative(resourceRoot, filePath).split(path.sep).join('/');
        const extension = path.extname(relativePath).toLowerCase();
        const candidate = {
          filePath,
          depth: path.relative(assetsRoot, resourceRoot).split(path.sep).filter(Boolean).length,
        };
        add(relativePath, candidate);
        if (extension !== '') add(relativePath.slice(0, -extension.length), candidate);
      }
    }
  };

  await visit(assetsRoot);
  return {
    folders: resourceRoots.size,
    assets: new Map([...mutable].map(([name, candidates]) => [
      name,
      candidates.sort((left, right) => left.depth - right.depth || left.filePath.localeCompare(right.filePath)),
    ])),
  };
}
