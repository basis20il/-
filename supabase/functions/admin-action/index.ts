// admin-action — פעולות ניהול מאומתות בצד שרת (מגדנות).
//
// בדיקת האדמין בלקוח (ProtectedRoute / profile.is_admin) היא רק נוחות
// תצוגה — היא לא הגנה. כאן כל פעולה בודקת ב-DB בצד שרת:
//   - אדמין: is_admin בפרופיל (דרך service role).
//   - ספק: בעלות על הספק (vendors.owner_id) — רק להזמנות של הספק שלו.
// פעולות מותרות בלבד (allowlist) — שום דבר אחר לא מתבצע.
//
// פריסה: supabase functions deploy admin-action

import { adminClient, authedUser, isAdmin, ownsVendor } from '../_shared/auth.ts';
import { corsHeaders, json, err, rateLimited } from '../_shared/cors.ts';

const ORDER_STATUSES = new Set([
  'pending', 'needs_info', 'confirmed', 'ready', 'completed', 'cancelled',
]);

const STATUS_LABELS: Record<string, string> = {
  pending: 'ממתינה לאישור',
  needs_info: 'יש לעדכן כתובת וטלפון להמשך',
  confirmed: 'אושרה',
  ready: 'מוכנה לאיסוף',
  completed: 'הושלמה',
  cancelled: 'בוטלה',
};

const rlStore = new Map<string, { count: number; resetAt: number }>();

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('Origin');
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders(origin) });
  }
  if (req.method !== 'POST') return err('Method not allowed', 405, origin);

  const user = await authedUser(req);
  if (!user) return err('יש להתחבר', 401, origin);
  if (rateLimited(rlStore, `admin:${user.id}`, 60, 60 * 1000)) {
    return err('יותר מדי בקשות, נסו שוב מאוחר יותר', 429, origin);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return err('גוף הבקשה לא תקין', 400, origin);
  }
  const action = body.action as string | undefined;
  const db = adminClient();
  const admin = await isAdmin(user.id);

  // ping — מחזיר האם המשתמש אדמין לפי בדיקת שרת (לא לפי הלקוח).
  if (action === 'ping') {
    return json({ is_admin: admin }, 200, origin);
  }

  // שינוי סטטוס הזמנה — אדמין (כל הזמנה) או ספק-בעלים (הזמנות שלו בלבד).
  if (action === 'orders.setStatus') {
    const orderId = body.order_id as string | undefined;
    const status = body.status as string | undefined;
    if (!orderId || !status || !ORDER_STATUSES.has(status)) {
      return err('פרמטרים לא תקינים', 400, origin);
    }
    const { data: orderRaw } = await db
      .from('orders')
      .select('id, user_id, vendor_id')
      .eq('id', orderId)
      .maybeSingle();
    const order = orderRaw as { id: string; user_id: string | null; vendor_id: string | null } | null;
    if (!order) return err('ההזמנה לא נמצאה', 404, origin);
    const allowed =
      admin ||
      (order.vendor_id !== null && (await ownsVendor(user.id, order.vendor_id)));
    if (!allowed) return err('אין הרשאה', 403, origin);

    const { error } = await db
      .from('orders')
      .update({ status })
      .eq('id', orderId);
    if (error) return err('עדכון הסטטוס נכשל', 500, origin);

    if (order.user_id) {
      await db.from('notifications').insert({
        user_id: order.user_id,
        order_id: orderId,
        message: `סטטוס ההזמנה שלך עודכן ל"${STATUS_LABELS[status] || status}"`,
      });
    }
    return json({ ok: true }, 200, origin);
  }

  // חסימת/שחרור לקוח — אדמין בלבד.
  if (action === 'profiles.setBlocked') {
    if (!admin) return err('אין הרשאה', 403, origin);
    const targetId = body.user_id as string | undefined;
    const blocked = body.is_blocked;
    if (!targetId || typeof blocked !== 'boolean') {
      return err('פרמטרים לא תקינים', 400, origin);
    }
    if (targetId === user.id) return err('לא ניתן לחסום את עצמך', 400, origin);
    const { error } = await db
      .from('profiles')
      .update({ is_blocked: blocked })
      .eq('id', targetId);
    if (error) return err('העדכון נכשל', 500, origin);
    return json({ ok: true }, 200, origin);
  }

  return err('פעולה לא מוכרת', 400, origin);
});
