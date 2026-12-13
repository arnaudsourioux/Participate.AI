# Catalogue: organizations page

### Spec
Depends on the task "Registry: per-organization summary for the organizations page" (reads its `organizations` array). Plan section 15 and milestone E2.

- Add `catalogue/organizations.html`: a static page, same style and no dependencies as `catalogue/index.html`, that fetches `registry.json` and lists organizations: name, merged platform PRs, reviews, contributors (all time and 30 days), projects with their counts (link to the repository), first and last contribution dates.
- Show `organizations_note` (self-declared, not verified) above the list.
- Client-side filter by name; empty state when there is no organization yet; clear error when `registry.json` cannot be loaded or has no `organizations` array.
- All data is untrusted: build the DOM with `textContent` and `createElement` only (no `innerHTML`), cap lengths as `index.html` does, and only link to `https://github.com/<owner>/<repo>` built from a validated `owner/repo`.
- Link the page from `catalogue/index.html` (header) and back.
- Readable on a 375 px wide screen.

### Acceptance criteria
- [ ] Test in `tools/contrib/test/catalogue-organizations.test.mjs` (no network): the page has no `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write`; links between the two pages exist; repository links are built only from values matching `^[\w.-]+/[\w.-]+$`.
- [ ] Screenshot at 375 px and at desktop width in the PR, with sample data (two organizations, one with two projects).
- [ ] Existing tests still pass; `node tools/coverage/check.mjs` passes.
- [ ] README and ARCHITECTURE.md mention the page.

### Verification
npm test --prefix tools/contrib

### Allowed paths
catalogue/organizations.html
catalogue/index.html
tools/contrib/test/catalogue-organizations.test.mjs
README.md
ARCHITECTURE.md

### Context
Second of two tasks for the organizations page. Suggested level: level:1.
