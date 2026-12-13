// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveNodeCount, type RenderResult, type UxmlDocument, type Warning } from 'uxml-preview';
import { assetKey, type AssetDiagnostic, type ResourceMisses, type RenderRequest, type ResolvedImport } from '../src/preview/protocol';
import { resolveFontRoundTrip } from '../src/preview/fonts';
import { warningLines } from '../webview/warnings';

const postedMessages: unknown[] = [];
let lastRender: RenderResult | undefined;
let lastDocumentModel: UxmlDocument | undefined;
let lastRenderOptions: Parameters<typeof import('uxml-preview').render>[2];

vi.mock('uxml-preview', async (importOriginal) => {
  const core = await importOriginal<typeof import('uxml-preview')>();
  return {
    ...core,
    render: (...args: Parameters<typeof core.render>) => {
      lastDocumentModel = args[0];
      lastRenderOptions = args[2];
      lastRender = core.render(args[0], args[1], {
        ...args[2],
        measureText: () => ({ width: 0, height: 0 }),
      });
      return lastRender;
    },
  };
});

function request(
  uxml: string,
  imports: readonly ResolvedImport[] | Record<string, string> = [],
  assets: Record<string, string> = {},
  projectRoot = '',
  assetDiagnostics: readonly AssetDiagnostic[] = [],
): RenderRequest {
  return {
    type: 'render',
    theme: 'runtime',
    uxml,
    uss: undefined,
    imports: Array.isArray(imports)
      ? imports
      : Object.entries(imports).map(([url, text]) => ({ url, from: null, text })),
    unresolvedImports: [],
    projectRoot,
    assetDiagnostics,
    importDiagnostics: [],
    assets,
    assetsResolved: false,
    fonts: {},
    fontsResolved: false,
    canvas: { width: 1920, height: 1080 },
    fitToPanel: false,
    activeStates: [],
    states: {},
  };
}

function latestResourceMisses(): ResourceMisses | undefined {
  return postedMessages.filter((message): message is ResourceMisses => (
    typeof message === 'object' && message !== null && 'type' in message && message.type === 'resource-misses'
  )).at(-1);
}

