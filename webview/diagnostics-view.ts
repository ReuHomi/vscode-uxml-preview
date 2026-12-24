/**
 * Purpose:  the diagnostics panel as DOM. Grouping and wording come from warnings.ts and the core.
 */
import type { SourceRef, UxmlDocument } from 'uxml-preview';
import type { HostDiagnostic, RenderRequest, Reveal } from '../src/preview/protocol';
import { diagnosticGroups, type DiagnosticItem, type DivergenceLine, type WarningLine } from './warnings';

/** What a diagnostic line needs to explain itself and to link to its source. */
interface DiagnosticContext {
  readonly projectRoot: string;
  readonly documentModel?: UxmlDocument;
  readonly imports: RenderRequest['imports'];
  readonly reveal: (message: Reveal) => void;
}

function warningLocation(at: SourceRef, documentModel: UxmlDocument): string {
  const source = at.in === 'uxml' ? documentModel.source : documentModel.sheets[at.sheet]?.source;
  if (source === undefined) return `${at.in} offset ${at.span.start}`;
  const before = source.slice(0, at.span.start);
  const line = before.split('\n').length;
  const column = at.span.start - before.lastIndexOf('\n');
  return `${at.in === 'uxml' ? 'UXML' : `USS sheet ${at.sheet + 1}`} line ${line}, column ${column}`;
}

/**
 * Deps/Effects: appends text and click handlers owned by this diagnostic DOM.
 * Ensures:      only entry UXML or a uniquely imported USS URL can be revealed;
 *               warnings with template provenance remain plain text.
 */
function appendDiagnosticLine(
  item: HTMLElement,
  line: WarningLine | DivergenceLine | HostDiagnostic,
  context: DiagnosticContext,
): void {
  const { projectRoot, documentModel, imports, reveal } = context;
  item.append(`${line.source} [${line.kind}] ${line.message}`);
  if (line.source === 'known-divergence') item.append(` — ${line.detail}`);
  if ('reason' in line && (line.reason === 'not-uss' || line.reason === 'invalid-value')
    && line.subject?.kind === 'property' && line.subject.replacements?.length) {
    item.append(` — ${line.subject.replacements.join(', ')}`);
  }
  // Warnings from template stylesheets get no button because the core's at.sheet
  // numbers sheets in the expanded document with the entry sheets first, so a
  // template sheet's index runs past the entry model's sheet list. This relies on
  // the core's internal ordering, not its public contract. The case
  // "links the entry stylesheet warning but not one from a stylesheet a template brought in"
  // (commit b60d25b) pins it.
  if ('at' in line && line.at !== undefined && documentModel !== undefined) {
    const at = line.at;
    let url: string | null | undefined;
    if (at.in === 'uxml') {
      if (line.sourceDocument == null) url = null;
    } else {
      const sheet = documentModel.sheets[at.sheet];
      if (sheet !== undefined && typeof sheet.origin === 'string'
        && imports.filter((entry) => entry.url === sheet.origin).length === 1) {
        url = sheet.origin;
      }
    }
    if (url !== undefined) {
      const message: Reveal = { type: 'reveal', url, offset: at.span.start };
      const link = document.createElement('button');
      link.type = 'button';
      link.dataset.reveal = '';
      link.textContent = 'Show source';
      link.addEventListener('click', () => reveal(message));
      item.append(' ', link);
    }
  }
  if ('sourceDocument' in line && typeof line.sourceDocument === 'string' && line.sourceDocument !== '') {
    const source = document.createElement('div');
    source.className = 'host-context source-document';
    source.textContent = `source: ${line.sourceDocument}`;
    item.append(source);
  }
  if (line.source !== 'known-divergence') {
    let hint: string | undefined;
    if (line.kind === 'import-unresolved' || line.kind === 'asset-unresolved') {
      hint = projectRoot === ''
        ? 'host: uxmlPreview.projectRoot is empty. Set it in Settings to the Unity project root.'
        : `host: uxmlPreview.projectRoot = ${projectRoot}`;
    } else if (line.kind === 'malformed' && 'at' in line && line.at !== undefined && documentModel !== undefined) {
      hint = `host: ${warningLocation(line.at, documentModel)}`;
    }
    if (hint !== undefined) {
      const host = document.createElement('div');
      host.className = 'host-context';
      host.textContent = hint;
      item.append(host);
    }
  }
}

