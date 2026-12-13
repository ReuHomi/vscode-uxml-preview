/**
 * Purpose:      the 0.6.0 promo scene: the extension's editor and preview panel, drawn as a mock-up.
 *               Every screen inside the preview is drawn by the published core (uxml-preview 0.9.0)
 *               from Settings.uxml/.uss. The USS typed in the editor is applied one statement at a
 *               time: each state is a separate render, so the preview changes when a statement ends.
 * Deps/Effects: renders every state into #stage and exposes window.seek(t) and window.ready for
 *               record.mjs. seek is a pure function of t: frames can be captured in any order.
 */
import { loadLayoutEngine, parse, render } from 'uxml-preview';
import type { RenderResult } from 'uxml-preview';
import uxml from './Settings.uxml?raw';
import uss from './Settings.uss?raw';
import { resolveAsset, refused } from './icons';

declare global { interface Window { seek(t: number): void; ready: Promise<{ warnings: string[]; duration: number }> } }

/** Statements typed into Settings.uss. The preview is redrawn after each one. */
const STEPS: string[] = [
  '/* SVG icons */',
  '.nav-icon { -unity-background-image-tint-color: #8A8F98; }',
  '.i-general { background-image: url("icons/sliders.svg"); }',
  '.i-display { background-image: url("icons/monitor.svg"); }',
  '.i-audio { background-image: url("icons/speaker.svg"); }',
  '.i-controls { background-image: url("icons/gamepad.svg"); }',
  '.i-account { background-image: url("icons/user-animated.svg"); }',
  '',
  '/* Unity 6.7 */',
  '.profile { box-shadow: 0px 6px 16px rgba(0, 0, 0, 0.16); }',
  '.btn--primary {\n    background-image: linear-gradient(90deg, #4F6D8F, #7A5FA8); }',
  '.stepper { gap: 6px; }',
  '.footer { gap: 8px; }\n.btn { margin: 0; }',
];
const REFUSED_STEP = 6;  // the step whose SVG prepareSvg refuses
const CPS = 150;
const PAUSE = 0.28;
const T_TYPE = 2.6;
const starts: number[] = [];
const ends: number[] = [];
{
  let t = T_TYPE;
  STEPS.forEach((s, i) => {
    starts.push(t); t += s.length / CPS; ends.push(t);
    t += i === REFUSED_STEP ? 2.6 : s.length ? PAUSE : 0.15;
  });
}
const T_TYPED = ends[ends.length - 1]! + 0.9;
const T_END = T_TYPED + 0.3;
export const DURATION = T_END + 2.4;
const T_REFUSED = ends[REFUSED_STEP]!;
const T_67 = starts[REFUSED_STEP + 2]!;
const SCALE = 0.72;

