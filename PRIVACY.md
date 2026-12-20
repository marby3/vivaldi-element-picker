# Privacy Policy — Element Picker

Last updated: 2026-12-21

Element Picker does not collect, transmit, sell, or share any personal
data. There is no developer server, no analytics, and no tracking.

## What is stored, and where

- **Blocking rules** (site domain + CSS selector, optional network-blocking
  designation, enabled/disabled state) and **paused sites** are stored in
  the browser's extension storage (`chrome.storage`). If browser sync is
  enabled, the browser vendor syncs this data between your own devices
  under its own privacy policy. The developer never receives it.
- To hide elements before first paint, the selectors for the current site
  are mirrored into that site's `localStorage`. Selector strings only —
  no page content, no identifiers. Sites you visit can read this mirror.
- **Import/export** reads and writes files only when you explicitly use
  those buttons. Exported files stay wherever you save them.

## Network requests

The extension makes no network requests of its own in the store build.
Optional network blocking uses the browser's declarativeNetRequest API
locally; no request data leaves the device.

## Permissions

- Host access to all sites: required to hide the elements you pick on any
  site and to apply rules before rendering. Page content is processed
  locally only to generate a selector for the element you selected.
- See the store listing's permission justifications for details.

## Contact

https://github.com/marby3/vivaldi-element-picker/issues
