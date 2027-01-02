# Desktop update prompts

## Update available

Restore the native modal's automatic margins after the application reset. Apply flex layout only while open. Keep the bounded window size, scrolling notes, focus handling and update actions. Space Markdown headings above their lists, and indent the bullets inside the notes panel.

Use the renderer's default locale and time zone for the short release date and time, leaving the clock convention to Intl. Omit seconds. Preserve a date without a time as a calendar day. Hide missing or invalid values. Custom OS patterns are available only to the extent that Electron exposes them to Intl.

## What’s new

The title uses the running Desktop version. The renderer may update independently. Use the existing parsed range after the last acknowledged version through the running version, inclusive of the latter. A jump from 0.6.0 to 0.6.3 includes 0.6.3, 0.6.2 and 0.6.1, newest first.

Show the current release summary once, above totals for the selected releases. A single collapsed **View update details** disclosure starts with a version heading and lists every included release. Keep earlier releases' summaries with their own details. Omit the document introduction and pending entries. The footer link opens the full changelog.

If the renderer lacks the current entry, say so and label any available intermediate releases by version. With no matching entries, omit the disclosure and counts. Preserve the existing first-run, suppression and dismissal behavior. Keep Markdown sanitization and external link handling unchanged.

## Acceptance

Check centering and scrolling in wide and compact windows, section spacing, local 12-hour and 24-hour clocks, keyboard dismissal, single and skipped releases including jumps over 12 entries, and stale renderer data. No updater, feed or preload changes are needed.