const stage = document.getElementById('stage')!;
const el = (tag: string, cls: string, parent: HTMLElement, html = ''): HTMLElement => {
  const e = document.createElement(tag); e.className = cls; if (html) e.innerHTML = html; parent.appendChild(e); return e;
};
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function hiUss(line: string): string {
  if (/^\s*\/\*/.test(line)) return `<span class="c">${esc(line)}</span>`;
  return esc(line)
    .replace(/^([^{]*)\{/, (_m, sel) => `<span class="k">${sel}</span>{`)
    .replace(/([\w-]+):\s/g, '<span class="a">$1</span>: ')
    .replace(/(#[0-9A-Fa-f]{6}|\d+px|rgba?\([^)]*\))/g, '<span class="p">$1</span>');
}

// --- frame
el('div', 'top', stage, '<span class="brand">UXML Preview</span><span class="ver">0.6.0</span><span class="tag">Unity UI Toolkit preview, inside VS Code</span>');
const win = el('div', 'win', stage);
const editor = el('div', 'editor', win);
el('div', 'tabs', editor, '<span class="tab">Settings.uxml</span><span class="tab on">Settings.uss</span>');
const src = el('div', 'src', editor);
const ussLines = uss.trimEnd().split('\n');
const ussTail = ussLines.slice(-14);
const gutter = el('div', 'gutter', src);
const lines = el('div', 'lines', src);
const side = el('div', 'side', win);
el('div', 'tabs', side, '<span class="tab on">UXML Preview</span>');
el('div', 'bar', side, `<span>Width <i>800</i></span><span>Height <i>600</i></span><b>1920×1080</b><b>1280×720</b><b class="sel">800×600</b>
  <span class="theme">Theme <i>Game screen ▾</i></span>`);
const viewport = el('div', 'viewport', side);
const panel = el('div', 'panel', viewport);
const layers = [uss, ...STEPS.map(() => '')].map(() => el('div', '', panel));
const drawer = el('div', 'drawer', side);
const drawerHead = el('div', 'dhead', drawer);
const drawerBody = el('div', 'dbody', drawer);
const caption = el('div', 'caption', stage);
const end = el('div', 'end', stage, `<div class="big">UXML Preview for VS Code</div><div class="pill">0.6.0 · uxml-preview 0.9.0</div>
  <div class="line">Static SVG icons · Unity 6.7 reference · template slots</div>
  <div class="feat">VS Code Marketplace · Open VSX</div>`);

// --- every state, drawn by the core
const fontFor = (path: string) => ({ family: /SemiBold/.test(path) ? 'PromoInterSemi' : 'PromoInterRegular' });
function draw(target: HTMLElement, sheet: string): RenderResult {
  return render(parse(uxml, sheet), target, { size: { width: 800, height: 600 }, resolveFont: fontFor, resolveAsset });
}
let refusedNote = '';

window.ready = (async () => {
  await Promise.all([document.fonts.load('13px PromoInterRegular'), document.fonts.load('13px PromoInterSemi'), document.fonts.load('13px PromoInter')]);
  await loadLayoutEngine();
  const results = layers.map((layer, k) => draw(layer, uss + '\n' + STEPS.slice(0, k).join('\n') + '\n'));
  refusedNote = refused[0] ?? 'MISSING: no SVG was refused';
  const seen = new Set<string>();
  const warnings = [...new Set(refused), ...results.flatMap((r) => r.warnings.map((w) => `${w.kind}/${w.reason ?? ''}: ${w.message}`))]
    .filter((w) => (seen.has(w) ? false : (seen.add(w), true)));
  window.seek(0);
  return { warnings, duration: DURATION };
})();

// --- timeline
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const ease = (x: number) => { x = clamp(x); return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2; };
const span = (t: number, a: number, b: number) => ease((t - a) / (b - a));

window.seek = (t: number) => {
  stage.style.opacity = String(span(t, 0, 0.6));
  // editor: type one statement at a time
  const typed: string[] = [];
  STEPS.forEach((s, i) => {
    if (t < starts[i]!) return;
    const n = Math.floor(clamp((t - starts[i]!) / Math.max(ends[i]! - starts[i]!, 1e-3)) * s.length);
    typed.push(...s.slice(0, n).split('\n'));
  });
  const typing = t < T_TYPED;
  const rows = [...ussTail.map(hiUss), '', ...typed.map((l, i) => `<span class="type-line">${hiUss(l)}${typing && t >= T_TYPE - 0.4 && i === typed.length - 1 ? '<span class="cursor"></span>' : ''}</span>`)];
  if (typed.length === 0 && t >= T_TYPE - 0.4) rows[rows.length - 1] += '<span class="cursor"></span>';
  const scroll = Math.max(0, rows.length - 27) * 17;
  lines.innerHTML = rows.join('\n');
  lines.style.transform = `translateY(${-scroll}px)`;
  const first = ussLines.length - ussTail.length + 1;
  gutter.innerHTML = rows.map((_, i) => String(first + i)).join('\n');
  gutter.style.transform = `translateY(${-scroll}px)`;
  // preview: the screen follows each finished statement
  let shown = 0;
  layers.forEach((layer, k) => {
    if (k === 0) return;
    const on = span(t, ends[k - 1]!, ends[k - 1]! + 0.22);
    layer.style.opacity = String(on);
    if (on > 0) shown = k;
  });
  layers.forEach((layer, k) => { if (k < shown - 1) layer.style.opacity = '0'; });
  // the preview moves in on the sidebar while the icons are typed
  const iconsEnd = T_67 - 0.2;
  const zoom = span(t, T_TYPE - 0.4, T_TYPE + 0.3) * (1 - span(t, iconsEnd - 0.5, iconsEnd + 0.1));
  // while the coverage note is open, lift the sidebar so the placeholder stays above the drawer
  const lift = span(t, T_REFUSED + 0.35, T_REFUSED + 0.8) * (1 - span(t, iconsEnd - 0.5, iconsEnd + 0.1));
  panel.style.transform = `translateY(${-lift * 140}px) scale(${SCALE + zoom * (1.6 - SCALE)})`;
  // diagnostics drawer: the refused SVG appears as a coverage note
  const hasNote = t >= T_REFUSED + 0.22;
  drawerHead.textContent = hasNote ? '▾ 800 × 600 · 1 coverage note · 3 known divergences' : '▸ 800 × 600 · 0 coverage notes · 3 known divergences';
  drawerBody.innerHTML = `<div class="grp">▾ Coverage notes (1)</div><div class="note"><span class="src">host [svg-refused]</span> ${esc(refusedNote)}</div>`;
  const open = span(t, T_REFUSED + 0.35, T_REFUSED + 0.8) * (1 - span(t, T_67 - 0.4, T_67));
  drawer.style.height = `${24 + open * 86}px`;
  drawerBody.style.opacity = String(open);
  drawer.classList.toggle('lit', open > 0.5);
  // captions
  const cap = t < T_TYPE - 0.4 ? ['Open a <b>.uxml</b> file to the side. Unity 6.7 is the reference.', 'Built on uxml-preview 0.9.0.']
    : t < T_REFUSED ? ['<b>SVG icons</b> pass through prepareSvg before the preview draws them.', '']
    : t < T_67 ? ['A rejected SVG becomes a placeholder, with the reason in <b>Coverage notes</b>.', '']
    : ['<b>Unity 6.7</b>: box-shadow, gradients and gap, as measured on 6000.7.0f1.', ''];
  caption.innerHTML = `${cap[0]}${cap[1] ? `<small>${cap[1]}</small>` : ''}`;
  const capIn = t < T_TYPE - 0.4 ? span(t, 0.5, 0.9) * (1 - span(t, T_TYPE - 0.7, T_TYPE - 0.4))
    : t < T_REFUSED ? span(t, T_TYPE - 0.4, T_TYPE) * (1 - span(t, T_REFUSED - 0.25, T_REFUSED))
    : t < T_67 ? span(t, T_REFUSED, T_REFUSED + 0.3) * (1 - span(t, T_67 - 0.25, T_67))
    : span(t, T_67, T_67 + 0.3) * (1 - span(t, T_END - 0.3, T_END));
  caption.style.opacity = String(capIn);
  end.style.opacity = String(span(t, T_END, T_END + 0.4));
};
