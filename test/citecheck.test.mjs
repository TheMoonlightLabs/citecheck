import test from "node:test";
import assert from "node:assert/strict";
import { parseBibtex } from "../src/bibtex.mjs";
import { verifyBatch } from "../src/verifier.mjs";
import { handleRequest } from "../worker.js";

function mockFetch(url) {
  const u = String(url);
  if (u.includes("api.crossref.org/works/10.1038%2Fs41586-020-2649-2")) {
    return Promise.resolve(new Response(JSON.stringify({
      message: {
        DOI: "10.1038/s41586-020-2649-2",
        title: ["Array programming with NumPy"],
        issued: { "date-parts": [[2020]] },
        author: [{ given: "Charles R.", family: "Harris" }],
        "container-title": ["Nature"],
        URL: "https://doi.org/10.1038/s41586-020-2649-2"
      }
    }), { status: 200 }));
  }
  if (u.includes("europepmc.org") || u.includes("ebi.ac.uk/europepmc")) {
    if (u.includes("99999999")) {
      return Promise.resolve(new Response(JSON.stringify({
        resultList: {
          result: [{
            pmid: "99999999",
            title: "Retracted Study on Fake Biomarker",
            pubYear: "2021",
            authorString: "Doe J",
            journalTitle: "J Fake",
            isRetracted: "Y",
            pubType: "retracted publication"
          }]
        }
      }), { status: 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify({ resultList: { result: [] } }), { status: 200 }));
  }
  if (u.includes("export.arxiv.org")) {
    if (u.includes("1706.03762")) {
      return Promise.resolve(new Response(
        `<feed><entry><id>http://arxiv.org/abs/1706.03762v7</id><title>Attention Is All You Need</title><published>2017-06-12T17:57:34Z</published><author><name>Ashish Vaswani</name></author></entry></feed>`,
        { status: 200 }
      ));
    }
    return Promise.resolve(new Response(`<feed></feed>`, { status: 200 }));
  }
  return Promise.resolve(new Response("Not found", { status: 404 }));
}

test("parseBibtex extracts BibTeX entries with DOI, arXiv, PMID", () => {
  const bib = `
    @article{harris2020,
      title = {Array programming with {NumPy}},
      author = {Harris, Charles R.},
      year = {2020},
      doi = {10.1038/s41586-020-2649-2}
    }
    @misc{vaswani2017,
      title = {Attention Is All You Need},
      author = {Ashish Vaswani},
      year = {2017},
      eprint = {1706.03762}
    }
  `;
  const parsed = parseBibtex(bib);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].doi, "10.1038/s41586-020-2649-2");
  assert.equal(parsed[1].arxiv, "1706.03762");
});

test("verifyBatch classifies VERIFIED, METADATA_MISMATCH, RETRACTED, and HALLUCINATION_RISK", async () => {
  const report = await verifyBatch([
    { id: "ok-doi", title: "Array programming with NumPy", author: "Harris", year: "2020", doi: "10.1038/s41586-020-2649-2" },
    { id: "bad-year", title: "Attention Is All You Need", author: "Vaswani", year: "2024", arxiv: "1706.03762" },
    { id: "retracted", pmid: "99999999" },
    { id: "fake", title: "Quantum Banana Synthesis in Mars Orbit", year: "2025", doi: "10.9999/fake.0000" }
  ], { fetchImpl: mockFetch });

  assert.equal(report.summary.verified, 1);
  assert.equal(report.summary.metadata_mismatch, 1);
  assert.equal(report.summary.retracted, 1);
  assert.equal(report.summary.hallucination_risk, 1);
  assert.equal(report.arxiv_ban_risk, true);
  assert.equal(report.receipt_hash.length, 64);
});

test("Worker enforces 400 bad JSON, 413 >100KB, 400 >20 citations, and 200 /health", async () => {
  const h = await handleRequest(new Request("https://citecheck.test/health"));
  assert.equal(h.status, 200);

  const badJson = await handleRequest(new Request("https://citecheck.test/verify", {
    method: "POST",
    body: "{not-json"
  }));
  assert.equal(badJson.status, 400);

  const huge = await handleRequest(new Request("https://citecheck.test/verify", {
    method: "POST",
    body: "x".repeat(101 * 1024)
  }));
  assert.equal(huge.status, 413);

  const tooMany = await handleRequest(new Request("https://citecheck.test/verify", {
    method: "POST",
    body: JSON.stringify({ citations: Array.from({ length: 21 }, (_, i) => ({ id: `c${i}`, title: "Test" })) })
  }));
  assert.equal(tooMany.status, 400);

  const ok = await handleRequest(new Request("https://citecheck.test/verify", {
    method: "POST",
    body: JSON.stringify({ citations: [{ id: "vaswani", title: "Attention Is All You Need", author: "Vaswani", year: "2017", arxiv: "1706.03762" }] })
  }), { fetchImpl: mockFetch });
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.ok, true);
  assert.equal(data.summary.verified, 1);
});
