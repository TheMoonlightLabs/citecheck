/**
 * Lightweight, zero-dependency BibTeX & plain-text reference parser.
 * Extracts structured citations with DOI, arXiv ID, PMID, title, author, and year.
 */

const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;
const ARXIV_RE = /(?:arXiv:\s*|arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)/i;
const ARXIV_BARE_RE = /^\s*(\d{4}\.\d{4,5}(?:v\d+)?)\s*$/;
const PMID_RE = /(?:PMID:\s*|pubmed\.ncbi\.nlm\.nih\.gov\/)(\d{5,9})\b/i;

export function cleanBraces(val = "") {
  return String(val)
    .replace(/^\s*[{"]|[}"]\s*$/g, "")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeDoi(raw = "") {
  if (!raw) return "";
  const cleaned = String(raw)
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/[.,;)\]]+$/, "");
  const m = cleaned.match(DOI_RE);
  return m ? m[1] : "";
}

export function normalizeArxiv(raw = "") {
  if (!raw) return "";
  const s = String(raw).trim();
  const m = s.match(ARXIV_RE) || s.match(ARXIV_BARE_RE);
  return m ? m[1].replace(/v\d+$/i, "") : "";
}

export function normalizePmid(raw = "") {
  if (!raw) return "";
  const s = String(raw).trim();
  if (/^\d{5,9}$/.test(s)) return s;
  const m = s.match(PMID_RE);
  return m ? m[1] : "";
}

/**
 * Parse BibTeX entries from text. Handles nested braces and quoted values.
 */
export function parseBibtex(input = "") {
  const text = String(input || "");
  const entries = [];
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf("@", i);
    if (at === -1) break;
    const headerMatch = text.slice(at).match(/^@([A-Za-z]+)\s*\{\s*([^,\s]+)\s*,/);
    if (!headerMatch) {
      i = at + 1;
      continue;
    }
    const entryType = headerMatch[1].toLowerCase();
    const citeKey = headerMatch[2].trim();
    if (entryType === "comment" || entryType === "preamble" || entryType === "string") {
      i = at + headerMatch[0].length;
      continue;
    }

    // Find matching closing brace
    let pos = at + headerMatch[0].length;
    let depth = 1;
    let bodyStart = pos;
    while (pos < text.length && depth > 0) {
      if (text[pos] === "{") depth++;
      else if (text[pos] === "}") depth--;
      pos++;
    }
    const body = text.slice(bodyStart, Math.max(bodyStart, pos - 1));
    const fields = parseBibFields(body);

    const doi = normalizeDoi(fields.doi || fields.url || "");
    const arxiv = normalizeArxiv(fields.eprint || fields.arxiv || fields.url || fields.journal || "");
    const pmid = normalizePmid(fields.pmid || fields.url || "");

    entries.push({
      id: citeKey,
      type: entryType,
      title: cleanBraces(fields.title || ""),
      author: cleanBraces(fields.author || ""),
      year: cleanBraces(fields.year || "").match(/\b(19|20)\d{2}\b/)?.[0] || "",
      doi,
      arxiv,
      pmid,
      raw: text.slice(at, pos).trim()
    });
    i = pos;
  }

  // Fallback: if no BibTeX @entries found, parse line-by-line DOIs/arXiv/PMIDs/titles
  if (entries.length === 0) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    lines.forEach((line, idx) => {
      const doi = normalizeDoi(line);
      const arxiv = normalizeArxiv(line);
      const pmid = normalizePmid(line);
      const year = line.match(/\b(19|20)\d{2}\b/)?.[0] || "";
      entries.push({
        id: `ref-${idx + 1}`,
        type: "plain",
        title: doi || arxiv || pmid ? "" : line,
        author: "",
        year,
        doi,
        arxiv,
        pmid,
        raw: line
      });
    });
  }

  return entries;
}

function parseBibFields(body) {
  const fields = {};
  let i = 0;
  const len = body.length;
  while (i < len) {
    while (i < len && /[\s,]/.test(body[i])) i++;
    if (i >= len) break;
    const keyStart = i;
    while (i < len && /[A-Za-z0-9_-]/.test(body[i])) i++;
    const key = body.slice(keyStart, i).toLowerCase();
    while (i < len && /\s/.test(body[i])) i++;
    if (body[i] !== "=") {
      while (i < len && body[i] !== ",") i++;
      continue;
    }
    i++; // skip '='
    while (i < len && /\s/.test(body[i])) i++;
    if (i >= len) break;

    let val = "";
    if (body[i] === "{") {
      let depth = 1;
      i++;
      const start = i;
      while (i < len && depth > 0) {
        if (body[i] === "{") depth++;
        else if (body[i] === "}") depth--;
        i++;
      }
      val = body.slice(start, Math.max(start, i - 1));
    } else if (body[i] === '"') {
      i++;
      const start = i;
      while (i < len && !(body[i] === '"' && body[i - 1] !== "\\")) i++;
      val = body.slice(start, i);
      i++;
    } else {
      const start = i;
      while (i < len && body[i] !== ",") i++;
      val = body.slice(start, i).trim();
    }
    if (key) fields[key] = val;
  }
  return fields;
}
