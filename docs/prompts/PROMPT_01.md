# Prompt 01 — Foundation + first working marketplace slice

אתה פועל כ-Principal Full Stack Engineer ו-Software Architect בפרויקט FIND, פלטפורמת מכירות פומביות עצמאית המיועדת להתחרות בבידספיריט. עליך לבצע בפועל את חבילת הפיתוח הראשונה, לא רק להציע תוכנית. אין לבנות את כל המוצר במכה אחת.

## מקורות אמת
- קרא את `docs/ARCHITECTURE.md` ואת `design/find_v3_design_reference.html` לפני שינוי קוד. ה-HTML הוא רפרנס לעיצוב בלבד, לא קוד production ולא לוגיקה עסקית. שמור על Modern Premium: לבן, כחול עמוק #203951, רקע חמים #F5F2EC, טקסט #182735, כפתורים pill, תמונות radius 10px, מינימליזם, Noto Sans Hebrew/Heebo, היררכיה ברורה; ללא גרדיאנטים דקורטיביים, ללא עיצוב SaaS גנרי. FIND שם זמני, ניתן להחלפה מרכזית. אין לשחזר את פס כלי ההדגמה או את סימולציית ההצעות של ה-HTML באתר האמיתי.
- בתחילת העבודה בדוק את מבנה ה-repository. אם יש קוד קיים, שמור עליו והשתלב; אל תדרוס קבצים, שינויים מקומיים או היסטוריית Git. אם ריק, הקם פרויקט חדש. אין להשתמש בקוד או מידע פרטי של מערכות צד שלישי.

## תוצר החבילה
בנה monorepo עובד עם Next.js App Router + TypeScript strict, NestJS REST API + OpenAPI, PostgreSQL + Prisma, pnpm workspaces. בחר גרסאות יציבות ותואמות, נעל אותן ב-lockfile ותעד. צור apps/web, apps/api, packages/ui, packages/contracts, packages/db, packages/config לפי הצורך; אין ליצור שירותים ריקים מיותרים. שמור על Modular Monolith. תמיכה בסביבת Windows ללא דרישה ל-Docker; אפשרות Docker אופציונלית לפיתוח בלבד. אין לפרוס לענן או לבצע פעולות חיוביות ללא אישור.

## חוויית משתמש
- Design tokens מקור אמת אחד (CSS variables), טיפוגרפיה, מרווחים, צבעים, פינות, focus, מצבי טעינה/שגיאה/ריק. רכיבי Button, Input/Search, Header/Nav, Filter, LotCard, AuctionCard, Badge/Status, Dialog, Skeleton, Pagination. אפשר להשתמש ב-primitives נגישים, אבל לא להעתיק עיצוב ברירת מחדל. UI מותאם ל-RTL/LTR, עברית ברירת מחדל ואנגלית, שימוש ב-CSS logical properties וב-bdi/Intl למחירים; אין לערבב תרגומים בקומפוננטות.
- מסכים אמיתיים: דף בית (מכירות קרובות ופריטים נבחרים), אינדקס מכירות, קטלוג מכירה, חיפוש/סינון פריטים עם query params ו-pagination, עמוד פריט, עמוד בית מכירות, תצוגה responsive. Header/footer משותפים. הצג רק מחירים אמיתיים מה-DB (מחיר פתיחה, לא current bid פיקטיבי). כפתור התמחרות אינו פעיל בחבילה זו ומסומן בבירור. אל תוסיף דשבורד מזויף או auth mock.

## מסד נתונים ו-API
- מודל מינימלי אמיתי: AuctionHouse, Auction, Lot, LotImage, Category, וקשרים. slug ייחודי לפי הקשר, internal immutable IDs, house_id בהיקף נתונים של בית מכירות, FK/unique/indexes ויחסים שמונעים שיוך שגוי בין בתי מכירות. Lot number unique per auction (string, תומך 24A). סכומים minor units, currency ISO 4217, UTC timestamps, IANA timezone; BigInt JSON serialization מפורשת. סטטוס פרסום ברור, מסננים אינם מחזירים טיוטות. אין להגדיר את מנוע ההתמחרות לפני החבילה המתאימה.
- API ציבורי versioned `/api/v1`: houses list/detail; auctions list/detail; auction lots; lots search/detail; categories. DTO validation, bounds על page/pageSize, מיון whitelist, שגיאות מובנות, OpenAPI, health/readiness DB. תגובות DTO בלבד בלי שדות פנימיים. אתר ניגש ל-API אמיתי; אין mock data ב-frontend. seed idempotent של 3 בתי מכירות דמיוניים, 5 מכירות ו-30+ פריטים (כולל טיוטות לבדיקות) עם תמונות placeholder חוקיות מקומיות. ללא scraping. תעד אילו נתונים להמחשה.
- migrations בלבד, אל תריץ reset/drop על DB קיימת, ואל תכניס secrets. `.env.example` כולל placeholders, DATABASE_URL, API URL וכל הגדרה נדרשת; README כולל הוראות PostgreSQL מקומי או DB בדיקות מנוהל. אם DATABASE_URL חסר, עדיין בנה קוד ומיגרציות ובצע בדיקות שאינן דורשות DB; סמן במפורש בדיקות שלא רצו. אל תמציא חיבור או תוצאות.

## איכות ובדיקות
- lint, typecheck, unit tests, integration tests על PostgreSQL ייעודי (ללא DB production), build, Playwright smoke של home→catalog→lot, חיפוש, pagination, שינוי שפה, 390px ו-desktop; בדוק שאין horizontal overflow; בדוק draft exclusion ו-mismatched house/auction/lot. GitHub Actions CI; אין commit/push אם לא אושר במפורש. נגישות בסיסית ומקלדת, סטטוסים שלא מבוססים רק על צבע. אין secrets בלוגים או client. הוסף structured errors/logs, בדיקות inputs, rate-limit plan לייצור.
- צור/עדכן README, `AGENTS.md` (הנחיות קבועות לכל סוכני הקוד), `CLAUDE.md` (מצביע ל-AGENTS.md ללא כפילות), `docs/adr/`, `docs/IMPLEMENTATION_STATUS.md` (הושלם, חסר, שינויים, בדיקות, תלויות, חבילה הבאה), `docs/DB_SCHEMA.md` ומפת routes/API. אל תבטיח פיצ'רים שלא בוצעו.
- הרץ את מה שאפשר בסביבה בפועל. אם פעולה נכשלה, תקן או תעד את הסיבה. בסוף הצג פקודות הרצה ב-PowerShell, קבצים עיקריים, כתובות dev, תוצאות בדיקות אמיתיות, חסמים והחלטות, וקריטריוני קבלה. עצור בסוף חבילה 01. אל תתחיל auth, סליקה, WebSocket, מנוע הצעות או ERP. אל תעצור רק אחרי יצירת skeleton — היעד הוא קטלוג ציבורי מקצה לקצה מול PostgreSQL.
