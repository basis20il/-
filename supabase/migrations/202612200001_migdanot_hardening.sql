-- ============================================================================
-- מגדנות — חיזוק אבטחה (2026-12-20)
-- ============================================================================
-- מה זה עושה:
--   1. מפעיל RLS על כל הטבלאות ומחליף את המדיניות הקיימת במדיניות
--      שמאומתת בצד שרת (is_admin נבדק ב-DB, לא בדפדפן).
--   2. טריגרים שכופים בצד שרת: סטטוס הזמנה תמיד 'pending' ביצירה,
--      מחיר פריט תמיד מהמחירון + דרגה + קופון תקף, וסכום ההזמנה
--      תמיד שווה לסכום הפריטים — גם אם הלקוח שולח ערכים שקריים.
--   3. טריגר שחוסם העלאת הרשאות: משתמש לא יכול להפוך את עצמו לאדמין.
--
-- איך מפעילים (חובה — זה לא קורה מעצמו מהריפו):
--   1. לוח Supabase של הפרויקט → SQL Editor → להדביק את הקובץ הזה → Run.
--   2. לוודא שאין שגיאות, ולבדוק שהאתר עדיין עובד (הזמנה, התחברות, ניהול).
--   3. לתת is_admin=true לאדמין הראשון דרך SQL Editor (כ-postgres):
--        update public.profiles set is_admin = true where id = '<uuid>';
--      (דרך הדפדפן זה חסום בכוונה — רק מה-SQL Editor.)
--   4. לפרוס את פונקציות ה-Edge שב-supabase/functions (ראו SECURITY_README.md).
--
-- בטיחות: הכל בעסקה אחת (BEGIN/COMMIT). אם משהו נכשל — שום דבר לא משתנה.
-- שורות קיימות לא נמחקות ולא משתנות (הטריגרים חלים רק על כתיבות חדשות).
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- עמודת קופון בהזמנה (צריך אותה כדי שהטריגר יחשב הנחה כמו השרת)
-- ---------------------------------------------------------------------------
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS coupon_code text;

-- ---------------------------------------------------------------------------
-- עוזר: האם המשתמש המחובר אדמין — נבדק ב-DB בצד שרת.
-- SECURITY DEFINER כדי לקרוא profiles בלי להיתקע ב-RLS (בלי זה — רקורסיה).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_admin = true
  );
$$;

-- ---------------------------------------------------------------------------
-- עוזר זמני ליצירת מדיניות אידמפוטנטית (נמחק בסוף הקובץ).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._ensure_policy(
  p_table text, p_name text, p_cmd text, p_using text, p_check text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = p_table AND policyname = p_name
  ) THEN
    IF p_cmd = 'INSERT' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (%s)', p_name, p_table, p_check);
    ELSIF p_cmd = 'DELETE' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (%s)', p_name, p_table, p_using);
    ELSIF p_cmd = 'UPDATE' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (%s) WITH CHECK (%s)', p_name, p_table, p_using, COALESCE(p_check, p_using));
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I FOR %s USING (%s)', p_name, p_table, p_cmd, p_using);
    END IF;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- מחיקת כל המדיניות הישנה (מדיניות permissive ישנה היתה מבטלת את החדשה —
-- מדיניות ב-RLS מתחברות ב-OR). אחר כך בונים הכל מחדש.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  r record;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'profiles','orders','order_items','products','coupons','categories',
    'vendors','site_settings','promotions','reviews','notifications',
    'account_entries','category_requests'
  ] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = t) THEN
      FOR r IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
        EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, t);
      END LOOP;
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- profiles — משתמש רואה/מעדכן רק את עצמו; אדמין רואה/מעדכן הכל.
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('profiles', 'profiles_select', 'SELECT',
  'id = auth.uid() OR public.is_admin()');
SELECT public._ensure_policy('profiles', 'profiles_insert_own', 'INSERT',
  NULL, 'id = auth.uid()');
SELECT public._ensure_policy('profiles', 'profiles_update', 'UPDATE',
  'id = auth.uid() OR public.is_admin()',
  'id = auth.uid() OR public.is_admin()');
-- אין מדיניות DELETE — מחיקת פרופילים חסומה ללקוחות (רק service_role).

-- ---------------------------------------------------------------------------
-- orders — לקוח רואה רק את שלו; ספק רואה הזמנות של הספק שלו; אדמין הכל.
-- יצירה: רק של עצמו, ורק סטטוס pending. עדכון: אדמין / בעל ספק / בעלים
-- (הטריגר למטה מגביל מה מותר לשנות בפועל).
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('orders', 'orders_select', 'SELECT',
  'user_id = auth.uid() OR public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = orders.vendor_id AND v.owner_id = auth.uid())');
