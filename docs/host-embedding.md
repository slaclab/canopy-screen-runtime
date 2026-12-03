---
icon: lucide/app-window
---

# Embedding the viewer in a host shell

The workspace (`/embed/`) can run as a tile of a host page, a _host shell_
that frames it in an iframe and draws the tile's header bar itself. This page
describes what the viewer expects from such a host and every message the two
exchange. Message names carry a `canopy-host-` prefix. The viewer still
accepts the host-to-viewer messages under their old `osprey-` names
(`osprey-header-action`, `osprey-navigate`, `osprey-navigate-probe`) in 0.1.x;
those names are deprecated and removed in 0.2.0.

## Being embedded

The viewer is **host-embedded** when both hold:

- it runs in a frame (`window.parent !== window`), and
- its URL carries `?embedded=true`.

The answer is latched for the life of the page. Since the viewer's own URL
writer drops `embedded`, a positive answer is also kept in sessionStorage
(scoped to the mount), so a reload inside the frame stays embedded. A
standalone tab never sees it.

When embedded, the viewer puts the class `embedded` on `<body>`, which a host
stylesheet may key on.

## What the host takes over

Embedding turns on four capabilities (`HostCapabilities` in
`apps/viewer/src/workspace/host/hostCapabilities.ts`). A standalone page has
none of them; a deployment can set its own through `HostCapabilitiesContext`.

| Capability          | Effect                                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `headerOwnedByHost` | The viewer draws no header row and no target badge; it contributes its header items to the host (below). Tool frames get `&hostbar=1` in their URL, so they report their actions instead of drawing them.    |
| `compactSidebar`    | The screen browser's header is one row (search, ⋯, collapse), with no Quick open or Collections button. The tree lists Pinned (only when non-empty), the ticked collections, Tools, Screens and Recent last. |
| `homeOnFirstOpen`   | A first visit opens the configured home screen, else the first screen of the tree, instead of the data browser.                                                                                              |
| `firstOpenHint`     | The tree ends in a hint while nothing is pinned or recent.                                                                                                                                                   |

## Messages

Every message goes to `window.parent` with `targetOrigin` set to the viewer's
own origin, and the viewer accepts a message only when its `source` is
`window.parent` and its `origin` equals its own. **A cross-origin host
receives nothing and cannot drive the viewer**: the host and the viewer must
be served from one origin.

### Header bar (host-embedded only)

**`canopy-host-header-contribution`** (viewer → host)

```json
{ "type": "canopy-host-header-contribution", "version": 1, "items": [ ... ] }
```

The whole list of items the host should render in the tile's bar, sent again
on every change; never a diff. An empty list is sent on `pagehide`, so a
reloading frame leaves no stale buttons. Each item has an `id`, a `kind` and
an optional numeric `priority` (higher survives a narrow tile):

| `kind`   | Fields                                                          |
| -------- | --------------------------------------------------------------- |
| `text`   | `text`                                                          |
| `button` | `label`, `title?`, `tone?` (`default` or `accent`), `disabled?` |
| `menu`   | `label?`, `items`: `{id, label, checked?, disabled?}`           |
| `nav`    | `items`: `{id, label, active?}`                                 |
| `search` | `placeholder?`, `value?`                                        |

The viewer sends at most 12 items, 12 entries per menu or nav and 120
characters per string, after dropping malformed items and repeated
`kind:id` pairs.

**`canopy-host-header-action`** (host → viewer)

```json
{ "type": "canopy-host-header-action", "id": "more", "value": "menu:reset-layout" }
```

A click in the bar: `id` is the item's id; a menu or nav pick carries the
chosen entry's id as `value`.

### Page ready (host-embedded only)

**`canopy-host-page-ready`** `{state: "ready" | "failed"}` (viewer → host)

```json
{ "type": "canopy-host-page-ready", "state": "ready" }
```

The first outcome of a page load, sent exactly once, so a host can end a
loading indicator it draws over the tile:

| `state`  | Sent when                                                                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `ready`  | The workspace has adopted its first screen listing: the tree can be drawn. A library without screens is `ready` too.   |
| `failed` | The first load of the listing failed, or the page could not start (a start-up step such as its fixture load rejected). |

