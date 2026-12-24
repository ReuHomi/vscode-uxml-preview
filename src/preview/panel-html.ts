import { contentSecurityPolicy, nonce } from './csp';

/**
 * Purpose:  the whole page of the preview panel. webview/main.ts finds its elements by the ids here.
 * Ensures:  a new nonce for each call, so call it once per panel.
 */
export function previewHtml(cspSource: string, scriptUri: string): string {
  const token = nonce();
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(cspSource, token)}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>UXML Preview</title>
  <style>
    body {
      height: 100vh;
      margin: 0;
      overflow: hidden;
      display: grid;
      grid-template-rows: auto minmax(0, 1fr);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
    }
    #control-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 12px;
      padding: 6px 10px;
      background: var(--vscode-editor-background);
      border-bottom: 1px solid var(--vscode-panel-border);
      z-index: 2;
    }
    #control-bar .control-group {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0;
      padding: 0;
      border: 0;
      flex: 0 0 auto;
    }
    #control-bar .control-group + .control-group {
      padding-left: 12px;
      border-left: 1px solid var(--vscode-panel-border);
    }
    #control-bar label { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
    #control-bar input[type="number"] {
      box-sizing: border-box;
      width: 5rem;
      height: 26px;
      padding: 2px 5px;
      color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border);
      appearance: textfield;
    }
    #control-bar input[type="number"]::-webkit-inner-spin-button,
    #control-bar input[type="number"]::-webkit-outer-spin-button { margin: 0; appearance: none; }
    #control-bar button {
      padding: 3px 7px;
      color: var(--vscode-button-secondaryForeground);
      background: var(--vscode-button-secondaryBackground);
      border: 1px solid var(--vscode-panel-border);
      cursor: pointer;
    }
    #control-bar button:hover { background: var(--vscode-button-secondaryHoverBackground); }
    #control-bar button.active {
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
    }
    #control-bar button.active:hover { background: var(--vscode-button-hoverBackground); }
    #control-bar input[type="checkbox"] {
      appearance: none;
      display: grid;
      place-content: center;
      width: 14px;
      height: 14px;
      margin: 0;
      color: var(--vscode-checkbox-foreground);
      background: var(--vscode-checkbox-background);
      border: 1px solid var(--vscode-checkbox-border);
    }
    #control-bar input[type="checkbox"]::before { content: "✓"; visibility: hidden; }
    #control-bar input[type="checkbox"]:checked::before { visibility: visible; }
    #state-controls input:checked + span { color: var(--vscode-textLink-foreground); }
    #canvas-size { margin-left: auto; padding: 3px 7px; color: var(--vscode-descriptionForeground); white-space: nowrap; }
    #control-bar select {
      color: var(--vscode-dropdown-foreground);
      background: var(--vscode-dropdown-background);
      border: 1px solid var(--vscode-dropdown-border);
      padding: 3px;
    }
    :where(input, button, select, summary):focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 2px;
    }
    #preview-viewport {
      min-width: 0;
      min-height: 0;
      position: relative;
      overflow: hidden;
      background: var(--vscode-input-background);
    }
    #preview-scroll { position: absolute; inset: 0; overflow: auto; }
    #preview {
      background-color: var(--vscode-editor-background);
      background-image:
        linear-gradient(45deg, color-mix(in srgb, var(--vscode-panel-border) 25%, var(--vscode-editor-background)) 25%, transparent 25%, transparent 75%, color-mix(in srgb, var(--vscode-panel-border) 25%, var(--vscode-editor-background)) 75%),
        linear-gradient(45deg, color-mix(in srgb, var(--vscode-panel-border) 25%, var(--vscode-editor-background)) 25%, transparent 25%, transparent 75%, color-mix(in srgb, var(--vscode-panel-border) 25%, var(--vscode-editor-background)) 75%);
      background-position: 0 0, 16px 16px;
      background-size: 32px 32px;
      box-shadow: inset 0 0 0 1px var(--vscode-panel-border);
    }
    /* VS Code high-contrast themes need explicit edges, not deliberately low-contrast texture. */
    body.vscode-high-contrast #preview,
    body.vscode-high-contrast-light #preview {
      background-image: none;
      box-shadow: inset 0 0 0 2px var(--vscode-contrastBorder);
    }
    #preview[data-theme="runtime"] {
      background-color: white;
      background-image: conic-gradient(rgb(204, 204, 204) 25%, white 0 50%, rgb(204, 204, 204) 0 75%, white 0);
      background-position: 0 0;
      background-size: 16px 16px;
    }
    #warning-panel {
      position: fixed;
      right: 0;
      bottom: 0;
      left: 0;
      max-height: 30vh;
      overflow: auto;
      overflow-x: hidden;
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      border-top: 1px solid var(--vscode-panel-border);
    }
    #warning-panel summary {
      padding: 6px 10px;
      cursor: pointer;
      list-style: none;
      overflow-wrap: anywhere;
    }
    #warning-panel summary::-webkit-details-marker { display: none; }
    #warning-panel summary::before {
      content: "▸";
      display: inline-block;
      width: 1.2em;
      color: var(--vscode-descriptionForeground);
    }
    #warning-panel details[open] > summary::before { content: "▾"; }
    #warnings [data-group] { padding: 0 10px 6px; }
    #warnings [data-group="A"] > summary { color: var(--vscode-editorWarning-foreground); }
    #warnings ul { margin: 0; padding-left: 2em; }
    #warnings li { margin: 4px 0; overflow-wrap: anywhere; }
    #warnings [data-project-root-note] {
      margin: 0;
      padding: 6px 10px;
      color: var(--vscode-descriptionForeground);
    }
    #warnings [data-layout-notice] {
      margin: 0;
      padding: 6px 10px;
      color: var(--vscode-editorWarning-foreground);
    }
    #warnings [data-reveal] {
      padding: 0;
      border: 0;
      color: var(--vscode-textLink-foreground);
      background: transparent;
      font: inherit;
      text-decoration: underline;
      cursor: pointer;
    }
    .host-context {
      margin-top: 3px;
      padding-left: 8px;
      color: var(--vscode-descriptionForeground);
      border-left: 2px solid var(--vscode-panel-border);
    }
    .render-error { color: var(--vscode-editorError-foreground); }
    a { color: var(--vscode-textLink-foreground); }
    .uxml-unsupported-control {
      outline: 2px dashed var(--vscode-editorWarning-foreground);
      outline-offset: -2px;
    }
    .uxml-unsupported-control[data-uxml-unsupported-count]::after {
      content: attr(data-uxml-unsupported-count);
      position: absolute;
      top: 0;
      right: 0;
      padding: 0 4px;
      background: var(--vscode-editorWarning-foreground);
      color: var(--vscode-editor-background);
    }
  </style>
