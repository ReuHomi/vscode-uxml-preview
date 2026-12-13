/**
 * 0.6.0 audit V1 (Astra, 2026-12-14): a refused SVG explains only the reference that was refused.
 * Pinned expectations: do not edit the expectations to match an implementation.
 *
 * Source: the audit's reproduction. Assets/Resources/icon.svg holds an SVG with <text> (refused by
 * prepareSvg); no relative file `icon` exists. One UXML uses both `url('icon')` and `resource('icon')`.
 *   - `url('icon')` alone: Fixable 1 (a broken path the user must fix).
 *   - both together: still Fixable 1 for the url line; Coverage 2 for the refused resource
 *     (the core's unresolved-asset line for resource('icon') and the svg-refused note).
 * A reference is identified by (path, form), as `assetKey` already does for assets.
 * Controls: a different path, and a static SVG that is not refused.
 * Written before the fix.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AssetReference, RenderRequest } from '../src/preview/protocol';
import { resolveAssetRoundTrip, type ResolvedAsset } from '../src/preview/assets';
import { diagnosticGroups, warningLines } from '../webview/warnings';

const TEXT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16" viewBox="0 0 32 16"><text>unsupported</text><rect width="32" height="16" fill="white"/></svg>';
const GOOD_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16" viewBox="0 0 32 16"><rect width="32" height="16" fill="white"/></svg>';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true }))); });

function request(projectRoot: string): RenderRequest {
  return {
    type: 'render', theme: 'runtime', uxml: '<ui:UXML xmlns:ui="UnityEngine.UIElements" />', uss: undefined,
    imports: [], unresolvedImports: [], projectRoot, assetDiagnostics: [], importDiagnostics: [],
    assets: {}, assetsResolved: false, fonts: {}, fontsResolved: false, canvas: { width: 100, height: 100 },
    fitToPanel: false, activeStates: [], states: {},
  };
}

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'uxml-v1-'));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const filePath = path.join(root, name);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
  }
  return root;
}

const resolved = (filePath: string): ResolvedAsset => ({ filePath, uri: `vscode-webview://asset/${path.basename(filePath)}` });

async function roundTrip(root: string, misses: AssetReference[]) {
  return (await resolveAssetRoundTrip(request(root), misses, {
    cache: {}, projectRoot: root,
    resolvePath: async () => null, // no relative file `icon`
    resolveIndexedPath: async (p) => resolved(p),
    readFile: async (p) => new Uint8Array(await readFile(p)),
  }))!;
}

/** The core's unresolved-asset warning for one reference, as the webview receives it. */
const unresolved = ({ path: assetPath, form }: AssetReference) => ({
  kind: 'asset-unresolved', message: `${form}('${assetPath}') was not resolved`,
  subject: { kind: 'asset', path: assetPath, form },
}) as never;

async function panel(files: Record<string, string>, misses: AssetReference[], stillMissing: AssetReference[]) {
  const root = await project(files);
  const result = await roundTrip(root, misses);
  const lines = warningLines([], stillMissing.map(unresolved), []);
  return { result, groups: diagnosticGroups(lines, result.request.assetDiagnostics, []) };
}

const URL_ICON: AssetReference = { path: 'icon', form: 'url' };
const RES_ICON: AssetReference = { path: 'icon', form: 'resource' };

describe('audit V1: url and resource to the same path stay separate', () => {
  it('url(\'icon\') alone is one fixable item (baseline)', async () => {
    const { groups } = await panel({ 'Assets/Resources/icon.svg': TEXT_SVG }, [URL_ICON], [URL_ICON]);
    expect(groups.A).toHaveLength(1);
    expect(groups.B).toEqual([]);
  });

  it('the svg-refused note names the form it explains', async () => {
    const { result } = await panel({ 'Assets/Resources/icon.svg': TEXT_SVG }, [URL_ICON, RES_ICON], [URL_ICON, RES_ICON]);
    const refused = result.request.assetDiagnostics.filter((d) => d.kind === 'svg-refused');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ path: 'icon', form: 'resource' });
  });

  it('with both, the url failure stays fixable: Fixable 1, Coverage 2', async () => {
    const { groups } = await panel({ 'Assets/Resources/icon.svg': TEXT_SVG }, [URL_ICON, RES_ICON], [URL_ICON, RES_ICON]);
    expect(groups.A).toHaveLength(1);
    expect(groups.A[0]!.lines.map((l) => (l as { form?: string }).form)).toEqual(['url']);
    expect(groups.B.map((l) => [l.kind, (l as { form?: string }).form])).toEqual([
      ['asset-unresolved', 'resource'],
      ['svg-refused', 'resource'],
    ]);
  });

  it('control: a refused resource on a different path does not touch url(\'icon\')', async () => {
    const other: AssetReference = { path: 'other', form: 'resource' };
    const { groups } = await panel({ 'Assets/Resources/other.svg': TEXT_SVG }, [URL_ICON, other], [URL_ICON, other]);
    expect(groups.A).toHaveLength(1);
    expect(groups.A[0]!.lines.map((l) => l.path)).toEqual(['icon']);
    expect(groups.B.map(({ kind }) => kind)).toEqual(['asset-unresolved', 'svg-refused']);
  });

  it('control: a static SVG is drawn, so only the url failure remains', async () => {
    const { result, groups } = await panel({ 'Assets/Resources/icon.svg': GOOD_SVG }, [URL_ICON, RES_ICON], [URL_ICON]);
    expect(result.request.assetDiagnostics.filter((d) => d.kind === 'svg-refused')).toEqual([]);
    expect(groups.A).toHaveLength(1);
    expect(groups.B).toEqual([]);
  });
});
