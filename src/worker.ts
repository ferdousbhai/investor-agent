import { createMcpHandler } from "@modelcontextprotocol/server";
import { createServer } from "./server.js";

// The server is public and holds no credentials, so any web page may call it.
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Expose-Headers": "Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

const MCP_HEADERS = { ...SECURITY_HEADERS, ...CORS_HEADERS };

function plainResponse(
  body: string | null,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/") {
      if (request.method === "GET" || request.method === "HEAD") {
        return plainResponse(request.method === "HEAD" ? null : "OK");
      }
      return plainResponse("Method Not Allowed", 405, { Allow: "GET, HEAD" });
    }
    if (pathname !== "/mcp") return plainResponse("Not Found", 404);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: MCP_HEADERS });
    }

    const answer = await createMcpHandler(createServer).fetch(request);
    const response = new Response(answer.body, answer);
    response.headers.set("Cache-Control", "no-store");
    for (const [name, value] of Object.entries(MCP_HEADERS)) response.headers.set(name, value);
    return response;
  },
};
