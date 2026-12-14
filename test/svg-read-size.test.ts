/**
 * An SVG over the 1 MiB limit is refused from its size, before the file is read.
 * Pinned expectations: do not edit the expectations to match an implementation.
 *
 * Source:
 *   - uxml-preview 0.9.0 docs/static-svg.md: "Read only approved local assets. Limit the bytes before
 *     decoding the file." The limit is 1 MiB; over it the reason is `limit`, detail `bytes`.
 *   - BACKLOG.md, "SVG read size" (Astra re-audit, 2026-12-14): `assetValue` read the whole file and
 *     only then applied the limit. Check the size with `stat` before reading.
 *   - The panel already calls `workspace.fs.stat` on every asset it resolves (`resolveAssetFile`).
 * Written before the implementation.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assetKey, type AssetReference, type RenderRequest } from '../src/preview/protocol';
import { resolveAssetRoundTrip, type ResolvedAsset } from '../src/preview/assets';

const MIB = 1024 * 1024;
const ICON = 'project://database/Assets/UI/icon.svg';
const GOOD = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16" viewBox="0 0 32 16"><rect width="32" height="16" fill="white"/></svg>';

const mocks = vi.hoisted(() => ({
  messageHandler: undefined as ((message: unknown) => void) | undefined,
  disposeHandler: undefined as (() => void) | undefined,
  postMessage: vi.fn(async (_message?: unknown) => true),
  readFile: vi.fn(async (_uri?: unknown) => new Uint8Array()),
  stat: vi.fn(async (_uri?: unknown) => ({ type: 1, size: 0 })),
  panel: undefined as any,
}));

vi.mock('vscode', () => {
  const uri = (fsPath: string) => ({ fsPath, path: fsPath, toString: () => `file://${fsPath}` });
  return {
    Uri: {
      file: uri,
      joinPath: (base: { fsPath: string }, ...parts: string[]) => uri([base.fsPath, ...parts].join('/')),
    },
    FileType: { File: 1 },
    RelativePattern: class {},
    ViewColumn: { Beside: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    window: {
      createWebviewPanel: vi.fn((_viewType, _title, _column, options) => {
        const webview = {
          cspSource: 'test-source',
          html: '',
          options,
          asWebviewUri: (value: unknown) => value,
          postMessage: mocks.postMessage,
          onDidReceiveMessage: (handler: (message: unknown) => void) => {
            mocks.messageHandler = handler;
            return { dispose: vi.fn() };
          },
        };
        mocks.panel = {
          webview,
          reveal: vi.fn(),
          dispose: () => mocks.disposeHandler?.(),
          onDidDispose: (handler: () => void) => {
            mocks.disposeHandler = handler;
            return { dispose: vi.fn() };
          },
        };
        return mocks.panel;
      }),
      showErrorMessage: vi.fn(),
    },
    workspace: {
      fs: { readFile: mocks.readFile, stat: mocks.stat },
      getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback, update: vi.fn() }),
      getWorkspaceFolder: () => undefined,
      onDidChangeConfiguration: () => ({ dispose: vi.fn() }),
      createFileSystemWatcher: () => ({
        onDidCreate: () => ({ dispose: vi.fn() }),
        onDidChange: () => ({ dispose: vi.fn() }),
        onDidDelete: () => ({ dispose: vi.fn() }),
        dispose: vi.fn(),
      }),
    },
  };
});

import * as vscode from 'vscode';
import { PreviewPanel } from '../src/preview/panel';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true }))); });

function request(projectRoot = ''): RenderRequest {
  return {
    type: 'render', theme: 'runtime', uxml: '<ui:UXML xmlns:ui="UnityEngine.UIElements" />', uss: undefined,
    imports: [], unresolvedImports: [], projectRoot, assetDiagnostics: [], importDiagnostics: [],
    assets: {}, assetsResolved: false, fonts: {}, fontsResolved: true, canvas: { width: 100, height: 100 },
    fitToPanel: false, activeStates: [], states: {},
  };
}

async function project(): Promise<{ root: string; svg: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'uxml-svg-size-'));
  roots.push(root);
  const svg = path.join(root, 'Assets', 'UI', 'icon.svg');
  await mkdir(path.dirname(svg), { recursive: true });
  await writeFile(svg, GOOD);
  return { root, svg };
}

const url = (assetPath: string): AssetReference => ({ path: assetPath, form: 'url' });

async function run(resolved: ResolvedAsset, reads: string[]) {
  return (await resolveAssetRoundTrip(request(), [url(ICON)], {
    cache: {}, projectRoot: '',
    resolvePath: async () => resolved,
    resolveIndexedPath: async () => null,
    readFile: async (p) => { reads.push(p); return new TextEncoder().encode(GOOD); },
  }))!;
}

describe('assetValue checks the SVG size before it reads', () => {
  it('a resolved SVG whose size is over 1 MiB is refused as limit without a read', async () => {
    const reads: string[] = [];
    const result = await run({ filePath: '/p/Assets/UI/icon.svg', uri: 'vscode-webview://icon.svg', size: MIB + 1 }, reads);
    expect(reads).toEqual([]);
    expect(result.request.assets).toEqual({});
    const d = result.request.assetDiagnostics.find((x) => x.kind === 'svg-refused');
    expect(d?.path).toBe(ICON);
    expect(d?.message).toContain('limit: bytes');
  });

  it('a size of exactly 1 MiB is still read (the limit refuses only more than 1 MiB)', async () => {
    const reads: string[] = [];
    const result = await run({ filePath: '/p/Assets/UI/icon.svg', uri: 'vscode-webview://icon.svg', size: MIB }, reads);
    expect(reads).toEqual(['/p/Assets/UI/icon.svg']);
    expect(result.request.assets[assetKey(ICON, 'url')]).toMatchObject({ width: 32, height: 16 });
  });

  it('a PNG is never read, whatever its size', async () => {
    const reads: string[] = [];
    const png = 'project://database/Assets/UI/icon.png';
    const result = (await resolveAssetRoundTrip(request(), [url(png)], {
      cache: {}, projectRoot: '',
      resolvePath: async () => ({ filePath: '/p/Assets/UI/icon.png', uri: 'vscode-webview://icon.png', size: 50 * MIB }),
      resolveIndexedPath: async () => null,
      readFile: async (p) => { reads.push(p); return new Uint8Array(); },
    }))!;
    expect(reads).toEqual([]);
    expect(result.request.assets[assetKey(png, 'url')]).toBe('vscode-webview://icon.png');
  });
});

describe('PreviewPanel takes the SVG size from workspace.fs.stat', () => {
  let preview: any;

  beforeEach(() => {
    mocks.postMessage.mockClear();
    mocks.readFile.mockReset();
    mocks.stat.mockReset();
    mocks.readFile.mockImplementation(async () => new TextEncoder().encode(GOOD));
    const uri = vscode.Uri.file('/fixture/size.uxml');
    PreviewPanel.open({
      extensionUri: vscode.Uri.file('/extension'),
      subscriptions: [],
    } as unknown as vscode.ExtensionContext, uri, vscode.ViewColumn.Beside);
    preview = (PreviewPanel as any).panels.get(uri.toString());
  });

  afterEach(() => {
    mocks.panel.dispose();
  });

  async function roundTrip(size: number): Promise<{ svg: string; sent: RenderRequest }> {
    const { root, svg } = await project();
    mocks.stat.mockImplementation(async () => ({ type: 1, size }));
    preview.lastRequest = request(root);
    mocks.messageHandler!({ type: 'resource-misses', assets: [url(ICON)], fonts: [] });
    await vi.waitFor(() => expect(mocks.postMessage).toHaveBeenCalled());
    return { svg, sent: mocks.postMessage.mock.calls.at(-1)![0] as RenderRequest };
  }

  const svgReads = (svg: string) =>
    mocks.readFile.mock.calls.filter(([uri]) => path.resolve((uri as { fsPath: string }).fsPath) === path.resolve(svg));

  it('does not read an SVG that stat reports over 1 MiB, and reports limit', async () => {
    const { svg, sent } = await roundTrip(MIB + 1);
    expect(svgReads(svg)).toEqual([]);
    expect(sent.assets).toEqual({});
    expect(sent.assetDiagnostics.find((x) => x.kind === 'svg-refused')?.message).toContain('limit: bytes');
  });

  it('reads an SVG that stat reports within 1 MiB', async () => {
    const { svg, sent } = await roundTrip(GOOD.length);
    expect(svgReads(svg)).toHaveLength(1);
    expect(sent.assets[assetKey(ICON, 'url')]).toMatchObject({ width: 32, height: 16 });
  });
});
