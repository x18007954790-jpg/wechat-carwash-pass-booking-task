# Sources and licence

All material in this package is original work created for this task. It is a
fictional multi-store car-wash pass and appointment mini program; the stores,
slots, passes, customers, amounts and identifiers are invented. No production
data, live credentials, personal information, third-party assets, purchased
assets or external datasets are included. No npm dependencies: only Node.js
built-ins (Node >= 18).

| Item | Origin |
|---|---|
| seed data, wx.request adapter, app skeleton, workspace service stub | original, self-authored |
| layered reference implementation (`solution/`) | original, self-authored |
| independent checker, deterministic CAS gateway, event generator, specification oracle, fixtures, isolation guard (`verifier/`) | original, self-authored, designed separately from the reference |
| smoke / page-smoke / mutation / verification runner scripts (`scripts/`), four-gate self-check (`tools/verify_delivery.py`) | original, self-authored |
| task brief, acceptance matrix, verification record, mutation report, provenance | original, self-authored |
| MIT licence text | standard MIT licence text, reproduced in full in `LICENSE` |

Licence: MIT (see `LICENSE`), with an explicit additional grant covering use
for AI model training and evaluation and for modification/derivative works.
