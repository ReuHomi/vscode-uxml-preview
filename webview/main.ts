/**
 * Purpose:  render one document and report what could not be drawn.
 * Ensures:  both resolver hooks are pure lookups — nothing here waits on I/O.
 */
import { loadLayoutEngine, parse, render } from 'uxml-preview';
import type { RenderResult, Warning } from 'uxml-preview';
import { assetKey, importKey, type AssetDiagnostic, type AssetReference, type FontResolution, type HostMessage, type RenderRequest, type Reveal, type WebviewMessage } from '../src/preview/protocol';
import { diagnosticsView } from './diagnostics-view';
import { warningLines } from './warnings';

declare function acquireVsCodeApi(): { postMessage(msg: WebviewMessage): void };
const vscode = acquireVsCodeApi();
const container = document.querySelector<HTMLElement>('#preview')!;
const viewport = document.querySelector<HTMLElement>('#preview-viewport')!;
const warningPanel = document.querySelector<HTMLElement>('#warnings')!;
const widthInput = document.querySelector<HTMLInputElement>('#canvas-width')!;
const heightInput = document.querySelector<HTMLInputElement>('#canvas-height')!;
const fitInput = document.querySelector<HTMLInputElement>('#fit-to-panel')!;
const themeInput = document.querySelector<HTMLSelectElement>('#preview-theme')!;
const presetInputs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-width][data-height]'));
const stateInputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="active-state"]'));
const canvasSize = document.querySelector<HTMLOutputElement>('#canvas-size')!;
const layoutEngineReady = loadLayoutEngine();
const fontLoads = new Map<string, Promise<void>>();
const fontLoadFailures = new Map<string, AssetDiagnostic>();

function ensureFont(font: FontResolution): Promise<void> {
  const existing = fontLoads.get(font.family);
  if (existing !== undefined) return existing;
  const style = document.createElement('style');
  style.textContent = `@font-face { font-family: "${font.family}"; src: url("${font.uri}"); }`;
  document.head.append(style);
  const loading = document.fonts.load(`16px "${font.family}"`)
    .then(() => undefined)
    .catch((error: unknown) => {
      fontLoadFailures.set(font.family, {
        source: 'host',
        kind: 'font-load-failed',
        message: `Font ${font.path ?? font.family} could not be loaded; the preview is using the fallback font.`,
        ...(font.path === undefined ? {} : { path: font.path }),
      });
      console.error('UXML Preview: failed to load font', font.uri, error);
    });
  fontLoads.set(font.family, loading);
  return loading;
}
let current: RenderResult | undefined;
let lastRequest: RenderRequest | undefined;

function markUnsupportedControls(warnings: readonly Warning[], result: RenderResult): void {
  const markers: Array<{ left: number; top: number; element: HTMLElement; count: number }> = [];
  for (const warning of warnings) {
    if (warning.kind !== 'unsupported-control' || warning.node === undefined) continue;
    const element = result.elements.get(warning.node);
    if (element === undefined) continue;
    const box = result.boxes.get(warning.node);
    // Diagnostic chrome says only "the renderer missed something here"; it never
    // imitates Unity or moves the core position. <= 0.5 CSS px is one coordinate,
    // so insignificant Yoga float noise cannot split one truthful count badge.
    const marker = box === undefined ? undefined : markers.find(({ left, top }) => (
      Math.abs(left - box.left) <= 0.5 && Math.abs(top - box.top) <= 0.5
    ));
    if (marker !== undefined) {
      marker.count += 1;
      marker.element.dataset.uxmlUnsupportedCount = String(marker.count);
      continue;
    }
    element.classList.add('uxml-unsupported-control');
    if (box?.height === 0) element.style.minHeight = '16px';
    if (box !== undefined) markers.push({ left: box.left, top: box.top, element, count: 1 });
  }
}

/**
 * Deps/Effects: frees the current Yoga tree and removes its DOM. Called before
 *               replacement, on refresh failure, and when the webview closes.
 */
function clearRender(): void {
  current?.dispose();
  current = undefined;
  container.replaceChildren();
}

const reveal = (message: Reveal): void => vscode.postMessage(message);

/** Deps/Effects: clears the render; a stale picture next to an error would look current. */
function showFailure(failure: string): void {
  clearRender();
  warningPanel.replaceChildren(diagnosticsView({
    lines: [], hostDiagnostics: [], projectRoot: '', imports: [], failure, reveal,
  }));
}

/**
 * Deps/Effects: owns the current RenderResult. Disposes it before replacement;
 *               the unload listener below disposes the final result.
 */
