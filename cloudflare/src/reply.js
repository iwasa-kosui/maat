export const SECURITY = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

export const plain = (message, status) =>
  new Response(message, { status, headers: { ...SECURITY, "Content-Type": "text/plain; charset=utf-8" } });
