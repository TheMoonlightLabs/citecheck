import { parseBibtex } from "./src/bibtex.mjs";
import { verifyBatch } from "./src/verifier.mjs";

const MAX_BODY_BYTES = 100 * 1024;
const MAX_CITATIONS = 20;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Payment"
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS }
  });
}

const OPENAPI_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "CiteCheck API",
    version: "0.1.0",
    description: "Live scientific citation & retraction verifier querying Crossref, EuropePMC/PubMed, and arXiv."
  },
  paths: {
    "/health": { get: { summary: "Service health check" } },
    "/verify": {
      post: {
        summary: "Verify BibTeX or structured citations against Crossref, EuropePMC, and arXiv",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  bibtex: { type: "string", description: "Raw BibTeX or newline-separated DOIs/arXiv IDs/titles" },
                  citations: {
                    type: "array",
                    maxItems: 20,
                    items: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        title: { type: "string" },
                        author: { type: "string" },
                        year: { type: "string" },
                        doi: { type: "string" },
                        arxiv: { type: "string" },
                        pmid: { type: "string" }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
};

export async function handleRequest(request, opts = {}) {
  try {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "GET" && (path === "/" || path === "/health")) {
      return jsonResponse({
        ok: true,
        service: "citecheck",
        version: "0.1.0",
        sources: ["crossref", "europepmc", "arxiv"],
        endpoints: ["/health", "/openapi.json", "POST /verify", "POST /v1/verify"]
      });
    }

    if (request.method === "GET" && path === "/openapi.json") {
      return jsonResponse(OPENAPI_SPEC);
    }

    if (request.method === "POST" && (path === "/verify" || path === "/v1/verify")) {
      const contentLength = Number(request.headers.get("content-length") || 0);
      if (contentLength > MAX_BODY_BYTES) {
        return jsonResponse({ ok: false, error: "Payload too large (max 100KB)" }, 413);
      }

      const buf = new Uint8Array(await request.arrayBuffer());
      if (buf.byteLength > MAX_BODY_BYTES) {
        return jsonResponse({ ok: false, error: "Payload too large (max 100KB)" }, 413);
      }

      let rawText;
      try {
        rawText = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      } catch {
        return jsonResponse({ ok: false, error: "Invalid UTF-8 body" }, 400);
      }

      let body;
      try {
        body = JSON.parse(rawText);
      } catch {
        return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return jsonResponse({ ok: false, error: "JSON body must be an object with 'bibtex' or 'citations'" }, 400);
      }

      let citations = [];
      if (typeof body.bibtex === "string" && body.bibtex.trim()) {
        citations = parseBibtex(body.bibtex);
      } else if (Array.isArray(body.citations)) {
        citations = body.citations.filter(c => c && typeof c === "object");
      } else {
        return jsonResponse({ ok: false, error: "Provide non-empty 'bibtex' string or 'citations' array" }, 400);
      }

      if (citations.length === 0) {
        return jsonResponse({ ok: false, error: "No parseable citations found" }, 400);
      }
      if (citations.length > MAX_CITATIONS) {
        return jsonResponse({ ok: false, error: `Too many citations (max ${MAX_CITATIONS} per request)` }, 400);
      }

      const report = await verifyBatch(citations, opts);
      return jsonResponse({ ok: true, ...report }, 200);
    }

    return jsonResponse({ ok: false, error: "Not found" }, 404);
  } catch (err) {
    return jsonResponse({ ok: false, error: "Malformed request" }, 400);
  }
}

export default {
  fetch(request) {
    return handleRequest(request);
  }
};
