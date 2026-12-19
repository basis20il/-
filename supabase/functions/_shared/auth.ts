// אימות משתמש + בדיקת אדמין בצד שרת לפונקציות Edge של מגדנות.
// לעולם לא סומכים על profile.is_admin שמגיע מהדפדפן — תמיד בודקים ב-DB.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

export function adminClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')!;
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  return createClient(url, key, { auth: { persistSession: false } });
}

export interface AuthedUser {
  id: string;
  email: string | undefined;
}

/** מאמת JWT של משתמש מהכותרת Authorization. מחזיר null אם אין/לא תקין. */
export async function authedUser(req: Request): Promise<AuthedUser | null> {
  const auth = req.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return null;
  try {
    const { data, error } = await adminClient().auth.getUser(token);
    if (error || !data.user) return null;
    return { id: data.user.id, email: data.user.email };
  } catch {
    return null;
  }
}

/** האם המשתמש אדמין — נבדק ב-DB בצד שרת, לא בלקוח. */
export async function isAdmin(userId: string): Promise<boolean> {
  const { data } = await adminClient()
    .from('profiles')
    .select('is_admin')
    .eq('id', userId)
    .maybeSingle();
  return (data as { is_admin?: boolean } | null)?.is_admin === true;
}

/** האם המשתמש הוא הבעלים של הספק הזה. */
export async function ownsVendor(userId: string, vendorId: string): Promise<boolean> {
  const { data } = await adminClient()
    .from('vendors')
    .select('id')
    .eq('id', vendorId)
    .eq('owner_id', userId)
    .maybeSingle();
  return !!data;
}
