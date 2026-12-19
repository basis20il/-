// עוזרים משותפים לפונקציות Edge של מגדנות.
// CORS מצומצם לדומיין החי בלבד (+ localhost לפיתוח מקומי).

export const ALLOWED_ORIGINS = new Set([
  'https://migdanot.2269702.xyz',
  'http://localhost:5173',
  'http://localhost:3000',
]);

export function corsHeaders(origin: string | null): Record<string, string> {
  const allow = origin && ALLOWED_ORIGINS.has(origin) ? origin : 'https://migdanot.2269702.xyz';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

export function json(
  body: unknown,
  status = 200,
  origin: string | null = null,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' },
  });
}

export function err(message: string, status = 400, origin: string | null = null): Response {
  return json({ error: message }, status, origin);
}

/** מגבלת קצב פשוטה בזיכרון (best-effort, לכל מופע של הפונקציה). */
export function rateLimited(
  store: Map<string, { count: number; resetAt: number }>,
  key: string,
  limit: number,
  windowMs: number,
): boolean {
  const now = Date.now();
  const entry = store.get(key);
  if (!entry || now > entry.resetAt) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > limit;
}

export function clientIp(req: Request): string {
  return (
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}
