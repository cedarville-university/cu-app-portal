# My Apps short URLs

Show each saved launch alias as its configured full share URL below the existing published address on My Apps, with a per-app **Copy URL** button. Use the same `getLaunchShareUrl` policy as App Details, including the Fastly prefix when configured. Do not create aliases or change the existing owner/collaborator query scope.

- [x] Load the alias relation in the existing list query and render a small client component only when an alias exists.
- [x] Copy the full absolute short URL, announce success, and select the visible URL for manual copying if clipboard access fails. Keep long links readable on mobile.
- [x] Test configured prefixes, omitted aliases, per-row copying, and clipboard failure; verify the page with local browser fixtures on desktop/mobile, run the existing suite and production build, and commit with a release note.

Validation: 2,287 tests passed (14 existing skips), 10 focused My Apps tests passed, the production build passed, and the desktop/mobile browser test passed with real clipboard and manual-selection checks. Visual confirmation covered long URLs at 1440px and 390px without horizontal overflow. Code review identified an initially hidden status region; the empty region now stays available to assistive technology, and the browser test locates it before copying. The existing suite passed before the final layout refinement; focused tests, browser checks, and the build passed afterward.

This is a local implementation follow-up; no production migration or worker change is needed.
