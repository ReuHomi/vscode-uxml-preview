/**
 * 0.6.0: an SVG asset passes through the core's prepareSvg before the webview sees it.
 * Pinned expectations: do not edit the expectations to match an implementation.
 *
 * Source: uxml-preview 0.9.0 docs/static-svg.md and docs/api.md (`uxml-preview/svg`):
 *   - "Do not give a refused original URL to the renderer. Draw a placeholder and report reason and detail."
 *   - "Read only approved local assets. Limit the bytes before decoding the file." The limit is 1 MiB.
 *   - Success is `{ ok: true, url, width?, height?, aspectRatio?, whiteOnly, stretchUrl? }`, `url` an SVG data
 *     URL; resolveAsset may return that object as it is.
 *   - Reasons: invalid | unsafe | unsupported | limit.
 * User decision 2026-12-13: add prepareSvg to the viewer in 0.9.0.
 * Written before the implementation.
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { assetKey, type AssetReference, type RenderRequest } from '../src/preview/protocol';
import { resolveAssetRoundTrip, type ResolvedAsset } from '../src/preview/assets';
import { diagnosticGroups, warningLines } from '../webview/warnings';

const ICON = 'project://database/Assets/UI/icon.svg';
const PNG = 'project://database/Assets/UI/icon.png';
const GOOD = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16" viewBox="0 0 32 16"><rect width="32" height="16" fill="white"/></svg>';
const SCRIPT = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><script>alert(1)</script><rect width="8" height="8"/></svg>';
const BROKEN = '<svg xmlns="http://www.w3.org/2000/svg"><rect';
const url = (assetPath: string): AssetReference => ({ path: assetPath, form: 'url' });
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true }))); });

function request(): RenderRequest {
  return {
    type: 'render', theme: 'runtime', uxml: '<ui:UXML xmlns:ui="UnityEngine.UIElements" />', uss: undefined,
    imports: [], unresolvedImports: [], projectRoot: '', assetDiagnostics: [], importDiagnostics: [],
    assets: {}, assetsResolved: false, fonts: {}, fontsResolved: false, canvas: { width: 100, height: 100 },
    fitToPanel: false, activeStates: [], states: {},
  };
}

async function file(name: string, content: string | Uint8Array): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'uxml-svg-'));
  roots.push(root);
  const filePath = path.join(root, name);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
  return filePath;
}

const resolved = (filePath: string): ResolvedAsset => ({ filePath, uri: `vscode-webview://asset/${path.basename(filePath)}` });

async function run(reference: string, filePath: string, reads: string[] = []) {
  const { readFile } = await import('node:fs/promises');
  return (await resolveAssetRoundTrip(request(), [url(reference)], {
    cache: {}, projectRoot: '',
    resolvePath: async () => resolved(filePath),
    resolveIndexedPath: async () => null,
    readFile: async (p) => { reads.push(p); return new Uint8Array(await readFile(p)); },
  }))!;
}

describe('SVG assets go through prepareSvg', () => {
  it('a static SVG reaches the webview as the prepared data URL with its size, not as the file URI', async () => {
    const svg = await file('icon.svg', GOOD);
    const result = await run(ICON, svg);
    const asset = result.request.assets[assetKey(ICON, 'url')];
    expect(typeof asset).toBe('object');
    expect(asset).toMatchObject({ width: 32, height: 16, whiteOnly: true });
    expect((asset as { url: string }).url).toMatch(/^data:image\/svg\+xml/);
    expect(JSON.stringify(asset)).not.toContain('vscode-webview://');
    expect(result.request.assetDiagnostics).toEqual([]);
  });

  it('an SVG with a script is refused: no asset, and the core reason in a host diagnostic', async () => {
    const svg = await file('bad.svg', SCRIPT);
    const result = await run(ICON, svg);
    expect(result.request.assets).toEqual({});
    const d = result.request.assetDiagnostics.find((x) => x.kind === 'svg-refused');
    expect(d?.path).toBe(ICON);
    expect(d?.message).toContain('unsafe');
    expect(d?.message).toContain(svg);
  });

  it('malformed XML is refused as invalid', async () => {
    const svg = await file('broken.svg', BROKEN);
    const result = await run(ICON, svg);
    expect(result.request.assets).toEqual({});
    expect(result.request.assetDiagnostics.find((x) => x.kind === 'svg-refused')?.message).toContain('invalid');
  });

  it('a file over 1 MiB is refused as limit', async () => {
    const big = GOOD.replace('</svg>', `<!--${'x'.repeat(1024 * 1024)}--></svg>`);
    const svg = await file('big.svg', big);
    const result = await run(ICON, svg);
    expect(result.request.assets).toEqual({});
    expect(result.request.assetDiagnostics.find((x) => x.kind === 'svg-refused')?.message).toContain('limit');
  });

  it('a PNG is still passed as the webview URI and is not read', async () => {
    const png = await file('icon.png', 'fixture');
    const reads: string[] = [];
    const result = await run(PNG, png, reads);
    expect(result.request.assets[assetKey(PNG, 'url')]).toBe(resolved(png).uri);
    expect(reads).toEqual([]);
  });

  it('a resource() that resolves to an .svg is prepared too', async () => {
    const svg = await file(path.join('Assets', 'Resources', 'Icons', 'Add.svg'), GOOD);
    const root = path.dirname(path.dirname(path.dirname(path.dirname(svg))));
    const { readFile } = await import('node:fs/promises');
    const result = (await resolveAssetRoundTrip({ ...request(), projectRoot: root }, [{ path: 'Icons/Add', form: 'resource' }], {
      cache: {}, projectRoot: root,
      resolvePath: async () => null,
      resolveIndexedPath: async (p) => resolved(p),
      readFile: async (p) => new Uint8Array(await readFile(p)),
    }))!;
    const asset = result.request.assets[assetKey('Icons/Add', 'resource')];
    expect((asset as { url: string }).url).toMatch(/^data:image\/svg\+xml/);
  });
});

describe('a refused SVG in the diagnostics panel', () => {
  it('is listed with the core\'s unresolved-asset line under "not drawn by this preview" (B), not as a fix', () => {
    const host = [{ source: 'host' as const, kind: 'svg-refused' as const, message: 'refused (unsafe: script)', path: ICON }];
    const lines = warningLines([], [{
      kind: 'asset-unresolved', message: `Could not resolve ${ICON}`,
      subject: { kind: 'asset', path: ICON, form: 'url' },
    } as never], []);
    const groups = diagnosticGroups(lines, host, []);
    expect(groups.B.map(({ kind }) => kind)).toEqual(['asset-unresolved', 'svg-refused']);
    expect(groups.A).toEqual([]);
  });
});
