# Changelog

## Unreleased

### Changed

- An SVG over 1 MiB is now refused before the file is read. The panel already gets the
  file size when it resolves the asset, so no extra call is made. The check after the read
  stays, because the file can grow between the two steps.

## 0.6.0 - 2026-12-13

### Changed

- An SVG asset now goes through the core's `prepareSvg` (`uxml-preview/svg`) before the
  preview draws it. The webview receives the rebuilt image, never the original file. An SVG
  outside the core's permitted static subset is drawn as a placeholder and listed under
  Coverage notes with the core's reason and detail. Only `.svg` files are read; a file over
  1 MiB is rejected before decoding.

- Handle the core's new warning kind `uss-differs-from-css` (the `:root` notice). Its reason,
  `matches-unity`, already puts it under Notes; the kind alone is grouped with version notes.
  This needs `uxml-preview@^0.9.0`.
- Upgrade to `uxml-preview@^0.9.0`, which uses Unity 6.7 as the reference.

## 0.5.0 - 2026-11-19

### Changed

- New Marketplace icon (256 x 256) and gallery banner color, and an animated
  overview in the README. The animation is served from the repository, not
  packaged into the extension.
- Upgrade to `uxml-preview@^0.8.0`, which reads Unity Text Core font assets.
- Resolve `-unity-font-definition` from the Unity project. A Text Core font asset
  is read through `uxml-preview` 0.8.0: its source font and FaceInfo are loaded
  in the preview. A TextMeshPro asset is reported in the diagnostics panel, not
  read; a `.ttc` source font is reported too, because the browser loads only its
  first face. A font asset the core does not recognize is reported with the
  core's value and the `m_Script` and `m_Version` it saw.
- Count coverage notes separately from fixable issues, name the group
  `Coverage notes`, and use the singular form for a single note.
- Resolve assets from the configured project root when it is set, then the
  detected Unity project root, then the workspace folder, and say in the
  diagnostics panel which root is in use.

## 0.4.0 - 2026-10-22

### Changed

- Upgrade to `uxml-preview@^0.7.1` to align painted and measured fonts, correcting host-font inheritance that made text disagree with its layout box.
- Use `uxml-preview@^0.7.0`, which renders 15 control types and defaults to Unity's runtime theme.
- Add `uxmlPreview.theme` (`runtime` by default, or `editor`) and a toolbar choice
  between Game screen and Editor screen. The selection reflects the core's actual rendered theme.
- Show a white/gray transparency checkerboard behind runtime previews so dark text stays legible.
- Explain the new default once per user on their first preview, with an action to use the editor theme.
- Show `font-fallback` warnings under Renderer differences from Unity, count them as issues,
  and show the layout notice when the core reports `affectsLayout: true`.
- Keep unknown warning reasons and rich-text `not-rendered` warnings in their existing kind-based groups.
- Update obsolete diagnostic test inputs without changing their assertions.

### Known limitations

- Project font resolution is not implemented. Core font diagnostics remain visible.
- TextField has no caret or selection display; RepeatButton is plain text; scrollbars are not drawn.
- F5 visual checks and Marketplace/Open VSX publication remain manual.

## 0.3.1 - 2026-10-15

### Changed

- Upgrade the renderer dependency to `uxml-preview@^0.5.1`.
- Associate unresolved paths with the core's structured warning subjects.
- Group `not-uss` and `invalid-value` warnings as fixable and show the core's
  replacement names. Show `matches-unity` warnings under Notes without counting
  them as issues; unknown reasons keep their existing kind-based group.
- Show the core's layout notice when an unrendered property affects layout.
- Let diagnostics reveal their source offset in the entry UXML or an
  unambiguous imported stylesheet. Template diagnostics remain plain text.
- Prefetch template dependencies up to the core's `TEMPLATE_DEPTH_LIMIT`.
- Run webview tests on Node 20 as well as the full verification on Node 22.

## 0.3.0 - 2026-08-26

### Known limitations

- Template slots are not composed. Slot children stay omitted and an explicit
  diagnostic lists the definitions and children involved.
- `style` in `AttributeOverrides` is ignored to match Unity 6000.0.40f1 and is
  reported as `override-style-ignored`.
- Packages under `Library/PackageCache` are not searched.

### Added

- Upgrade the renderer dependency to `uxml-preview@^0.5.0`.
- Compose `Template` and `Instance`, including nesting, template-local
  stylesheets, non-style overrides, and cycle/depth guards.
- Rebuild the resolved file graph after entry, template UXML, or template-local
  stylesheet changes, then watch the newly resolved paths.
- Add and exhaustively classify nine core diagnostics:
  `template-src-unresolved`, `template-not-declared`, `template-cycle`,
  `template-depth-exceeded`, `override-target-missing`,
  `duplicate-name-in-tree`, `package-path-not-searched`,
  `template-slot-unsupported`, and `override-style-ignored`.
- Show a diagnostic's source document when the core provides it; diagnostics
  without provenance remain unlabeled.

### External sample results

- The only template-bearing document in the 14-file sample expanded all 15
  instances. Its 31 template fallback diagnostic lines (one declaration, 15
  instances, and 15 overrides) fell to zero; one `duplicate-name-in-tree`
  diagnostic became newly visible and is counted separately.
- All 14 documents still produced a render tree. This is structural test-DOM
  evidence, not Unity/browser pixel equality.

## 0.2.0 - 2026-08-15

### Changed

- Nested relative `@import` rules now resolve against the stylesheet that
  contains them.
- `resource()` image references now resolve from Resources folders anywhere
  under the project's Assets directory, with or without a file extension.
- Unity asset paths now accept `/Assets`, `/Packages`, and
  `project://database/Packages` forms.
- Asset diagnostics now report what was searched and how many Resources
  folders were checked instead of guessing why a reference was missing.

### External sample results

- Across 14 real-world documents, unresolved import problems fell from 27 to
  1, and failures among asset references that were already evaluated fell from
  10 to 3.
- Fixing nested imports caused 419 `resource()` references inside previously
  unread stylesheets to be evaluated for the first time. All 419 now resolve;
  they were not failures counted before this release.

## 0.1.0 - 2026-08-10

### Added

- Preview `.uxml` documents and their referenced USS stylesheets inside VS Code.
- Refresh the preview when the document or a resolved imported stylesheet is saved.
- Choose a fixed canvas size, use common size presets, or fit the layout to the
  preview panel.
- Apply `hover`, `active`, `focus`, and `disabled` states to every element from
  the control bar.
- Resolve relative and Unity project asset paths, including percent-encoded
  paths, `Assets`, `Packages`, and GUID fallback for moved assets.
- Group diagnostics by whether the reader can fix the document, wait for
  renderer support, or account for a known difference from Unity.
- Mark unsupported controls in the preview instead of silently hiding them.
- Open a preview from the editor title, Explorer context menu, or
  `Ctrl+Shift+V` (`Cmd+Shift+V` on macOS).
- Follow VS Code light, dark, and high-contrast themes.
- Provide English and Korean READMEs and an English browser manual.

### Supported scope

- Renders `VisualElement`, `Label`, `Button`, `Image`, and `ScrollView`.
- Other controls render as plain fallback boxes with diagnostics.

### Known limitations

- `Template` and `Instance` are not composed.
- Nested relative `@import` paths cannot use the importing stylesheet as their
  base yet.
- Asset URLs in inline `style` attributes can retain XML entities.
- Packages under `Library/PackageCache` are not searched.
- Text metrics, wrapping-container height, and main-axis percentages under an
  unsized parent can differ from Unity; the diagnostics panel identifies these
  renderer differences.