SELECT public._ensure_policy('orders', 'orders_insert', 'INSERT',
  NULL, 'user_id = auth.uid() AND status = ''pending''');
SELECT public._ensure_policy('orders', 'orders_update', 'UPDATE',
  'public.is_admin() OR user_id = auth.uid() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = orders.vendor_id AND v.owner_id = auth.uid())',
  'public.is_admin() OR user_id = auth.uid() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = orders.vendor_id AND v.owner_id = auth.uid())');
SELECT public._ensure_policy('orders', 'orders_delete', 'DELETE',
  'public.is_admin()');

-- ---------------------------------------------------------------------------
-- order_items — נגיש רק דרך ההזמנה שאליה הפריט שייך.
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('order_items', 'order_items_select', 'SELECT',
  'EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_items.order_id AND (o.user_id = auth.uid() OR public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = o.vendor_id AND v.owner_id = auth.uid())))');
SELECT public._ensure_policy('order_items', 'order_items_insert', 'INSERT',
  NULL, 'EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_items.order_id AND o.user_id = auth.uid() AND o.status = ''pending'')');
SELECT public._ensure_policy('order_items', 'order_items_update', 'UPDATE',
  'public.is_admin()', 'public.is_admin()');
SELECT public._ensure_policy('order_items', 'order_items_delete', 'DELETE',
  'public.is_admin()');

-- ---------------------------------------------------------------------------
-- products / categories / site_settings / promotions — קריאה ציבורית,
-- כתיבה לאדמין בלבד (מוצרים: גם ספק-בעלים על המוצרים של הספק שלו).
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('products', 'products_select', 'SELECT', 'true');
SELECT public._ensure_policy('products', 'products_insert', 'INSERT',
  NULL, 'public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = vendor_id AND v.owner_id = auth.uid())');
SELECT public._ensure_policy('products', 'products_update', 'UPDATE',
  'public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = products.vendor_id AND v.owner_id = auth.uid())',
  'public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = products.vendor_id AND v.owner_id = auth.uid())');
SELECT public._ensure_policy('products', 'products_delete', 'DELETE',
  'public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = products.vendor_id AND v.owner_id = auth.uid())');

SELECT public._ensure_policy('categories', 'categories_select', 'SELECT', 'true');
SELECT public._ensure_policy('categories', 'categories_insert', 'INSERT', NULL, 'public.is_admin()');
SELECT public._ensure_policy('categories', 'categories_update', 'UPDATE', 'public.is_admin()', 'public.is_admin()');
SELECT public._ensure_policy('categories', 'categories_delete', 'DELETE', 'public.is_admin()');

SELECT public._ensure_policy('site_settings', 'site_settings_select', 'SELECT', 'true');
SELECT public._ensure_policy('site_settings', 'site_settings_insert', 'INSERT', NULL, 'public.is_admin()');
SELECT public._ensure_policy('site_settings', 'site_settings_update', 'UPDATE', 'public.is_admin()', 'public.is_admin()');
SELECT public._ensure_policy('site_settings', 'site_settings_delete', 'DELETE', 'public.is_admin()');

SELECT public._ensure_policy('promotions', 'promotions_select', 'SELECT', 'true');
SELECT public._ensure_policy('promotions', 'promotions_insert', 'INSERT', NULL, 'public.is_admin()');
SELECT public._ensure_policy('promotions', 'promotions_update', 'UPDATE', 'public.is_admin()', 'public.is_admin()');
SELECT public._ensure_policy('promotions', 'promotions_delete', 'DELETE', 'public.is_admin()');

-- ---------------------------------------------------------------------------
-- coupons — קודי קופון הם ציבוריים מטבעם (הם נועדו להתפרסם); ההגנה האמיתית
-- היא אימות בשרת בעת ההזמנה (פעיל, בתוקף, אחוז חסום). כתיבה: אדמין / ספק.
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('coupons', 'coupons_select', 'SELECT', 'true');
SELECT public._ensure_policy('coupons', 'coupons_insert', 'INSERT',
  NULL, 'public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = vendor_id AND v.owner_id = auth.uid())');
SELECT public._ensure_policy('coupons', 'coupons_update', 'UPDATE',
  'public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = coupons.vendor_id AND v.owner_id = auth.uid())',
  'public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = coupons.vendor_id AND v.owner_id = auth.uid())');
SELECT public._ensure_policy('coupons', 'coupons_delete', 'DELETE',
  'public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = coupons.vendor_id AND v.owner_id = auth.uid())');

-- ---------------------------------------------------------------------------
-- vendors — קריאה ציבורית; יצירה של עצמו; עדכון של עצמו או אדמין.
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('vendors', 'vendors_select', 'SELECT', 'true');
SELECT public._ensure_policy('vendors', 'vendors_insert', 'INSERT',
  NULL, 'owner_id = auth.uid()');
