# Native mobile website preview — qualification-only candidate

Root cause: Desktop renders the artifact metadata from the successful
`phoenix_canvas` or `phoenix_website_preview` tool result. The old Android
projection omitted native HTML MIME types and executable artifacts; a generic
HTML file was opened as text. This change places a content-addressed HTML
receipt in the same authorized session and uses the existing signed attachment
read transport. Each read revalidates the exact visible result, correlated call,
MIME, outcome and checksum; it never accepts arbitrary paths or URLs. Only
bounded receipt metadata crosses the polling channel. The HTML transfer uses
standard `text/html` MIME with the native artifact MIME retained as presentation
metadata. A single verified chunk cache is bounded to 16 MiB and expires after
30 seconds of inactivity or is discarded on completion, session switch or
visibility loss. No new pairing permission is added.

Android displays the page in an in-app private viewer, preserving embedded
raster pictures and inline CSS. The original HTML is still downloadable or
shareable by explicit user action. A restrictive policy is placed before authored
markup; JavaScript, file/content access, network, storage, frames, forms, external
navigation and Android bridges are disabled. The viewer is cleared when it
closes, the conversation changes, media access or the website receipt disappears from the current visible snapshot, or the Activity pauses.
The opening action rejects empty or over-16-MiB HTML receipts before queuing
any transfer; explicitly requested downloads and sharing retain the existing
32-MiB attachment limit. The actual dialog window receives FLAG_SECURE before
showing unless the user enabled screenshots; emulator tests must verify both
privacy states and dismissal on permission loss.

This is a static page preview, not interactive Desktop Canvas parity. JavaScript
calculators, scripted navigation, generated forms and other interactive Canvas
behavior may be inert. An actual synthetic Android emulator rendered the signed 0.30 APK after
upgrading 0.29 in a disposable QA user while preserving the original synthetic
device identity (one pairing, continued signed session reads). No physical-phone
installation or production publication has been performed.

## Next increment: interactive parity

1. Qualify static visuals in the real Android emulator with a real public
   synthetic website result: signed same-session read, embedded image, CSS,
   responsive layout, scrolling, download/share, and no raw HTML. Exercise
   hidden/foreign/expired permissions and large chunk transfers. Assert no
   network, file or content URI, frame, form submission or external intent.
2. Implement a separately reviewed explicitly interactive private renderer
   for validated native artifacts only. JS may run only in an isolated,
   nonpersistent sandbox with no Android bridge, cookies, local storage,
   service worker, downloads, file/content access, permissions, external
   navigation, external fonts/images/scripts/frames/forms/connects or shared
   authenticated origins. Use a distinct origin per artifact/instance and
   strict CSP, any intentional data bridge must be separately authorized.
3. Prove local JS controls and embedded assets work while hostile fixture
   attempts fail, including external connections, URI intents, file access,
   clipboard/permissions, storage across reopen, form posts, popups, iframes,
   script flooding and renderer crash/cancellation. If WebView cannot provide
   these protections, keep static preview and use native declarative controls
   instead. No credential, permission, tool or model execution via HTML.
4. Only after visual qualification, build/sign the versioned Android artifact,
   verify updating preserves pairing and establish exact MAIN/STABLE/Desktop
   parity. Do not claim interactivity or physical-phone success without
   evidence.

## Qualification evidence, 2027-01-01

- 28 focused Host tests and the Java attachment/locale probes passed.
- Full Android SDK 35 compilation and v3 signature verification passed.
- VersionCode 30 / versionName 0.30 APK SHA-256 is
  99401383de735a3662a0959dc3ce8ed884e043ed2481d837fbd2e1b6f8fbf886.
- The exact official signer remained
  601fbb51b7e49cc1ce4c2e0a6c05af58da933aecfa424410c061c72ee64b67a6.
- Actual 0.29 → 0.30 upgrade retained one synthetic pairing and continued
  authenticated reads with the same device. The WebView rendered the real
  CSS and embedded raster from the fixture artifact, not source text.
- The actual dialog window had SECURE before the user enabled test captures.
  After enabling the existing screenshot option, the screenshot was captured:
  FC136D430D902BFA7C6B8227F97FC3B01EBEFE46FC1CFCE5D937E61B6FFD905D.
- Script canary remained blocked, tapping the synthetic external link did not
  navigate, and the loopback external network canary recorded zero connections.
- Download/share controls were present; their live action and the permission/
  visibility-loss dialog dismissal exercise remain pending. The 6-GiB
  free-memory guard stopped the emulator before those optional actions;
  existing export transport was not replaced. No physical phone was used.