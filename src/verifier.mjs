/**
 * Core CiteCheck verification engine.
 * Queries live public science APIs (Crossref, EuropePMC/PubMed, arXiv) with zero API keys.
 * Classifies citations as:
 *   - VERIFIED
 *   - METADATA_MISMATCH
 *   - RETRACTED
 *   - NOT_FOUND_HALLUCINATION_RISK
 */

import { normalizeDoi, normalizeArxiv, normalizePmid } from "./bibtex.mjs";

const USER_AGENT = "CiteCheck/0.1.0 (https://github.com/TheMoonlightLabs/citecheck; mailto:openscience@themoonlightlabs.org)";

export function tokenize(str = "") {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(w => w.length > 2);
}

export function titleSimilarity(a = "", b = "") {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const union = ta.size + tb.size - inter;
  return union === 0 ? 0 : inter / union;
}

export function extractSurnames(authorStr = "") {
  if (!authorStr) return [];
  return String(authorStr)
    .split(/\s+and\s+|,|;/i)
    .map(part => {
      const words = part.trim().split(/\s+/).filter(Boolean);
      return (words[words.length - 1] || "").toLowerCase().replace(/[^a-z]/g, "");
    })
    .filter(s => s.length >= 2);
}

export function authorOverlap(claimedAuthor = "", foundAuthors = []) {
  const claimed = extractSurnames(claimedAuthor);
  if (claimed.length === 0 || !foundAuthors || foundAuthors.length === 0) return null;
  const foundText = foundAuthors.join(" ").toLowerCase();
  const hits = claimed.filter(s => foundText.includes(s));
  return hits.length / claimed.length;
}

async function safeFetch(fetchImpl, url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json, application/xml, text/xml", ...headers },
      signal: controller.signal
    });
    return res;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function queryCrossrefByDoi(fetchImpl, doi) {
  const res = await safeFetch(fetchImpl, `https://api.crossref.org/works/${encodeURIComponent(doi)}`);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  const m = data?.message;
  if (!m) return null;
  const retracted = Boolean(
    (m["update-to"] || []).some(u => /retract/i.test(u.type || u.label || "")) ||
    (m["relation"]?.["is-retracted-by"]) ||
    /retract/i.test((m.title?.[0] || ""))
  );
  return {
    source: "crossref",
    doi: m.DOI || doi,
    title: m.title?.[0] || "",
    year: String(m.issued?.["date-parts"]?.[0]?.[0] || m.published?.["date-parts"]?.[0]?.[0] || ""),
    authors: (m.author || []).map(a => `${a.given || ""} ${a.family || ""}`.trim()).filter(Boolean),
    venue: m["container-title"]?.[0] || "",
    url: m.URL || `https://doi.org/${m.DOI || doi}`,
    retracted
  };
}

async function queryCrossrefByTitle(fetchImpl, title) {
  const res = await safeFetch(
    fetchImpl,
    `https://api.crossref.org/works?query.title=${encodeURIComponent(title)}&rows=2`
  );
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  const items = data?.message?.items || [];
  let best = null;
  let bestSim = 0;
  for (const m of items) {
    const sim = titleSimilarity(title, m.title?.[0] || "");
    if (sim > bestSim) {
      bestSim = sim;
      best = m;
    }
  }
  if (!best || bestSim < 0.55) return null;
  const retracted = Boolean(
    (best["update-to"] || []).some(u => /retract/i.test(u.type || u.label || "")) ||
    /retract/i.test(best.title?.[0] || "")
  );
  return {
    source: "crossref",
    doi: best.DOI || "",
    title: best.title?.[0] || "",
    year: String(best.issued?.["date-parts"]?.[0]?.[0] || ""),
    authors: (best.author || []).map(a => `${a.given || ""} ${a.family || ""}`.trim()).filter(Boolean),
    venue: best["container-title"]?.[0] || "",
    url: best.URL || (best.DOI ? `https://doi.org/${best.DOI}` : ""),
    retracted
  };
}

async function queryEuropePmc(fetchImpl, { pmid, doi, title }) {
  let q = "";
  if (pmid) q = `EXT_ID:${pmid} AND SRC:MED`;
  else if (doi) q = `DOI:"${doi}"`;
  else if (title) q = `TITLE:"${title.replace(/"/g, "")}"`;
  else return null;

  const res = await safeFetch(
    fetchImpl,
    `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(q)}&format=json&pageSize=2`
  );
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  const hit = data?.resultList?.result?.[0];
  if (!hit) return null;
  if (!pmid && !doi && title && titleSimilarity(title, hit.title || "") < 0.55) return null;

  const retracted = Boolean(
    hit.isRetracted === "Y" ||
    /retract/i.test(hit.pubType || "") ||
    /retracted/i.test(hit.title || "")
  );
  return {
    source: "europepmc",
    pmid: hit.pmid || "",
    pmcid: hit.pmcid || "",
    doi: hit.doi || "",
    title: hit.title || "",
    year: String(hit.pubYear || ""),
    authors: hit.authorString ? hit.authorString.split(",").map(s => s.trim()) : [],
    venue: hit.journalTitle || "",
    url: hit.pmid ? `https://europepmc.org/article/MED/${hit.pmid}` : `https://europepmc.org/search?query=${encodeURIComponent(q)}`,
    retracted
  };
}

