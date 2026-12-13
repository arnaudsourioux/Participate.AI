# Catalogue: text search and language filter

### Spec
In `catalogue/index.html`, add a search box (matches repository name and description, case-insensitive) and a language filter (built from the `language` values present in `registry.json`). Both combine with the existing category filter and sort. The state is kept in the URL query (`?q=...&lang=...&cat=...&sort=...`) so a filtered view can be shared.

### Acceptance criteria
- [ ] No external script, font or stylesheet; the page stays a single static file.
- [ ] All text from `registry.json` is inserted with `textContent` (never `innerHTML`).
- [ ] Opening a URL with the query restores the same view.
- [ ] Evidence: screenshots or a short description of the manual test with a sample `registry.json`.

### Verification
Serve the folder locally (`npx serve catalogue` or `python3 -m http.server -d catalogue`) with a sample `registry.json` and check the acceptance criteria.

### Allowed paths
catalogue/index.html
