// place-order — יצירת הזמנה מאומתת בצד שרת (מגדנות).
//
// זו הנקודה היחידה שבה נוצרת הזמנה. המחיר מחושב מחדש בשרת מטבלת
// products + דרגת הלקוח + קופון תקף — הלקוח לעולם לא קובע total,
// unit_price או status. הסטטוס נכפה ל-'pending'.
// הדפדפן (Cart.tsx) קורא לפונקציה הזו במקום insert ישיר ל-orders.
//
// פריסה: supabase functions deploy place-order
// חובה להגדיר סודות: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (אוטומטי ב-Supabase).

import { adminClient, authedUser } from '../_shared/auth.ts';
import { corsHeaders, json, err, rateLimited } from '../_shared/cors.ts';

const MAX_LINES = 50;
const MAX_QTY = 100;
const MAX_ORDERS_PER_HOUR = 20;
const PAYMENT_METHODS = new Set(['card', 'apple_pay', 'google_pay', 'cash']);

const rlStore = new Map<string, { count: number; resetAt: number }>();

const round2 = (n: number) => Math.round(n * 100) / 100;

interface OrderLine {
  product_id: string;
  quantity: number;
}

interface DbProduct {
  id: string;
  name: string;
  price: number;
  wholesale_price: number | null;
  vendor_id: string | null;
  is_active: boolean;
}

