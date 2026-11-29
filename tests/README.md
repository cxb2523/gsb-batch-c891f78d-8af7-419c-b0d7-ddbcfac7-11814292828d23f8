# Neovid source-switch flow tests

Browser-based verification for the reliable "switch source" flow. No build step
or dependencies are required: each page loads the real `../script.js` against a
minimal in-page DOM and reports assertions directly on the page (the document
title becomes `ALL PASS n` / `FAILED n`, suitable for headless runs).

## Pages

- `switch-flow-test.html` — 51 assertions covering:
  - storage keys, the 30-item cap and export file name/format unchanged
  - two URL entries sharing one title but having different addresses: progress
    is written back and resumed strictly by video address
  - async race protection: rapid consecutive plays keep only the latest
    request's `loadedmetadata`/`timeupdate` handlers; stale callbacks can never
    seek the playhead back or write progress onto the wrong entry
  - local video + local subtitle switching: previous `blob:` URLs are revoked,
    local progress is keyed by blob address, local entries prompt reselection
    while URL entries keep their original click behavior
  - export/import round-trip with the original six-field item schema
  - "Resume Last" URL/local behavior and `pagehide` progress flushing
- `invalid-import-test.html` — malformed (`?kind=syntax`, default) and
  schema-invalid (`?kind=schema`) import files are rejected with the original
  alert and leave stored data untouched. One case per page load, because the
  application itself resets the file input after handling a selection (a second
  programmatic selection in one page would not mirror real user behavior).

## Running

Open either file directly in a browser, or run headless:

```
chrome --headless=new --disable-gpu --virtual-time-budget=20000 \
  --dump-dom tests/switch-flow-test.html
```

Use a separate `--user-data-dir` per concurrent headless launch to avoid
profile-lock contention.
