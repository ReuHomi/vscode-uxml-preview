import type { ImageAsset } from 'uxml-preview';
/**
 * Purpose:  the only vocabulary the host and the webview share.
 * Ensures:  every render input crosses in one message, so the webview never
 *           needs to ask for anything mid-render.
 */

/** Host to webview. */
export interface RenderRequest {
  readonly type: 'render';
  readonly theme: 'runtime' | 'editor';
  readonly uxml: string;
  readonly uss: undefined;
  /** Every `(url, from)` lookup the core will ask for is already here. */
  readonly imports: readonly ResolvedImport[];
  /** Stylesheet URLs the host could not read. Kept separate from core warnings. */
  readonly unresolvedImports: readonly string[];
  /** Current setting value, included so actionable diagnostics can explain resolution. */
  readonly projectRoot: string;
  /** Host note naming the root that was inferred when the setting is empty. */
  readonly projectRootNote?: string;
  /** Host facts discovered while resolving assets. */
  readonly assetDiagnostics: readonly AssetDiagnostic[];
  /** Host facts discovered while resolving imports; shown in the fixable group. */
  readonly importDiagnostics: readonly ImportDiagnostic[];
  /**
   * `(path, form)` to a webview URI resolved after the discovery render, or, for an SVG, the image the
   * core's `prepareSvg` rebuilt (a data URL with its size). The original SVG URI is never sent.
   */
  readonly assets: Record<string, string | ImageAsset>;
  /** False on discovery render, true after the one permitted asset round trip. */
  readonly assetsResolved: boolean;
  readonly fonts: Record<string, FontResolution>;
  readonly fontsResolved: boolean;
  readonly canvas: { readonly width: number; readonly height: number };
  readonly fitToPanel: boolean;
  /**
   * Pseudo-classes drawn as active on every element, e.g. `['hover']`.
   * Empty until Step 7 adds the toggles.
   */
  readonly activeStates: readonly string[];
  /**
   * Pseudo-class states keyed by USS selector. The key format is settled; only
   * the selector input UX remains undecided. Always `{}` in this version.
   *
   * Required, not optional, on purpose: the caller has to write the empty
   * object, so anyone reading this asks why it is empty. See AGENTS.md,
   * ponytail exception 1. Do not make this optional and do not delete it.
   */
  readonly states: Record<string, readonly string[]>;
}

export interface ImportReference {
  readonly url: string;
  readonly from: string | null;
}

export interface ResolvedImport extends ImportReference {
  readonly text: string;
}

export function importKey(url: string, from: string | null): string {
  return JSON.stringify([url, from]);
}

export type AssetForm = 'url' | 'resource';

export interface AssetReference {
  readonly path: string;
  readonly form: AssetForm;
}

export function assetKey(path: string, form: AssetForm): string {
  return JSON.stringify([path, form]);
}

export interface FontFaceInfo {
  readonly pointSize: number;
  readonly ascentLine: number;
  readonly descentLine: number;
  readonly lineHeight?: number;
}

export interface FontResolution {
  readonly uri: string;
  readonly family: string;
  readonly path?: string;
  readonly faceInfo?: FontFaceInfo;
}

export interface AssetDiagnostic {
  readonly source: 'host';
  readonly kind: 'guid-index' | 'guid-index-skipped' | 'asset-path-stale' | 'guid-unresolved' | 'package-cache-skipped' | 'resource-ambiguous' | 'resource-unresolved' | 'resource-unsupported' | 'svg-refused' | 'font-unresolved' | 'font-unsupported' | 'font-load-failed';
  readonly message: string;
  readonly reason?: undefined;
  /** Failed path this explains. No path means panel-wide host information. */
  readonly path?: string;
  /** With `path`: the reference form it explains, where one form fails and another may not (svg-refused). */
  readonly form?: AssetForm;
}

export function assetDiagnostic(
  kind: AssetDiagnostic['kind'],
  message: string,
  path?: string,
  form?: AssetForm,
): AssetDiagnostic {
  return { source: 'host', kind, message, ...(path === undefined ? {} : { path }), ...(form === undefined ? {} : { form }) };
}

export interface ImportDiagnostic {
  readonly source: 'host';
  readonly kind: 'import-base-ambiguous';
  readonly message: string;
  readonly reason?: undefined;
  /** Parent URL whose disk path could not be chosen safely. */
  readonly path: string;
}

export type HostDiagnostic = AssetDiagnostic | ImportDiagnostic;

/** Host to webview: a refresh failed before a render request could be built. */
export interface RenderFailure {
  readonly type: 'render-error';
  readonly message: string;
}

/** Webview to host. */
export interface ReadyNotice {
  readonly type: 'ready';
}

/** Webview to host: asset and font references the render asked for and did not have. */
export interface ResourceMisses {
  readonly type: 'resource-misses';
  readonly assets: readonly AssetReference[];
  readonly fonts: readonly AssetReference[];
}

export interface CanvasSettings {
  readonly type: 'canvas-settings';
  readonly canvas: { readonly width: number; readonly height: number };
  readonly fitToPanel: boolean;
}

export interface ActiveStates {
  readonly type: 'active-states';
  readonly activeStates: readonly string[];
}

export interface ThemeSettings {
  readonly type: 'theme-settings';
  readonly theme: RenderRequest['theme'];
}

/** Webview to host: reveal a core source offset without changing the document. */
export interface Reveal {
  readonly type: 'reveal';
  /** Null identifies the previewed UXML; other URLs must be resolved imports. */
  readonly url: string | null;
  readonly offset: number;
}

export type HostMessage = RenderRequest | RenderFailure;
export type WebviewMessage = ReadyNotice | ResourceMisses | CanvasSettings | ActiveStates | ThemeSettings | Reveal;
