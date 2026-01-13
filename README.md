# Extension Watchdog (Chrome)

This folder contains the Chrome MV3 build of Extension Watchdog. It mirrors the Firefox version and provides the same functionality in Chromium-based browsers.

## What it does

- Detects high-signal page changes that may be caused by extensions
- Lists installed extensions and their permissions
- Attributes detected changes to extensions when possible
- Provides alerts, filters, exports, and retention controls

## Load in Chrome

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Select chrome extension watchdog folder: `./`

## Permissions

- `management` - list installed extensions and their permissions
- `storage` - store alerts locally
- `<all_urls>` (host permissions) - observe page changes on visited sites

## Notes

- Content scripts do not run on `chrome://` pages, the Chrome Web Store, or extension pages.
- Attribution is only possible when extension-origin URLs (for example, `chrome-extension://...`) are detected.

## License

CC BY-ND 4.0. See `../LICENSE`.
