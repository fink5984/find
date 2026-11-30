/**
 * Seed fixtures — ILLUSTRATIVE DATA ONLY.
 *
 * All houses, auctions, lots, descriptions and prices below are fictional and were written for
 * this project. No data was scraped or copied from any real marketplace or auction house.
 * Images are locally generated placeholder SVGs (apps/web/public/media/placeholders), uploaded
 * to object storage under u/seed/ by `pnpm media:sync` (local storage or R2).
 *
 * Besides the public catalogue, the fixtures deliberately include rows that must NEVER be
 * public (draft lots, a draft auction, a cancelled auction, a draft house) so that tests can
 * prove they are excluded.
 */

export type PlaceholderKind =
  | "vase"
  | "bowl"
  | "book"
  | "watch"
  | "painting"
  | "print"
  | "chair"
  | "lamp"
  | "ring"
  | "coin"
  | "map"
  | "candlestick";

export interface CategoryFixture {
  slug: string;
  nameHe: string;
  nameEn: string;
  sortOrder: number;
}

export interface HouseFixture {
  slug: string;
  name: string;
  description: string;
  city: string;
  countryCode: string;
  timezone: string;
  websiteUrl: string | null;
  published: boolean;
}

export interface LotFixture {
  lotNumber: string;
  title: string;
  description: string;
  category: string | null;
  /** Major units; converted to minor units (× 10^exponent) by the seeder. */
  start: number;
  estimate?: [number, number];
  kind: PlaceholderKind;
  /** Number of images (1–3). */
  images?: number;
  status?: "QUEUED" | "OPEN" | "SOLD" | "UNSOLD" | "WITHDRAWN";
  draft?: boolean;
}

export interface AuctionFixture {
  house: string;
  slug: string;
  title: string;
  description: string;
  format: "LIVE" | "TIMED";
  status: "DRAFT" | "PUBLISHED" | "OPEN" | "CLOSED" | "CANCELLED";
  /** Offset from today's UTC midnight. */
  startDays: number;
  startHourUtc: number;
  endDays?: number;
  endHourUtc?: number;
  timezone: string;
  currency: "ILS" | "USD";
  location: string | null;
  lots: LotFixture[];
}

export const categories: CategoryFixture[] = [
  { slug: "art-design", nameHe: "אמנות ועיצוב", nameEn: "Art & Design", sortOrder: 10 },
  { slug: "ceramics-glass", nameHe: "קרמיקה וזכוכית", nameEn: "Ceramics & Glass", sortOrder: 20 },
  { slug: "furniture", nameHe: "רהיטים ותאורה", nameEn: "Furniture & Lighting", sortOrder: 30 },
  { slug: "books-manuscripts", nameHe: "ספרים וכתבי יד", nameEn: "Books & Manuscripts", sortOrder: 40 },
  { slug: "judaica", nameHe: "יודאיקה", nameEn: "Judaica", sortOrder: 50 },
  { slug: "maps-prints", nameHe: "מפות והדפסים", nameEn: "Maps & Prints", sortOrder: 60 },
  { slug: "watches-jewelry", nameHe: "שעונים ותכשיטים", nameEn: "Watches & Jewellery", sortOrder: 70 },
  { slug: "coins-medals", nameHe: "מטבעות ומדליות", nameEn: "Coins & Medals", sortOrder: 80 },
];

