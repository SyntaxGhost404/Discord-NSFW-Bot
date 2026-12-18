# Cosplay Viewer

A mobile and desktop viewer for hentai-cosplay-xxx.com, served by a Cloudflare
Worker with static assets. The browser asks for age confirmation before it
requests any listings, details or media. Local storage remembers the answer
when available. The gate is an age prompt. Anyone with the deployed address
can reach the site.

## Using the viewer

- Browse the eleven album and video orders. The download, like and bookmark
  rankings also support daily, weekly, monthly and yearly ranges. The grid
  loads the next page as you approach it. A Load more button takes over if
  intersection observers are unavailable.
- Search album names. Closing search returns to the previous ranking.
  The viewer hides unreliable totals on searches that return a few items
  per page and stops when the source keeps returning the same items.
- Open an album for a continuous list of original photos in story order.
  Tap a photo for full screen. Swipe sideways to turn pages, pinch or
  double tap to zoom, drag to pan and swipe vertically to close. A mouse can
  drag or scroll between photos. Ctrl and the wheel zoom the image.
- Use the arrow keys and Escape in the photo viewer. Back and Forward work
  through the sort picker, album and photo. Closing a photo returns focus to
  that photo. Opening a direct detail link skips the feed until you return.
- Video pages expose the source stream for external players. Copy stream
  link is available on browsers with clipboard access.
- Use the bookmark to the right of Sort on Home to open Saved. The same
  grid, search, sort sheet and paging controls work with local items.
  Filter by Albums or Videos and order by time saved or title.
- On an album or video page, Copy link copies the viewer address. A check
  means the copy succeeded. A cross means clipboard access failed. The
  bookmark fills when saved and returns to an outline when removed. Both
  controls respect reduced motion.
- The app supports reduced motion, landscape screens, device safe areas and
  installation from the browser's home screen menu.

## Saved items

`/saved` lists the current browser's bookmarks, newest first. Search,
sort and the media filter are part of the URL. The collection stays in
local storage on this site and updates across tabs on the same device.
Other browsers, profiles and hostnames keep separate collections. Clearing
site data removes the bookmarks.

Each `cosplay-viewer:saved:<kind>/<slug>` entry contains a title, original
cover URL when available, publication date when known and a save timestamp.
Direct links can use the first original photo or the original video poster.
The saved date appears on the card. Opening it uses the normal detail API,
so signed streams and entire albums stay out of storage. Blocked or full
storage produces an error icon and leaves the previous save state intact.

## Original media

Covers and posters use the original CDN path. Both cover fields point to
the same original so existing clients can use the API. There are no smaller
image candidates, resizing services, re-encodes or thumbnail retries. The
grid crops its preview visually. Album photos and the viewer show the whole
image.

Albums over 100 photos keep one focusable place for each photo. The app
mounts full-resolution images near the viewport and releases distant image
elements while retaining the measured aspect ratios. The lightbox keeps the
current photo and its two neighbors.

Video pages use the highest declared source by image size, then bitrate
and frame rate when known. Native HLS players get the highest complete
rendition of a readable simple master. If a playlist cannot be inspected
or depends on separate audio, subtitles or session tags, the native player
receives the original playlist and manages its own rendition choice.
Browsers without native HLS can use the locally served hls.js player when
Media Source, compatible codecs and CDN cross-origin access are available.
It selects the highest playable level before loading fragments and disables
bandwidth, frame rate and viewport based downscaling. An unavailable stream
offers a retry and the original link.

The Worker never relays or transcodes the media. Availability and native
adaptive selection ultimately depend on the source CDN and the browser.
A successful metadata request alone cannot verify playback on a device.

## Request flow

Workers static assets serve `public/`. Unknown page routes load
`index.html`. The `run_worker_first` rule sends only `/api/*` through
`src/worker.js`. The browser renders plain data with DOM nodes. Source HTML
and source scripts never enter the page.

| Browser request | Page the Worker reads | Result |
| --- | --- | --- |
| `GET /api/feed?sort=recent&page=1` | `/search/` or the selected ranking in `src/source.js` | Main list, original covers and pagination |
| `GET /api/search?q=...&page=1` | `/search/keyword/<encoded query>/` | Matching albums and result state |
| `GET /api/album/<slug>` | `/story/<slug>/` | One folder and the ordered, unique original filenames |
| `GET /api/album-date/<slug>` | `/image/<slug>/` | Publication day for an album opened without a date |
| `GET /api/video/<slug>` | `/video/<slug>/` | Title, original poster and HLS address |

- The default listing page has no page suffix. Later pages append
  `/page/<n>/`. Ranked downloads, likes and bookmarks accept `range` values
  of `day`, `week`, `month` or `year`. The client and Worker share Unicode
  search normalization.
- `src/parse.js` isolates the main list from sidebar lists. The album parser
  stays inside the AMP story and its image folder. The video parser prefers
  the site's main player. Only known hosts and media paths are accepted.
