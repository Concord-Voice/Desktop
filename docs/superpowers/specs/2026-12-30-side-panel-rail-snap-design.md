# Side panel rail: snap and constant gutter

**Status:** Implemented. Issueless ad-hoc polish.

## Problem

The side panels changed to icons below 135px, but the icons stopped growing at a 44px cell. That
cell fills a 57px panel. Between 57px and 134px the spare width became empty space: 6px on each side
at 56px, 35px at 114px and 45px at 134px.

## Design

A panel is an icon rail (44px to 72px) or a text panel (124px and up). It never rests between.

| Decision | Reason |
|---|---|
| Rail cell = panel width less 13px, with no upper clamp | The space on each side stays about 6px at every rail width. The main icons and avatars scale from the cell; small badges and the draft mark do not. |
| Rail maximum 72px | Above about 75px the icons look oversized. |
| Text minimum 124px (was 135px) | The header controls fit. Long titles, the connection status, the boost state and message times are cut or hidden before they reach the pin or the next control. |
| A drag between 72px and 124px snaps to the nearer edge | The change to icons happens at about 98px. |
| An arrow key that lands in the gap crosses it | The nearer edge would hold the panel in place. |
| A stored width in the gap becomes 72px | Earlier versions showed all of these widths as icons. |
| No visible scrollbar in a rail | An 8px scrollbar would take the gutter on one side. Wheel, touchpad and keyboard scrolling still work. |

Scaling the icons up to one shared breakpoint was tried and rejected. Any breakpoint low enough for
reasonable icons clips the text panel, and any breakpoint high enough for the text needs very large
icons.

A width of 124px to 134px was an icon rail and is now a text panel. An older client on the same
account shows it as an icon rail.

## Verification

- Unit tests cover the constants, the drag snap, the key crossing in both directions and a stored
  gap width through real rehydration.
- The real panels were measured in Chromium at 44px, 56px, 72px and 124px, in server and direct
  message views: 5.5px to 7.5px on each side of every rail item, and nothing outside the panel. A
  mouse drag from 240px to 38px changed from 124px to 72px between 100px and 96px.
