import React, { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

export const SITE_URL = 'https://migdanot.2269702.xyz';
const BRAND = 'מגדנות בטעם של עוד';

type PageMeta = { title: string; description: string; noindex?: boolean };

const DEFAULT: PageMeta = {
  title: `${BRAND} | קונדיטוריה בנתיבות – עוגות ומתוקים לאירועים`,
  description: 'מגדנות בטעם של עוד – קונדיטוריה משפחתית בנתיבות. עוגות מעוצבות, מאפים טריים, פרלינים ומגשי מתוקים לאירועים. הזמנה אונליין, משלוחים ואיסוף עצמי.',
};

const PAGES: Record<string, PageMeta> = {
  '/': DEFAULT,
  '/menu': { title: `תפריט ומחירים – עוגות, מאפים ומתוקים | ${BRAND}`, description: 'כל העוגות, המאפים, הפרלינים ומגשי האירוח של מגדנות בטעם של עוד בנתיבות, עם מחירים והזמנה אונליין.' },
  '/about': { title: `אודות – קונדיטוריה משפחתית בנתיבות | ${BRAND}`, description: 'הסיפור של מגדנות בטעם של עוד: קונדיטוריה משפחתית בלב נתיבות שאופה עוגות ומתוקים לאירועים מכל הגדלים.' },
  '/contact': { title: `צור קשר והזמנות לאירועים | ${BRAND}`, description: 'הרב חזני 1, נתיבות. טלפון 077-2269702. אפשר להשאיר פנייה להזמנות מיוחדות, לאירועים ולמגשי מתוקים.' },
  '/accessibility': { title: `הצהרת נגישות | ${BRAND}`, description: 'הצהרת הנגישות של אתר מגדנות בטעם של עוד.' },
  '/privacy-policy': { title: `מדיניות פרטיות | ${BRAND}`, description: 'מדיניות הפרטיות של אתר מגדנות בטעם של עוד.' },
};

const PRIVATE = ['/login', '/cart', '/account', '/admin', '/vendor-dashboard', '/data-deletion'];

const setMeta = (attr: 'name' | 'property', key: string, content: string) => {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.content = content;
};

export const Seo: React.FC = () => {
  const { pathname } = useLocation();

  useEffect(() => {
    const meta = PAGES[pathname] ?? { ...DEFAULT, noindex: PRIVATE.some(p => pathname.startsWith(p)) };
    // Vendor pages set their own title from data; only fix canonical/robots here.
    const isVendor = pathname.startsWith('/vendor/');
    if (!isVendor) {
      document.title = meta.title;
      setMeta('name', 'description', meta.description);
      setMeta('property', 'og:title', meta.title);
      setMeta('property', 'og:description', meta.description);
      setMeta('name', 'twitter:title', meta.title);
      setMeta('name', 'twitter:description', meta.description);
    }
    const url = SITE_URL + (pathname === '/' ? '/' : pathname.replace(/\/$/, ''));
    setMeta('property', 'og:url', url);
    setMeta('name', 'robots', meta.noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large');
    let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'canonical';
      document.head.appendChild(link);
    }
    link.href = url;
  }, [pathname]);

  return null;
};
