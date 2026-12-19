# מגדנות — חיזוק אבטחה: הוראות הפעלה

> אין מיזוג ואין פריסה אוטומטית. אחרי אישור המיזוג, מבצעים את הצעדים
> האלה בסדר הזה — ורק אז האתר מוגן באמת. הקוד לבד לא מספיק: חלק
> מההגנה חי בלוח Supabase, לא בריפו.

## 0. מה תוקן בקוד (בענף הזה)

- `src/pages/Cart.tsx` — ההזמנה נוצרת דרך פונקציית השרת `place-order`
  במקום insert ישיר ל-`orders`/`order_items`. מחיר, סכום וסטטוס לא
  מגיעים יותר מהדפדפן.
- `src/lib/supabase.ts` — נוספו `placeSecureOrder()` ו-`adminSetOrderStatus()`,
  ו-`sendContactEmail()` מקבלת טוקן Turnstile אופציונלי.
- `src/pages/Home.tsx` — JSON-LD מבריח `</` ל-`<\/` (לא יישבר script).
- `src/components/ProtectedRoute.tsx` — הערה: בדיקת הלקוח היא נוחות
  תצוגה בלבד; האכיפה האמיתית היא RLS + פונקציות שרת.
- `.env.example` — ערכים אמיתיים הוחלפו ב-placeholder.
- `supabase/functions/place-order` — יצירת הזמנה מאומתת בשרת.
- `supabase/functions/admin-action` — שינוי סטטוס הזמנה / חסימת לקוח
  עם בדיקת אדמין/בעלות בשרת.
- `supabase/functions/send-contact-email` — הגבלת קצב + Turnstile +
  שליחה דרך Resend (fail-closed אם לא הוגדר).
- `supabase/migrations/202612200001_migdanot_hardening.sql` — RLS + טריגרים.

## 1. הרצת המיגרציה (חובה, לפני הפריסה)

1. לוח Supabase → SQL Editor → להדביק את קובץ המיגרציה → Run.
2. לוודא שאין שגיאות.
3. לתת הרשאת אדמין לאדמין הראשון (דרך SQL Editor בלבד):
   `update public.profiles set is_admin = true where id = '<uuid>';`
4. בדיקות: לקוח רגיל מבצע הזמנה תקינה (חייבת לעבור); ספק מנסה לשנות
   סטטוס של הזמנה של ספק אחר (חייב להידחות); לקוח מנסה לעדכן
   `is_admin` של עצמו דרך ה-API (חייב להידחות).

## 2. פריסת פונקציות ה-Edge (חובה)

```bash
supabase link --project-ref <ref>
supabase functions deploy place-order
supabase functions deploy admin-action
supabase functions deploy send-contact-email
```

סודות להגדרה בלוח Supabase → Edge Functions → Secrets:
- `TURNSTILE_SECRET_KEY` — סוד Turnstile (לא מפתח האתר). בלי זה אימות
  אנושי לא נאכף בטופס יצירת הקשר.
- `RESEND_API_KEY` + `CONTACT_TO_EMAIL` — לשליחת מייל מטופס יצירת הקשר.
  בלי זה הטופס מחזיר 503 (בכוונה — לא "מצליח" בשקט בלי לשלוח).
- `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` — מוגדרים אוטומטית.

## 3. חיבור Turnstile בטופס יצירת הקשר

ב-`src/pages/Contact.tsx` (ו-`DataDeletion.tsx`) צריך להוסיף את ווידג'ט
Turnstile של Cloudflare ולהעביר את הטוקן ל-`sendContactEmail`:
`sendContactEmail({ ..., captchaToken: token })`.
עד שמחברים אותו — הטופס עובד כמו היום, עם הגבלת קצב בשרת בלבד.

## 4. סיבוב סודות (חובה — הערכים הישנים היו בריפו ציבורי)

- מפתח ה-anon של Supabase שהיה ב-`.env.example`: הוא מפתח ציבורי
  מטבעו, אבל אחרי שהיה חשוף — מומלץ לסובב אותו בלוח Supabase
  (Settings → API → Rotate anon key) ולעדכן את `.env` בפריסה.
- לבדוק שאין `.env` אמיתי שנדחף לריפו (`.env` צריך להיות ב-`.gitignore`).

## 5. מה נשאר פתוח (לא תוקן בענף הזה)

- שאר הכתיבות ב-`Admin.tsx` (מוצרים, קופונים, קטגוריות, דרגות לקוח,
  הגדרות אתר) נשארות ישירות מהלקוח — הן מוגנות עכשיו על ידי RLS
  (כתיבה לאדמין/ספק-בעלים בלבד, מאומת בשרת). מומלץ להעביר אותן
  בהדרגה ל-`admin-action` כמו שינוי הסטטוס.
- שליחת מייל מטופס יצירת הקשר תלויה בספק המייל שהיה בפרודקשן עד היום —
  הוא לא נמצא בריפו. אם הוא לא Resend, צריך להתאים את
  `send-contact-email/index.ts` לספק הקיים לפני הפריסה.
- אין בדיקות אוטומטיות בריפו הזה (אין סקריפט test) — הבדיקה היא build
  + בדיקה ידנית לפי סעיף 1.
