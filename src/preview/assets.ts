import path from 'node:path';
import { prepareSvg } from 'uxml-preview/svg';
import type { ImageAsset } from 'uxml-preview';
import type { buildGuidIndex } from 'uxml-preview/unity-project';
import {
  type buildResourceIndex,
  guidIndexFor,
  resourceIndexFor,
  resourceName,
  type AssetIndexCache,
} from './asset-index';
import { packageCacheNotSearched } from './imports';
import { assetDiagnostic, assetKey, type AssetDiagnostic, type AssetForm, type AssetReference, type RenderRequest } from './protocol';

export type { AssetIndexCache } from './asset-index';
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
    diagnostics.push(assetDiagnostic(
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

function assetGuid(reference: string): string | null {
  try {
    return new URL(reference, 'file:///').searchParams.get('guid');
  } catch {
    return null;
  }
}

/** What one round trip collects. The three resolvers below append to it. */
interface AssetResults {
  readonly assets: Record<string, string | ImageAsset>;
  readonly diagnostics: AssetDiagnostic[];
  readonly resourceRoots: Set<string>;
}

/** Deps/Effects: adds the asset, or the diagnostic that says why it was refused. A refusal returns false. */
async function addAsset(
  resolved: ResolvedAsset,
  reference: AssetReference,
  options: AssetResolutionOptions,
  results: AssetResults,
): Promise<boolean> {
  const value = await assetValue(resolved, reference.path, reference.form, options, results.diagnostics);
  if (value === null) return false;
  results.assets[assetKey(reference.path, reference.form)] = value;
  if (typeof value === 'string') results.resourceRoots.add(path.dirname(resolved.filePath));
  return true;
}

async function resolveResourceAsset(
  reference: AssetReference,
  options: AssetResolutionOptions,
  results: AssetResults,
): Promise<void> {
  const { path: assetPath } = reference;
  const report = (kind: AssetDiagnostic['kind'], message: string): void => {
    results.diagnostics.push(assetDiagnostic(kind, message, assetPath));
  };
  if (options.projectRoot === '') {
    report('resource-unresolved', `Searched 0 Resources folders because uxmlPreview.projectRoot is empty and did not find resource('${assetPath}'). Set uxmlPreview.projectRoot to the Unity project root, then reopen the preview.`);
    return;
  }
  const index = await resourceIndexFor(options.cache, options.projectRoot, options.buildResourceIndex);
  const searched = `Searched ${index.folders} Resources folder${index.folders === 1 ? '' : 's'} under ${options.projectRoot}`;
  const candidates = index.assets.get(resourceName(assetPath)) ?? [];
  const supported = candidates.filter(({ filePath }) => WEBVIEW_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase()));
  const selected = supported[0];
  if (candidates.length === 0) {
    // Deliberate divergence: leave the core's magenta fallback visible when resource lookup fails.
    report('resource-unresolved', `${searched} and did not find resource('${assetPath}'). Check the resource path and project contents. uxmlPreview.projectRoot = ${options.projectRoot}.`);
    return;
  }
  if (selected === undefined) {
    report('resource-unsupported', `${searched} and found resource('${assetPath}') only in unsupported format${candidates.length === 1 ? '' : 's'}: ${candidates.map(({ filePath }) => filePath).join(', ')}.`);
    return;
  }
  const resolved = await options.resolveIndexedPath(selected.filePath);
  if (resolved === null) {
    report('resource-unsupported', `${searched} and found resource('${assetPath}') at ${selected.filePath}, but the preview could not load it.`);
    return;
  }
  if (!await addAsset(resolved, reference, options, results)) return;
  if (supported.length > 1) {
    report('resource-ambiguous', `resource('${assetPath}') matched multiple project Resources assets. Selected the shallower candidate observed by Unity 6000.0.40f1, but the general priority rule is unconfirmed: ${resolved.filePath}. Candidates: ${supported.map(({ filePath }) => filePath).join(', ')}`);
  }
}

/** Ensures: returns the GUID to look up when the written path leads to no file. */
async function resolveUrlAsset(
  reference: AssetReference,
  options: AssetResolutionOptions,
  results: AssetResults,
): Promise<string | null> {
  const resolved = await options.resolvePath(reference.path);
  if (resolved !== null) {
    await addAsset(resolved, reference, options, results);
    return null;
  }
  const packageNote = packageCacheNotSearched(reference.path);
  if (packageNote !== null) {
    results.diagnostics.push(assetDiagnostic(
      'package-cache-skipped',
      `Could not resolve ${reference.path} under Packages/. ${packageNote}`,
      reference.path,
    ));
  }
  return assetGuid(reference.path);
}

async function resolveByGuid(
  unresolved: ReadonlyArray<{ readonly reference: AssetReference; readonly guid: string }>,
  options: AssetResolutionOptions,
  results: AssetResults,
): Promise<void> {
  if (options.projectRoot === '') {
    results.diagnostics.push(assetDiagnostic(
      'guid-index-skipped',
      'GUID lookup was skipped because uxmlPreview.projectRoot is empty. Set it to the Unity project root, then reopen the preview.',
    ));
    return;
  }
  const { index, reused } = await guidIndexFor(options.cache, options.projectRoot, options.buildGuidIndex);
  const count = `${index.size} indexed asset${index.size === 1 ? '' : 's'}`;
  results.diagnostics.push(assetDiagnostic(
    'guid-index',
    `${reused ? 'Reused' : 'Built'} GUID index with ${count} from ${options.projectRoot}. The index is not watched; reopen the preview after .meta files change.${index.size === 0 ? ' A zero-size index usually means projectRoot is not the Unity project root.' : ''}`,
  ));
  for (const { reference, guid } of unresolved) {
    const actualPath = index.get(guid);
    const resolved = actualPath === null ? null : await options.resolveIndexedPath(actualPath);
    if (resolved === null) {
      results.diagnostics.push(assetDiagnostic(
        'guid-unresolved',
        `Could not resolve ${reference.path} after searching ${count}. Check the GUID and uxmlPreview.projectRoot.`,
        reference.path,
      ));
      continue;
    }
    // A refused SVG has its own diagnostic; the path is stale either way.
    await addAsset(resolved, reference, options, results);
    results.diagnostics.push(assetDiagnostic(
      'asset-path-stale',
      `The written asset path could not be found, but its GUID resolved. The UXML/USS path is stale: ${reference.path} -> ${resolved.filePath}`,
      reference.path,
    ));
  }
}

/**
 * Purpose: resolve every asset the discovery render asked for and did not have.
 * Ensures: null when this request already had its one round trip.
 */
export async function resolveAssetRoundTrip(
  request: RenderRequest,
  misses: readonly AssetReference[],
  options: AssetResolutionOptions,
): Promise<AssetRoundTrip | null> {
  if (request.assetsResolved) return null;

  const results: AssetResults = {
    assets: { ...request.assets },
    diagnostics: [...request.assetDiagnostics],
    resourceRoots: new Set(),
  };
  const unresolved: Array<{ reference: AssetReference; guid: string }> = [];
  const references = new Map(misses.map((reference) => [assetKey(reference.path, reference.form), reference]));
  for (const reference of references.values()) {
    if (reference.form === 'resource') {
      await resolveResourceAsset(reference, options, results);
      continue;
    }
    const guid = await resolveUrlAsset(reference, options, results);
    if (guid !== null) unresolved.push({ reference, guid });
  }
  // One pass over the project for all of them, and only when a path failed.
  if (unresolved.length > 0) await resolveByGuid(unresolved, options, results);

  return {
    request: { ...request, assetDiagnostics: results.diagnostics, assets: results.assets, assetsResolved: true },
    resourceRoots: [...results.resourceRoots],
  };
}
