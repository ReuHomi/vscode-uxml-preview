/**
 * Purpose:  own the webview's lifetime and feed it finished render inputs.
 * Ensures:  every message sent is complete — the webview never asks for a file.
 */
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import type { AssetIndexCache } from './asset-index';
import { resolveAssetRoundTrip, type ResolvedAsset } from './assets';
import { resolveFontRoundTrip } from './fonts';
import {
  collectImports,
  createStylesheetReader,
  packageCacheNotSearched,
  resolveStylesheetPath,
  watchTargets,
} from './imports';
import { previewHtml } from './panel-html';
import type { AssetDiagnostic, AssetReference, ImportDiagnostic, RenderFailure, RenderRequest, Reveal, WebviewMessage } from './protocol';
import { effectiveProjectRoot, projectRootNote, suggestUnityProjectRoot } from './unity-project';

const decoder = new TextDecoder();
const SAVE_DEBOUNCE_MS = 75;
export const ACTIVE_STATES = new Set(['hover', 'active', 'focus', 'disabled']);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class PreviewPanel implements vscode.Disposable {
  static readonly viewType = 'uxmlPreview.panel';
  private static readonly panels = new Map<string, PreviewPanel>();

  private readonly disposables: vscode.Disposable[] = [];
  private readonly watchDisposables: vscode.Disposable[] = [];
  private readonly dist: vscode.Uri;
  private readonly key: string;
  // Panel-owned: reuse lazy GUID/Resources scans and discard them when this panel dies.
  private readonly assetIndexCache: AssetIndexCache = {};
  private assetRoots: readonly string[] = [];
  private activeStates: readonly string[] = [];
  private lastRequest: RenderRequest | undefined;
  // Host-only paths for the current request; never expose disk paths to the webview.
  private importPathsByUrl: ReadonlyMap<string, string | null> = new Map();
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  /**
   * Deps/Effects: owns the panel, message, and configuration subscriptions.
   *               `release` disposes them, current watchers, and the timer.
   */
  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly uri: vscode.Uri,
    extensionUri: vscode.Uri,
  ) {
    this.key = uri.toString();
    this.dist = vscode.Uri.joinPath(extensionUri, 'dist');
    this.disposables.push(
      panel.onDidDispose(() => this.release()),
      panel.webview.onDidReceiveMessage((message: WebviewMessage) => this.onMessage(message)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('uxmlPreview.canvas', this.uri)
          || event.affectsConfiguration('uxmlPreview.theme', this.uri)) this.renderOptions();
      }),
    );

    const scriptUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(this.dist, 'webview.js'));
    panel.webview.html = previewHtml(panel.webview.cspSource, scriptUri.toString());
  }

  /**
   * Deps/Effects: creates at most one panel per document URI. The extension
   *               context disposes it on deactivation; `onDidDispose` removes
   *               it from the map and disposes its message subscription.
   */
  static open(
    context: vscode.ExtensionContext,
    uri: vscode.Uri,
    column: vscode.ViewColumn,
  ): void {
    const key = uri.toString();
    const existing = this.panels.get(key);
    if (existing !== undefined) {
      existing.panel.reveal(column);
      return;
    }

    const dist = vscode.Uri.joinPath(context.extensionUri, 'dist');
    const panel = vscode.window.createWebviewPanel(
      this.viewType,
      'UXML Preview',
      column,
      { enableScripts: true, localResourceRoots: [dist] },
    );
    const preview = new PreviewPanel(panel, uri, context.extensionUri);
    this.panels.set(key, preview);
    context.subscriptions.push(preview);
  }

  dispose(): void {
    if (this.disposed) return;
    this.panel.dispose();
    this.release();
  }

  private release(): void {
    if (this.disposed) return;
    this.disposed = true;
    PreviewPanel.panels.delete(this.key);
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer);
    for (const disposable of this.watchDisposables.splice(0)) disposable.dispose();
    for (const disposable of this.disposables.splice(0)) disposable.dispose();
  }

  /** An arrow property, so it can be passed as a rejection handler. A closed panel reports nothing. */
  private readonly reportError = (error: unknown): void => {
    if (!this.disposed) void vscode.window.showErrorMessage(`UXML Preview: ${errorMessage(error)}`);
  };

  private onMessage(message: WebviewMessage): void {
    if (message.type === 'theme-settings') {
      if (message.theme !== 'runtime' && message.theme !== 'editor') return;
      void vscode.workspace.getConfiguration('uxmlPreview', this.uri).update('theme', message.theme, vscode.ConfigurationTarget.Global)
        .then(undefined, this.reportError);
      return;
    }
    if (message.type === 'reveal') {
      void this.revealSource(message).catch(this.reportError);
      return;
    }
    if (message.type === 'resource-misses') {
      this.runResourceRoundTrip(message.assets, message.fonts);
      return;
    }
    if (message.type === 'canvas-settings') {
      this.runCanvasSettings(message.canvas, message.fitToPanel);
      return;
    }
    if (message.type === 'active-states') {
      this.activeStates = [...new Set(message.activeStates.filter((state) => ACTIVE_STATES.has(state)))];
      this.renderOptions();
      return;
    }
    if (this.lastRequest === undefined) this.runRender();
    else void this.panel.webview.postMessage(this.lastRequest);
  }

  /**
   * Deps/Effects: reads the current import-path map, opens a text document, and
   *               shows its core offset as an empty selection; never writes it.
   * Ensures:      unknown or ambiguous URLs and disposed panels do nothing.
   */
  private async revealSource(message: Reveal): Promise<void> {
    if (this.disposed || !Number.isInteger(message.offset) || message.offset < 0) return;
    const filePath = message.url === null ? undefined : this.importPathsByUrl.get(message.url);
    if (message.url !== null && filePath == null) return;
    const uri = message.url === null ? this.uri : vscode.Uri.file(filePath!);
    const document = await vscode.workspace.openTextDocument(uri);
    if (this.disposed) return;
    const position = document.positionAt(message.offset);
    await vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position) });
  }

  private runCanvasSettings(
    canvas: { readonly width: number; readonly height: number },
    fitToPanel: boolean,
  ): void {
    if (!Number.isInteger(canvas.width) || canvas.width < 1 || !Number.isInteger(canvas.height) || canvas.height < 1) return;
    const config = vscode.workspace.getConfiguration('uxmlPreview', this.uri);
    void Promise.all([
      config.update('canvas.width', canvas.width, vscode.ConfigurationTarget.Workspace),
      config.update('canvas.height', canvas.height, vscode.ConfigurationTarget.Workspace),
      config.update('canvas.fitToPanel', fitToPanel, vscode.ConfigurationTarget.Workspace),
    ]).catch(this.reportError);
  }

  private renderOptions(): void {
    const request = this.lastRequest;
    if (request === undefined || this.disposed) return;
    const config = vscode.workspace.getConfiguration('uxmlPreview', this.uri);
    const next: RenderRequest = {
      ...request,
      theme: config.get<RenderRequest['theme']>('theme', 'runtime'),
      canvas: {
        width: config.get<number>('canvas.width', 1920),
        height: config.get<number>('canvas.height', 1080),
      },
      fitToPanel: config.get<boolean>('canvas.fitToPanel', false),
      activeStates: this.activeStates,
    };
    this.lastRequest = next;
    void this.panel.webview.postMessage(next);
  }

  private runRender(): void {
    void this.renderOnce().catch(this.reportError);
  }

  private runResourceRoundTrip(
    assets: readonly AssetReference[],
    fonts: readonly AssetReference[],
  ): void {
    void this.renderResolvedResources(assets, fonts).catch(this.reportError);
  }

  private setAssetRoots(resourceRoots: readonly string[], replace = false): void {
    const roots = [...new Set(replace ? resourceRoots : [...this.assetRoots, ...resourceRoots])];
    if (
      this.assetRoots.length === roots.length
      && this.assetRoots.every((root, index) => root === roots[index])
    ) return;
    this.assetRoots = roots;
    this.panel.webview.options = {
      ...this.panel.webview.options,
      // vscode: asWebviewUri needs these roots; expose only folders of files that resolved.
      localResourceRoots: [this.dist, ...roots.map((root) => vscode.Uri.file(root))],
    };
  }

  private async resolveAsset(assetPath: string, projectRoot: string): Promise<ResolvedAsset | null> {
    const filePath = resolveStylesheetPath(
      assetPath,
      this.uri.fsPath,
      projectRoot,
      vscode.workspace.getWorkspaceFolder(this.uri)?.uri.fsPath,
    );
    if (filePath === null) return null;

    return this.resolveAssetFile(filePath);
  }

  private async resolveAssetFile(filePath: string): Promise<ResolvedAsset | null> {
    const directory = path.dirname(filePath);
    if (directory === path.parse(directory).root || path.resolve(directory) === path.resolve(os.homedir())) return null;

    const fileUri = vscode.Uri.file(filePath);
    try {
      const stat = await vscode.workspace.fs.stat(fileUri);
      if ((stat.type & vscode.FileType.File) === 0) return null;
      return { filePath, uri: this.panel.webview.asWebviewUri(fileUri).toString(), size: stat.size };
    } catch {
      return null;
    }
  }

  private async renderResolvedResources(
    assets: readonly AssetReference[],
    fonts: readonly AssetReference[],
  ): Promise<void> {
    const request = this.lastRequest;
    if (request === undefined || (request.assetsResolved && request.fontsResolved) || this.disposed) return;

    const claimed = { ...request, assetsResolved: true, fontsResolved: true };
    this.lastRequest = claimed;
    let current = request;
    const resourceRoots: string[] = [];

    if (!request.assetsResolved) {
      const result = await resolveAssetRoundTrip(request, assets, {
        cache: this.assetIndexCache,
        projectRoot: request.projectRoot,
        resolvePath: (assetPath) => this.resolveAsset(assetPath, request.projectRoot),
        resolveIndexedPath: (filePath) => this.resolveAssetFile(filePath),
        readFile: async (filePath) => vscode.workspace.fs.readFile(vscode.Uri.file(filePath)),
      });
      if (result === null || this.disposed || this.lastRequest !== claimed) return;
      current = result.request;
      resourceRoots.push(...result.resourceRoots);
    }

    if (!request.fontsResolved) {
      const result = await resolveFontRoundTrip(current, fonts, {
        cache: this.assetIndexCache,
        projectRoot: request.projectRoot,
        resolvePath: (assetPath) => this.resolveAsset(assetPath, request.projectRoot),
        resolveIndexedPath: (filePath) => this.resolveAssetFile(filePath),
        readTextFile: async (filePath) => decoder.decode(await vscode.workspace.fs.readFile(vscode.Uri.file(filePath))),
      });
      if (result === null || this.disposed || this.lastRequest !== claimed) return;
      current = result.request;
      resourceRoots.push(...result.resourceRoots);
    }

    const final = { ...current, assetsResolved: true, fontsResolved: true };
    this.lastRequest = final;
    // Updating localResourceRoots reloads the webview; ready must replay this completed request.
    this.setAssetRoots(resourceRoots);
    await this.panel.webview.postMessage(final);
  }

  private scheduleRender(): void {
    if (this.disposed) return;
    if (this.refreshTimer !== undefined) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      this.runRender();
    }, SAVE_DEBOUNCE_MS);
  }

  /**
   * Deps/Effects: disposes every previous watcher and its listeners. `release`
   *               owns and disposes the replacement set when the panel closes.
   */
  private replaceWatchers(targets: readonly string[]): void {
    for (const disposable of this.watchDisposables.splice(0)) disposable.dispose();

    for (const target of targets) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(path.dirname(target)), path.basename(target)),
      );
      this.watchDisposables.push(
        watcher.onDidCreate(() => this.scheduleRender()),
        watcher.onDidChange(() => this.scheduleRender()),
        watcher.onDidDelete(() => this.scheduleRender()),
        watcher,
      );
    }
  }

  /**
   * Deps/Effects: reads the UXML and every discovered stylesheet once, then
   *               posts one complete message if the panel is still alive.
   */
  private async renderOnce(): Promise<void> {
    try {
      const uxml = decoder.decode(await vscode.workspace.fs.readFile(this.uri));
      const config = vscode.workspace.getConfiguration('uxmlPreview', this.uri);
      const configuredRoot = config.get<string>('projectRoot', '');
      const workspaceRoot = vscode.workspace.getWorkspaceFolder(this.uri)?.uri.fsPath;
      const suggestedRoot = await suggestUnityProjectRoot(this.uri.fsPath, configuredRoot, async (candidate) => {
        try {
          const stat = await vscode.workspace.fs.stat(vscode.Uri.file(candidate));
          return (stat.type & vscode.FileType.Directory) !== 0;
        } catch {
          return false;
        }
      });
      const projectRoot = effectiveProjectRoot(configuredRoot, suggestedRoot, workspaceRoot);
      const rootNote = projectRootNote(configuredRoot, suggestedRoot, workspaceRoot);
      const stylesheetReader = createStylesheetReader(
        this.uri.fsPath,
        projectRoot,
        workspaceRoot,
        async (filePath) => decoder.decode(await vscode.workspace.fs.readFile(vscode.Uri.file(filePath))),
      );
      const { request, importPaths, importPathsByUrl } = await buildRenderRequest(
        uxml,
        stylesheetReader.read,
        {
          width: config.get<number>('canvas.width', 1920),
          height: config.get<number>('canvas.height', 1080),
          fitToPanel: config.get<boolean>('canvas.fitToPanel', false),
        },
        projectRoot,
        this.activeStates,
        stylesheetReader.diagnostics,
        config.get<RenderRequest['theme']>('theme', 'runtime'),
        rootNote,
      );

      if (this.disposed) return;
      this.lastRequest = request;
      this.importPathsByUrl = importPathsByUrl;
      this.setAssetRoots([], true);
      await this.panel.webview.postMessage(request);
      if (!this.disposed) this.replaceWatchers(watchTargets(this.uri.fsPath, importPaths));
    } catch (error: unknown) {
      if (this.disposed) return;
      this.lastRequest = undefined;
      this.importPathsByUrl = new Map();
      this.setAssetRoots([], true);
      this.replaceWatchers(watchTargets(this.uri.fsPath, []));
      const failure: RenderFailure = {
        type: 'render-error',
        message: errorMessage(error),
      };
      await this.panel.webview.postMessage(failure);
    }
  }
}