export const houses: HouseFixture[] = [
  {
    slug: "beit-arava",
    name: "בית ארבה למכירות פומביות",
    description:
      "בית מכירות דמיוני לצורכי הדגמה. מתמחה באמנות ועיצוב ישראלי, קרמיקה, רהיטים ויודאיקה. הנתונים בעמוד זה הם להמחשה בלבד.",
    city: "תל אביב",
    countryCode: "IL",
    timezone: "Asia/Jerusalem",
    websiteUrl: null,
    published: true,
  },
  {
    slug: "shaked-rare-books",
    name: "שקד — ספרים נדירים",
    description:
      "בית מכירות דמיוני לצורכי הדגמה. ספרים נדירים, כתבי יד, מפות והדפסים במכירות מקוונות מתוזמנות. הנתונים להמחשה בלבד.",
    city: "חיפה",
    countryCode: "IL",
    timezone: "Asia/Jerusalem",
    websiteUrl: null,
    published: true,
  },
  {
    slug: "northlight-auctions",
    name: "Northlight Auctions",
    description:
      "A fictional auction house created for demonstration purposes. Watches, jewellery, prints and maps. All data on this page is illustrative.",
    city: "New York",
    countryCode: "US",
    timezone: "America/New_York",
    websiteUrl: null,
    published: true,
  },
  {
    // Never public: used by tests to prove draft houses (and everything under them) are hidden.
    slug: "draft-house-preview",
    name: "בית מכירות בהקמה (טיוטה)",
    description: "Draft house — must never appear publicly.",
    city: "ירושלים",
    countryCode: "IL",
    timezone: "Asia/Jerusalem",
    websiteUrl: null,
    published: false,
  },
];