async function renderMessage(msg: HostMessage): Promise<void> {
  if (msg.type !== 'render') return;
  await layoutEngineReady;
  clearRender();

  lastRequest = msg;
  const canvas = msg.fitToPanel ? {
    width: viewport.clientWidth > 0 ? Math.floor(viewport.clientWidth) : msg.canvas.width,
    height: viewport.clientHeight > 0 ? Math.floor(viewport.clientHeight) : msg.canvas.height,
  } : msg.canvas;

  container.style.width = `${canvas.width}px`;
  container.style.height = `${canvas.height}px`;
  widthInput.value = String(canvas.width);
  heightInput.value = String(canvas.height);
  fitInput.checked = msg.fitToPanel;
  for (const input of stateInputs) input.checked = msg.activeStates.includes(input.value);
  for (const preset of presetInputs) {
    const active = Number(preset.dataset.width) === canvas.width && Number(preset.dataset.height) === canvas.height;
    preset.classList.toggle('active', active);
    preset.setAttribute('aria-pressed', String(active));
  }
  canvasSize.textContent = `${canvas.width} × ${canvas.height}`;
  warningPanel.replaceChildren();

  const assetMisses = new Map<string, AssetReference>();
  const fontMisses = new Map<string, AssetReference>();
  const fonts = Object.values(msg.fonts);
  if (fonts.length > 0) await Promise.all(fonts.map(ensureFont));
  const fontDiagnostics = fonts
    .map(({ family }) => fontLoadFailures.get(family))
    .filter((item): item is AssetDiagnostic => item !== undefined);
  const imports = new Map(msg.imports.map(({ url, from, text }) => [importKey(url, from), text]));
  const documentModel = parse(msg.uxml, msg.uss, {
    resolveImport: (url, from) => imports.get(importKey(url, from)) ?? null,
  });
  const result = render(documentModel, container, {
    theme: msg.theme,
    size: canvas,
    activeStates: new Set(msg.activeStates),
    states: msg.states,
    resolveFont: (path, form) => {
      const key = assetKey(path, form);
      const font = msg.fonts[key];
      if (font === undefined) {
        fontMisses.set(key, { path, form });
        return null;
      }
      return { family: font.family, faceInfo: font.faceInfo };
    },
    resolveAsset: (path, form) => {
      const key = assetKey(path, form);
      const uri = msg.assets[key];
      if (uri === undefined) assetMisses.set(key, { path, form });
      return uri ?? null;
    },
  });
  current = result;
  themeInput.value = result.theme;
  container.dataset.theme = result.theme;

  markUnsupportedControls(result.warnings, result);
  warningPanel.replaceChildren(diagnosticsView({
    lines: warningLines(documentModel.warnings, result.warnings, msg.unresolvedImports, [...assetMisses.values()]),
    hostDiagnostics: [...msg.importDiagnostics, ...msg.assetDiagnostics, ...fontDiagnostics],
    projectRoot: msg.projectRoot,
    documentModel,
    imports: msg.imports,
    canvas,
    projectRootNote: msg.projectRootNote,
    reveal,
  }));

  if (!msg.assetsResolved || !msg.fontsResolved) {
    vscode.postMessage({
      type: 'resource-misses',
      assets: [...assetMisses.values()],
      fonts: [...fontMisses.values()],
    });
  }
}

function postCanvasSettings(canvas: { width: number; height: number }, fitToPanel: boolean): void {
  if (!Number.isInteger(canvas.width) || canvas.width < 1 || !Number.isInteger(canvas.height) || canvas.height < 1) return;
  vscode.postMessage({ type: 'canvas-settings', canvas, fitToPanel });
}

function canvasFromInputs(): { width: number; height: number } {
  const fallback = lastRequest?.canvas ?? { width: 1, height: 1 };
  const width = Number(widthInput.value);
  const height = Number(heightInput.value);
  const canvas = {
    width: Number.isFinite(width) ? Math.max(1, Math.trunc(width)) : fallback.width,
    height: Number.isFinite(height) ? Math.max(1, Math.trunc(height)) : fallback.height,
  };
  widthInput.value = String(canvas.width);
  heightInput.value = String(canvas.height);
  return canvas;
}

for (const input of [widthInput, heightInput]) {
  input.addEventListener('change', () => postCanvasSettings(canvasFromInputs(), fitInput.checked));
  input.addEventListener('keydown', (event) => {
    const direction = event.key === 'ArrowUp' || event.key === 'PageUp'
      ? 1
      : event.key === 'ArrowDown' || event.key === 'PageDown' ? -1 : 0;
    if (direction === 0) return;
    event.preventDefault();
    const amount = event.key === 'PageUp' || event.key === 'PageDown' ? 100 : event.shiftKey ? 10 : 1;
    const value = Number(input.value);
    input.value = String(Math.max(1, (Number.isFinite(value) ? Math.trunc(value) : 1) + direction * amount));
    postCanvasSettings(canvasFromInputs(), fitInput.checked);
  });
  input.addEventListener('wheel', (event) => event.preventDefault(), { passive: false });
}
fitInput.addEventListener('change', () => {
  if (lastRequest !== undefined) postCanvasSettings(lastRequest.canvas, fitInput.checked);
});
themeInput.addEventListener('change', () => {
  const theme = themeInput.value;
  if (theme === 'runtime' || theme === 'editor') vscode.postMessage({ type: 'theme-settings', theme });
});
for (const preset of presetInputs) {
  preset.addEventListener('click', () => postCanvasSettings({
    width: Number(preset.dataset.width),
    height: Number(preset.dataset.height),
  }, false));
}
for (const input of stateInputs) {
  input.addEventListener('change', () => vscode.postMessage({
    type: 'active-states',
    activeStates: stateInputs.filter(({ checked }) => checked).map(({ value }) => value),
  }));
}

window.addEventListener('resize', () => {
  if (lastRequest?.fitToPanel) void renderMessage(lastRequest);
});

/**
 * Deps/Effects: the webview window owns this listener until destruction; every
 *               render routes through `renderMessage`, which owns Yoga cleanup.
 */
window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
  const msg = event.data;
  if (msg.type === 'render-error') {
    showFailure(msg.message);
    return;
  }
  void renderMessage(msg).catch((error: unknown) => {
    console.error(error);
    showFailure(error instanceof Error ? error.message : String(error));
  });
});

window.addEventListener('unload', () => {
  clearRender();
});

vscode.postMessage({ type: 'ready' });