- Albums reuse the date from the feed or Saved. For direct links and older
  bookmarks missing a date, the viewer requests it alongside the photos.
  The Worker reads `datePublished` from the matching JSON-LD `BlogPosting`
  and keeps the source site's calendar day. Image folders can predate
  publication. If the lookup fails, photos still load. A successful lookup
  fills in the bookmark without changing its save time.
- The Worker allows three same-site redirects, limits decoded HTML to 8 MiB
  and shares one deadline across all attempts. Keyword searches have 14
  seconds and other pages have nine seconds. The Worker can retry one
  broken connection or temporary gateway failure. It leaves blocks, rate
  limits and responses with a retry delay alone.
- The browser retains up to 80 recent metadata requests, shares concurrent
  requests and honors the remaining cache lifetime. Typical lifetimes are
  two minutes for listings, a day for successful albums, ten minutes for
  ordinary video metadata and one minute for missing details. Signed video
  addresses bypass storage. An explicit retry asks for a fresh page.
- Worker static asset headers restrict scripts and styles to this site.
  The browser requests media directly from the source CDNs without sending
  a referrer. The local HLS library uses its own same-origin worker.

## Recovery

The viewer distinguishes empty results, missing pages, repeated pages,
connection failures, upstream refusals and unrecognized markup. It retries
interrupted requests when the browser comes online. A failed cover gets one
fresh attempt using the original URL. An outage banner can retry the failed
images in place. Tap an individual failed photo to try it again, or follow
Open original to the same file on the source CDN.

If the source changes its HTML, inspect `Unreadable list page` or
`Unreadable page` events in the Worker logs and update `src/parse.js` with
a corresponding fixture. The source can also deny individual CDN requests
even while the metadata endpoints are healthy.

## Development and testing

Use Node.js 22.12 or later. CI uses Node 24 and Ubuntu 24.04. Wrangler runs
`npm run build` to bundle the frontend into a single module in
`public/vendor/`. The pinned HLS player, worker and license remain separate.
All generated files stay out of Git. If a deployment or interrupted network
request prevents the app from starting, the page offers a reload link that
preserves the current URL and query.

```sh
npm ci
npm run validate
npx playwright install --with-deps chromium firefox webkit
npm run test:browser
npm run dev
```

`npm run validate` runs the repository's static checks and Vitest suites in
workerd. Browser tests run the real frontend, Worker and parser on fixture
HTML, including a 1,626-photo story. They intercept remote resources.
To verify real multivariant HLS decoding, install Chrome and FFmpeg and run
`TEST_HLS=1 npm run test:browser -- chromium`. It generates a four-second
test pattern, checks the decoded dimensions on a phone-sized viewport and
fails on any lower rendition request. It then forces a high-stream outage
and verifies that a retry restores the same full resolution.

With the local server running, `npm run smoke` compares packaged files by
SHA-256, checks six entry routes, response headers and API errors. Ordinary
tests use no live content. For a live preview, authenticate Wrangler and run
`npx wrangler dev --remote`, then `npm run smoke -- http://127.0.0.1:8787 --live`
from another shell. The optional `scripts/source-check.mjs` remote dev entry
can also inspect the upstream playlist structure at `/api/check`. Production
uses only `src/worker.js`.

## Deployment

```sh
npm ci
npm run validate
npx wrangler login
npm run deploy
```

Wrangler publishes `cosplay-viewer` on the account's workers.dev subdomain.
The running app needs no runtime credentials. For unattended publishing,
provide `CLOUDFLARE_API_TOKEN` only to the deployment process. When multiple
accounts are available, specify `CLOUDFLARE_ACCOUNT_ID`. Never place either
value in browser code.

Run `npm run smoke -- https://cosplay-viewer.<subdomain>.workers.dev`
with the published address to verify the release. The remote check includes
all eleven feed orders, search, pagination, a weekly ranking and sample
album and video metadata. Direct CDN HEAD results are reported separately. With Chrome installed,
`node scripts/live-browser.mjs <viewer-url>` opens the published feed,
a sample album and a video in a fresh browser session. It reports response
status codes and decoded dimensions without recording the media.

## Design notes

- **Continuous curvature.** Every container, card, button, chip, sheet,
  badge, and photo uses a short circular arc eased into each
  straight edge by curves, so the curvature changes gradually instead of
  jumping where the edge meets the corner (smoothing 0.6). Browsers that
  support `corner-shape: squircle` draw them natively, with the radius scaled
  by 1.75 so both kinds look the same (measured in Chromium). Elsewhere, each
  element gets the same shape as a clip path that follows its size. The math
  is in `public/js/squircle-path.js`.
- **Color.** A true black background, neutral gray surfaces a few steps
  apart, white for primary actions, and one green accent for focus and
  selection. No shadows, glows, blur, or floating layers.
- **Type and icons.** The system font, inline SVG icons drawn for this app,
  and short labels.

## License

The viewer uses the [MIT license](LICENSE). The packaged hls.js player is
Apache-2.0 licensed. Its license ships at `/vendor/hls.LICENSE.txt`.