/**
 * Assembles one render request.
 *
 * Note the asymmetry between the two hooks, which is easy to miss: import URLs
 * are discovered by `parse()`, which the host can run itself because it needs
 * no DOM. Asset paths are only reached during painting, inside the webview.
 * They therefore cannot be prefetched the same way. The first request leaves
 * `assets` and `fonts` empty; one resource-misses round trip may fill both, and there is no third.
 */
export async function buildRenderRequest(
  uxml: string,
  read: Parameters<typeof collectImports>[2],
  canvas: { width: number; height: number; fitToPanel: boolean },
  projectRoot: string,
  activeStates: readonly string[] = [],
  importDiagnostics: readonly ImportDiagnostic[] = [],
  theme: RenderRequest['theme'] = 'runtime',
  projectRootNote?: string,
): Promise<{
  request: RenderRequest;
  importPaths: readonly string[];
  importPathsByUrl: ReadonlyMap<string, string | null>;
}> {
  const imports = await collectImports(uxml, undefined, read);
  const assetDiagnostics: AssetDiagnostic[] = [];
  for (const url of imports.unresolved) {
    const packageNote = packageCacheNotSearched(url);
    if (packageNote !== null) assetDiagnostics.push({
      source: 'host',
      kind: 'package-cache-skipped',
      message: `Could not resolve ${url} under Packages/. ${packageNote}`,
      path: url,
    });
  }
  return {
    importPaths: imports.paths,
    importPathsByUrl: imports.pathsByUrl,
    request: {
      type: 'render',
      theme,
      uxml,
      uss: undefined,
      imports: [...imports.resolved.values()],
      unresolvedImports: imports.unresolved,
      projectRoot,
      ...(projectRootNote === undefined ? {} : { projectRootNote }),
      assetDiagnostics,
      importDiagnostics,
      assets: {},
      assetsResolved: false,
      fonts: {},
      fontsResolved: false,
      canvas: { width: canvas.width, height: canvas.height },
      // Fixed is the default: fitting makes the same file cross layout thresholds
      // at different panel sizes, so the reader must opt into that variability.
      fitToPanel: canvas.fitToPanel,
      // Empty on purpose, and required so both future UI surfaces stay wired.
      // See AGENTS.md, ponytail exception 1. Step 7 adds active-state toggles;
      // selector-specific state input remains v1.1.
      activeStates,
      states: {},
    },
  };
}