async function queryArxiv(fetchImpl, { arxiv, title }) {
  let url = "";
  if (arxiv) {
    url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxiv)}`;
  } else if (title) {
    url = `https://export.arxiv.org/api/query?search_query=ti:${encodeURIComponent(`"${title.replace(/"/g, "")}"`)}&max_results=2`;
  } else {
    return null;
  }

  const res = await safeFetch(fetchImpl, url);
  if (!res || !res.ok) return null;
  const xml = await res.text().catch(() => "");
  const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/);
  if (!entryMatch) return null;
  const entry = entryMatch[1];

  const foundTitle = (entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] || "").replace(/\s+/g, " ").trim();
  const foundId = (entry.match(/<id>([\s\S]*?)<\/id>/)?.[1] || "").trim();
  if (!foundTitle || /Error/i.test(foundTitle)) return null;
  if (!arxiv && title && titleSimilarity(title, foundTitle) < 0.55) return null;

  const published = (entry.match(/<published>(\d{4})/)?.[1] || "");
  const authors = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map(m => m[1].trim());
  const comment = (entry.match(/<arxiv:comment[^>]*>([\s\S]*?)<\/arxiv:comment>/)?.[1] || "");
  const retracted = /\bwithdrawn\b|\bretracted\b/i.test(comment + " " + foundTitle);

  return {
    source: "arxiv",
    arxiv: arxiv || foundId.split("/abs/")[1] || "",
    title: foundTitle,
    year: published,
    authors,
    venue: "arXiv",
    url: foundId || (arxiv ? `https://arxiv.org/abs/${arxiv}` : ""),
    retracted
  };
}

export async function verifyCitation(citation, { fetchImpl = globalThis.fetch } = {}) {
  const doi = normalizeDoi(citation.doi || "");
  const arxiv = normalizeArxiv(citation.arxiv || "");
  const pmid = normalizePmid(citation.pmid || "");
  const title = (citation.title || "").trim();
  const year = String(citation.year || "").trim();
  const author = (citation.author || "").trim();

  let match = null;
  const sourcesChecked = [];

  if (doi) {
    sourcesChecked.push("crossref");
    match = await queryCrossrefByDoi(fetchImpl, doi);
  }
  if (!match && pmid) {
    sourcesChecked.push("europepmc");
    match = await queryEuropePmc(fetchImpl, { pmid });
  }
  if (!match && arxiv) {
    sourcesChecked.push("arxiv");
    match = await queryArxiv(fetchImpl, { arxiv });
  }
  if (!match && doi) {
    sourcesChecked.push("europepmc");
    match = await queryEuropePmc(fetchImpl, { doi });
  }
  if (!match && title) {
    sourcesChecked.push("crossref");
    match = await queryCrossrefByTitle(fetchImpl, title);
    if (!match) {
      sourcesChecked.push("europepmc");
      match = await queryEuropePmc(fetchImpl, { title });
    }
    if (!match) {
      sourcesChecked.push("arxiv");
      match = await queryArxiv(fetchImpl, { title });
    }
  }

  if (!match) {
    return {
      id: citation.id || "ref",
      status: "NOT_FOUND_HALLUCINATION_RISK",
      arxiv_ban_risk: true,
      sources_checked: [...new Set(sourcesChecked)],
      issues: ["No matching record found in Crossref, EuropePMC, or arXiv. High risk of LLM-hallucinated citation."],
      claimed: { title, author, year, doi, arxiv, pmid },
      matched: null
    };
  }

  const issues = [];
  if (match.retracted) {
    issues.push(`Paper is flagged as RETRACTED/WITHDRAWN in ${match.source}.`);
  }
  if (title && match.title) {
    const sim = titleSimilarity(title, match.title);
    if (sim < 0.5) {
      issues.push(`Title mismatch (similarity ${(sim * 100).toFixed(0)}%): claimed "${title}" vs actual "${match.title}".`);
    }
  }
  if (year && match.year && Math.abs(Number(year) - Number(match.year)) > 1) {
    issues.push(`Year mismatch: claimed ${year} vs actual ${match.year}.`);
  }
  const authScore = authorOverlap(author, match.authors);
  if (authScore !== null && authScore === 0) {
    issues.push(`Author mismatch: none of claimed surnames found in ${match.source} author list.`);
  }

  let status = "VERIFIED";
  if (match.retracted) status = "RETRACTED";
  else if (issues.length > 0) status = "METADATA_MISMATCH";

  return {
    id: citation.id || "ref",
    status,
    arxiv_ban_risk: status === "NOT_FOUND_HALLUCINATION_RISK" || status === "RETRACTED",
    sources_checked: [...new Set(sourcesChecked)],
    issues,
    claimed: { title, author, year, doi, arxiv, pmid },
    matched: match
  };
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyBatch(citations, opts = {}) {
  const results = [];
  for (const c of citations) {
    results.push(await verifyCitation(c, opts));
  }
  const summary = {
    total: results.length,
    verified: results.filter(r => r.status === "VERIFIED").length,
    metadata_mismatch: results.filter(r => r.status === "METADATA_MISMATCH").length,
    retracted: results.filter(r => r.status === "RETRACTED").length,
    hallucination_risk: results.filter(r => r.status === "NOT_FOUND_HALLUCINATION_RISK").length
  };
  const arxiv_ban_risk = summary.hallucination_risk > 0 || summary.retracted > 0;
  const payload = {
    service: "citecheck",
    version: "0.1.0",
    checked_at: new Date().toISOString(),
    summary,
    arxiv_ban_risk,
    results
  };
  const receipt_hash = await sha256Hex(JSON.stringify({ summary, arxiv_ban_risk, results }));
  return { ...payload, receipt_hash };
}
