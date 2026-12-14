const TOKEN_SENSITIVE_PREFIXES = [
  "/pedido",
  "/reset-password",
  "/auth",
  "/recuperar-contrasena",
];

const NO_STORE_AUTH_PREFIXES = [
  "/auth",
  "/reset-password",
  "/recuperar-contrasena",
  "/api/kiara",
];

const DEFENSIVE_CSP = "upgrade-insecure-requests; object-src 'none'; base-uri 'self'";
const DEFENSIVE_PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=(), payment=()";
const DEFENSIVE_HSTS = "max-age=31536000; includeSubDomains";

export function isTokenSensitivePath(pathname: string): boolean {
  return TOKEN_SENSITIVE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function isNoStoreAuthPath(pathname: string): boolean {
  return NO_STORE_AUTH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function buildDefensiveHeaders(
  existingHeaders: HeadersInit | undefined,
  requestUrl: string | URL,
): Headers {
  const headers = new Headers(existingHeaders);
  let pathname = "/";
  try {
    pathname = (typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl).pathname;
  } catch {
    pathname = "/";
  }

  if (!headers.has("Strict-Transport-Security")) {
    headers.set("Strict-Transport-Security", DEFENSIVE_HSTS);
  }
  if (!headers.has("X-Content-Type-Options")) {
    headers.set("X-Content-Type-Options", "nosniff");
  }
  if (!headers.has("Permissions-Policy")) {
    headers.set("Permissions-Policy", DEFENSIVE_PERMISSIONS_POLICY);
  }
  if (!headers.has("Content-Security-Policy")) {
    headers.set("Content-Security-Policy", DEFENSIVE_CSP);
  }

  if (isTokenSensitivePath(pathname)) {
    headers.set("Referrer-Policy", "no-referrer");
  } else if (!headers.has("Referrer-Policy")) {
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  }

  if (!headers.has("Cache-Control")) {
    if (pathname.startsWith("/panel")) {
      headers.set("Cache-Control", "no-cache");
    } else if (isNoStoreAuthPath(pathname)) {
      headers.set("Cache-Control", "private, no-store, max-age=0");
    }
  }

  return headers;
}

export function applyDefensiveHeaders(response: Response, requestUrl: string | URL): Response {
  if (
    response.status === 101 ||
    Boolean((response as unknown as { webSocket?: unknown }).webSocket)
  ) {
    return response;
  }

  const headers = buildDefensiveHeaders(response.headers, requestUrl);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
