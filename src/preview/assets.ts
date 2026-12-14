import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { prepareSvg } from 'uxml-preview/svg';
import type { ImageAsset } from 'uxml-preview';
import { buildGuidIndex } from 'uxml-preview/unity-project';
import type { GuidIndex } from 'uxml-preview/unity-project';
import { packageCacheNotSearched } from './imports';
import { assetKey, type AssetDiagnostic, type AssetForm, type AssetReference, type RenderRequest } from './protocol';

export { assetKey } from './protocol';

export interface ResolvedAsset {
  readonly filePath: string;
  readonly uri: string;
  /** Bytes, from the `stat` that resolved the file. When set, an SVG over the limit is refused unread. */
  readonly size?: number;
}

export interface AssetRoundTrip {
  readonly request: RenderRequest;
  readonly resourceRoots: readonly string[];
}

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

interface AssetResolutionOptions {
  readonly cache: AssetIndexCache;
  readonly projectRoot: string;
  readonly resolvePath: (assetPath: string) => Promise<ResolvedAsset | null>;
  readonly resolveIndexedPath: (filePath: string) => Promise<ResolvedAsset | null>;
  readonly buildGuidIndex?: typeof buildGuidIndex;
  readonly buildResourceIndex?: typeof buildResourceIndex;
  /** Reads an `.svg` that resolved, so it can pass through `prepareSvg`. No other format is read. */
  readonly readFile?: (filePath: string) => Promise<Uint8Array>;
}

/** core docs/static-svg.md: 1 MiB of UTF-8 input; limit the bytes before decoding. */
const SVG_MAX_BYTES = 1024 * 1024;

/**
 * Purpose:      the value the webview gets for a resolved file. An SVG is never sent as its file URI:
 *               the core's `prepareSvg` rebuilds it from the static subset it permits (static-svg.md,
 *               "Do not give a refused original URL to the renderer").
 * Deps/Effects: reads the file through `readFile` (SVG only), unless `resolved.size` is already over
 *               the limit. The size check after the read stays: the file can grow between the two.
 *               A refusal returns `null` and pushes one `svg-refused` diagnostic carrying the core's
 *               reason and detail unchanged; the webview then misses the asset and the core draws its placeholder.
 */
async function assetValue(
  resolved: ResolvedAsset,
  reference: string,
  form: AssetForm,
  options: AssetResolutionOptions,
  diagnostics: AssetDiagnostic[],
): Promise<string | ImageAsset | null> {
  if (path.extname(resolved.filePath).toLowerCase() !== '.svg') return resolved.uri;
  const refuse = (reason: string, detail: string): null => {
    diagnostics.push(diagnostic(
      'svg-refused',
      `prepareSvg refused ${resolved.filePath} (${reason}: ${detail}). This preview draws only a static SVG subset; a placeholder is drawn instead.`,
      reference,
      form,
    ));
    return null;
  };
  // BACKLOG "SVG read size": refuse from the size before the read, so a large file is never loaded.
  if (resolved.size !== undefined && resolved.size > SVG_MAX_BYTES) return refuse('limit', 'bytes');
  let bytes: Uint8Array;
  try {
    if (options.readFile === undefined) return refuse('invalid', 'the file could not be read');
    bytes = await options.readFile(resolved.filePath);
  } catch {
    return refuse('invalid', 'the file could not be read');
  }
  if (bytes.byteLength > SVG_MAX_BYTES) return refuse('limit', 'bytes');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return refuse('invalid', 'not UTF-8');
  }
  const result = prepareSvg(text);
  if (!result.ok) return refuse(result.reason, result.detail);
  const { ok: _ok, ...image } = result;
  return image;
}

const WEBVIEW_IMAGE_EXTENSIONS = new Set([
  '.bmp', '.gif', '.jpeg', '.jpg', '.png', '.svg', '.webp',
]);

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

function assetGuid(reference: string): string | null {
  try {
    return new URL(reference, 'file:///').searchParams.get('guid');
  } catch {
    return null;
  }
}

function diagnostic(kind: AssetDiagnostic['kind'], message: string, assetPath?: string, form?: AssetForm): AssetDiagnostic {
  return { source: 'host', kind, message, ...(assetPath === undefined ? {} : { path: assetPath }), ...(form === undefined ? {} : { form }) };
}

