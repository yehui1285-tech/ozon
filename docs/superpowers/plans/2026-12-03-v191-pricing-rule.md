# V1.91 Pricing Rule Implementation Plan

**Goal:** Make the existing margin target editable, persist it as a rule, and align quick pricing and the pricing table without changing existing price/profit formulas.

**Architecture:** Ozon pricing core owns the target validation, default 18%, ceiling formula and calculation constants. Workbench stores a single account-scoped preference independently of pricing rows; the standalone extension stores it locally. A shared panel and pricing-table controls consume the same rule. Existing 18%-specific sourcing enrichment records retain their independent semantics.

**Constraints:** No extra per-order cost parameter, no D1 migration, no changes to scans, no retroactive price/record rewrites. Invalid/failed saves cannot replace a saved rule. Decimal percentages 0–100, up to two decimal places. Price parser normalization must not change quantity/weight parsers' contracts.

- [x] Test default and custom targets, ceiling flooring, invalid input and unchanged formula outcomes.
- [x] Implement shared rule validation, constants and live quick-pricing preview; persist explicitly with success/error feedback.
- [x] Integrate pricing table threshold and both adapters (account-scoped cloud and standalone local); exercise persistence and session isolation.
- [x] Add parser/rounding contract regression checks and sync gates; preserve historic sourcing fields.
- [x] Build both ZIPs, sync shared core, verify both repositories and publish Workbench V1.91 (Revision 119); no database migration. Ozon release commit and synchronization are recorded by the release workflow.
