#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseBibtex } from "../src/bibtex.mjs";
import { verifyBatch } from "../src/verifier.mjs";

const args = process.argv.slice(2);
const jsonMode = args.includes("--json");
const filtered = args.filter(a => a !== "--json");

if (filtered.length === 0 || filtered[0] === "-h" || filtered[0] === "--help") {
  console.log(`CiteCheck v0.1.0 — Live Scientific Citation & Retraction Verifier
Usage:
  citecheck verify <file.bib> [--json]
  citecheck --doi <doi> [--json]
  citecheck --arxiv <id> [--json]
  citecheck --pmid <pmid> [--json]`);
  process.exit(0);
}

let citations = [];
if (filtered[0] === "verify" && filtered[1]) {
  const content = readFileSync(filtered[1], "utf8");
  citations = parseBibtex(content);
} else if (filtered[0] === "--doi" && filtered[1]) {
  citations = [{ id: "cli-doi", doi: filtered[1] }];
} else if (filtered[0] === "--arxiv" && filtered[1]) {
  citations = [{ id: "cli-arxiv", arxiv: filtered[1] }];
} else if (filtered[0] === "--pmid" && filtered[1]) {
  citations = [{ id: "cli-pmid", pmid: filtered[1] }];
} else {
  const content = readFileSync(filtered[0], "utf8");
  citations = parseBibtex(content);
}

const report = await verifyBatch(citations);

if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`CiteCheck v${report.version} | Total: ${report.summary.total} | Verified: ${report.summary.verified} | Mismatch: ${report.summary.metadata_mismatch} | Retracted: ${report.summary.retracted} | Hallucination Risk: ${report.summary.hallucination_risk}`);
  console.log(`arXiv Ban Risk: ${report.arxiv_ban_risk ? "HIGH" : "LOW"} | Receipt: sha256:${report.receipt_hash.slice(0, 16)}...`);
  for (const r of report.results) {
    console.log(`- [${r.status}] ${r.id}${r.matched ? ` -> ${r.matched.source}: ${r.matched.title} (${r.matched.year})` : ""}`);
    for (const iss of r.issues) console.log(`    ! ${iss}`);
  }
}

process.exit(report.arxiv_ban_risk ? 1 : 0);