function rgb(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${value >> 16}, ${(value >> 8) & 255}, ${value & 255})`;
}

function rootBox() {
  return lastRender!.boxes.get(lastDocumentModel!.root.id)!;
}

describe('warningLines', () => {
  it('preserves every warning in source order with its kind and source', () => {
    const malformed = { kind: 'malformed', message: 'broken UXML' } satisfies Warning;
    const unsupported = { kind: 'unsupported-control', message: 'unknown control' } satisfies Warning;

    expect(warningLines([malformed], [unsupported, unsupported], ['missing.uss']))
      .toEqual([
        { source: 'parse', kind: 'malformed', message: 'broken UXML' },
        { source: 'render', kind: 'unsupported-control', message: 'unknown control' },
        { source: 'render', kind: 'unsupported-control', message: 'unknown control' },
        {
          source: 'host',
          kind: 'import-unresolved',
          message: 'Unresolved dependency: missing.uss. It is not watched; reopen the preview after the file is created.',
          path: 'missing.uss',
        },
      ]);
  });
});

describe('webview render messages', () => {
  beforeAll(async () => {
    document.body.innerHTML = `
      <div id="control-bar">
        <input id="canvas-width" type="number">
        <input id="canvas-height" type="number">
        <input id="fit-to-panel" type="checkbox">
        <select id="preview-theme"><option value="runtime">Game screen</option><option value="editor">Editor screen</option></select>
        <button data-width="800" data-height="600"></button>
        <fieldset id="state-controls">
          <label><input name="active-state" type="checkbox" value="hover"><span>hover</span></label>
          <label><input name="active-state" type="checkbox" value="active"><span>active</span></label>
          <label><input name="active-state" type="checkbox" value="focus"><span>focus</span></label>
          <label><input name="active-state" type="checkbox" value="disabled"><span>disabled</span></label>
        </fieldset>
        <span id="canvas-size"></span>
        <span id="active-state-summary"></span>
      </div>
      <div id="preview-viewport"><div id="preview-scroll"><div id="preview"></div></div></div>
      <aside id="warning-panel"><div id="warnings"></div></aside>`;
    Object.defineProperty(globalThis, 'acquireVsCodeApi', {
      configurable: true,
      value: () => ({ postMessage: (message: unknown) => { postedMessages.push(message); } }),
    });
    await import('../webview/main');
  });

  beforeEach(() => {
    postedMessages.length = 0;
    lastRender = undefined;
    lastDocumentModel = undefined;
    lastRenderOptions = undefined;
    document.querySelector('#warnings')!.replaceChildren();
    for (const input of Array.from(document.querySelectorAll<HTMLInputElement>('input[name="active-state"]'))) input.checked = false;
  });

  afterAll(() => {
    window.dispatchEvent(new Event('unload'));
    Reflect.deleteProperty(globalThis, 'acquireVsCodeApi');
  });

  it.each(['editor', 'runtime'] as const)('passes %s to core and shows the rendered theme', async (theme) => {
    window.dispatchEvent(new MessageEvent('message', { data: {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Button /></ui:UXML>'), theme,
    } }));
    await vi.waitFor(() => expect(document.querySelector('#preview')!.getAttribute('data-theme')).toBe(theme));
    expect(lastRenderOptions!.theme).toBe(theme);
    expect(lastRender!.theme).toBe(theme);
    expect(document.querySelector<HTMLSelectElement>('#preview-theme')!.value).toBe(theme);
    if (theme === 'editor') {
      const warning = lastRender!.warnings.find(({ reason }) => reason === 'version-dependent')!;
      expect(warning).toBeDefined();
      expect(document.querySelector('#warnings [data-group="C"]')!.textContent).toContain(warning.message);
    }
  });

  it('shows the actual core fallback theme rather than an invalid requested theme', async () => {
    document.querySelector('#preview')!.setAttribute('data-theme', 'editor');
    window.dispatchEvent(new MessageEvent('message', { data: {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements" />'), theme: 'future',
    } }));
    await vi.waitFor(() => expect(document.querySelector('#preview')!.getAttribute('data-theme')).toBe('runtime'));
    expect(lastRender!.warnings.some(({ reason }) => reason === 'invalid-value')).toBe(true);
    expect(document.querySelector<HTMLSelectElement>('#preview-theme')!.value).toBe('runtime');
  });

  it.each(['editor', 'runtime'])('posts the %s toolbar selection to the host', (theme) => {
    const select = document.querySelector<HTMLSelectElement>('#preview-theme')!;
    select.value = theme;
    select.dispatchEvent(new Event('change'));
    expect(postedMessages).toContainEqual({ type: 'theme-settings', theme });
  });

  it('counts real Hangul font fallback in C and exposes layout risk without rewriting its message', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="한글" /></ui:UXML>',
    ) }));
    await vi.waitFor(() => expect(document.querySelector('#warnings [data-group="C"]')?.textContent).toContain('fallback font'));
    const warning = lastRender!.warnings.find(({ reason }) => reason === 'font-fallback')!;
    expect(warning).toMatchObject({ kind: 'unsupported-property', subject: { missingGlyphs: 'hangul', affectsLayout: true } });
    expect(document.querySelector('#warnings [data-group="C"] li')!.textContent).toBe(`render [${warning.kind}] ${warning.message}`);
    expect(document.querySelector('#warnings [data-group="B"]')).toBeNull();
    expect(document.querySelector('#warnings > details > summary')!.textContent).toBe('1 issue');
    expect(document.querySelector('#warnings [data-layout-notice]')).not.toBeNull();
  });

  it('keeps real rich text not-rendered warnings in their kind-based group', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="&lt;b&gt;Bold&lt;/b&gt;" /></ui:UXML>',
    ) }));
    await vi.waitFor(() => expect(document.querySelector('#warnings [data-group="B"]')).not.toBeNull());
    const warning = lastRender!.warnings.find(({ reason }) => reason === 'not-rendered')!;
    expect(warning).toBeDefined();
    expect(document.querySelector('#warnings [data-group="B"]')!.textContent).toContain(warning.message);
  });

  it('shows asset-unresolved from the render result', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><Style src="05-asset.uss" /><ui:VisualElement class="tile" /></ui:UXML>',
      {
        '05-asset.uss': '.tile { width: 200px; height: 200px; background-image: url("project://database/Assets/UI/missing.png?fileID=2800000&guid=abc123"); }',
      },
    ) }));

    await vi.waitFor(() => expect(document.body.innerText).toContain('asset-unresolved'));
    expect(latestResourceMisses()).toEqual({
      type: 'resource-misses',
      assets: [{
        path: 'project://database/Assets/UI/missing.png?fileID=2800000&guid=abc123',
        form: 'url',
      }],
      fonts: [],
    });
  });

  it('counts one import problem while preserving both core and host text', async () => {
    const message = {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements"><Style src="missing.uss" /></ui:UXML>'),
      unresolvedImports: ['missing.uss'],
    } satisfies RenderRequest;
    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => {
      const action = document.querySelector<HTMLElement>('#warnings [data-group="A"]')!;
      expect(action.querySelector('summary')!.textContent).toBe('Fixable (1)');
      expect(document.querySelector<HTMLElement>('#warnings > details > summary')!.textContent).toBe('1 issue');
      expect(action.innerText).toContain('<Style src="missing.uss"> could not be resolved');
      expect(action.innerText).toContain('Unresolved dependency: missing.uss. It is not watched; reopen the preview after the file is created.');
    });
  });

  it('looks up equal relative URLs by their parent in the webview', async () => {
    const message = request(
      `<ui:UXML xmlns:ui="UnityEngine.UIElements">
        <Style src="a/main.uss" />
        <Style src="b/other.uss" />
        <ui:VisualElement class="target-a" />
        <ui:VisualElement class="target-b" />
      </ui:UXML>`,
      [
        { url: 'a/main.uss', from: null, text: '@import url("theme.uss");' },
        { url: 'b/other.uss', from: null, text: '@import url("theme.uss");' },
        { url: 'theme.uss', from: 'a/main.uss', text: '.target-a { width: 80px; height: 10px; }' },
        { url: 'theme.uss', from: 'b/other.uss', text: '.target-b { width: 160px; height: 10px; }' },
      ],
    );
    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(lastRender).toBeDefined());
    const [a, b] = lastDocumentModel!.root.children.slice(-2);
    expect(lastRender!.boxes.get(a!.id)!.width).toBe(80);
    expect(lastRender!.boxes.get(b!.id)!.width).toBe(160);
  });

  it('passes hover to render exactly', async () => {
    const message = {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="states" /></ui:UXML>'),
      activeStates: ['hover'],
    } satisfies RenderRequest;

    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(lastRenderOptions!.activeStates).toEqual(new Set(['hover'])));
  });

  it('passes active to render exactly', async () => {
    const message = {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="states" /></ui:UXML>'),
      activeStates: ['active'],
    } satisfies RenderRequest;

    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(lastRenderOptions!.activeStates).toEqual(new Set(['active'])));
  });

  it('passes focus to render exactly', async () => {
    const message = {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="states" /></ui:UXML>'),
      activeStates: ['focus'],
    } satisfies RenderRequest;

    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(lastRenderOptions!.activeStates).toEqual(new Set(['focus'])));
  });

  it('passes disabled to render exactly', async () => {
    const message = {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="states" /></ui:UXML>'),
      activeStates: ['disabled'],
    } satisfies RenderRequest;

    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(lastRenderOptions!.activeStates).toEqual(new Set(['disabled'])));
  });

  it('passes two active states without dropping either', async () => {
    const message = {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="states" /></ui:UXML>'),
      activeStates: ['hover', 'focus'],
    } satisfies RenderRequest;

    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(lastRenderOptions!.activeStates).toEqual(new Set(['hover', 'focus'])));
    expect(document.querySelector<HTMLInputElement>('input[value="hover"]')!.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[value="focus"]')!.checked).toBe(true);
  });

  it('applies hover from 02-styled to the rendered card background', async () => {
    const uxml = readFileSync(join(process.cwd(), 'examples/basics/02-styled.uxml'), 'utf8');
    const uss = readFileSync(join(process.cwd(), 'examples/basics/02-styled.uss'), 'utf8');
    const message = {
      ...request(uxml, { '02-styled.uss': uss }),
      activeStates: ['hover'],
    } satisfies RenderRequest;

    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(Array.from(lastRender!.elements.values(), (element) => element.style.backgroundColor)
      .filter(Boolean).map(rgb)).toContain('rgb(30, 58, 95)'));
  });

  it('shows the same fixed size that render receives', async () => {
    const message = {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements" />'),
      canvas: { width: 800, height: 600 },
    } satisfies RenderRequest;

    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(document.querySelector('#canvas-size')!.textContent).toBe('800 × 600'));
    expect(lastRenderOptions!.size).toEqual({ width: 800, height: 600 });
    expect(document.querySelector<HTMLInputElement>('#canvas-width')!.value).toBe('800');
    expect(document.querySelector<HTMLInputElement>('#canvas-height')!.value).toBe('600');
    expect(document.querySelector<HTMLElement>('#preview')!.style.width).toBe('800px');
    expect(document.querySelector<HTMLElement>('#preview')!.style.height).toBe('600px');
  });

  it('makes the Yoga root follow the fit-to-panel wrapper width', async () => {
    const viewport = document.querySelector<HTMLElement>('#preview-viewport')!;
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 640 },
      clientHeight: { configurable: true, value: 480 },
    });
    const message = {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements" />'),
      fitToPanel: true,
    } satisfies RenderRequest;

    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(rootBox().width).toBe(640));

    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 320 },
      clientHeight: { configurable: true, value: 480 },
    });
    window.dispatchEvent(new Event('resize'));

    await vi.waitFor(() => expect(rootBox().width).toBe(320));
  });

  it('shows the Yoga root size, not merely the requested size', async () => {
    const viewport = document.querySelector<HTMLElement>('#preview-viewport')!;
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 700 },
      clientHeight: { configurable: true, value: 500 },
    });

    window.dispatchEvent(new MessageEvent('message', { data: {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements" />'),
      fitToPanel: true,
    } satisfies RenderRequest }));

    await vi.waitFor(() => expect(rootBox().width).toBe(700));
    expect(document.querySelector('#canvas-size')!.textContent).toBe(`${rootBox().width} × ${rootBox().height}`);
  });

  it('re-lays out a 75% child when the fit-to-panel wrapper halves', async () => {
    const viewport = document.querySelector<HTMLElement>('#preview-viewport')!;
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 500 },
    });
    const uxml = readFileSync(join(process.cwd(), 'examples/basics/10-root-relative.uxml'), 'utf8');

    window.dispatchEvent(new MessageEvent('message', { data: {
      ...request(uxml),
      fitToPanel: true,
    } satisfies RenderRequest }));

    await vi.waitFor(() => expect(rootBox().width).toBe(800));
    const childId = lastDocumentModel!.root.children.at(0)!.id;
    const wideWidth = lastRender!.boxes.get(childId)!.width;

    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 400 });
    window.dispatchEvent(new Event('resize'));

    await vi.waitFor(() => expect(rootBox().width).toBe(400));
    expect(lastRender!.boxes.get(childId)!.width).toBe(wideWidth / 2);
  });

  it('keeps the fixed Yoga root when the wrapper changes', async () => {
    const viewport = document.querySelector<HTMLElement>('#preview-viewport')!;
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 500 },
    });
    const message = request('<ui:UXML xmlns:ui="UnityEngine.UIElements" />');

    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(rootBox().width).toBe(message.canvas.width));
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 400 });
    window.dispatchEvent(new Event('resize'));
    expect(rootBox().width).toBe(message.canvas.width);
  });

  it('sends changed canvas controls to the host', async () => {
    const width = document.querySelector<HTMLInputElement>('#canvas-width')!;
    const height = document.querySelector<HTMLInputElement>('#canvas-height')!;
    const fit = document.querySelector<HTMLInputElement>('#fit-to-panel')!;
    width.value = '1280';
    height.value = '720';
    fit.checked = true;

    width.dispatchEvent(new Event('change'));

    await vi.waitFor(() => expect(postedMessages).toContainEqual({
      type: 'canvas-settings',
      canvas: { width: 1280, height: 720 },
      fitToPanel: true,
    }));
  });

  it('steps a canvas input by one with an arrow key', async () => {
    const width = document.querySelector<HTMLInputElement>('#canvas-width')!;
    width.value = '800';

    width.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));

    await vi.waitFor(() => expect(width.value).toBe('801'));
    expect(postedMessages).toContainEqual({
      type: 'canvas-settings',
      canvas: { width: 801, height: Number(document.querySelector<HTMLInputElement>('#canvas-height')!.value) },
      fitToPanel: document.querySelector<HTMLInputElement>('#fit-to-panel')!.checked,
    });
  });

  it('steps a canvas input by ten with shift and by one hundred with page keys', async () => {
    const width = document.querySelector<HTMLInputElement>('#canvas-width')!;
    width.value = '800';

    width.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true }));
    expect(width.value).toBe('810');
    width.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));

    await vi.waitFor(() => expect(width.value).toBe('910'));
  });

  it('keeps keyboard stepping integral and positive', () => {
    const width = document.querySelector<HTMLInputElement>('#canvas-width')!;
    width.value = '1.9';

    width.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(width.value).toBe('1');
    width.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
    expect(width.value).toBe('1');
  });

  it('does not change a canvas input with the mouse wheel', () => {
    const width = document.querySelector<HTMLInputElement>('#canvas-width')!;
    width.value = '800';
    const wheel = new WheelEvent('wheel', { cancelable: true });

    width.dispatchEvent(wheel);

    expect(wheel.defaultPrevented).toBe(true);
    expect(width.value).toBe('800');
  });

  it('highlights a preset only when both dimensions match', async () => {
    const preset = document.querySelector<HTMLButtonElement>('[data-width="800"][data-height="600"]')!;
    window.dispatchEvent(new MessageEvent('message', { data: {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements" />'),
      canvas: { width: 800, height: 600 },
    } satisfies RenderRequest }));

    await vi.waitFor(() => expect(preset.classList).toContain('active'));
    expect(preset.getAttribute('aria-pressed')).toBe('true');

    window.dispatchEvent(new MessageEvent('message', { data: {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements" />'),
      canvas: { width: 800, height: 500 },
    } satisfies RenderRequest }));

    await vi.waitFor(() => expect(preset.classList).not.toContain('active'));
    expect(preset.getAttribute('aria-pressed')).toBe('false');
  });

  it.each(['hover', 'active', 'focus', 'disabled'])('sends the %s toggle to the host', async (state) => {
    const input = document.querySelector<HTMLInputElement>(`input[name="active-state"][value="${state}"]`)!;
    input.checked = true;

    input.dispatchEvent(new Event('change'));

    await vi.waitFor(() => expect(postedMessages).toContainEqual({
      type: 'active-states',
      activeStates: [state],
    }));
  });

  it('sends a preset as a fixed canvas size', async () => {
    document.querySelector<HTMLButtonElement>('[data-width="800"][data-height="600"]')!.click();

    await vi.waitFor(() => expect(postedMessages).toContainEqual({
      type: 'canvas-settings',
      canvas: { width: 800, height: 600 },
      fitToPanel: false,
    }));
  });

  it('uses a supplied asset URI without reporting a miss', async () => {
    const assetPath = 'project://database/Assets/UI/tile.png';
    const uri = 'vscode-webview://asset/tile.png';
    window.dispatchEvent(new MessageEvent('message', { data: request(
      `<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:VisualElement style='background-image: url("${assetPath}");' /></ui:UXML>`,
      {},
      { [assetKey(assetPath, 'url')]: uri },
    ) }));

    await vi.waitFor(() => expect(document.querySelector('#preview')!.innerHTML).toContain(uri));
    expect(latestResourceMisses()).toEqual({ type: 'resource-misses', assets: [], fonts: [] });
    expect(document.body.innerText).not.toContain('asset-unresolved');
  });

  it('uses a supplied resource() URI without reporting a miss', async () => {
    const assetPath = 'UI/resource-checker';
    const uri = 'vscode-webview://asset/resource-checker.svg';
    window.dispatchEvent(new MessageEvent('message', { data: request(
      `<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:VisualElement style="background-image: resource('${assetPath}');" /></ui:UXML>`,
      {},
      { [assetKey(assetPath, 'resource')]: uri },
    ) }));

    await vi.waitFor(() => expect(document.querySelector('#preview')!.innerHTML).toContain(uri));
    expect(latestResourceMisses()).toEqual({ type: 'resource-misses', assets: [], fonts: [] });
    expect(document.body.innerText).not.toContain('asset-unresolved');
  });

  it('passes a resolved font to render and injects its @font-face', async () => {
    const fontPath = 'Fonts/Test/Test Asset';
    const font = {
      uri: 'vscode-webview://font/Test-Regular.ttf',
      family: 'uxml-font-0',
      faceInfo: { pointSize: 100, ascentLine: 80, descentLine: -20, lineHeight: 120 },
    };
    const load = vi.fn(async () => []);
    Object.defineProperty(document, 'fonts', { value: { load }, configurable: true });
    const message = {
      ...request(`<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="font" style="-unity-font-definition: resource('${fontPath}');" /></ui:UXML>`),
      fonts: { [assetKey(fontPath, 'resource')]: font },
      fontsResolved: true,
    } satisfies RenderRequest;
    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(lastRenderOptions?.resolveFont).toBeDefined());
    expect(lastRenderOptions!.resolveFont!(fontPath, 'resource')).toEqual({
      family: font.family,
      faceInfo: font.faceInfo,
    });
    expect(document.head.innerHTML).toContain('@font-face');
    expect(load).toHaveBeenCalledWith('16px "uxml-font-0"');
  });

  it('collects asset and font misses in one resource-misses message', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(`
      <ui:UXML xmlns:ui="UnityEngine.UIElements">
        <ui:VisualElement style='background-image: url("missing.png");' />
        <ui:Label text="font" style="-unity-font-definition: resource('Fonts/Missing');" />
      </ui:UXML>
    `) }));

    await vi.waitFor(() => expect(latestResourceMisses()).toBeDefined());
    expect(latestResourceMisses()).toEqual({
      type: 'resource-misses',
      assets: [{ path: 'missing.png', form: 'url' }],
      fonts: [{ path: 'Fonts/Missing', form: 'resource' }],
    });
    expect(postedMessages.filter((message) =>
      typeof message === 'object' && message !== null && 'type' in message && message.type === 'resource-misses',
    )).toHaveLength(1);
  });

  it('reports a font that the browser could not load', async () => {
    const fontPath = 'Fonts/Broken';
    const font = {
      uri: 'vscode-webview://font/broken.ttf',
      family: 'uxml-font-broken',
      path: fontPath,
    };
    const load = vi.fn(async () => { throw new Error('load failed'); });
    Object.defineProperty(document, 'fonts', { value: { load }, configurable: true });
    const message = {
      ...request(`<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="font" style="-unity-font-definition: resource('${fontPath}');" /></ui:UXML>`),
      assetsResolved: true,
      fonts: { [assetKey(fontPath, 'resource')]: font },
      fontsResolved: true,
    } satisfies RenderRequest;
    window.dispatchEvent(new MessageEvent('message', { data: message }));

    await vi.waitFor(() => expect(document.body.innerText).toContain('font-load-failed'));
    expect(document.body.innerText).toContain(fontPath);
  });

  describe('font asset diagnostics in the panel', () => {
    const GUID = '0123456789abcdef0123456789abcdef';
    const TEXT_CORE = '{fileID: 19001, guid: 0000000000000000e000000000000000, type: 0}';
    const TMP = '{fileID: 11500000, guid: 74dfce233d7e4fa38b4e04d1a0e4a9bd, type: 3}';
    const ASSET = `--- !u!114 &11400000
