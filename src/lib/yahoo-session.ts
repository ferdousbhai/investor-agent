/**
 * Yahoo's quote, options, and screener endpoints only answer requests that carry its visitor
 * cookies plus a matching "crumb" token. Opening a session collects both, answering the
 * cookie-consent page that Yahoo puts in front of European visitors along the way.
 */

const QUOTE_PAGE = "https://finance.yahoo.com/quote/AAPL";
const CRUMB_URL = "https://query1.finance.yahoo.com/v1/test/getcrumb";

/** A European visit is bounced through the consent hosts up to seven times. */
const MAX_PAGES = 15;
const REQUEST_TIMEOUT_MS = 30_000;

/** Yahoo answers 429 to full browser user agents sent by non-browsers, but accepts this. */
const USER_AGENT = "Mozilla/5.0 (compatible; market-data/1.0)";

export interface YahooSession {
  crumb: string;
  cookies: CookieJar;
}

interface YahooRequest {
  method?: "POST";
  body?: string;
  headers?: Record<string, string>;
  cookies?: CookieJar;
}

/** Sends one request, never following redirects: each hop can set cookies of its own. */
export async function yahooFetch(url: URL, { method, body, headers, cookies }: YahooRequest): Promise<Response> {
  if (url.protocol !== "https:" || !url.hostname.endsWith(".yahoo.com")) {
    throw new Error(`Yahoo redirected to an unexpected address: ${url.origin}`);
  }
  const cookie = cookies?.header(url) ?? "";
  const response = await fetch(url, {
    method,
    body,
    redirect: "manual",
    headers: { "User-Agent": USER_AGENT, ...headers, ...(cookie === "" ? undefined : { Cookie: cookie }) },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  cookies?.store(response, url);
  return response;
}

interface Cookie {
  name: string;
  value: string;
  domain: string;
}

/** Just enough of a cookie jar for one short visit: domain matching and deletion. */
export class CookieJar {
  readonly #cookies = new Map<string, Cookie>();

  store(response: Response, url: URL): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...rest] = line.split(";");
      const separator = pair.indexOf("=");
      if (separator < 1) continue;
      const attributes = new Map(
        rest.map((attribute) => {
          const [name, ...value] = attribute.split("=");
          return [name.trim().toLowerCase(), value.join("=").trim()];
        })
      );

      const domain = (attributes.get("domain") || url.hostname).replace(/^\./u, "").toLowerCase();
      if (!withinDomain(url.hostname, domain)) continue;

      const name = pair.slice(0, separator).trim();
      const key = `${domain} ${name}`;
      const maxAge = attributes.get("max-age");
      const expired = maxAge === undefined
        ? Date.parse(attributes.get("expires") ?? "") <= Date.now()
        : Number(maxAge) <= 0;
      if (expired) this.#cookies.delete(key);
      else this.#cookies.set(key, { name, value: pair.slice(separator + 1).trim(), domain });
    }
  }

  header(url: URL): string {
    return [...this.#cookies.values()]
      .filter(({ domain }) => withinDomain(url.hostname, domain))
      .map(({ name, value }) => `${name}=${value}`)
      .join("; ");
  }
}

function withinDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function isConsentHost({ hostname }: URL): boolean {
  return hostname === "guce.yahoo.com" || hostname === "consent.yahoo.com";
}

export async function openYahooSession(): Promise<YahooSession> {
  const cookies = await visitQuotePage();
  if (cookies.header(new URL(CRUMB_URL)) === "") throw new Error("Yahoo did not set any session cookies");

  const response = await yahooFetch(new URL(CRUMB_URL), {
    cookies,
    headers: { Accept: "*/*", Origin: "https://finance.yahoo.com", Referer: QUOTE_PAGE },
  });
  const crumb = (await response.text()).trim();
  if (!response.ok || crumb === "") {
    throw new Error(`Yahoo did not issue a crumb: HTTP ${response.status} ${response.statusText}`);
  }
  return { crumb, cookies };
}

/** Loads a quote page for its cookies, following redirects only into and out of consent. */
async function visitQuotePage(): Promise<CookieJar> {
  const cookies = new CookieJar();
  let url = new URL(QUOTE_PAGE);
  let form: string | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await yahooFetch(url, {
      cookies,
      method: form === undefined ? undefined : "POST",
      body: form,
      headers: {
        // Yahoo sets no cookies unless the request looks like a page load.
        Accept: "text/html,application/xhtml+xml,application/xml",
        ...(form === undefined ? undefined : { "Content-Type": "application/x-www-form-urlencoded" }),
      },
    });

    const location = response.headers.get("location");
    if (location !== null) {
      await response.body?.cancel();
      const next = new URL(location, url);
      if (!isConsentHost(url) && !isConsentHost(next)) return cookies;
      url = next;
      form = undefined;
    } else if (isConsentHost(url) && form === undefined) {
      form = consentForm(await response.text());
    } else {
      await response.body?.cancel();
      return cookies;
    }
  }
  throw new Error(`Yahoo's cookie consent did not finish within ${MAX_PAGES} pages`);
}

/** Fills in the consent page's form: its hidden fields, plus agreement. */
function consentForm(html: string): string {
  const form = new URLSearchParams();
  for (const [, name, value] of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/gu)) {
    form.append(name, decodeHtmlEntities(value));
  }
  // The page has two agreement buttons, and Yahoo expects both.
  form.append("agree", "agree");
  form.append("agree", "agree");
  return form.toString();
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replaceAll("&amp;", "&");
}