SELECT public._ensure_policy('vendors', 'vendors_update', 'UPDATE',
  'owner_id = auth.uid() OR public.is_admin()',
  'owner_id = auth.uid() OR public.is_admin()');
SELECT public._ensure_policy('vendors', 'vendors_delete', 'DELETE', 'public.is_admin()');

-- ---------------------------------------------------------------------------
-- reviews — קריאה ציבורית; כתיבה של עצמו; אדמין יכול למחוק/לעדכן.
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('reviews', 'reviews_select', 'SELECT', 'true');
SELECT public._ensure_policy('reviews', 'reviews_insert', 'INSERT',
  NULL, 'user_id = auth.uid()');
SELECT public._ensure_policy('reviews', 'reviews_update', 'UPDATE',
  'user_id = auth.uid() OR public.is_admin()',
  'user_id = auth.uid() OR public.is_admin()');
SELECT public._ensure_policy('reviews', 'reviews_delete', 'DELETE',
  'user_id = auth.uid() OR public.is_admin()');

-- ---------------------------------------------------------------------------
-- notifications — רק לבעלים או לאדמין. יצירה: אדמין (service_role עוקף RLS
-- ויוצר התראות מפונקציית השרת).
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('notifications', 'notifications_select', 'SELECT',
  'user_id = auth.uid() OR public.is_admin()');
SELECT public._ensure_policy('notifications', 'notifications_insert', 'INSERT',
  NULL, 'public.is_admin()');
SELECT public._ensure_policy('notifications', 'notifications_delete', 'DELETE',
  'public.is_admin()');

-- ---------------------------------------------------------------------------
-- account_entries — לקוח רואה רק את הכרטסת שלו; כתיבה לאדמין בלבד.
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('account_entries', 'account_entries_select', 'SELECT',
  'user_id = auth.uid() OR public.is_admin()');
SELECT public._ensure_policy('account_entries', 'account_entries_insert', 'INSERT',
  NULL, 'public.is_admin()');
SELECT public._ensure_policy('account_entries', 'account_entries_delete', 'DELETE',
  'public.is_admin()');

-- ---------------------------------------------------------------------------
-- category_requests — ספק רואה את הבקשות שלו; עדכון לאדמין בלבד.
-- ---------------------------------------------------------------------------
SELECT public._ensure_policy('category_requests', 'category_requests_select', 'SELECT',
  'public.is_admin() OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = category_requests.vendor_id AND v.owner_id = auth.uid())');
SELECT public._ensure_policy('category_requests', 'category_requests_insert', 'INSERT',
  NULL, 'EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = vendor_id AND v.owner_id = auth.uid())');
SELECT public._ensure_policy('category_requests', 'category_requests_update', 'UPDATE',
  'public.is_admin()', 'public.is_admin()');
SELECT public._ensure_policy('category_requests', 'category_requests_delete', 'DELETE',
  'public.is_admin()');

-- ============================================================================
-- טריגרים — אכיפה בצד שרת גם אם מישהו עוקף את הלקוח לגמרי.
-- ============================================================================

-- 1. הזמנה חדשה: סטטוס תמיד pending, ובעלים תמיד המשתמש המחובר.
CREATE OR REPLACE FUNCTION public.orders_insert_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.status := 'pending';
  IF auth.uid() IS NOT NULL THEN
    NEW.user_id := auth.uid();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS orders_insert_guard ON public.orders;
CREATE TRIGGER orders_insert_guard
  BEFORE INSERT ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_insert_guard();

-- 2. פריט הזמנה: מחיר ושם תמיד מה-DB (מחירון + דרגה + קופון תקף).
--    גם אם הלקוח שולח unit_price=1 — הוא נדרס כאן.
CREATE OR REPLACE FUNCTION public.order_items_price_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_price numeric; v_wholesale numeric; v_vendor uuid; v_active boolean; v_name text;
  v_tier text; v_disc numeric;
  v_coupon_pct numeric := 0; v_coupon_vendor uuid;
  v_order_user uuid; v_coupon_code text;
  v_base numeric;