</head>
<body>
  <header id="control-bar" aria-label="Preview controls">
    <div id="size-inputs" class="control-group">
      <label>Width <input id="canvas-width" type="number" min="1" step="1"></label>
      <label>Height <input id="canvas-height" type="number" min="1" step="1"></label>
    </div>
    <fieldset class="control-group" aria-label="Canvas presets">
      <button type="button" data-width="1920" data-height="1080">1920×1080</button>
      <button type="button" data-width="1280" data-height="720">1280×720</button>
      <button type="button" data-width="800" data-height="600">800×600</button>
    </fieldset>
    <label class="control-group"><input id="fit-to-panel" type="checkbox"> Fit to panel</label>
    <label class="control-group">Theme <select id="preview-theme">
      <option value="runtime">Game screen</option>
      <option value="editor">Editor screen</option>
    </select></label>
    <fieldset id="state-controls" class="control-group" aria-label="Active pseudo-class states">
      <label><input name="active-state" type="checkbox" value="hover"><span>hover</span></label>
      <label><input name="active-state" type="checkbox" value="active"><span>active</span></label>
      <label><input name="active-state" type="checkbox" value="focus"><span>focus</span></label>
      <label><input name="active-state" type="checkbox" value="disabled"><span>disabled</span></label>
    </fieldset>
    <output id="canvas-size"></output>
  </header>
  <div id="preview-viewport"><div id="preview-scroll"><div id="preview"></div></div></div>
  <aside id="warning-panel" aria-label="UXML preview warnings">
    <div id="warnings"></div>
  </aside>
  <script type="module" nonce="${token}" src="${scriptUri}"></script>
</body>
</html>`;
}
