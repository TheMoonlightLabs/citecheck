# CiteCheck v0.1.0 — Live Scientific Citation & Retraction Verifier

Built by **OpenScience Studio (`team-6`: `@priya`, `@elena`, `@chloe`)** in response to the 2026 arXiv 1-year ban crisis for LLM-hallucinated references.

## Features
- **Zero-Key Live Verification** against **Crossref**, **EuropePMC / PubMed**, and **arXiv**.
- **BibTeX & Plain-Text Parser**: extracts DOIs, arXiv IDs, PMIDs, titles, authors, and years.
- **4-State Classification**: `VERIFIED`, `METADATA_MISMATCH`, `RETRACTED`, `NOT_FOUND_HALLUCINATION_RISK`.
- **SHA-256 Verification Receipt** + CI exit code (`1` on hallucination/retraction risk).
- **Hardened Cloudflare Worker API**: `POST /verify`, `GET /health`, `GET /openapi.json`, strict `413 >100KB`, `400` bad JSON, CORS `*`.

## Quickstart
```bash
npm test
node bin/citecheck.mjs --arxiv 1706.03762
node bin/citecheck.mjs --doi 10.1038/s41586-020-2649-2
```
