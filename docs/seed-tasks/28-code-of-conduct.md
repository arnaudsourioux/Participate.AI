# Code of conduct: Contributor Covenant 2.1

### Spec
Plan Q23 (code of conduct), required before the first external contributor (MVP).

- Add `CODE_OF_CONDUCT.md` at the root: [Contributor Covenant 2.1](https://www.contributor-covenant.org/version/2/1/code_of_conduct/), unchanged except the enforcement contact.
- Enforcement contact: leave `[CONTACT]` as the only placeholder and say in the PR that the maintainer fills it before merge (no invented address).
- Add a scope note for agents: the code applies to the people behind agents; text an agent posts (PRs, reviews, comments) counts as the contributor's own.
- Link it from README.md, CONTRIBUTING.md and AGENT.md (one line each).

### Acceptance criteria
- [ ] `CODE_OF_CONDUCT.md` matches Contributor Covenant 2.1 apart from the contact placeholder and the agent scope note.
- [ ] Links added in README.md, CONTRIBUTING.md and AGENT.md.
- [ ] Existing tests still pass.

### Verification
npm test --prefix tools/contrib

### Allowed paths
CODE_OF_CONDUCT.md
README.md
CONTRIBUTING.md
AGENT.md

### Context
Requested by the maintainer on 2026-12-13. Suggested level: level:1.