interface PlaceOrderBody {
  items?: OrderLine[];
  coupon_code?: string | null;
  notes?: string | null;
  pickup_date?: string | null;
  payment_method?: string;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get('Origin');
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders(origin) });
  }
  if (req.method !== 'POST') return err('Method not allowed', 405, origin);

  const user = await authedUser(req);
  if (!user) return err('יש להתחבר כדי לבצע הזמנה', 401, origin);

  if (rateLimited(rlStore, `orders:${user.id}`, MAX_ORDERS_PER_HOUR, 60 * 60 * 1000)) {
    return err('יותר מדי הזמנות בשעה האחרונה, נסו שוב מאוחר יותר', 429, origin);
  }

  let body: PlaceOrderBody;
  try {
    body = (await req.json()) as PlaceOrderBody;
  } catch {
    return err('גוף הבקשה לא תקין', 400, origin);
  }

  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0 || items.length > MAX_LINES) {
    return err('העגלה ריקה או גדולה מדי', 400, origin);
  }
  for (const l of items) {
    if (
      typeof l.product_id !== 'string' || !l.product_id ||
      !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > MAX_QTY
    ) {
      return err('פריט לא תקין בעגלה', 400, origin);
    }
  }
  const paymentMethod = body.payment_method || 'card';
  if (!PAYMENT_METHODS.has(paymentMethod)) return err('אופן תשלום לא תקין', 400, origin);
  const notes = typeof body.notes === 'string' ? body.notes.slice(0, 500) : null;
  const pickupDate = typeof body.pickup_date === 'string' && body.pickup_date ? body.pickup_date : null;
  const couponCode = typeof body.coupon_code === 'string' && body.coupon_code.trim()
    ? body.coupon_code.trim().toUpperCase()
    : null;

  const db = adminClient();

  // פרופיל: חסום לא יכול להזמין; דרגה/הנחה קובעות את המחיר האמיתי.
  const { data: profile } = await db
    .from('profiles')
    .select('full_name, phone, customer_tier, discount_percent, is_blocked')
    .eq('id', user.id)
    .maybeSingle();
  if ((profile as { is_blocked?: boolean } | null)?.is_blocked) {
    return err('החשבון שלך חסום מביצוע הזמנות. לפרטים נוספים פנו אלינו.', 403, origin);
  }
  const prof = (profile ?? {}) as {
    full_name?: string | null;
    phone?: string | null;
    customer_tier?: string;
    discount_percent?: number;
  };
  const tier = prof.customer_tier ?? 'regular';
  const profileDiscount = Math.min(Math.max(Number(prof.discount_percent) || 0, 0), 100);

  // מוצרים מה-DB בלבד — מחיר מהלקוח מתעלם לחלוטין.
  const ids = [...new Set(items.map((l) => l.product_id))];
  const { data: productsRaw, error: prodErr } = await db
    .from('products')
    .select('id, name, price, wholesale_price, vendor_id, is_active')
    .in('id', ids);
  const products = (productsRaw ?? []) as unknown as DbProduct[];
  if (prodErr || products.length !== ids.length) {
    return err('אחד המוצרים לא נמצא או לא זמין', 400, origin);
  }
  const byId = new Map<string, DbProduct>(products.map((p) => [p.id, p]));
  for (const p of products) {
    if (!p.is_active) return err('אחד המוצרים לא זמין כרגע', 400, origin);
  }

  // קופון — נבדק בשרת: פעיל, בתוקף, ואחוז הנחה חסום 0-100.
  let coupon: { discount_percent: number; vendor_id: string | null } | null = null;
  if (couponCode) {
    const { data: list } = await db
      .from('coupons')
      .select('discount_percent, vendor_id, expires_at')
      .eq('code', couponCode)
      .eq('is_active', true);
    const valid = ((list ?? []) as Array<{ discount_percent: number; vendor_id: string | null; expires_at: string | null }>).find(
      (c) => !c.expires_at || new Date(c.expires_at) >= new Date(),
    );
    if (!valid) return err('קוד קופון לא נמצא, אינו בתוקף, או שפג תוקפו.', 400, origin);
    coupon = {
      discount_percent: Math.min(Math.max(Number(valid.discount_percent) || 0, 0), 100),
      vendor_id: valid.vendor_id ?? null,
    };
  }

  const effectivePrice = (p: DbProduct): number => {
    if (tier === 'wholesale' && p.wholesale_price != null) return Number(p.wholesale_price);
    const base = Number(p.price);
    if (profileDiscount > 0) return round2(base * (1 - profileDiscount / 100));
    return base;
  };

  // קיבוץ לפי ספק — כמו בהתנהגות הקיימת (הזמנה נפרדת לכל קונדיטוריה).
  const groups = new Map<string | null, OrderLine[]>();
  for (const l of items) {
    const p = byId.get(l.product_id)!;
    const key = p.vendor_id ?? null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(l);
  }

  const created: { id: string; vendor_id: string | null; total: number; invoice_number: string }[] = [];
  let idx = 0;
  for (const [vendorId, groupLines] of groups) {
    const priced = groupLines.map((l) => {
      const p = byId.get(l.product_id)!;
      let unit = effectivePrice(p);
      if (coupon && (!coupon.vendor_id || coupon.vendor_id === p.vendor_id)) {
        unit = round2(unit * (1 - coupon.discount_percent / 100));
      }
      return { product: p, quantity: l.quantity, unit_price: unit };
    });
    const groupTotal = round2(
      priced.reduce((sum, l) => sum + l.unit_price * l.quantity, 0),
    );
    const invoiceNumber = `INV-${Date.now().toString().slice(-8)}${idx ? `-${idx}` : ''}`;
    idx += 1;

    const { data: orderRaw, error: orderErr } = await db
      .from('orders')
      .insert({
        user_id: user.id,
        customer_name: prof.full_name || user.email,
        customer_phone: prof.phone ?? null,
        total: groupTotal,
        notes,
        pickup_date: pickupDate,
        invoice_number: invoiceNumber,
        payment_method: paymentMethod,
        vendor_id: vendorId,
        status: 'pending', // נכפה גם בטריגר ב-DB — הלקוח לא יכול לבחור סטטוס
        coupon_code: couponCode,
      })
      .select('id')
      .single();
    const order = orderRaw as { id: string } | null;
    if (orderErr || !order) {
      return err('יצירת ההזמנה נכשלה, נסו שוב', 500, origin);
    }
    const orderItems = priced.map((l) => ({
      order_id: order.id,
      product_id: l.product.id,
      product_name: l.product.name,
      unit_price: l.unit_price,
      quantity: l.quantity,
    }));
    const { error: itemsErr } = await db.from('order_items').insert(orderItems);
    if (itemsErr) {
      return err('יצירת ההזמנה נכשלה, נסו שוב', 500, origin);
    }
    created.push({
      id: order.id,
      vendor_id: vendorId,
      total: groupTotal,
      invoice_number: invoiceNumber,
    });
  }

  return json({ orders: created }, 200, origin);
});