MonoBehaviour:
  m_Script: ${TEXT_CORE}
  m_Version: 1.1.0
  m_SourceFontFileGUID: ${GUID}
  m_FaceInfo:
    m_PointSize: 100
    m_LineHeight: 120
    m_AscentLine: 80
    m_DescentLine: -20
`;
    const roots: string[] = [];

    afterAll(async () => {
      await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
    });

    // Runs the real host resolver, then shows its request in the panel; the panel must carry the host's words unchanged.
    async function showResolved(asset: string): Promise<string> {
      const root = await mkdtemp(join(tmpdir(), 'uxml-panel-font-'));
      roots.push(root);
      const files = {
        'Assets/Resources/Fonts/Test/Test Asset.asset': asset,
        'Assets/Resources/Fonts/Test/Test-Regular.ttf': 'font',
        'Assets/Resources/Fonts/Test/Test-Regular.ttf.meta': `fileFormatVersion: 2
guid: ${GUID}
`,
      };
      for (const [name, text] of Object.entries(files)) {
        await mkdir(dirname(join(root, name)), { recursive: true });
        await writeFile(join(root, name), text);
      }
      const uxml = `<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="font" style="-unity-font-definition: resource('Fonts/Test/Test Asset');" /></ui:UXML>`;
      const resolved = await resolveFontRoundTrip(request(uxml, [], {}, root), [{ path: 'Fonts/Test/Test Asset', form: 'resource' }], {
        cache: {},
        projectRoot: root,
        resolvePath: async () => null,
        resolveIndexedPath: async (filePath) => ({ filePath, uri: `vscode-webview://font/${filePath}` }),
        readTextFile: async (filePath) => readFileSync(filePath, 'utf8'),
      });
      window.dispatchEvent(new MessageEvent('message', { data: { ...resolved!.request, assetsResolved: true } }));
      return join(root, 'Assets/Resources/Fonts/Test/Test Asset.asset');
    }

    it("shows a TextMeshPro asset as 'not-a-font-asset' with what the core saw", async () => {
      const filePath = await showResolved(ASSET.replace(TEXT_CORE, TMP));

      await vi.waitFor(() => expect(document.body.innerText).toContain('font-unsupported'));
      expect(document.body.innerText).toContain(
        `Font asset ${filePath} has an unrecognized format: not-a-font-asset; m_Script ${TMP}; m_Version 1.1.0.`,
      );
    });

    it("shows an unknown version as 'unknown-format' with what the core saw", async () => {
      const filePath = await showResolved(ASSET.replace('m_Version: 1.1.0', 'm_Version: 9.9.9'));

      await vi.waitFor(() => expect(document.body.innerText).toContain('font-unsupported'));
      expect(document.body.innerText).toContain(
        `Font asset ${filePath} has an unrecognized format: unknown-format; m_Script ${TEXT_CORE}; m_Version 9.9.9.`,
      );
    });

    it("shows a missing FaceInfo as 'malformed'", async () => {
      const filePath = await showResolved(ASSET.slice(0, ASSET.indexOf('  m_FaceInfo:')));

      await vi.waitFor(() => expect(document.body.innerText).toContain('font-unsupported'));
      expect(document.body.innerText).toContain(
        `Font asset ${filePath} has an unrecognized format: malformed; m_Script ${TEXT_CORE}; m_Version 1.1.0.`,
      );
    });

    it('shows a font asset with no source font reference as unresolved', async () => {
      const filePath = await showResolved(ASSET.replace(`  m_SourceFontFileGUID: ${GUID}
`, ''));

      await vi.waitFor(() => expect(document.body.innerText).toContain('font-unresolved'));
      expect(document.body.innerText).toContain(`Font asset ${filePath} has no source font reference.`);
    });
  });

  it('asks for a font alone in one round trip and not again once it is answered', async () => {
    const fontPath = 'Fonts/OnlyFont';
    const uxml = `<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="font" style="-unity-font-definition: resource('${fontPath}');" /></ui:UXML>`;
    const misses = () => postedMessages.filter((message) =>
      typeof message === 'object' && message !== null && 'type' in message && message.type === 'resource-misses',
    );
    window.dispatchEvent(new MessageEvent('message', { data: request(uxml) }));

    await vi.waitFor(() => expect(misses()).toHaveLength(1));
    expect(latestResourceMisses()).toEqual({ type: 'resource-misses', assets: [], fonts: [{ path: fontPath, form: 'resource' }] });

    window.dispatchEvent(new MessageEvent('message', { data: {
      ...request(uxml),
      assetsResolved: true,
      fontsResolved: true,
      assetDiagnostics: [{ source: 'host', kind: 'font-unresolved', message: 'answered once', path: fontPath }],
    } }));
    await vi.waitFor(() => expect(document.body.innerText).toContain('answered once'));

    expect(misses()).toHaveLength(1);
  });

  it('reports the same missing asset only once', async () => {
    const assetPath = '../Images/missing.png';
    window.dispatchEvent(new MessageEvent('message', { data: request(`
      <ui:UXML xmlns:ui="UnityEngine.UIElements">
        <ui:VisualElement style='background-image: url("${assetPath}");' />
        <ui:VisualElement style='background-image: url("${assetPath}");' />
      </ui:UXML>
    `) }));

    await vi.waitFor(() => expect(document.body.innerText).toContain('asset-unresolved'));
    expect(latestResourceMisses()).toEqual({
      type: 'resource-misses',
      assets: [{ path: assetPath, form: 'url' }],
      fonts: [],
    });
  });

  it('shows both unsupported controls without adding an unsupported-property warning', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(`
      <ui:UXML xmlns:ui="UnityEngine.UIElements">
        <ui:VisualElement style="width: 360px; padding: 12px; background-color: #2b2b2b;">
          <ui:Label text="Supported label" style="color: #ffffff;" />
          <ui:DropdownField label="Unsupported control" />
          <ui:MinMaxSlider low-value="0" high-value="10" />
          <ui:VisualElement style="height: 40px; background-color: #4f8fd9; rotate: 45deg;" />
        </ui:VisualElement>
      </ui:UXML>
    `) }));

    let unsupportedCount = 0;
    await vi.waitFor(() => {
      const text = document.body.innerText;
      unsupportedCount = (text.match(/unsupported-control/g) ?? []).length;
      expect(unsupportedCount).toBe(2);
      expect(text).not.toContain('unsupported-property');
    });

    const fallback = document.querySelector<HTMLElement>('#preview .uxml-unsupported-control')!;
    expect(document.querySelectorAll('#preview .uxml-unsupported-control')).toHaveLength(1);
    expect(fallback.dataset.uxmlUnsupportedCount).toBe(String(unsupportedCount));
    expect(fallback.style.height).toBe('0px');
    expect(fallback.style.minHeight).not.toBe('');
    const firstWarning = lastRender!.warnings.find(({ kind }) => kind === 'unsupported-control')!;
    expect(Number.parseFloat(fallback.style.top)).toBe(lastRender!.boxes.get(firstWarning.node!)!.top);

    const groups = Array.from(document.querySelectorAll<HTMLDetailsElement>('#warnings [data-group]'));
    expect(groups.map((group) => group.querySelector('summary')!.textContent)).toEqual([
      'Coverage notes (2)',
      'Renderer differences from Unity (3)',
    ]);
    expect(groups.map(({ open }) => open)).toEqual([false, false]);
  });

  it('shows template provenance without inventing it for unsupported controls', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(
      `<ui:UXML xmlns:ui="UnityEngine.UIElements">
        <ui:Template name="A" src="cycle-a.uxml" />
        <ui:Instance template="A" />
        <ui:DropdownField />
      </ui:UXML>`,
      [
        { url: 'cycle-a.uxml', from: null, text: '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Template name="B" src="cycle-b.uxml" /><ui:Instance template="B" /></ui:UXML>' },
        { url: 'cycle-b.uxml', from: 'cycle-a.uxml', text: '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Template name="A" src="cycle-a.uxml" /><ui:Instance template="A" /></ui:UXML>' },
        { url: 'cycle-a.uxml', from: 'cycle-b.uxml', text: '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Template name="B" src="cycle-b.uxml" /><ui:Instance template="B" /></ui:UXML>' },
      ],
    ) }));

    await vi.waitFor(() => expect(document.body.innerText).toContain('template-cycle'));
    const cycle = lastRender!.warnings.find(({ kind }) => kind === 'template-cycle')!;
    const cycleItem = Array.from(document.querySelectorAll<HTMLElement>('#warnings li'))
      .find(({ innerText }) => innerText.includes('template-cycle'))!;
    const unsupportedControl = Array.from(document.querySelectorAll<HTMLElement>('#warnings li'))
      .find(({ innerText }) => innerText.includes('unsupported-control'))!;
    expect(cycle.sourceDocument).toMatch(/^cycle-[ab]\.uxml$/);
    expect(cycleItem.querySelector('.source-document')?.textContent).toBe(`source: ${cycle.sourceDocument}`);
    expect(unsupportedControl.querySelector('.source-document')).toBeNull();
  });

  it('keeps separate markers for unsupported controls at different core coordinates', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(`
      <ui:UXML xmlns:ui="UnityEngine.UIElements">
        <ui:VisualElement>
          <ui:DropdownField />
          <ui:VisualElement style="height: 20px;" />
          <ui:MinMaxSlider />
        </ui:VisualElement>
      </ui:UXML>
    `) }));

    await vi.waitFor(() => expect(lastRender!.warnings.filter(
      ({ kind }) => kind === 'unsupported-control',
    )).toHaveLength(2));
    const markers = Array.from(document.querySelectorAll<HTMLElement>('#preview .uxml-unsupported-control'));
    expect(markers).toHaveLength(2);
    expect(markers.every(({ dataset }) => dataset.uxmlUnsupportedCount === undefined)).toBe(true);
  });

  it('puts an unresolved asset in A with empty projectRoot guidance', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><Style src="05-asset.uss" /><ui:VisualElement class="tile" /></ui:UXML>',
      {
        '05-asset.uss': '.tile { width: 200px; height: 200px; background-image: url("missing.png"); }',
      },
    ) }));

    await vi.waitFor(() => {
      const action = document.querySelector<HTMLElement>('#warnings [data-group="A"]')!;
      expect(action.textContent).toContain('asset-unresolved');
      expect(action.textContent).toContain('uxmlPreview.projectRoot is empty');
      expect(action.textContent).toContain('Settings');
      expect(document.querySelector('#warnings [data-group="B"]')).toBeNull();
    });
  });

  it('shows the configured projectRoot beside an unresolved asset', async () => {
    const projectRoot = 'C:\\Unity\\Project';
    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:VisualElement style="background-image: url(\'missing.png\');" /></ui:UXML>',
      {},
      {},
      projectRoot,
    ) }));

    await vi.waitFor(() => {
      const action = document.querySelector<HTMLElement>('#warnings [data-group="A"]')!;
      expect(action.textContent).toContain(`uxmlPreview.projectRoot = ${projectRoot}`);
    });
  });

  it('classifies a missing resource() as fixable with projectRoot guidance', async () => {
    const assetPath = 'missing';
    window.dispatchEvent(new MessageEvent('message', { data: request(
      `<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:VisualElement style="background-image: resource('${assetPath}');" /></ui:UXML>`,
      {},
      {},
      'C:\\Unity\\Project',
      [{
        source: 'host',
        kind: 'resource-unresolved',
        path: assetPath,
        message: 'Searched 2 Resources folders under C:\\Unity\\Project and did not find missing.',
      }],
    ) }));

    await vi.waitFor(() => {
      const fixable = document.querySelector<HTMLElement>('#warnings [data-group="A"]')!;
      expect(fixable.textContent).toContain('resource-unresolved');
      expect(fixable.textContent).toContain('2 Resources folders');
      expect(fixable.textContent).toContain('uxmlPreview.projectRoot = C:\\Unity\\Project');
      expect(fixable.textContent).not.toMatch(/built-in|editor/i);
    });
    expect(latestResourceMisses()).toEqual({
      type: 'resource-misses',
      assets: [{ path: assetPath, form: 'resource' }],
      fonts: [],
    });
  });

  it('shows a successful GUID fallback as a fixable host diagnostic', async () => {
    const message = 'The UXML/USS path is stale: written -> actual';
    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="resolved" /></ui:UXML>',
      {},
      {},
      'C:\\Unity\\Project',
      [{ source: 'host', kind: 'asset-path-stale', message }],
    ) }));

    await vi.waitFor(() => {
      const action = document.querySelector<HTMLElement>('#warnings [data-group="A"]')!;
      expect(action.textContent).toContain('host [asset-path-stale]');
      expect(action.textContent).toContain(message);
    });
  });

  it('collapses to 0 issues while keeping known divergences accessible', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="supported" /></ui:UXML>',
    ) }));

    await vi.waitFor(() => {
      const outer = document.querySelector<HTMLDetailsElement>('#warnings > details')!;
      expect(outer.querySelector(':scope > summary')!.textContent)
        .toBe('1920 × 1080 · 0 coverage notes · 3 known divergences');
      expect(outer.open).toBe(false);
      expect(outer.querySelector('[data-group="C"] summary')!.textContent)
        .toBe('Renderer differences from Unity (3)');
    });
  });

  it('shows the inferred project root inside a closed panel', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: {
      ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="root note" /></ui:UXML>'),
      projectRootNote: 'Using detected Unity project root: /project',
    } }));

    await vi.waitFor(() => {
      const outer = document.querySelector<HTMLDetailsElement>('#warnings > details')!;
      expect(outer.querySelector('[data-project-root-note]')!.textContent)
        .toBe('Using detected Unity project root: /project');
      expect(outer.open).toBe(false);
    });
  });

  it('uses the singular coverage note for one undrawn control', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:DropdownField /></ui:UXML>',
    ) }));

    await vi.waitFor(() => {
      const outer = document.querySelector<HTMLDetailsElement>('#warnings > details')!;
      expect(outer.querySelector(':scope > summary')!.textContent)
        .toBe('1920 × 1080 · 1 coverage note · 3 known divergences');
    });
  });

  it('replaces the DOM without leaking Yoga nodes', async () => {
    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="first render" /></ui:UXML>',
    ) }));
    await vi.waitFor(() => expect(document.querySelector('#preview')!.textContent).toContain('first render'));
    const baseline = liveNodeCount();

    window.dispatchEvent(new MessageEvent('message', { data: request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="second render" /></ui:UXML>',
    ) }));
    await vi.waitFor(() => expect(document.querySelector('#preview')!.textContent).toContain('second render'));

    expect(liveNodeCount()).toBe(baseline);
    expect(document.querySelector('#preview')!.textContent).not.toContain('first render');
  });

  it('clears the previous render when the host refresh fails', async () => {
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'render-error', message: 'could not read the file' },
    }));

    await vi.waitFor(() => expect(document.body.innerText).toContain('could not read the file'));
    expect(document.querySelector('#preview')!.children).toHaveLength(0);
    expect(liveNodeCount()).toBe(0);
  });

  /**
   * 0.3.1 cases, written before the implementation (core 0.5.1 `reason`/`subject`/`at`).
   * If one fails, the implementation is wrong — do not edit the expectations here.
   */
  describe('0.3.1 diagnostics panel', () => {
    const allWarnings = (): Warning[] => [...lastDocumentModel!.warnings, ...lastRender!.warnings];
    const sheet = (uss: string) => request(
      '<ui:UXML xmlns:ui="UnityEngine.UIElements"><Style src="s.uss" /><ui:VisualElement class="a" /><ui:Label class="a" text="x" /></ui:UXML>',
      { 's.uss': uss },
    );

    it('lists a not-uss property as fixable, with the replacement names the core gave', async () => {
      window.dispatchEvent(new MessageEvent('message', { data: sheet('.a { font-family: Arial; }') }));

      await vi.waitFor(() => expect(allWarnings().some(({ reason }) => reason === 'not-uss')).toBe(true));
      const warning = allWarnings().find(({ reason }) => reason === 'not-uss')!;
      const replacements = warning.subject?.kind === 'property' ? warning.subject.replacements ?? [] : [];
      expect(replacements.length).toBeGreaterThan(0);
      const fixable = document.querySelector<HTMLElement>('#warnings [data-group="A"]')!;
      expect(fixable.textContent).toContain('unsupported-property');
      for (const name of replacements) expect(fixable.textContent).toContain(name);
      expect(document.querySelector('#warnings [data-group="B"]')).toBeNull();
    });

    it('shows a layout notice outside the collapsed groups when a not-rendered property affects layout', async () => {
      window.dispatchEvent(new MessageEvent('message', { data: sheet('.a { -unity-text-auto-size: best-fit 8px 40px; }') }));

      await vi.waitFor(() => expect(allWarnings().some(({ reason }) => reason === 'not-rendered')).toBe(true));
      const warning = allWarnings().find(({ reason }) => reason === 'not-rendered')!;
      expect(warning.subject).toEqual(expect.objectContaining({ kind: 'property', affectsLayout: true }));
      const notice = document.querySelector<HTMLElement>('#warnings [data-layout-notice]');
      expect(notice).not.toBeNull();
      expect(notice!.closest('[data-group]')).toBeNull();
      expect(notice!.parentElement).toBe(document.querySelector('#warnings > details'));
      expect(document.querySelector('#warnings > details')!.hasAttribute('open')).toBe(true);
    });

    it('shows no layout notice when nothing not-rendered affects layout', async () => {
      window.dispatchEvent(new MessageEvent('message', { data: sheet('.a { font-family: Arial; }') }));

      await vi.waitFor(() => expect(allWarnings().some(({ reason }) => reason === 'not-uss')).toBe(true));
      expect(allWarnings().some(({ reason, subject }) => (
        reason === 'not-rendered' && subject?.kind === 'property' && subject.affectsLayout === true
      ))).toBe(false);
      expect(document.querySelector('#warnings [data-layout-notice]')).toBeNull();
    });

    it('does not count a matches-unity notice as an issue', async () => {
      window.dispatchEvent(new MessageEvent('message', { data: sheet(':root { color: red; }') }));

      await vi.waitFor(() => expect(allWarnings().some(({ reason }) => reason === 'matches-unity')).toBe(true));
      expect(allWarnings().every(({ reason }) => reason === 'matches-unity')).toBe(true);
      const outer = document.querySelector<HTMLDetailsElement>('#warnings > details')!;
      expect(outer.querySelector(':scope > summary')!.textContent)
        .toBe('1920 × 1080 · 0 coverage notes · 3 known divergences');
      // core 0.9.0 (U2): the :root notice has its own kind; it was version-dependent.
      expect(outer.querySelector('[data-group="D"]')!.textContent).toContain('uss-differs-from-css');
    });

    it('posts a reveal for the declaration when a warning with at is clicked', async () => {
      const uss = '.a {\n  width: 10px;\n  font-family: Arial;\n}';
      window.dispatchEvent(new MessageEvent('message', { data: sheet(uss) }));

      await vi.waitFor(() => expect(allWarnings().some(({ reason }) => reason === 'not-uss')).toBe(true));
      const warning = allWarnings().find(({ reason }) => reason === 'not-uss')!;
      expect(warning.at).toEqual(expect.objectContaining({ in: 'uss' }));
      const offset = warning.at!.span.start;
      expect(uss.split('\n')[uss.slice(0, offset).split('\n').length - 1]).toContain('font-family');

      const link = document.querySelector<HTMLElement>('#warnings [data-group="A"] [data-reveal]')!;
      expect(link).not.toBeNull();
      postedMessages.length = 0;
      link.click();
      expect(postedMessages).toEqual([{ type: 'reveal', url: 's.uss', offset }]);
    });

    it('keeps warnings without at as plain text', async () => {
      window.dispatchEvent(new MessageEvent('message', { data: {
        ...request('<ui:UXML xmlns:ui="UnityEngine.UIElements"><ui:Label text="x" /></ui:UXML>'),
        unresolvedImports: ['missing.uss'],
      } }));

      await vi.waitFor(() => expect(document.querySelector('#warnings [data-group="A"]')?.textContent)
        .toContain('Unresolved dependency: missing.uss'));
      expect(document.querySelector('#warnings [data-group="A"] [data-reveal]')).toBeNull();
      expect(document.querySelector('#warnings [data-group="C"] [data-reveal]')).toBeNull();
    });

    it('links the entry stylesheet warning but not one from a stylesheet a template brought in', async () => {
      window.dispatchEvent(new MessageEvent('message', { data: request(
        `<ui:UXML xmlns:ui="UnityEngine.UIElements">
          <Style src="entry.uss" />
          <ui:Template name="T" src="t.uxml" />
          <ui:VisualElement class="a" />
          <ui:Instance template="T" />
        </ui:UXML>`,
        [
          { url: 'entry.uss', from: null, text: '.a { font-family: Arial; }' },
          { url: 't.uxml', from: null, text: '<ui:UXML xmlns:ui="UnityEngine.UIElements"><Style src="inner.uss" /><ui:VisualElement class="b" /></ui:UXML>' },
          { url: 'inner.uss', from: 't.uxml', text: '.b { colour: red; }' },
        ],
      ) }));

      const property = (name: string) => allWarnings().find(({ subject }) => (
        subject?.kind === 'property' && subject.property === name
      ));
      await vi.waitFor(() => {
        expect(property('font-family')).toBeDefined();
        expect(property('colour')).toBeDefined();
      });
      // Measured on core 0.5.1: a template sheet's at.sheet counts the expanded
      // document's sheets (entry sheets first), so it points past the entry model
      // the webview holds. The template warning still names its file and is
      // listed once in imports — enough to link it if the guard were dropped.
      const inner = property('colour')!;
      expect(inner.reason).toBe('not-uss');
      expect(inner.sourceDocument).toBe('inner.uss');
      expect(inner.at).toEqual(expect.objectContaining({ in: 'uss' }));
      expect((inner.at as { sheet: number }).sheet).toBeGreaterThanOrEqual(lastDocumentModel!.sheets.length);

      const items = Array.from(document.querySelectorAll<HTMLElement>('#warnings [data-group="A"] li'));
      const itemFor = (name: string) => items.find(({ textContent }) => textContent!.includes(name))!;
      expect(itemFor('font-family').querySelector('[data-reveal]')).not.toBeNull();
      expect(itemFor('colour').querySelector('[data-reveal]')).toBeNull();
    });
  });
});
