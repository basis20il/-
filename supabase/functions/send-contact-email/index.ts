// send-contact-email — טופס יצירת קשר / מחיקת מידע (מגדנות), מחוזק.
//
// מה שהיה חסר: כל אחד יכול היה לשלוח בלי הגבלה, בלי אימות אנושי.
// מה נוסף כאן:
//   1. הגבלת קצב לפי IP (5 לשעה) — נגד ספאם והצפה.
//   2. אימות Turnstile כשהסוד מוגדר (TURNSTILE_SECRET_KEY): בלי טוקן תקין — נדחה.
//      אם הסוד לא מוגדר, הבקשה מתקבלת כמו היום (כדי לא לשבור את הטופס),
//      אבל חובה להגדיר אותו — ראו supabase/SECURITY_README.md.
//   3. תיקוף קלט קשוח: אורכים, סוגים, בלי שדות חופשיים.
//   4. שליחת המייל דרך Resend (RESEND_API_KEY + CONTACT_TO_EMAIL).
//      אם לא הוגדר ספק מייל — מחזיר 503 במקום "להצליח" בשקט בלי לשלוח.
//
// פריסה: supabase functions deploy send-contact-email
// הערה: הפונקציה הקיימת בפרודקשן לא נמצאת בריפו — לפני פריסת הגרסה הזו
// יש לוודא לאן המיילים אמורים להישלח ולהגדיר את הסודות.

import { corsHeaders, json, err, rateLimited, clientIp } from '../_shared/cors.ts';

const rlStore = new Map<string, { count: number; resetAt: number }>();

interface ContactBody {
  type?: string;
  name?: string;
  phone?: string;
  email?: string;
  message?: string;
  captchaToken?: string;
}

async function verifyTurnstile(token: string, secret: string, ip: string): Promise<boolean> {
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, remoteip: ip }),
    });
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('Origin');
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders(origin) });
  }
  if (req.method !== 'POST') return err('Method not allowed', 405, origin);

  const ip = clientIp(req);
  if (rateLimited(rlStore, `contact:${ip}`, 5, 60 * 60 * 1000)) {
    return err('יותר מדי הודעות, נסו שוב מאוחר יותר', 429, origin);
  }

  let body: ContactBody;
  try {
    body = (await req.json()) as ContactBody;
  } catch {
    return err('גוף הבקשה לא תקין', 400, origin);
  }

  if (body.type !== 'contact' && body.type !== 'data-deletion') {
    return err('סוג פנייה לא תקין', 400, origin);
  }
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 100) : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 30) : '';
  const email = typeof body.email === 'string' ? body.email.trim().slice(0, 120) : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message || message.length > 2000) {
    return err('ההודעה חסרה או ארוכה מדי', 400, origin);
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return err('כתובת מייל לא תקינה', 400, origin);
  }

  // Turnstile: חובה כשהסוד מוגדר; בלעדיו — מאפשרים (התנהגות קיימת) עד שמגדירים.
  const turnstileSecret = Deno.env.get('TURNSTILE_SECRET_KEY') || '';
  if (turnstileSecret) {
    const token = typeof body.captchaToken === 'string' ? body.captchaToken : '';
    if (!token || !(await verifyTurnstile(token, turnstileSecret, ip))) {
      return err('אימות אנושי נכשל, נסו שוב', 400, origin);
    }
  }

  const resendKey = Deno.env.get('RESEND_API_KEY') || '';
  const contactTo = Deno.env.get('CONTACT_TO_EMAIL') || '';
  if (!resendKey || !contactTo) {
    // לא שולחים "בהצלחה" מזויפת — ההודעה לא תגיע לשום מקום.
    return err('שירות ההודעות לא הוגדר, פנו אלינו טלפונית', 503, origin);
  }

  const subject = body.type === 'data-deletion'
    ? 'בקשת מחיקת מידע — מגדנות'
    : 'פנייה חדשה מהאתר — מגדנות';
  const text = [
    `סוג: ${body.type}`,
    `שם: ${name || '-'}`,
    `טלפון: ${phone || '-'}`,
    `מייל: ${email || '-'}`,
    '',
    message,
  ].join('\n');

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resendKey}`,
      },
      body: JSON.stringify({
        from: 'מגדנות <noreply@migdanot.2269702.xyz>',
        to: [contactTo],
        subject,
        text,
      }),
    });
    if (!res.ok) return err('שליחת ההודעה נכשלה, נסו שוב מאוחר יותר.', 502, origin);
  } catch {
    return err('שליחת ההודעה נכשלה, נסו שוב מאוחר יותר.', 502, origin);
  }

  return json({ ok: true }, 200, origin);
});
