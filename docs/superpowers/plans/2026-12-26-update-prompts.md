# Desktop update prompts implementation plan

1. Test author — reproduce the timestamp and duplicate summary in the existing Vitest suites. Check an upgrade range with excluded older and newer releases, a large jump, and unavailable current notes. Measure the native dialog against the application reset in Chromium.
2. Renderer — restore centering in UpdateModal.css, space Markdown categories, and format the subtitle in UpdateModal.tsx. Keep the update action handlers intact.
3. Renderer and shared parser — remove the fallback to unrelated notes in buildReleaseSummary. Replace the preview list and whole-file disclosure in ChangelogModal with a single disclosure over the same selected sections. Keep the Markdown renderer and the full-history link. Update changelog guidance.
4. Verification — run the component, changelog and store tests, renderer type checks, formatting and lint. Exercise the real dialogs with local fixtures at two window sizes and across the available themes. Confirm the current preamble appears once after expansion, the range is complete, and the footer stays accessible.
