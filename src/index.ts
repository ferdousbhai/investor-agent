#!/usr/bin/env node

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./server.js";
import { setYahooClient } from "./lib/yahoo.js";
import { createYahooClient, limitConcurrency } from "./lib/yahoo-client.js";

// Agents call tools in parallel; two Yahoo requests at a time keeps clear of its rate limiter.
setYahooClient(createYahooClient(limitConcurrency(2)));

serveStdio(createServer);
console.error("investor-agent MCP server running on stdio");