BEGIN
  SELECT price, wholesale_price, vendor_id, is_active, name
    INTO v_price, v_wholesale, v_vendor, v_active, v_name
    FROM public.products WHERE id = NEW.product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'product not found'; END IF;
  IF NOT v_active THEN RAISE EXCEPTION 'product not active'; END IF;
  IF NEW.quantity IS NULL OR NEW.quantity < 1 OR NEW.quantity > 100 THEN
    RAISE EXCEPTION 'invalid quantity';
  END IF;

  SELECT user_id, coupon_code INTO v_order_user, v_coupon_code
    FROM public.orders WHERE id = NEW.order_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'order not found'; END IF;

  SELECT customer_tier, discount_percent INTO v_tier, v_disc
    FROM public.profiles WHERE id = v_order_user;

  IF v_tier = 'wholesale' AND v_wholesale IS NOT NULL THEN
    v_base := v_wholesale;
  ELSIF v_disc IS NOT NULL AND v_disc > 0 THEN
    v_base := ROUND(v_price * (1 - LEAST(v_disc, 100) / 100.0), 2);
  ELSE
    v_base := v_price;
  END IF;

  IF v_coupon_code IS NOT NULL THEN
    SELECT discount_percent, vendor_id INTO v_coupon_pct, v_coupon_vendor
      FROM public.coupons
      WHERE code = v_coupon_code AND is_active
        AND (expires_at IS NULL OR expires_at >= now());
    IF FOUND AND (v_coupon_vendor IS NULL OR v_coupon_vendor = v_vendor) THEN
      v_base := ROUND(v_base * (1 - LEAST(v_coupon_pct, 100) / 100.0), 2);
    END IF;
  END IF;

  NEW.unit_price := v_base;
  NEW.product_name := v_name;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS order_items_price_guard ON public.order_items;
CREATE TRIGGER order_items_price_guard
  BEFORE INSERT OR UPDATE ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.order_items_price_guard();

-- 3. סכום ההזמנה תמיד שווה לסכום הפריטים (נדרס אחרי כל שינוי פריטים).
CREATE OR REPLACE FUNCTION public.orders_recompute_total()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_order uuid;
BEGIN
  v_order := COALESCE(NEW.order_id, OLD.order_id);
  UPDATE public.orders SET total = (
    SELECT COALESCE(SUM(unit_price * quantity), 0)
    FROM public.order_items WHERE order_id = v_order
  ) WHERE id = v_order;
  RETURN COALESCE(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS orders_recompute_total ON public.order_items;
CREATE TRIGGER orders_recompute_total
  AFTER INSERT OR UPDATE OR DELETE ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.orders_recompute_total();

-- 4. חסימת העלאת הרשאות: רק אדמין (או service_role/postgres) יכול לשנות is_admin.
CREATE OR REPLACE FUNCTION public.profiles_privilege_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_admin IS DISTINCT FROM OLD.is_admin
     AND auth.uid() IS NOT NULL
     AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'cannot change admin flag';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS profiles_privilege_guard ON public.profiles;
CREATE TRIGGER profiles_privilege_guard
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.profiles_privilege_guard();

-- 5. עדכון הזמנה: לקוח לא יכול לשנות כלום בהזמנה שלו (הסכום מתעדכן רק
--    דרך טריגר 3); ספק-בעלים יכול לשנות רק סטטוס; אדמין יכול הכל.
CREATE OR REPLACE FUNCTION public.orders_update_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF public.is_admin() OR auth.uid() IS NULL THEN
    RETURN NEW; -- אדמין, service_role או postgres
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.vendors v
    WHERE v.id = OLD.vendor_id AND v.owner_id = auth.uid()
  ) THEN
    -- ספק-בעלים: רק סטטוס (והסכום שטריגר 3 מעדכן) מותר לשנות.
    IF NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
      OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone
      OR NEW.notes IS DISTINCT FROM OLD.notes
      OR NEW.pickup_date IS DISTINCT FROM OLD.pickup_date
      OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
      OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
      OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
      OR NEW.coupon_code IS DISTINCT FROM OLD.coupon_code THEN
      RAISE EXCEPTION 'vendors may only change order status';
    END IF;
    RETURN NEW;
  END IF;

  -- כל השאר (לקוח): רק הסכום מותר להשתנות (עדכון אוטומטי של טריגר 3).
  IF NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
    OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone
    OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.notes IS DISTINCT FROM OLD.notes
    OR NEW.pickup_date IS DISTINCT FROM OLD.pickup_date
    OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
    OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
    OR NEW.coupon_code IS DISTINCT FROM OLD.coupon_code THEN
    RAISE EXCEPTION 'customers cannot modify orders';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS orders_update_guard ON public.orders;
CREATE TRIGGER orders_update_guard
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_update_guard();

-- ניקוי עוזר זמני.
DROP FUNCTION public._ensure_policy(text, text, text, text, text);

COMMIT;

-- ============================================================================
-- בדיקות מהירות אחרי ההרצה (SQL Editor):
--   1. select * from pg_policies where schemaname='public';  -- לראות מדיניות
--   2. להתחבר לאתר כלקוח רגיל ולבצע הזמנה תקינה — חייבת לעבור כרגיל.
--   3. לנסות כספק לשנות סטטוס של הזמנה של ספק אחר — חייב להידחות.
-- ============================================================================