export const auctions: AuctionFixture[] = [
  {
    house: "beit-arava",
    // Same slug exists under northlight-auctions: slugs are unique per house only.
    slug: "highlights-2026",
    title: "אמנות ועיצוב ישראלי — מבחר החורף",
    description:
      "מכירה חיה של אמנות, קרמיקה, זכוכית ורהיטים מאמצע המאה. הצפייה המוקדמת בפריטים מתקיימת בתיאום מראש. נתוני דוגמה.",
    format: "LIVE",
    status: "PUBLISHED",
    startDays: 3,
    startHourUtc: 17,
    timezone: "Asia/Jerusalem",
    currency: "ILS",
    location: "תל אביב והמכירה המקוונת",
    lots: [
      { lotNumber: "1", title: "כד קרמיקה בעבודת יד, זיגוג אפר", description: "כד מסובב באבניים עם זיגוג אפר בגווני חול וחום. גובה 34 ס״מ. חתום בתחתית. סימני שימוש קלים.", category: "ceramics-glass", start: 1200, estimate: [1500, 2000], kind: "vase", images: 2 },
      { lotNumber: "2", title: "קערת קרמיקה רחבה, שנות ה-60", description: "קערה רחבה בזיגוג תכלת עם שוליים כהים. קוטר 31 ס״מ. מצב טוב מאוד.", category: "ceramics-glass", start: 600, estimate: [800, 1200], kind: "bowl" },
      { lotNumber: "3", title: "ציור שמן — נוף גלילי", description: "שמן על בד, 60×80 ס״מ. נוף גבעות בשעת אחר הצהריים. חתום בפינה השמאלית התחתונה. ממוסגר.", category: "art-design", start: 4000, estimate: [6000, 8000], kind: "painting", images: 3 },
      { lotNumber: "4", title: "הדפס משי חתום, מהדורה 12/50", description: "הדפס משי בצבעים, 50×70 ס״מ. חתום וממוספר בעיפרון. נייר במצב טוב.", category: "art-design", start: 900, estimate: [1200, 1600], kind: "print" },
      { lotNumber: "4A", title: "הדפס משי מאותה סדרה, מהדורה 31/50", description: "פריט משלים לפריט 4. הדפס משי בצבעים, 50×70 ס״מ. חתום וממוספר.", category: "art-design", start: 900, estimate: [1200, 1600], kind: "print" },
      { lotNumber: "5", title: "כיסא עץ מעוצב, אלון מלא", description: "כיסא בעיצוב מודרניסטי, אלון מלא ומושב קלוע. גובה 78 ס״מ. חוזק מחדש.", category: "furniture", start: 1500, estimate: [2000, 2800], kind: "chair", images: 2 },
      { lotNumber: "6", title: "מנורת שולחן פליז, אמצע המאה", description: "מנורת שולחן מפליז עם אהיל מתכת מתכוונן. גובה 46 ס״מ. החיווט הוחלף.", category: "furniture", start: 700, estimate: [900, 1300], kind: "lamp" },
      { lotNumber: "7", title: "אגרטל זכוכית מנופחת", description: "זכוכית מנופחת ביד בגוון ענבר. גובה 28 ס״מ. ללא סדקים.", category: "ceramics-glass", start: 500, estimate: [700, 1000], kind: "vase" },
      { lotNumber: "8", title: "רישום פחם — דיוקן", description: "פחם על נייר, 40×55 ס״מ. דיוקן אישה. חתום ומתוארך. ממוסגר מאחורי זכוכית.", category: "art-design", start: 1100, estimate: [1500, 2200], kind: "painting" },
      { lotNumber: "9", title: "פריט בהכנה — טרם פורסם", description: "טיוטה פנימית. אסור שתופיע באתר.", category: "art-design", start: 100, kind: "vase", draft: true },
      { lotNumber: "10", title: "שולחן צד מעץ אגוז", description: "שולחן צד בעץ אגוז עם מגירה אחת. הפריט נמשך מהמכירה.", category: "furniture", start: 800, estimate: [1000, 1400], kind: "chair", status: "WITHDRAWN" },
    ],
  },
  {
    house: "beit-arava",
    slug: "judaica-december",
    title: "יודאיקה ופריטי מורשת",
    description: "מכירה חיה של כלי כסף, ספרים ומפות. כל התיאורים והמחירים הם נתוני דוגמה.",
    format: "LIVE",
    status: "PUBLISHED",
    startDays: 10,
    startHourUtc: 16,
    timezone: "Asia/Jerusalem",
    currency: "ILS",
    location: "תל אביב והמכירה המקוונת",
    lots: [
      { lotNumber: "1", title: "זוג פמוטי כסף לשבת", description: "זוג פמוטים מכסף בעבודת יד, גובה 26 ס״מ. חותמות צורף. משקל כולל כ-540 גרם.", category: "judaica", start: 3000, estimate: [4000, 6000], kind: "candlestick", images: 2 },
      { lotNumber: "2", title: "גביע קידוש כסף, עבודת רקע", description: "גביע כסף עם עיטורי רקע של גפנים. גובה 14 ס״מ.", category: "judaica", start: 1400, estimate: [1800, 2500], kind: "candlestick" },
      { lotNumber: "3", title: "מגילת אסתר בנרתיק עץ", description: "מגילה על קלף בנרתיק עץ מגולף. גובה הנרתיק 30 ס״מ.", category: "books-manuscripts", start: 5000, estimate: [7000, 9000], kind: "book" },
      { lotNumber: "4", title: "חנוכייה פליז, צפון אפריקה", description: "חנוכיית קיר מפליז יצוק עם גב מנוקב. 24×27 ס״מ.", category: "judaica", start: 1600, estimate: [2000, 3000], kind: "candlestick" },
      { lotNumber: "5", title: "מפת ארץ ישראל, תחריט", description: "תחריט מוכתם ביד, 38×50 ס״מ. שוליים רחבים, כתם קל בפינה.", category: "maps-prints", start: 2200, estimate: [3000, 4000], kind: "map" },
      { lotNumber: "6", title: "מדליית זיכרון ממלכתית", description: "מדליית כסף בקופסת המקור. קוטר 45 מ״מ.", category: "coins-medals", start: 350, estimate: [450, 650], kind: "coin" },
      { lotNumber: "7", title: "טיוטה — ממתין לצילום", description: "טיוטה פנימית.", category: "judaica", start: 100, kind: "candlestick", draft: true },
    ],
  },
  {
    house: "shaked-rare-books",
    slug: "rare-books-winter",
    title: "ספרים נדירים וכתבי יד — מכירה מקוונת",
    description: "מכירה מתוזמנת: הפריטים נסגרים בזה אחר זה במועד הסיום. נתוני דוגמה.",
    format: "TIMED",
    status: "OPEN",
    startDays: -2,
    startHourUtc: 8,
    endDays: 5,
    endHourUtc: 18,
    timezone: "Asia/Jerusalem",
    currency: "ILS",
    location: "מקוון",
    lots: [
      { lotNumber: "1", title: "ספר בכריכת עור, דפוס ונציה", description: "כריכת עור מקורית עם הטבעה עיוורת. 412 עמודים. כתמי זמן.", category: "books-manuscripts", start: 2500, estimate: [3500, 5000], kind: "book", images: 2 },
      { lotNumber: "2", title: "מחזור תפילה בכתב יד", description: "כתב יד על נייר, 186 דפים. כריכה מאוחרת.", category: "books-manuscripts", start: 6000, estimate: [8000, 12000], kind: "book" },
      { lotNumber: "3", title: "אטלס היסטורי, מהדורה ראשונה", description: "42 לוחות מפות. חלק מהלוחות מוכתמים ביד.", category: "maps-prints", start: 3200, estimate: [4000, 6000], kind: "map", images: 2 },
      { lotNumber: "4", title: "אוסף מכתבים מתקופת המנדט", description: "28 מכתבים ומעטפות. חלקם עם בולים.", category: "books-manuscripts", start: 900, estimate: [1200, 1800], kind: "book" },
      { lotNumber: "5", title: "מפת ירושלים, ליתוגרפיה", description: "ליתוגרפיה, 45×60 ס״מ. קרע קטן משוקם בשוליים.", category: "maps-prints", start: 1800, estimate: [2500, 3500], kind: "map" },
      { lotNumber: "6", title: "ספר שירה עם הקדשת המחבר", description: "מהדורה ראשונה עם הקדשה בכתב יד בדף השער.", category: "books-manuscripts", start: 700, estimate: [900, 1400], kind: "book" },
      { lotNumber: "7", title: "לוח שנה עברי מאויר", description: "הדפס בצבעים, 35×48 ס״מ.", category: "maps-prints", start: 400, estimate: [500, 800], kind: "print" },
      { lotNumber: "8", title: "טיוטה — תיאור חסר", description: "טיוטה פנימית.", category: "books-manuscripts", start: 100, kind: "book", draft: true },
    ],
  },
  {
    house: "northlight-auctions",
    slug: "highlights-2026",
    title: "Watches & Jewellery — Winter Highlights",
    description: "A live sale of wristwatches, pocket watches and fine jewellery. Illustrative sample data.",
    format: "LIVE",
    status: "PUBLISHED",
    startDays: 14,
    startHourUtc: 23,
    timezone: "America/New_York",
    currency: "USD",
    location: "New York & online",
    lots: [
      { lotNumber: "1", title: "Steel automatic wristwatch, 1960s", description: "Stainless steel case, 36 mm. Automatic movement, running at time of cataloguing. Later strap.", category: "watches-jewelry", start: 1800, estimate: [2000, 3000], kind: "watch", images: 2 },
      { lotNumber: "2", title: "Gold-tone chronograph", description: "Two-register chronograph, 38 mm. Manual wind. Light wear to case.", category: "watches-jewelry", start: 1200, estimate: [1500, 2200], kind: "watch" },
      { lotNumber: "3", title: "Sapphire and diamond cluster ring", description: "Oval sapphire within a diamond surround. Ring size 6.", category: "watches-jewelry", start: 2400, estimate: [3000, 4500], kind: "ring", images: 2 },
      { lotNumber: "4", title: "Cultured pearl strand", description: "Single strand of cultured pearls, 45 cm, with silver clasp.", category: "watches-jewelry", start: 600, estimate: [800, 1200], kind: "ring" },
      { lotNumber: "5", title: "Engraved pocket watch", description: "Open-face pocket watch with engraved case, 50 mm. Key-wind.", category: "watches-jewelry", start: 500, estimate: [700, 1000], kind: "watch" },
      { lotNumber: "6", title: "Signet ring", description: "Gold signet ring with blank oval face. Ring size 9.", category: "watches-jewelry", start: 450, estimate: [600, 900], kind: "ring" },
      { lotNumber: "7", title: "Draft — awaiting condition report", description: "Internal draft.", category: "watches-jewelry", start: 100, kind: "watch", draft: true },
    ],
  },
  {
    house: "northlight-auctions",
    slug: "prints-maps-autumn",
    title: "Prints & Maps — Autumn Sale",
    description: "A past live sale of prints, maps and coins. Results shown as lot status only. Illustrative sample data.",
    format: "LIVE",
    status: "CLOSED",
    startDays: -30,
    startHourUtc: 23,
    timezone: "America/New_York",
    currency: "USD",
    location: "New York & online",
    lots: [
      { lotNumber: "1", title: "Hand-coloured map of the Levant", description: "Copper engraving with later hand colour, 40×52 cm.", category: "maps-prints", start: 900, estimate: [1200, 1800], kind: "map", status: "SOLD" },
      { lotNumber: "2", title: "Set of botanical engravings", description: "Six engravings, each 30×22 cm, uniformly framed.", category: "maps-prints", start: 700, estimate: [900, 1400], kind: "print", status: "SOLD" },
      { lotNumber: "3", title: "Lot of antique silver coins", description: "Twelve silver coins of various dates in a collector's tray.", category: "coins-medals", start: 400, estimate: [500, 800], kind: "coin", status: "UNSOLD" },
      { lotNumber: "4", title: "Harbour etching", description: "Etching on laid paper, 28×36 cm. Signed in pencil.", category: "maps-prints", start: 300, estimate: [400, 600], kind: "print", status: "SOLD" },
    ],
  },

  /* ---------- Never public (test fixtures) ---------- */
  {
    house: "beit-arava",
    slug: "spring-2027-preview",
    title: "מכירת אביב 2027 (טיוטה)",
    description: "Draft auction — must never appear publicly.",
    format: "LIVE",
    status: "DRAFT",
    startDays: 90,
    startHourUtc: 17,
    timezone: "Asia/Jerusalem",
    currency: "ILS",
    location: null,
    lots: [
      { lotNumber: "1", title: "פריט במכירת טיוטה", description: "Published lot inside a draft auction — must stay hidden.", category: "art-design", start: 1000, kind: "painting" },
      { lotNumber: "2", title: "פריט נוסף במכירת טיוטה", description: "Published lot inside a draft auction — must stay hidden.", category: "art-design", start: 1000, kind: "vase" },
    ],
  },
  {
    house: "shaked-rare-books",
    slug: "cancelled-sale",
    title: "מכירה שבוטלה",
    description: "Cancelled auction — must never appear publicly.",
    format: "LIVE",
    status: "CANCELLED",
    startDays: 20,
    startHourUtc: 17,
    timezone: "Asia/Jerusalem",
    currency: "ILS",
    location: null,
    lots: [{ lotNumber: "1", title: "פריט במכירה שבוטלה", description: "Must stay hidden.", category: "books-manuscripts", start: 500, kind: "book" }],
  },
  {
    house: "draft-house-preview",
    slug: "secret-preview",
    title: "מכירה של בית טיוטה",
    description: "Published auction under a draft house — must never appear publicly.",
    format: "LIVE",
    status: "PUBLISHED",
    startDays: 7,
    startHourUtc: 17,
    timezone: "Asia/Jerusalem",
    currency: "ILS",
    location: null,
    lots: [{ lotNumber: "1", title: "פריט של בית טיוטה", description: "Must stay hidden.", category: "art-design", start: 500, kind: "vase" }],
  },
];