function diagnosticItem(
  line: WarningLine | DivergenceLine | HostDiagnostic,
  context: DiagnosticContext,
): HTMLLIElement {
  const item = document.createElement('li');
  appendDiagnosticLine(item, line, context);
  return item;
}

function actionableItem(
  item: DiagnosticItem,
  context: DiagnosticContext,
): HTMLLIElement {
  const [primary, ...hostLines] = item.lines;
  const element = diagnosticItem(primary!, context);
  for (const line of hostLines) {
    const host = document.createElement('div');
    host.className = 'host-context';
    appendDiagnosticLine(host, line, context);
    element.append(host);
  }
  if (item.occurrences > 1) {
    const count = document.createElement('div');
    count.className = 'host-context';
    count.textContent = `host: referenced in ${item.occurrences} places`;
    element.append(count);
  }
  return element;
}

export interface DiagnosticsInput extends DiagnosticContext {
  readonly lines: readonly WarningLine[];
  readonly hostDiagnostics: readonly HostDiagnostic[];
  /** Set when there is no render to describe. */
  readonly failure?: string;
  readonly canvas?: { readonly width: number; readonly height: number };
  readonly projectRootNote?: string;
}

/** Ensures: the element shows everything that could not be drawn. The caller places it. */
export function diagnosticsView(input: DiagnosticsInput): HTMLElement {
  const { lines, hostDiagnostics, failure, canvas, projectRootNote } = input;
  const groups = diagnosticGroups(lines, hostDiagnostics);
  const issueCount = groups.A.length
    + groups.C.filter(({ source }) => source !== 'known-divergence').length
    + (failure === undefined ? 0 : 1);
  const coverageCount = groups.B.length;
  const outer = document.createElement('details');
  outer.open = issueCount > 0 || groups.layoutMayDiffer;
  const summary = document.createElement('summary');
  const divergenceCount = groups.C.filter(({ source }) => source === 'known-divergence').length;
  const prefix = canvas === undefined ? '' : `${canvas.width} × ${canvas.height} · `;
  const coverageLabel = `${coverageCount} ${coverageCount === 1 ? 'coverage note' : 'coverage notes'}`;
  summary.textContent = issueCount > 0
    ? `${issueCount} ${issueCount === 1 ? 'issue' : 'issues'}${coverageCount > 0 ? ` · ${coverageLabel}` : ''}`
    : `${prefix}${coverageLabel} · ${divergenceCount} known divergences`;
  outer.append(summary);
  if (projectRootNote !== undefined) {
    const note = document.createElement('p');
    note.dataset.projectRootNote = '';
    note.textContent = projectRootNote;
    outer.append(note);
  }
  if (groups.layoutMayDiffer) {
    const notice = document.createElement('p');
    notice.dataset.layoutNotice = '';
    notice.textContent = "this preview's coordinates may differ from Unity's";
    outer.append(notice);
  }

  const definitions = [
    ['A', 'Fixable', groups.A],
    ['B', 'Coverage notes', groups.B],
    ['C', 'Renderer differences from Unity', groups.C],
    ['D', 'Notes', groups.D],
  ] as const;
  for (const [key, label, group] of definitions) {
    const count = group.length + (key === 'A' && failure !== undefined ? 1 : 0);
    if (key !== 'C' && count === 0) continue;
    const section = document.createElement('details');
    section.dataset.group = key;
    section.open = key === 'A';
    const heading = document.createElement('summary');
    heading.textContent = `${label} (${count})`;
    const list = document.createElement('ul');
    if (key === 'A' && failure !== undefined) {
      const item = document.createElement('li');
      item.className = 'render-error';
      item.textContent = `host [render-error] ${failure}`;
      list.append(item);
    }
    if (key === 'A') {
      list.append(...groups.A.map((item) => actionableItem(item, input)));
    } else {
      const linesInGroup = key === 'B' ? groups.B : key === 'C' ? groups.C : groups.D;
      list.append(...linesInGroup.map((line) => diagnosticItem(line, input)));
    }
    section.append(heading, list);
    outer.append(section);
  }
  return outer;
}