export async function resolveAssetRoundTrip(
  request: RenderRequest,
  misses: readonly AssetReference[],
  options: AssetResolutionOptions,
): Promise<AssetRoundTrip | null> {
  if (request.assetsResolved) return null;

  const assets = { ...request.assets };
  const diagnostics = [...request.assetDiagnostics];
  const resourceRoots = new Set<string>();
  const unresolved: Array<{ reference: string; guid: string }> = [];
  const references = new Map(misses.map((reference) => [assetKey(reference.path, reference.form), reference]));
  for (const { path: assetPath, form } of references.values()) {
    if (form === 'resource') {
      if (options.projectRoot === '') {
        diagnostics.push(diagnostic(
          'resource-unresolved',
          `Searched 0 Resources folders because uxmlPreview.projectRoot is empty and did not find resource('${assetPath}'). Set uxmlPreview.projectRoot to the Unity project root, then reopen the preview.`,
          assetPath,
        ));
        continue;
      }
      if (options.cache.resourceProjectRoot !== options.projectRoot || options.cache.resourceIndex === undefined) {
        options.cache.resourceProjectRoot = options.projectRoot;
        options.cache.resourceIndex = (options.buildResourceIndex ?? buildResourceIndex)(options.projectRoot);
      }
      const index = await options.cache.resourceIndex;
      const candidates = index.assets.get(resourceName(assetPath)) ?? [];
      const supported = candidates.filter(({ filePath }) => WEBVIEW_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase()));
      const selected = supported[0];
      if (selected === undefined && candidates.length === 0) {
        // Deliberate divergence: leave the core's magenta fallback visible when resource lookup fails.
        diagnostics.push(diagnostic(
          'resource-unresolved',
          `Searched ${index.folders} Resources folder${index.folders === 1 ? '' : 's'} under ${options.projectRoot} and did not find resource('${assetPath}'). Check the resource path and project contents. uxmlPreview.projectRoot = ${options.projectRoot}.`,
          assetPath,
        ));
        continue;
      }
      if (selected === undefined) {
        diagnostics.push(diagnostic(
          'resource-unsupported',
          `Searched ${index.folders} Resources folder${index.folders === 1 ? '' : 's'} under ${options.projectRoot} and found resource('${assetPath}') only in unsupported format${candidates.length === 1 ? '' : 's'}: ${candidates.map(({ filePath }) => filePath).join(', ')}.`,
          assetPath,
        ));
        continue;
      }
      const resolved = await options.resolveIndexedPath(selected.filePath);
      const value = resolved === null ? null : await assetValue(resolved, assetPath, 'resource', options, diagnostics);
      if (resolved !== null && value === null) continue;
      if (resolved === null) {
        diagnostics.push(diagnostic(
          'resource-unsupported',
          `Searched ${index.folders} Resources folder${index.folders === 1 ? '' : 's'} under ${options.projectRoot} and found resource('${assetPath}') at ${selected.filePath}, but the preview could not load it.`,
          assetPath,
        ));
        continue;
      }
      assets[assetKey(assetPath, form)] = value!;
      if (typeof value === 'string') resourceRoots.add(path.dirname(resolved.filePath));
      if (supported.length > 1) {
        diagnostics.push(diagnostic(
          'resource-ambiguous',
          `resource('${assetPath}') matched multiple project Resources assets. Selected the shallower candidate observed by Unity 6000.0.40f1, but the general priority rule is unconfirmed: ${resolved.filePath}. Candidates: ${supported.map(({ filePath }) => filePath).join(', ')}`,
          assetPath,
        ));
      }
      continue;
    }

    const resolved = await options.resolvePath(assetPath);
    if (resolved !== null) {
      const value = await assetValue(resolved, assetPath, form, options, diagnostics);
      if (value !== null) {
        assets[assetKey(assetPath, form)] = value;
        if (typeof value === 'string') resourceRoots.add(path.dirname(resolved.filePath));
      }
      continue;
    }
    const packageNote = packageCacheNotSearched(assetPath);
    if (packageNote !== null) {
      diagnostics.push(diagnostic(
        'package-cache-skipped',
        `Could not resolve ${assetPath} under Packages/. ${packageNote}`,
        assetPath,
      ));
    }
    const guid = assetGuid(assetPath);
    if (guid !== null) unresolved.push({ reference: assetPath, guid });
  }

  if (unresolved.length > 0 && options.projectRoot === '') {
    diagnostics.push(diagnostic(
      'guid-index-skipped',
      'GUID lookup was skipped because uxmlPreview.projectRoot is empty. Set it to the Unity project root, then reopen the preview.',
    ));
  } else if (unresolved.length > 0) {
    const reused = options.cache.guidProjectRoot === options.projectRoot && options.cache.guidIndex !== undefined;
    if (!reused) {
      options.cache.guidProjectRoot = options.projectRoot;
      options.cache.guidIndex = (options.buildGuidIndex ?? buildGuidIndex)(options.projectRoot);
    }
    const index = await options.cache.guidIndex!;
    const count = `${index.size} indexed asset${index.size === 1 ? '' : 's'}`;
    diagnostics.push(diagnostic(
      'guid-index',
      `${reused ? 'Reused' : 'Built'} GUID index with ${count} from ${options.projectRoot}. The index is not watched; reopen the preview after .meta files change.${index.size === 0 ? ' A zero-size index usually means projectRoot is not the Unity project root.' : ''}`,
    ));
    for (const { reference, guid } of unresolved) {
      const actualPath = index.get(guid);
      const resolved = actualPath === null ? null : await options.resolveIndexedPath(actualPath);
      if (resolved === null) {
        diagnostics.push(diagnostic(
          'guid-unresolved',
          `Could not resolve ${reference} after searching ${count}. Check the GUID and uxmlPreview.projectRoot.`,
          reference,
        ));
        continue;
      }
      const value = await assetValue(resolved, reference, 'url', options, diagnostics);
      if (value !== null) {
        assets[assetKey(reference, 'url')] = value;
        if (typeof value === 'string') resourceRoots.add(path.dirname(resolved.filePath));
      }
      diagnostics.push(diagnostic(
        'asset-path-stale',
        `The written asset path could not be found, but its GUID resolved. The UXML/USS path is stale: ${reference} -> ${resolved.filePath}`,
        reference,
      ));
    }
  }

  return {
    request: { ...request, assetDiagnostics: diagnostics, assets, assetsResolved: true },
    resourceRoots: [...resourceRoots],
  };
}