Only the first outcome is reported. After `failed` the viewer keeps trying
to load the listing and draws the tree when it arrives, but sends nothing
more; after `ready`, later refreshes of the listing are silent. A reload of
the frame is a new page load and reports again. A missing or unreadable
`config.json` is not a failure: the viewer then starts on its built-in
defaults.

Which routes report:

| Route                        | Reports                                    |
| ---------------------------- | ------------------------------------------ |
| `/embed/…` (the workspace)   | `ready` or `failed`, as above              |
| `/s/…` (one screen, no tree) | Nothing, except `failed` on a failed start |
| Any route, not host-embedded | Nothing                                    |

A host should treat the frame's `load` event as the end of loading for a page
that never reports, and should not wait for this message without a time limit
of its own.

Until then the viewer shows its own loading states inside the frame: a 2 px
sweep bar on the frame's top edge from the first paint, on the tree's top
edge with "Loading screens" until the listing arrives, and on a screen's pane
from the click until that screen and its embedded screens have loaded.

#### Before the app has started

The page's first paint already has the theme it was asked for, so a frame
never flashes white on a dark host between its `load` event and the app's
first frame. A few lines of inline script in `index.html` decide it:

1. `?theme=<id>` names the theme: `light` and every `*-light` id are light,
   every other id is dark. An id the page has never heard of is therefore
   dark, not white.
2. Without an id the route's default holds: dark for the workspace, light
   for `/s/…`.

This is the rule the app applies once it renders, except for `themes` in
`config.json`, which has not arrived yet: an id that `themes` maps against its
own name changes mode when the app takes over.

The script sets `data-theme` on `<html>` to `light` or `dark`, the attribute
the app keeps up to date afterwards, and the document's background follows
it. It also makes the first-paint markup an anchor for the host's stylesheet
(`data-canopy-host-root`, with `data-theme` set to the id when it is
well-formed, else to the mode), so the backdrop and the bar read
`--canopy-host-bg-base`, `--canopy-host-border` and `--canopy-host-accent`
from a sheet that is linked in `<head>` and has loaded by then. Without such a
sheet each has a neutral value.

A content security policy that forbids inline script or inline style does
not break the page. Without the script the document's background follows
`prefers-color-scheme` until the app renders and the bar is neutral grey;
without the style there is no backdrop and no bar before the app renders.
To keep both under such a policy, allow them by hash or nonce.

### Navigation (any framed viewer)

| Message                        | Direction     | Meaning                                                                                                                                              |
| ------------------------------ | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canopy-host-navigate-ready`   | viewer → host | The viewer's handler is installed. Sent once at mount and again in reply to every probe.                                                             |
| `canopy-host-navigate-probe`   | host → viewer | Asks for `canopy-host-navigate-ready`.                                                                                                               |
| `canopy-host-navigate` `{url}` | host → viewer | Navigate in place. `url` must be same-origin and under the viewer's mount; `?_canopyOpen=<ref>` opens that collection, any other path opens its tab. |

A tool URL `/embed/@<tool>?<query>` opens that query in a tab only when the host
hands it over: by this message, or as the first load of a frame whose parent is
same-origin (a host falls back to loading `src` until the viewer is ready). The
tab already showing the query, in any encoding, takes focus, else a new instance
opens with it; no instance's stored query changes. On a top-level load the query is ignored, because
a page URL can come from anyone and must not choose what a tool shows or overwrite
a stored instance.

`embedded`, `theme`, `mode`, `hostbar` and `_canopy*` are the viewer's own and are
never part of a tool's query, in any spelling. Only `@trace` takes a query, naming
only `pv`, `range`, `from` and `to`. A query outside that, or one an agent could
not send (at most 12 PVs and a range the Data Browser can read), or a tool at its
10 instances, or a workspace at its 50 tabs, opens nothing and shows the workspace's notice. The active tab's URL,
never a query, is what the viewer then shows, so a reload opens nothing again.

### Focus exit (any framed viewer)

**`canopy-host-focus-exit`** `{direction: "backward" | "forward"}` (viewer → host)

Two invisible tab stops bracket the workspace. Tabbing past the last control
(or Shift+Tab before the first) lands on one, which posts this message and
keeps focus; the host then moves focus to its own previous or next control.
