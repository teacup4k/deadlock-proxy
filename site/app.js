
(() => {
"use strict";
// ---------- Arabic ----------
// UI text is written in English and looked up here. Anything missing simply stays in English.
const AR = {
  "Every soul accounted for": "كلّ روحٍ في الحساب",
  "Opening the ledger…": "جارٍ فتح السجل…",
  "Solo": "منفرد", "Duo": "ثنائي", "Squad of {n}": "فرقة من {n}", "Full squad": "الفرقة كاملة", "Everyone": "الجميع", "Wins": "انتصارات", "Losses": "خسائر",
  "Today": "اليوم", "Yesterday": "أمس", "{w}–{l} that day": "{w}–{l} في ذلك اليوم", "No games match this filter.": "لا توجد مباريات تطابق هذا الاختيار.",
  "Show games with": "اعرض مباريات", "Result": "النتيجة", "Rating {r}": "التقييم {r}", "Show all {n} games": "اعرض كل المباريات ({n})",
  "Rank: {r}": "الرتبة: {r}",
  "Friday edition": "عدد الجمعة", "Late edition": "طبعة متأخرة", "No. {n}": "العدد {n}", "Price: one rank point": "السعر: نقطة رتبة واحدة",
  "Weeks run Friday to Friday": "الأسبوع من الجمعة إلى الجمعة", "Player of the Week": "لاعب الأسبوع", "Stop press · the week so far": "عاجل · الأسبوع حتى الآن", "The week in review": "حصاد الأسبوع",
  "{name} leads a {rec} rampage": "{name} يقود الفرقة إلى {rec}", "{name} carries the squad to {rec}": "{name} يحمل الفرقة إلى {rec}",
  "A coin-flip week: {rec}": "أسبوع متقلّب: {rec}", "Rough week at Fairfax: {rec}": "أسبوع صعب في فيرفاكس: {rec}", "Rough start to the week: {rec}": "بداية صعبة للأسبوع: {rec}",
  "{name} averaged {avg} over {n} games ({rec}).": "{name} حقّق متوسط {avg} في {n} مباراة ({rec}).", "{name} climbed {rp} rank points.": "{name} صعد {rp} نقطة رتبة.",
  "The squad logged {n} games and {h} hours, {k} kills in all.": "سجّلت الفرقة {n} مباراة و{h} ساعة، و{k} قتلة إجمالًا.",
  "Player of the Week: {name}, {avg} average": "لاعب الأسبوع: {name}، بمتوسط {avg}", "By the numbers": "بالأرقام", "The honours list": "قائمة الشرف",
  "Overheard in the squad this week.": "ما قيل في الفرقة هذا الأسبوع.", "Shame": "عار", "Fame": "مجد", "Box score": "جدول النتائج",
  "Game of the week belonged to {name}: {big} on {detail}.": "مباراة الأسبوع كانت لـ{name}: {big} على {detail}.", "{name} climbed {big} rank points.": "{name} صعد {big} نقطة رتبة.",
  "{name} won {num} games in a row.": "فاز {name} في {num} مباريات متتالية.", "The pair to queue with was {name}: {big} together.": "الثنائي الأفضل كان {name}: {big} معًا.",
  "Valve's end-of-game MVP went to {name} {big} times.": "حصل {name} على لقب أفضل لاعب من Valve {big} مرات.", "{name} unlocked {big} new medals.": "فتح {name} {big} أوسمة جديدة.",
  "{name} kept everyone standing with {big} healing.": "أبقى {name} الجميع صامدين بـ{big} علاج.", "{name} knocked down {big} objective damage.": "ألحق {name} {big} ضررًا بالأهداف.",
  "{name} spent {big} in game, more than anyone.": "قضى {name} {big} في اللعب، أكثر من أي أحد.",
  "Memories": "الذكريات",
  "Test bench": "منصة الاختبار",
  "The squad's clips and screenshots: the plays, the throws and the nights worth keeping.": "مقاطع الفرقة ولقطاتها: اللعبات والسقطات والليالي التي تستحق الحفظ.",
  "Add a memory": "أضف ذكرى",
  "Close the form": "أغلق النموذج",
  "The gallery's storage isn't connected yet. Once the R2 bucket is linked, uploads open here.": "لم يُربط تخزين المعرض بعد. بعد ربط حاوية R2 يفتح الرفع هنا.",
  "Uploads aren't switched on yet: the upload password hasn't been set.": "الرفع غير مفعّل بعد: لم تُضبط كلمة مرور الرفع.",
  "Nothing here yet": "لا شيء هنا بعد",
  "Post the first clip: a clutch, a team wipe, a disaster. It all counts.": "انشر أول مقطع: إنقاذ، إبادة فريق، كارثة. كلها تُحسب.",
  "{a} of {b} used": "استُخدم {a} من {b}",
  "Manage posts": "إدارة المنشورات",
  "Stop managing": "إيقاف الإدارة",
  "Admin password": "كلمة مرور المشرف",
  "Unlock": "فتح",
  "That admin password isn't right.": "كلمة مرور المشرف غير صحيحة.",
  "Choose a clip or picture": "اختر مقطعًا أو صورة",
  "or drop it here · MP4, WebM, MOV, JPG, PNG, WebP or GIF · up to {n}": "أو أفلته هنا · MP4 أو WebM أو MOV أو JPG أو PNG أو WebP أو GIF · حتى {n}",
  "Title": "العنوان",
  "What happened?": "ماذا حدث؟",
  "Date": "التاريخ",
  "Posted by": "نشره",
  "Who's in it": "من فيه",
  "Upload password": "كلمة مرور الرفع",
  "Post it": "انشره",
  "Pick a clip or picture first.": "اختر مقطعًا أو صورة أولًا.",
  "Enter the upload password.": "أدخل كلمة مرور الرفع.",
  "Only videos (MP4, WebM, MOV) and pictures (JPG, PNG, WebP, GIF) can be added.": "يمكن إضافة الفيديو (MP4 وWebM وMOV) والصور (JPG وPNG وWebP وGIF) فقط.",
  "That's {s}: over the 95 MB limit. Trim or compress it first.": "حجمه {s}: أكبر من حد 95 ميغابايت. قصّه أو اضغطه أولًا.",
  "Getting it ready…": "جارٍ التجهيز…",
  "Uploading…": "جارٍ الرفع…",
  "Uploading… {p}%": "جارٍ الرفع… {p}%",
  "Saving the cover…": "جارٍ حفظ الغلاف…",
  "The upload stopped. Check your connection and try again.": "توقف الرفع. تحقق من اتصالك وحاول مجددًا.",
  "Delete": "حذف",
  "Sure? Delete for good": "متأكد؟ احذف نهائيًا",
  "Deleting…": "جارٍ الحذف…",
  "Download": "تنزيل",
  "Play clip": "شغّل المقطع",
  "Open picture": "افتح الصورة",
  "Clip": "مقطع",
  "Untitled clip": "مقطع بلا عنوان",
  "Untitled picture": "صورة بلا عنوان",
  "Posted by {name}": "نشره {name}",
  "That upload password isn't right.": "كلمة مرور الرفع غير صحيحة.",
  "Only the admin password can delete posts.": "لا يحذف المنشورات إلا المشرف.",
  "Every rank plaque, game slip and medal state in one place. The ranks here are made up; nothing on this page changes real data.": "كل لوحات الرتب وبطاقات المباريات وحالات الأوسمة في مكان واحد. الرتب هنا وهمية، ولا شيء في هذه الصفحة يغيّر البيانات الحقيقية.",
  "Rank plaques": "لوحات الرتب",
  "Sub-rank": "الرتبة الفرعية",
  "Sub-rank {n}": "الرتبة الفرعية {n}",
  "Phantom and up move and crack the box; everything below stays still. Open any rank inside {name}'s real profile to see it in place.": "من الشبح وما فوق تتحرك وتكسر الإطار، وما دونها ثابت. افتح أي رتبة داخل ملف {name} الحقيقي لتراها في مكانها.",
  "In {name}'s profile": "في ملف {name}",
  "Squad game slips": "بطاقات مباريات الفرقة",
  "A recent win, a recent loss and the biggest squad game, full size and compact.": "فوز حديث وخسارة حديثة وأكبر مباراة للفرقة، بالحجم الكامل والمصغّر.",
  "One medal {name} has and one they don't, for each tier.": "وسام يملكه {name} وآخر لا يملكه، لكل فئة.",
  "Other pages": "صفحات أخرى",
  "The Weekly (newspaper)": "الأسبوعية (الجريدة)",
  "Test preview: {name} shown as {rank}. Nothing is saved.": "معاينة اختبار: {name} برتبة {rank}. لا يُحفظ شيء.",
  "Back to the test bench": "العودة إلى منصة الاختبار",
  "Real profile": "الملف الحقيقي",
  "Squad": "الفرقة", "Squad games": "مباريات الفرقة", "Medals": "الأوسمة", "Weekly": "الأسبوعية", "Boards": "لوحات الترتيب",
  "Open full size": "افتح بالحجم الكامل", "Close": "إغلاق",
  "Newest squad game {t}": "آخر مباراة للفرقة {t}", "No squad games found yet": "لا توجد مباريات للفرقة بعد",
  "That didn't load.": "لم يتم التحميل.", "Try again": "حاول مرة أخرى",
  "The ledger couldn't be reached. Check your connection and try again.": "تعذّر الوصول إلى السجل. تحقق من اتصالك وحاول مرة أخرى.",
  "Drawing the picture… the first open can take a few seconds.": "جارٍ رسم الصورة… أول فتح قد يستغرق بضع ثوانٍ.",
  "This picture didn't load. Use “Open full size” to try it directly.": "لم تُحمَّل الصورة. استخدم «افتح بالحجم الكامل» لتجربتها مباشرة.",
  "Drawing…": "جارٍ الرسم…", "Link": "الرابط",
  // home
  "The operatives": "العملاء",
  "Ranked by their current standing. Pick someone to open their file: match history, medals and their week.": "مرتّبون حسب رتبهم الحالية. اختر أحدهم لفتح ملفه: سجل المباريات والأوسمة وأسبوعه.",
  "Unranked": "بلا رتبة", "{n} pts": "{n} نقطة", "No recent squad game": "لا توجد مباراة حديثة",
  "Latest squad games": "آخر مباريات الفرقة", "All {n} games": "كل المباريات ({n})",
  "No squad games in the ledger yet. New games appear here within about ten minutes of ending.": "لا توجد مباريات في السجل بعد. تظهر المباريات الجديدة هنا خلال عشر دقائق تقريبًا من انتهائها.",
  "This week so far": "هذا الأسبوع حتى الآن", "Games": "المباريات", "Record": "النتيجة", "Win rate": "نسبة الفوز", "Hours played": "ساعات اللعب",
  "The week's numbers aren't ready yet.": "أرقام الأسبوع ليست جاهزة بعد.", "Leading the week": "متصدّر الأسبوع",
  "avg {r} over {n} games": "متوسط {r} في {n} مباراة", "Open the weekly report": "افتح التقرير الأسبوعي",
  "Win": "فوز", "Loss": "خسارة", "W": "ف", "L": "خ", "VS": "ضد بعض", "Squad vs squad": "الفرقة ضد بعضها", "best {r}": "الأفضل {r}",
  "Open the scoreboard: {who}, {res}": "افتح لوحة النتائج: {who}، {res}",
  // games
  "Every recent game with at least one of the five in it, newest first. Open one for its full scoreboard.": "كل مباراة حديثة شارك فيها أحد الخمسة، الأحدث أولًا. افتح أي مباراة لترى لوحة نتائجها كاملة.",
  "No squad games in the ledger yet.": "لا توجد مباريات في السجل بعد.",
  "The last {n} squad games are kept here. For older games, open a player's match history.": "يُحفظ هنا آخر {n} مباراة للفرقة. للمباريات الأقدم افتح سجل مباريات اللاعب.",
  // match
  "Scoreboard": "لوحة النتائج", "Back": "رجوع", "Back to {name}'s history": "العودة إلى سجل {name}", "Back to squad games": "العودة إلى مباريات الفرقة",
  "{team} won": "فاز {team}", "Match": "مباراة", "match {id}": "مباراة {id}", "Discord picture": "صورة ديسكورد",
  "#{p} of 12": "المركز {p} من 12", "{n} souls": "{n} روح", "Kills": "القتلات", "Souls": "الأرواح", "Objectives taken": "الأهداف المدمّرة",
  "Won": "فاز", "Lost": "خسر", "{team} ahead": "{team} متقدّم", "Soul lead over the game · biggest {x}": "فارق الأرواح خلال المباراة · الأكبر {x}",
  "Player": "اللاعب", "Damage": "الضرر", "Objectives": "الأهداف", "Healing": "العلاج", "Last hits": "الضربات الأخيرة", "Rating": "التقييم", "Build": "العتاد",
  "Place out of 12 by rating": "المركز من 12 حسب التقييم", "Valve's MVP for this match": "أفضل لاعب في المباراة حسب Valve", "Valve's key player": "لاعب مؤثّر حسب Valve",
  "{lane} lane": "المسار {lane}", "level {n}": "المستوى {n}", "bought {t}": "اشتُري عند {t}",
  "Rating compares each player to this lobby (0–100). The coloured edge on each row is their lane. Gold rows are the squad.": "التقييم يقارن كل لاعب ببقية لاعبي المباراة (0–100). الحافة الملوّنة في كل صف هي مسار اللاعب، والصفوف الذهبية للفرقة.",
  "Lanes at 10:00": "المسارات عند الدقيقة 10", "{lane}: {team} by {x} souls": "{lane}: {team} بفارق {x} روح", "{lane}: even": "{lane}: متعادل",
  "Medals earned": "الأوسمة المكتسبة", "Match {id} for Discord": "المباراة {id} لديسكورد",
  "This match's full report isn't ready yet. Deadlock's servers usually finish it within a few minutes of the game ending.": "التقرير الكامل لهذه المباراة لم يجهز بعد. خوادم Deadlock تنهيه عادةً خلال دقائق من نهاية المباراة.",
  // player
  "No file for “{name}”": "لا يوجد ملف باسم “{name}”", "That name isn't in the squad. Pick one of the five:": "هذا الاسم ليس في الفرقة. اختر واحدًا من الخمسة:",
  "Operative file · plays {hero}": "ملف العميل · يلعب {hero}", "Season peak {x}": "أعلى رتبة هذا الموسم {x}", "{n} wins in a row": "{n} انتصارات متتالية",
  "Legendary": "أسطوري", "This week": "هذا الأسبوع", "Week avg rating": "متوسط تقييم الأسبوع", "Last squad game": "آخر مباراة للفرقة",
  "Match history": "سجل المباريات", "Their week": "أسبوعه", "Pictures": "الصور",
  "Game": "المباراة", "Hero": "البطل", "Souls · time": "الأرواح · المدة", "Result": "النتيجة", "not rated": "غير مقيّم",
  "First": "الأولى", "Newer": "الأحدث", "Older": "الأقدم", "Last": "الأخيرة", "First page": "الصفحة الأولى", "Last page": "الصفحة الأخيرة",
  "Page {p} of {n}": "صفحة {p} من {n}", "Page number": "رقم الصفحة", "Go": "اذهب",
  "{n} games on record. Pick a game to open its scoreboard.": "{n} مباراة مسجّلة. اختر مباراة لفتح لوحة نتائجها.",
  "No games on record for {name} yet.": "لا توجد مباريات مسجّلة لـ{name} بعد.",
  // medals
  "Who in the squad holds each medal and how many times, and who's closest to the ones nobody has yet.": "من يملك كل وسام في الفرقة وكم مرة، ومن الأقرب إلى الأوسمة التي لم يحققها أحد بعد.", "_old_medal_lede": "من يملك كل وسام في الفرقة. الوجوه المضيئة تملكه، والرقم الصغير عدد المرات.",
  "Rare": "نادر", "Uncommon": "غير شائع", "Common": "شائع",
  "{a} of {b} claimed": "{a} من {b} محقّقة", "{a} of {b} unlocked": "{a} من {b} مفتوحة",
  "All": "الكل", "Claimed": "محقّقة", "Nobody has it": "لم يحقّقه أحد", "Unlocked": "مفتوحة", "Still to get": "لم تُفتح بعد",
  "Closest: {name} · {best} of {goal}": "الأقرب: {name} · {best} من {goal}", "Nobody has come close yet.": "لم يقترب أحد بعد.",
  "Nothing to show with this filter.": "لا شيء لعرضه بهذا الفلتر.", "First on {d}": "أول مرة {d}", "Only one in the squad": "الوحيد في الفرقة",
  "{n} of 5 have it": "{n} من 5 يملكونه", "Best so far {a} of {b}": "أفضل نتيجة {a} من {b}", "{n} of the squad has it": "{n} من الفرقة يملكه",
  "{n} of the squad have it": "{n} من الفرقة يملكونه", "Nobody has it yet": "لا أحد يملكه بعد", "{n}% of the way": "{n}٪ من الطريق",
  "{name}: earned {n}×": "{name}: حقّقه {n} مرة", "{name}: best {a} of {b}": "{name}: أفضل نتيجة {a} من {b}", "{name}: not yet": "{name}: ليس بعد",
  "{n} of {m} medals": "{n} من {m} وسامًا", "Medals collected": "الأوسمة المجموعة", "Medal tier": "فئة الوسام", "Show": "عرض",
  // week
  "Last week": "الأسبوع الماضي", "Avg rating": "متوسط التقييم", "Kills / deaths / assists": "قتل / موت / مساعدة", "Hours": "الساعات",
  "Rank points": "نقاط الرتبة", "Valve MVPs": "أفضل لاعب من Valve", "Awards this week": "جوائز هذا الأسبوع", "Week picture for Discord": "صورة الأسبوع لديسكورد",
  "{name} hasn't played a game since Friday.": "{name} لم يلعب أي مباراة منذ الجمعة.", "{name} didn't play a game that week.": "{name} لم يلعب أي مباراة في ذلك الأسبوع.",
  "{name}'s week": "أسبوع {name}",
  // pictures
  "The pictures the Discord bot posts. Use “Link” to copy one into a message.": "الصور التي ينشرها بوت ديسكورد. استخدم «الرابط» لنسخ إحداها في رسالة.",
  "{name}'s card": "بطاقة {name}", "Medal case: Legendary and Rare": "خزانة الأوسمة: الأسطورية والنادرة", "Medal case: Uncommon and Common": "خزانة الأوسمة: غير الشائعة والشائعة",
  "Match history, page 1": "سجل المباريات، الصفحة 1", "Open {x}": "افتح {x}",
  // weekly
  "The Fairfax Weekly": "نشرة فيرفاكس الأسبوعية", "{period} · weeks run Friday to Friday": "{period} · الأسبوع من الجمعة إلى الجمعة",
  "still filling in older games": "ما زال يُكمل المباريات الأقدم", "Which week": "أي أسبوع", "New medals": "أوسمة جديدة",
  "Hall of Fame & Shame": "قاعة المجد والعار", "The squad this week": "الفرقة هذا الأسبوع", "KDA": "KDA", "Rank pts": "نقاط الرتبة", "Heroes": "الأبطال",
  "Pictures for Discord": "صور لديسكورد", "The weekly report": "التقرير الأسبوعي",
  "No squad games since Friday yet. The first game of the week will show up here.": "لا توجد مباريات منذ الجمعة. ستظهر هنا أول مباراة في الأسبوع.",
  "No squad games were played that week.": "لم تُلعب أي مباراة للفرقة في ذلك الأسبوع.",
  // boards
  "The squad's leaderboards, with the numbers behind the bot's pictures.": "لوحات ترتيب الفرقة، بالأرقام نفسها التي تظهر في صور البوت.",
  "Standings": "الترتيب", "Records": "الأرقام القياسية", "Together": "معًا",
  "Picture for Discord": "صورة لديسكورد", "No numbers for this board yet. They fill in as games are played.": "لا توجد أرقام لهذه اللوحة بعد. تمتلئ مع لعب المباريات.",
  "{w}–{l} together": "{w}–{l} معًا", "win rate": "نسبة الفوز",
  "Sections": "الأقسام", "Language": "اللغة", "Picture": "صورة"
};
const AR_BOARD = {
  squad: ["الفرقة", "الرتبة ومتوسط التقييم والأوسمة وأفضل مباراة هذا الأسبوع"],
  rank: ["ترتيب الرتب", "الرتبة الحالية هذا الموسم"],
  peak: ["أعلى رتبة في الموسم", "أعلى رتبة وصل إليها كل لاعب هذا الموسم"],
  movement: ["تحرّك الرتبة", "نقاط الرتبة المكتسبة أو المفقودة في آخر 7 أيام"],
  best_game: ["أفضل مباراة على الإطلاق", "أعلى مباراة تقييمًا في السجل"],
  kill_record: ["أكثر قتلات في مباراة", "أكبر عدد قتلات في مباراة واحدة"],
  assist_record: ["أكثر مساعدات في مباراة", "أكبر عدد مساعدات في مباراة واحدة"],
  stats: ["الأرقام مدى الحياة", "أرقام اللاعب كلها، مرتبة حسب أكثر قتلات في مباراة"],
  commends: ["جوائز أفضل لاعب", "جوائز أفضل لاعب من Valve في نهاية المباريات، على الإطلاق"],
  weekly_stats: ["آخر 7 أيام", "آخر سبعة أيام متتالية"],
  weekly_recap: ["ملخّص الأسبوع", "من الجمعة الماضية إلى الجمعة"],
  squad_carry: ["حامل الفرقة", "أفضل لاعب في انتصارات الفرقة هذا الأسبوع"],
  weekly_moments: ["لحظات الأسبوع", "المباريات التي تستحق التذكّر منذ الجمعة"],
  lineup: ["أفضل التشكيلات", "مجموعات من 3 أو أكثر لعبوا معًا، حسب نسبة الفوز"],
  synergy: ["أفضل ثنائيات الأبطال", "اثنان منكم، كل واحد ببطل، حسب نسبة الفوز"],
  badges: ["نقاط الأوسمة", "نقاط الأوسمة: أسطوري 50، نادر 15، غير شائع 5، شائع 1"]
};
const EN_BOARD = {
  squad: ["The squad", "Rank, average rating, medals and best game this week"],
  rank: ["Rank standings", "Current rank this season"],
  peak: ["Season peak", "Highest rank each player has reached this season"],
  movement: ["Rank movement", "Rank points gained or lost in the last 7 days"],
  best_game: ["Best game ever", "Highest-rated game on record"],
  kill_record: ["Most kills in a game", "Most kills in a single game"],
  assist_record: ["Most assists in a game", "Most assists in a single game"],
  stats: ["Lifetime numbers", "All-time numbers, ranked by most kills in one game"],
  commends: ["Valve MVP awards", "Valve's end-of-game MVP awards, all time"],
  weekly_stats: ["Last 7 days", "Rolling last seven days"],
  weekly_recap: ["Weekly recap", "Last Friday to Friday"],
  squad_carry: ["Squad carry", "Best player in squad wins this week"],
  weekly_moments: ["Weekly moments", "The games worth remembering since Friday"],
  lineup: ["Best lineups", "Groups of 3 or more who queued together, by win rate"],
  synergy: ["Best hero pairs", "Two of you, one hero each, by win rate"],
  badges: ["Medal points", "Medal points: Legendary 50, Rare 15, Uncommon 5, Common 1"]
};
// words that arrive from the worker inside data
const AR_DATA = {
  "Ranked": "مصنّفة", "Unranked": "غير مصنّفة", "Normal": "عادية", "Street Brawl": "عراك الشوارع", "Placement": "تحديد المستوى", "Bot Match": "ضد البوتات", "Private Lobby": "ردهة خاصة",
  "The Hidden King": "الملك الخفي", "The Archmother": "الأم العليا", "Yellow": "الأصفر", "Blue": "الأزرق", "Green": "الأخضر",
  "Victory": "فوز", "Defeat": "خسارة", "No data yet": "لا توجد بيانات بعد",
  // board labels
  "Current rank": "الرتبة الحالية", "Rank": "الرتبة", "Season peak": "أعلى رتبة", "Rank points": "نقاط الرتبة", "Win streak": "سلسلة الفوز", "To next": "للرتبة التالية",
  "Peak": "الأعلى", "Reached": "تاريخ الوصول", "From": "من", "Now": "الآن", "Most kills, one game": "أكثر قتلات في مباراة", "MVP awards": "جوائز أفضل لاعب",
  "Win rate": "نسبة الفوز", "KDA": "KDA", "Games": "المباريات", "Kills": "القتلات", "Top 3": "ضمن أفضل 3", "MVP rate": "نسبة أفضل لاعب", "Hero": "البطل",
  "Result": "النتيجة", "Assists": "المساعدات", "Record": "النتيجة", "Damage": "الضرر", "Rank pts": "نقاط الرتبة", "Carries": "مرات الحمل", "Squad games": "مباريات الفرقة",
  "Squad wins": "انتصارات الفرقة", "Medal points": "نقاط الأوسمة", "Best rating": "أفضل تقييم", "K/D/A": "K/D/A", "Average": "المتوسط", "Avg rating": "متوسط التقييم",
  "Medals": "الأوسمة", "Week best": "أفضل مباراة بالأسبوع",
  // weekly moments
  "Bloodbath": "حمّام الدم", "Marathon": "الماراثون", "Speedrun": "الأسرع", "Power Duo": "الثنائي القوي", "One Trick": "بطل واحد", "Explorer": "المستكشف",
  "Int of the week": "المُفرِّط في الأسبوع", "Coin Flip": "رمية العملة", "Stat Padder": "منفّخ الأرقام",
  // awards
  "Player of the Week": "لاعب الأسبوع", "Game of the Week": "مباراة الأسبوع", "The Climber": "المتسلّق", "On Fire": "مشتعل", "Dream Team": "الثنائي الحلم",
  "Valve's Favourite": "مفضّل Valve", "Badge Hunter": "صائد الأوسمة", "Lifeguard": "المنقذ", "Demolition Crew": "فريق الهدم", "No Life": "بلا حياة",
  "Respawn Enthusiast": "عاشق الإحياء", "Did Everything, Still Lost": "فعل كل شيء وخسر", "Throw of the Week": "تفريط الأسبوع", "Back From the Dead": "عائد من الموت",
  "Rich & Useless": "غني بلا فائدة", "Night Owl": "بومة الليل", "Ice Cold": "بارد كالثلج", "Identity Crisis": "أزمة هوية",
  "Street Brawl Addict": "مدمن عراك الشوارع", "The Passenger": "الراكب"
};
// longer generated phrases from the worker: [pattern, Arabic]
const AR_RULES = [
  [/^(.+) \(solo\)$/, "$1 (منفرد)"], [/ vs /g, " ضد "], [/ & /g, " و "], [/, /g, "، "],
  [/^avg rating · (\d+) games · (.+)$/, "متوسط التقييم · $1 مباراة · $2"], [/^rank points · (\d+) ranked games$/, "نقاط رتبة · $1 مباراة مصنّفة"],
  [/^wins in a row$/, "انتصارات متتالية"], [/^together · (\d+)% wins$/, "معًا · فوز بنسبة $1٪"], [/^official MVPs · (\d+) games$/, "أفضل لاعب رسميًا · $1 مباراة"],
  [/^new badges unlocked$/, "أوسمة جديدة"], [/^healing done this week$/, "علاج هذا الأسبوع"], [/^objective damage$/, "ضرر على الأهداف"],
  [/^in game · (\d+) games$/, "داخل اللعبة · $1 مباراة"], [/^deaths · one every (\d+) min$/, "موت · مرة كل $1 دقيقة"], [/^rating in a loss · (.+)$/, "تقييم في خسارة · $1"],
  [/^soul lead · still lost$/, "تقدّم بالأرواح · وخسروا"], [/^souls behind · still won$/, "متأخرون بالأرواح · وفازوا"], [/^kills in a loss · (.+)$/, "قتلات في خسارة · $1"],
  [/^souls in a loss · (.+)$/, "أرواح في خسارة · $1"], [/^started a game · (.+)$/, "بدأ مباراة · $1"], [/^longest game$/, "أطول مباراة"], [/^fastest win$/, "أسرع فوز"],
  [/^losses in a row$/, "خسائر متتالية"], [/^games on (.+)$/, "مباريات بـ$1"], [/^different heroes$/, "أبطال مختلفون"], [/^Street Brawl games$/, "مباريات عراك الشوارع"],
  [/^avg rating · (\d+) wins anyway$/, "متوسط التقييم · $1 انتصارات رغم ذلك"], [/^avg rating$/, "متوسط التقييم"],
  [/^most kills in one game · (.+)$/, "أكثر قتلات في مباراة · $1"], [/^longest game · (.+)$/, "أطول مباراة · $1"], [/^fastest win · (.+)$/, "أسرع فوز · $1"],
  [/^most wins together$/, "أكثر انتصارات معًا"], [/^different heroes played$/, "أبطال مختلفون لُعبوا"], [/^worst KDA game · (.+)$/, "أسوأ مباراة KDA · $1"],
  [/^kills swing game to game · (\d+) games$/, "تذبذب القتلات بين المباريات · $1 مباراة"], [/^souls per kill$/, "أرواح لكل قتلة"],
  [/^no games this week$/, "لا مباريات هذا الأسبوع"], [/^no wins this week$/, "لا انتصارات هذا الأسبوع"],
  [/^main: (.+)$/, "البطل الأساسي: $1"], [/^no data yet$/, "لا توجد بيانات بعد"], [/^no games$/, "لا مباريات"], [/^not rated yet$/, "لم يُقيَّم بعد"],
  [/^(\d+) games · (.+) souls$/, "$1 مباراة · $2 روح"], [/^(\d+) of (\d+) medals$/, "$1 من $2 وسامًا"], [/^best this week: (.+)$/, "الأفضل هذا الأسبوع: $1"],
  [/^(\d)-stack$/, "مجموعة من $1"], [/^Rejuvenators: none$/, "المُجدِّدات: لا شيء"], [/^Rejuvenators: (.+)$/, "المُجدِّدات: $1"], [/^Soul Urn: (.+)$/, "جرّة الأرواح: $1"],
  [/^Mid-Boss: (.+)$/, "الزعيم الأوسط: $1"], [/The Hidden King/g, "الملك الخفي"], [/The Archmother/g, "الأم العليا"]
];
// medal names and how to get them
const AR_MEDAL = {
  bloodbath: ["حمّام الدم", "40 قتلة أو أكثر"], ace: ["الآس", "6 قتلات خلال 20 ثانية"], one_man_army: ["جيش من رجل واحد", "60 قتلة ومساعدة أو أكثر"],
  whole_show: ["العرض كله", "50 مساعدة أو أكثر"], ghost: ["الشبح", "فوز بدون موت مع 30 قتلة أو أكثر"], wrecking_ball: ["كرة الهدم", "150 ألف ضرر"],
  artillery: ["المدفعية", "3 آلاف ضرر في الدقيقة"], flawless_contract: ["عقد بلا عيوب", "تقييم 99.5 أو أكثر"], unpaid_overtime: ["عمل إضافي بلا أجر", "تقييم 92 أو أكثر في خسارة"],
  demolition_man: ["رجل الهدم", "45 ألف ضرر على الأهداف"], whale: ["الحوت", "100 ألف روح"], the_mint: ["دار السكّ", "ألفا روح في الدقيقة"],
  harvest_moon: ["قمر الحصاد", "500 ضربة أخيرة"], iron_curtain: ["الستار الحديدي", "30 حرمانًا"], lane_executioner: ["جلّاد المسار", "تقدّم 10 آلاف روح في المسار عند الدقيقة 10"],
  saint: ["القدّيس", "65 ألف علاج"], immovable: ["الثابت", "80 ألف ضرر مخفَّف"], miracle: ["المعجزة", "فوز بعد تأخر 60 ألف روح"], endurance: ["التحمّل", "فوز في مباراة 70 دقيقة أو أكثر"],
  rampage: ["الهيجان", "30 قتلة أو أكثر"], double_duty: ["مهمة مزدوجة", "50 قتلة ومساعدة أو أكثر"], chain_reaction: ["تفاعل متسلسل", "5 قتلات خلال 20 ثانية"],
  untouchable: ["لا يُمسّ", "فوز بدون موت مع 12 قتلة أو أكثر"], surgeon: ["الجرّاح", "20 قتلة أو أكثر مع موتتين أو أقل"], heavy_hitter: ["الضارب الثقيل", "110 آلاف ضرر"],
  firing_line: ["خط النار", "2.5 ألف ضرر في الدقيقة"], spotless_ledger: ["سجل نظيف", "تقييم 96.6 أو أكثر"], lone_wolf: ["الذئب الوحيد", "المركز الأول من 12 في خسارة"],
  everywhere_at_once: ["في كل مكان", "مشاركة في 90٪ أو أكثر من قتلات الفريق"], siege_engine: ["آلة الحصار", "30 ألف ضرر على الأهداف"], monopoly: ["الاحتكار", "كل المُجدِّدات و4 زعماء أو أكثر"],
  tycoon: ["قطب المال", "85 ألف روح"], harvester: ["الحاصد", "400 ضربة أخيرة"], all_in: ["كل شيء", "50 ألفًا في نوع عتاد واحد"], gatekeeper: ["حارس البوابة", "20 حرمانًا"],
  field_medic: ["مسعف الميدان", "30 ألف علاج"], bulwark: ["الحصن", "70 ألف ضرر مخفَّف"], blitz: ["الخاطف", "فوز في أقل من 12 دقيقة"],
  killing_spree: ["سلسلة قتل", "20 قتلة أو أكثر"], team_player: ["لاعب فريق", "45 قتلة ومساعدة أو أكثر"], ringleader: ["زعيم العصابة", "35 مساعدة أو أكثر"],
  s_class: ["الفئة S", "تقييم 93.3 أو أكثر"], suppressing_fire: ["نيران كابحة", "2.1 ألف ضرر في الدقيقة"], thick_of_it: ["في قلب المعركة", "مشاركة في 80٪ أو أكثر من قتلات الفريق"],
  shock_absorber: ["ممتص الصدمات", "60 ألف ضرر مخفَّف"], money_printer: ["آلة طباعة النقود", "1.7 ألف روح في الدقيقة"], comeback_kid: ["فتى العودة", "فوز بعد تأخر 50 ألف روح"],
  bruiser: ["المشاكس", "90 ألف ضرر"], wrecker: ["المخرّب", "20 ألف ضرر على الأهداف"], patch_up: ["الترقيع", "5 آلاف علاج"], clean_sheet: ["شباك نظيفة", "فوز بدون موت"],
  lane_lead: ["تقدّم المسار", "تقدّم 5 آلاف روح في المسار عند الدقيقة 10"], lane_bully: ["متنمّر المسار", "تقدّم 8 آلاف روح في المسار عند الدقيقة 10"],
  hoarder: ["المكتنز", "كل المُجدِّدات و3 زعماء أو أكثر"], stacked: ["مكدّس", "40 ألفًا في نوع عتاد واحد"],
  double_digits: ["رقمان", "10 قتلات أو أكثر"], helping_hand: ["يد العون", "20 مساعدة أو أكثر"], busy_night: ["ليلة مزدحمة", "30 قتلة ومساعدة أو أكثر"],
  good_work: ["عمل جيد", "تقييم 75 أو أكثر"], top_of_team: ["الأول في الفريق", "المركز الأول في فريقك"], top_of_ledger: ["الأول في السجل", "المركز الأول من 12"],
  triple_threat: ["تهديد ثلاثي", "3 قتلات خلال 20 ثانية"], farmer: ["المزارع", "250 ضربة أخيرة"], long_shift: ["وردية طويلة", "فوز في مباراة 50 دقيقة أو أكثر"],
  full_squad: ["الفرقة كاملة", "فوز كمجموعة من 5"], lane_won: ["مسار محسوم", "تقدّم 3 آلاف روح في المسار عند الدقيقة 10"], careful: ["الحذِر", "فوز مع 3 موتات أو أقل"],
  big_spender: ["المسرف", "30 ألفًا في نوع عتاد واحد"], rejuv_run: ["جولة المُجدِّد", "كل المُجدِّدات وزعيمان أو أكثر"], squad_night: ["ليلة الفرقة", "فوز مع 3 من الفرقة أو أكثر"],
  first_blood: ["الدم الأول", "أول قتلة في المباراة"], pickpocket: ["النشّال", "سرقة مُجدِّد"]
};

const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const TIERS = ["legendary", "rare", "uncommon", "common"];
const TIER_NAME = { legendary: "Legendary", rare: "Rare", uncommon: "Uncommon", common: "Common" };
const TIER_COLOR = { legendary: "#D4A62A", rare: "#C7352B", uncommon: "#2F6FB5", common: "#2E8B57" };
const TEAM_COLOR = { 0: "#C9A227", 1: "#2B6FA8" };
const LANE_COLOR = { Yellow: "#C9A227", Blue: "#2B6FA8", Green: "#3D8B4F" };
const LIGHT_SEALS = ["#A8A8A8", "#F2B705", "#18C8F0"];

// ---------- language ----------
let LANG = "en";
try { LANG = localStorage.getItem("ffx-lang") === "ar" ? "ar" : "en"; } catch (e) {}
const AR_ON = () => LANG === "ar";
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? "");
const t = (s, v = {}) => fill((AR_ON() && AR[s]) || s, v);                       // interface text
const rules = s => { let o = s; for (const [re, rep] of AR_RULES) o = o.replace(re, rep); return o; };
const tx = s => s == null ? s : AR_ON() ? (AR_DATA[s] ?? rules(String(s))) : s;  // words that come with the data
const medalName = (id, en) => AR_ON() && AR_MEDAL[id] ? AR_MEDAL[id][0] : en;
const medalHow = (id, en) => AR_ON() && AR_MEDAL[id] ? AR_MEDAL[id][1] : en;
const boardText = key => (AR_ON() ? AR_BOARD : EN_BOARD)[key] || [key, ""];
const arCount = (n, forms) => n === 1 ? forms[0] : n === 2 ? forms[1] : n >= 3 && n <= 10 ? `${n} ${forms[2]}` : `${n} ${forms[3]}`;
function applyLang() {
  document.documentElement.lang = LANG;
  document.documentElement.dir = AR_ON() ? "rtl" : "ltr";
  document.querySelectorAll("[data-t]").forEach(el => { el.textContent = t(el.dataset.t); });
  document.querySelectorAll("[data-lang]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.lang === LANG)));
  $(".tabs").setAttribute("aria-label", t("Sections"));
  $(".lang").setAttribute("aria-label", t("Language"));
  $("#foot-src").innerHTML = AR_ON()
    ? `بيانات المباريات من <a href="https://deadlock-api.com" rel="noopener">deadlock-api.com</a>. التقييمات والأوسمة يحسبها هذا السجل.`
    : `Match data from <a href="https://deadlock-api.com" rel="noopener">deadlock-api.com</a>. Ratings and medals are worked out by this ledger.`;
}

// ---------- helpers ----------
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const L = s => `<bdi dir="ltr">${s}</bdi>`;              // keeps "9 / 4 / 6", "+120", "32–16" in the right order inside Arabic
const n = v => Number(v ?? 0).toLocaleString("en-US");
const k = v => { v = Number(v || 0); return v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${(v / 1e3).toFixed(1)}k` : n(v); };
const signed = v => `${v > 0 ? "+" : ""}${v}`;
const thumb = (u, w, h) => u ? `https://wsrv.nl/?url=${encodeURIComponent(u)}&w=${w}${h ? `&h=${h}&fit=cover&a=top` : ""}&output=webp&q=82` : "";
const day = t0 => new Date(t0 * 1000).toLocaleDateString(AR_ON() ? "ar-u-nu-latn" : "en-GB", { day: "numeric", month: "short", year: "numeric" });
const ago = t0 => {
  if (!t0) return "";
  const s = Math.max(0, Date.now() / 1000 - t0);
  const m = Math.max(1, Math.round(s / 60)), h = Math.round(s / 3600), d = Math.round(s / 86400);
  if (AR_ON()) {
    if (s < 3600) return `قبل ${arCount(m, ["دقيقة", "دقيقتين", "دقائق", "دقيقة"])}`;
    if (s < 86400) return `قبل ${arCount(h, ["ساعة", "ساعتين", "ساعات", "ساعة"])}`;
    return d < 31 ? `قبل ${arCount(d, ["يوم", "يومين", "أيام", "يومًا"])}` : day(t0);
  }
  if (s < 3600) return `${m} min ago`;
  if (s < 86400) return `${h} h ago`;
  return d < 31 ? `${d} day${d === 1 ? "" : "s"} ago` : day(t0);
};
const slug = name => encodeURIComponent(String(name).toLowerCase());
const img = (src, alt, cls = "") => src ? `<img src="${esc(src)}" alt="${esc(alt)}" ${cls ? `class="${cls}"` : ""} loading="lazy" decoding="async" onload="this.classList.add('ready')" onerror="this.style.visibility='hidden'">` : `<span class="blank" aria-hidden="true"></span>`;
const pct = v => v == null ? "—" : L(`${Number(v).toFixed(1)}%`);
const seal = (g, c) => g ? `<span class="grade" dir="ltr" style="background:${esc(c || "#3A2E21")};color:${LIGHT_SEALS.includes(c) ? "#1C140D" : "#FFFDF7"}">${esc(g)}</span>` : "";
const resWord = r => t(r === "win" ? "Win" : r === "loss" ? "Loss" : "Squad vs squad");

// fetch with a short memory, so going back and forth is instant
const memo = new Map();
async function api(q, ttl = 60000) {
  const hit = memo.get(q);
  if (hit && Date.now() - hit.t < ttl) return hit.data;
  let res, body;
  try { res = await fetch(`/?${q}`, { headers: { Accept: "application/json" } }); }
  catch (e) { throw new Error(t("The ledger couldn't be reached. Check your connection and try again.")); }
  try { body = await res.json(); } catch (e) { throw new Error(`HTTP ${res.status}`); }
  if (!res.ok || body?.error) throw new Error(t(body?.error || `HTTP ${res.status}`));
  memo.set(q, { t: Date.now(), data: body });
  return body;
}

let site = null;
async function siteData(force) {
  if (!site || force) site = await api("type=site_data", force ? 0 : 30000);
  setStatus(site);
  return site;
}
function setStatus(d) {
  const t0 = d?.newest_game_at, s = $("#status");
  if (!t0) { s.innerHTML = `<i></i>${esc(t("No squad games found yet"))}`; return; }
  const age = Date.now() / 1000 - t0;
  s.innerHTML = `<i class="${age < 3 * 3600 ? "live" : age > 36 * 3600 ? "stale" : ""}"></i>${esc(t("Newest squad game {t}", { t: ago(t0) }))}`;
}
const player = name => site?.players.find(p => p.name.toLowerCase() === String(name).toLowerCase());
const photoOf = name => player(name)?.photo;

function skeleton(lines = 4, h = 64) {
  return `<div class="games" aria-hidden="true">${Array.from({ length: lines }, () => `<div class="skel" style="height:${h}px"></div>`).join("")}</div>`;
}
function errorBox(err, retry = true) {
  return `<div class="note bad" role="alert"><b>${esc(t("That didn't load."))}</b> ${esc(err.message || err)}${retry ? `<br><button class="btn" type="button" data-retry>${esc(t("Try again"))}</button>` : ""}</div>`;
}
const orn = () => `<div class="orn" role="separator"><i></i></div>`;

// ---------- picture viewer (only for the Discord pictures) ----------
const lb = $("#lb"), lbImg = $("#lb-img"), lbWait = $("#lb-wait");
function openPicture(src, caption, full) {
  lbImg.classList.remove("ready");
  lbWait.classList.remove("gone");
  lbWait.textContent = t("Drawing the picture… the first open can take a few seconds.");
  lbImg.onload = () => { lbImg.classList.add("ready"); lbWait.classList.add("gone"); };
  lbImg.onerror = () => { lbWait.textContent = t("This picture didn't load. Use “Open full size” to try it directly."); };
  lbImg.src = src; lbImg.alt = caption || "";
  $("#lb-cap").textContent = caption || "";
  $("#lb-open").href = full || src;
  if (typeof lb.showModal === "function") lb.showModal(); else window.open(full || src, "_blank");
}
$("#lb-close").addEventListener("click", () => lb.close());
lb.addEventListener("click", e => { if (e.target === lb) lb.close(); });
lb.addEventListener("close", () => { lbImg.removeAttribute("src"); });

// ---------- pieces ----------
function rankLine(p) {
  const r = p.rank;
  if (!r?.name) return esc(t("Unranked"));
  return `${esc(r.name)}${r.points != null ? ` · ${esc(t("{n} pts", { n: n(r.points) }))}` : ""}`;
}
function rankBadge(p, cls = "rankb") {
  const u = p.rank?.image_live || p.rank?.image, alt = p.rank?.image_live && p.rank?.image ? p.rank.image : "";
  return u ? `<img class="${cls}" src="${esc(u)}" data-alt="${esc(alt)}" alt="${esc(p.rank?.name || "")}" loading="lazy" onerror="if(this.dataset.alt){this.src=this.dataset.alt;this.dataset.alt=''}else{this.remove()}">` : "";
}
const matchHref = (id, who) => `/match/${encodeURIComponent(id)}${who ? `/${slug(who)}` : ""}`;
// One squad game as a "dispatch slip": a fan of the heroes the squad played (fading into the paper),
// who played what, and the result as an ink stamp. The whole card clips to its rounded corners.
const sizeWord = n => n === 1 ? t("Solo") : n === 2 ? t("Duo") : n >= 5 ? t("Full squad") : t("Squad of {n}", { n });
function gameSlip(g, compact = false) {
  const lead = g.rows[0], n = g.rows.length;
  const badges = g.rows.flatMap(r => r.new_badges.map(b => ({ ...b, who: r.name })));
  const word = resWord(g.result);
  const stamp = g.result === "split" ? t("VS") : word;
  // the whole hero card art (no server-side crop); CSS shows head and shoulders
  const fan = g.rows.slice(0, 5).map((r, i) => `<span class="panel" style="--i:${i}">${img(thumb(r.hero_image, compact ? 160 : 220), r.hero)}</span>`).join("");
  const lines = g.rows.map(r => `<li${compact && g.rows.length > 3 ? ' class="tight"' : ""}><b>${esc(r.name)}</b><span class="hero">${esc(r.hero)}</span><span class="kda">${L(`${r.k}/${r.d}/${r.a}`)}</span>${seal(r.grade, r.grade_color)}<span class="rt">${pct(r.rating)}</span></li>`).join("");
  return `<a class="slip ${g.result} ${compact ? "compact" : ""}" href="${matchHref(g.match_id, lead?.name)}" style="--n:${Math.min(n, 5)}" aria-label="${esc(t("Open the scoreboard: {who}, {res}", { who: tx(g.together), res: word }))}">
    <span class="fan" aria-hidden="true">${fan}</span>
    <span class="slip-body">
      <span class="slip-head"><span class="size">${esc(sizeWord(n))}</span><span class="when">${esc(ago(g.start))} · ${L(esc(g.duration))}</span></span>
      <ul class="who">${lines}</ul>
      ${badges.length ? `<span class="g-badges">${badges.slice(0, 4).map(b => `<span class="chip"><span class="dot" style="background:${TIER_COLOR[b.tier]}"></span>${esc(b.who)}: ${esc(medalName(b.id, b.name))}</span>`).join("")}${badges.length > 4 ? `<span class="chip">+${badges.length - 4}</span>` : ""}</span>` : ""}
    </span>
    <span class="stamp" aria-hidden="true"><span>${esc(stamp)}</span></span>
  </a>`;
}
const gameRow = g => gameSlip(g, true);

const shortDay = t0 => new Date(t0 * 1000).toLocaleDateString(AR_ON() ? "ar-u-nu-latn" : "en-GB", { day: "numeric", month: "short" });
const periodText = w => !w ? "" : w.start && w.end ? `${shortDay(w.start)} – ${shortDay(Math.min(w.end, Date.now() / 1000) - 1)}` : (w.period || "");
// ---------- views ----------
async function viewHome(soft) {
  const intro = `<div class="head"><div><h1>${esc(t("The operatives"))}</h1><p class="lede">${esc(t("Ranked by their current standing. Pick someone to open their file: match history, medals and their week."))}</p></div></div>`;
  if (!soft) view.innerHTML = intro + `<div class="roster">${Array.from({ length: 5 }, () => `<div><div class="skel" style="aspect-ratio:3/4"></div><div class="skel" style="height:56px;margin-top:6px"></div></div>`).join("")}</div>`;
  const d = await siteData();
  const roster = d.players.map((p, i) => `<a class="op ${i === 0 && p.rank?.name ? "first" : ""}" href="/p/${slug(p.name)}">
      <div class="frame"><div class="frame-in">${img(thumb(p.photo, 480, 640), p.name)}<span class="place">${p.rank?.name ? i + 1 : ""}</span>${rankBadge(p)}</div></div>
      <div class="plaque"><div class="op-name">${esc(p.name)}</div><div class="op-rank">${rankLine(p)}</div></div>
      <div class="op-last">${p.last_game ? `${img(thumb(p.last_game.hero_image, 56, 56), p.last_game.hero)}<span><span class="res ${p.last_game.won ? "win" : "loss"}" style="min-width:0;padding:3px 6px;font-size:12px">${esc(t(p.last_game.won ? "W" : "L"))}</span> ${esc(p.last_game.hero)} · ${esc(ago(p.last_game.start))}</span>` : `<span>${esc(t("No recent squad game"))}</span>`}</div>
    </a>`).join("");
  const w = d.week, s = w?.summary, potw = w?.potw ? player(w.potw.nickname) : null;
  const wr = s && s.wins + s.losses ? Math.round(100 * s.wins / (s.wins + s.losses)) : null;
  view.innerHTML = intro + `<div class="roster ${soft ? "" : "enter"}">${roster}</div>
    ${orn()}
    <div class="split">
      <section aria-labelledby="h-latest">
        <div class="head" style="margin-bottom:14px"><h2 id="h-latest" style="margin:0">${esc(t("Latest squad games"))}</h2><a class="btn" href="/games">${esc(t("All {n} games", { n: d.games.length }))}</a></div>
        <div class="slips">${d.games.length ? d.games.slice(0, 6).map(gameRow).join("") : `<div class="note">${esc(t("No squad games in the ledger yet. New games appear here within about ten minutes of ending."))}</div>`}</div>
      </section>
      <aside class="ledger" aria-labelledby="h-week">
        <h2 id="h-week">${esc(t("This week so far"))}</h2>
        <div class="muted num">${esc(periodText(w))}</div>
        ${s ? `<div class="stats">
          <div class="stat"><small>${esc(t("Games"))}</small><b>${n(s.games)}</b></div>
          <div class="stat"><small>${esc(t("Record"))}</small><b>${L(`${n(s.wins)}–${n(s.losses)}`)}</b></div>
          <div class="stat"><small>${esc(t("Win rate"))}</small><b>${wr == null ? "—" : L(wr + "%")}</b></div>
          <div class="stat"><small>${esc(t("Hours played"))}</small><b>${(s.secs / 3600).toFixed(1)}</b></div>
        </div>` : `<p class="muted">${esc(t("The week's numbers aren't ready yet."))}</p>`}
        ${w?.potw ? `<div class="potw">${img(thumb(potw?.photo, 128, 128), w.potw.nickname)}<div><small>${esc(t("Leading the week"))}</small><b>${esc(w.potw.nickname)}</b><div class="muted num">${t("avg {r} over {n} games", { r: pct(w.potw.avg_rating), n: w.potw.games })}</div></div></div>` : ""}
        <a class="btn" href="/weekly/current">${esc(t("Open the weekly report"))}</a>
      </aside>
    </div>`;
}

let gamesWho = "", gamesRes = "all";
const dayKey = t0 => { const d = new Date(t0 * 1000); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
function dayLabel(t0) {
  const today = dayKey(Date.now() / 1000), yest = dayKey(Date.now() / 1000 - 86400), k0 = dayKey(t0);
  return k0 === today ? t("Today") : k0 === yest ? t("Yesterday") : new Date(t0 * 1000).toLocaleDateString(AR_ON() ? "ar-u-nu-latn" : "en-GB", { weekday: "long", day: "numeric", month: "long" });
}
async function viewGames(soft) {
  const intro = `<div class="head"><div><h1>${esc(t("Squad games"))}</h1><p class="lede">${esc(t("Every recent game with at least one of the five in it, newest first. Open one for its full scoreboard."))}</p></div></div>`;
  if (!soft) view.innerHTML = intro + skeleton(8, 120);
  const d = await siteData();
  const draw = () => {
    const list = d.games.filter(g => (!gamesWho || g.rows.some(r => r.name === gamesWho)) && (gamesRes === "all" || g.result === gamesRes));
    const days = [];
    for (const g of list) { const key = dayKey(g.start); let dd = days.at(-1); if (!dd || dd.key !== key) days.push(dd = { key, start: g.start, games: [] }); dd.games.push(g); }
    const faces = `<div class="who-pick" role="group" aria-label="${esc(t("Show games with"))}">
      <button type="button" data-who="" aria-pressed="${!gamesWho}" class="all">${esc(t("Everyone"))}</button>
      ${d.players.map(p => `<button type="button" data-who="${esc(p.name)}" aria-pressed="${gamesWho === p.name}" title="${esc(p.name)}">${img(thumb(p.photo, 72, 72), p.name)}<span>${esc(p.name)}</span></button>`).join("")}</div>`;
    const res = `<div class="filters" role="group" aria-label="${esc(t("Result"))}">${[["all", "All"], ["win", "Wins"], ["loss", "Losses"]].map(([key, l]) => `<button type="button" data-res="${key}" aria-pressed="${gamesRes === key}">${esc(t(l))}</button>`).join("")}</div>`;
    view.innerHTML = intro + `<div class="toolbar games-tools">${faces}${res}</div>
      ${days.length ? days.map(dd => { const w = dd.games.filter(g => g.result === "win").length, l = dd.games.filter(g => g.result === "loss").length;
        return `<section class="day"><h3 class="day-head"><span>${esc(dayLabel(dd.start))}</span><small>${L(esc(t("{w}–{l} that day", { w, l })))}</small></h3><div class="slips">${dd.games.map(g => gameSlip(g)).join("")}</div></section>`; }).join("")
        : `<div class="note">${esc(d.games.length ? t("No games match this filter.") : t("No squad games in the ledger yet."))}</div>`}
      <p class="muted num" style="margin-top:18px">${esc(t("The last {n} squad games are kept here. For older games, open a player's match history.", { n: d.games.length }))}</p>`;
    view.querySelectorAll("[data-who]").forEach(btn => btn.addEventListener("click", () => { gamesWho = btn.dataset.who; draw(); }));
    view.querySelectorAll("[data-res]").forEach(btn => btn.addEventListener("click", () => { gamesRes = btn.dataset.res; draw(); }));
  };
  draw();
}

// ---------- the match scoreboard ----------
function soulChart(points, duration) {
  if (!points || points.length < 2) return "";
  const W = 1000, H = 190, mid = H / 2, T = points[points.length - 1].t || 1;
  const max = Math.max(2000, ...points.map(p => Math.abs(p.lead)));
  const x = t0 => (t0 / T) * W, y = v => mid - (v / max) * (mid - 12);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.lead).toFixed(1)}`).join(" ");
  const area = `${line} L${W},${mid} L0,${mid} Z`;
  const ticks = [];
  for (let m = 10; m * 60 < T; m += 10) ticks.push(`<line x1="${x(m * 60)}" x2="${x(m * 60)}" y1="0" y2="${H}" stroke="#9C8763" stroke-opacity=".35" stroke-dasharray="3 5"/><text x="${x(m * 60) + 4}" y="${H - 6}" font-size="13" fill="#5E4F3B" font-family="Barlow Condensed, sans-serif">${m}:00</text>`);
  const peak = points.reduce((a, b) => Math.abs(b.lead) > Math.abs(a.lead) ? b : a);
  return `<div class="chart"><div class="lbl"><span style="color:${TEAM_COLOR[0]}">${esc(t("{team} ahead", { team: tx("The Hidden King") }))}</span><span>${esc(t("Soul lead over the game · biggest {x}", { x: k(Math.abs(peak.lead)) }))}</span></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(t("Soul lead over the game · biggest {x}", { x: k(Math.abs(peak.lead)) }))}">
      <defs><clipPath id="up"><rect x="0" y="0" width="${W}" height="${mid}"/></clipPath><clipPath id="dn"><rect x="0" y="${mid}" width="${W}" height="${mid}"/></clipPath></defs>
      ${ticks.join("")}
      <path d="${area}" fill="${TEAM_COLOR[0]}" fill-opacity=".28" clip-path="url(#up)"/><path d="${area}" fill="${TEAM_COLOR[1]}" fill-opacity=".28" clip-path="url(#dn)"/>
      <line x1="0" x2="${W}" y1="${mid}" y2="${mid}" stroke="#3A2E21" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
      <path d="${line}" fill="none" stroke="#3A2E21" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    </svg><div class="lbl"><span style="color:${TEAM_COLOR[1]}">${esc(t("{team} ahead", { team: tx("The Archmother") }))}</span><span>${L(esc(duration))}</span></div></div>`;
}
function teamTable(m, team, focusId) {
  const rows = m.players.filter(p => p.team === team).sort((a, b) => (a.place ?? 99) - (b.place ?? 99));
  const side = m.teams[team];
  return `<div class="team-h"><h3 style="color:${TEAM_COLOR[team]}">${esc(tx(side.name))}</h3><span class="res ${side.won ? "win" : "loss"}">${esc(t(side.won ? "Won" : "Lost"))}</span></div>
  <div class="scroll-x"><table class="sb"><thead><tr><th title="${esc(t("Place out of 12 by rating"))}">#</th><th>${esc(t("Player"))}</th><th>K / D / A</th><th class="hide-s">${esc(t("Souls"))}</th><th class="hide-s">${esc(t("Damage"))}</th><th class="hide-s">${esc(t("Objectives"))}</th><th class="hide-s">${esc(t("Healing"))}</th><th class="hide-s">${esc(t("Last hits"))}</th><th>${esc(t("Rating"))}</th><th class="hide-s">${esc(t("Build"))}</th></tr></thead><tbody>
  ${rows.map(p => `<tr class="${p.squad ? "squad" : ""} ${p.id === focusId ? "me" : ""}" style="--lane:${LANE_COLOR[p.lane_name] || "#9C8763"}">
    <td>${p.place ?? ""}</td>
    <td><div class="who">${img(thumb(p.hero_image, 80, 80), p.hero)}<div><b>${p.squad && p.name ? `<a href="/p/${slug(p.name)}" style="text-decoration:none">${esc(p.name)}</a>` : esc(p.hero)}${p.mvp ? `<span class="tag" title="${esc(t("Valve's MVP for this match"))}">MVP</span>` : p.mvp_rank ? `<span class="tag" style="background:var(--paper-lo)" title="${esc(t("Valve's key player"))}">KEY</span>` : ""}</b>
      <span>${p.squad && p.name ? `${esc(p.hero)} · ` : ""}${p.lane_name ? esc(t("{lane} lane", { lane: tx(p.lane_name) })) : ""}${p.level ? ` · ${esc(t("level {n}", { n: p.level }))}` : ""}</span></div></div></td>
    <td>${L(`${p.k} / ${p.d} / ${p.a}`)}</td>
    <td class="hide-s">${k(p.souls)}</td>
    <td class="hide-s">${k(p.dmg)}</td>
    <td class="hide-s">${k(p.obj)}</td>
    <td class="hide-s">${k(p.heal)}</td>
    <td class="hide-s">${L(`${n(p.lh)}<span class="muted"> / ${n(p.denies)}</span>`)}</td>
    <td>${p.rating != null ? `<span class="rt">${seal(p.grade, p.grade_color)}${Number(p.rating).toFixed(1)}</span>` : "—"}</td>
    <td class="hide-s"><div class="build">${p.items.slice(0, 12).map(it => it.image ? `<img class="${esc(it.slot)}" src="${esc(it.image)}" alt="${esc(it.name)}" title="${esc(it.name)}${it.at ? ` · ${esc(t("bought {t}", { t: it.at }))}` : ""}" loading="lazy" onerror="this.style.visibility='hidden'">` : "").join("")}</div></td>
  </tr>`).join("")}</tbody></table></div>`;
}
async function viewMatch(soft, id, who) {
  if (!soft) view.innerHTML = `<a class="back" href="${who ? `/p/${slug(who)}` : "/games"}">${esc(t("Back"))}</a><h1>${esc(t("Scoreboard"))}</h1><div style="height:18px"></div>${skeleton(12, 48)}`;
  const [, m] = await Promise.all([siteData(), api(`type=match_data&match_id=${encodeURIComponent(id)}`, 600000)]);
  const fp = who ? m.players.find(p => p.squad && p.name && p.name.toLowerCase() === String(who).toLowerCase()) : null;
  const winner = m.teams.find(x => x.won);
  const squadHere = m.players.filter(p => p.squad);
  const order = fp ? [fp.team, 1 - fp.team] : [0, 1];
  view.innerHTML = `<a class="back" href="${fp ? `/p/${slug(fp.name)}` : "/games"}">${esc(fp ? t("Back to {name}'s history", { name: fp.name }) : t("Back to squad games"))}</a>
    <div class="head"><div><h1>${esc(winner ? t("{team} won", { team: tx(winner.name) }) : t("Match"))}</h1>
      <p class="lede num">${L(esc(m.duration))} · ${esc(tx(m.mode) || t("Match"))}${m.start ? ` · ${esc(day(m.start))}${Date.now() / 1000 - m.start < 31 * 86400 ? `${AR_ON() ? "، " : ", "}${esc(ago(m.start))}` : ""}` : ""} · ${esc(t("match {id}", { id: m.match_id }))}</p></div>
      ${m.image ? `<button class="btn" type="button" data-pic="${esc((fp && m.images?.[fp.id]) || m.image)}" data-cap="${esc(t("Match {id} for Discord", { id: m.match_id }))}">${esc(t("Discord picture"))}</button>` : ""}</div>
    ${fp ? `<div class="focus">${img(thumb(fp.hero_image, 108, 108), fp.hero)}<div><b>${esc(fp.name)} · ${esc(t(fp.won ? "Win" : "Loss"))}</b><br><span>${esc(fp.hero)} · ${L(`${fp.k}/${fp.d}/${fp.a}`)} · ${esc(t("{n} souls", { n: k(fp.souls) }))} · ${esc(t("#{p} of 12", { p: fp.place ?? "—" }))}</span></div>
      <span class="score">${seal(fp.grade, fp.grade_color)}${fp.rating != null ? Number(fp.rating).toFixed(1) : ""}</span></div>` : ""}
    <div class="sides">${m.teams.map(x => `<div class="side" style="--team:${TEAM_COLOR[x.team]}"><h3><span>${esc(tx(x.name))}</span><span class="res ${x.won ? "win" : "loss"}">${esc(t(x.won ? "Won" : "Lost"))}</span></h3>
      <div class="row"><div><small>${esc(t("Kills"))}</small>${n(x.kills)}</div><div><small>${esc(t("Souls"))}</small>${k(x.souls)}</div><div><small>${esc(t("Objectives taken"))}</small>${n(x.objectives)}</div></div></div>`).join("")}</div>
    ${soulChart(m.soul_lead, m.duration)}
    ${order.map(x => teamTable(m, x, fp?.id)).join("")}
    <p class="muted num" style="margin:8px 0 0">${esc(t("Rating compares each player to this lobby (0–100). The coloured edge on each row is their lane. Gold rows are the squad."))}</p>
    <div class="extra">
      ${m.lanes.length ? `<div class="box"><h3>${esc(t("Lanes at 10:00"))}</h3>${m.lanes.map(l => `<div><span class="dot" style="background:${LANE_COLOR[l.lane] || "#9C8763"}"></span> ${esc(l.draw ? t("{lane}: even", { lane: tx(l.lane) }) : t("{lane}: {team} by {x} souls", { lane: tx(l.lane), team: tx(m.teams[l.team]?.name || ""), x: k(l.margin) }))}</div>`).join("")}</div>` : ""}
      ${m.notes.length ? `<div class="box"><h3>${esc(t("Objectives"))}</h3>${m.notes.map(x => `<div>${esc(tx(x))}</div>`).join("")}</div>` : ""}
      ${squadHere.some(p => p.badges.length) ? `<div class="box"><h3>${esc(t("Medals earned"))}</h3>${squadHere.filter(p => p.badges.length).map(p => `<div><b>${esc(p.name)}:</b> ${p.badges.map(b => `<span class="chip" style="margin:2px 0"><span class="dot" style="background:${TIER_COLOR[b.tier] || "#999"}"></span>${esc(medalName(b.id, b.name))}</span>`).join(" ")}</div>`).join("")}</div>` : ""}
    </div>`;
}

// ---------- player file ----------
const PTABS = [["history", "Match history"], ["medals", "Medals"], ["week", "Their week"], ["pictures", "Pictures"]];
async function viewPlayer(soft, name, tab = "history", arg) {
  const d = await siteData();
  // /p/elyas?rank=Phantom%203 previews a rank in the real profile (from the test bench)
  const testRank = new URLSearchParams(location.search).get("rank") || "";
  const fake = testRank ? fakeRank(testRank) : null, real = player(name);
  const p = real && fake ? { ...real, rank: fake } : real;
  if (!p) { view.innerHTML = `<h1>${esc(t("No file for “{name}”", { name }))}</h1><p class="lede">${esc(t("That name isn't in the squad. Pick one of the five:"))}</p><div class="pick" style="margin-top:14px">${d.players.map(x => `<a href="/p/${slug(x.name)}">${img(thumb(x.photo, 56, 56), x.name)}${esc(x.name)}</a>`).join("")}</div>`; return; }
  if (!PTABS.some(x => x[0] === tab)) tab = "history";
  const wk = p.week;
  if (soft && view.dataset.file === p.id && view.dataset.rank === (fake ? testRank : "") && $("#ptab")) {
    // same file: only the tab content changes, the header and scroll position stay put
    view.querySelectorAll(".subtabs a").forEach(a => { if (a.getAttribute("href").split("/")[3] === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
    view.querySelectorAll(".pick a").forEach(a => { a.href = a.getAttribute("href").split("/").slice(0, 3).join("/") + "/" + tab; });
    const box = $("#ptab");
    if (box.dataset.tab === tab) box.style.opacity = ".55"; else { box.style.minHeight = box.offsetHeight + "px"; box.innerHTML = skeleton(6, 58); }
    return fillTab(box, p, tab, arg);
  }
  view.dataset.file = p.id; view.dataset.rank = fake ? testRank : "";
  view.innerHTML = `${fake ? `<div class="note test-note">${esc(t("Test preview: {name} shown as {rank}. Nothing is saved.", { name: p.name, rank: fake.name }))} <a href="/test">${esc(t("Back to the test bench"))}</a> · <a href="/p/${slug(p.name)}">${esc(t("Real profile"))}</a></div>` : ""}
    <div class="pick" aria-label="${esc(t("Squad"))}">${d.players.map(x => `<a href="/p/${slug(x.name)}/${tab}" ${x.id === p.id ? 'aria-current="page"' : ""}>${img(thumb(x.photo, 56, 56), x.name)}${esc(x.name)}</a>`).join("")}</div>
    <div class="file" style="margin-top:18px">
      <div class="frame"><div class="frame-in">${img(thumb(p.photo, 520, 650), p.name)}${rankBadge(p)}</div></div>
      <div class="ident">
        ${rankShow(p)}
        <div class="muted num" style="font:600 16px var(--cond)">${esc(t("Operative file · plays {hero}", { hero: p.identity_hero }))}</div>
        <h1>${esc(p.name)}</h1>
        <div class="row" style="margin-top:8px;font:600 19px var(--cond)">${rankLine(p)}${p.rank?.peak ? `<span class="chip">${esc(t("Season peak {x}", { x: p.rank.peak }))}</span>` : ""}${p.rank?.win_streak > 1 ? `<span class="chip">${esc(t("{n} wins in a row", { n: p.rank.win_streak }))}</span>` : ""}</div>
        <div class="facts">
          <div class="fact"><small>${esc(t("Medals"))}</small><b>${L(`${p.medals.count}<span class="muted" style="font-size:18px"> / ${p.medals.total}</span>`)}</b></div>
          <div class="fact"><small>${esc(t("Legendary"))}</small><b style="color:var(--gold-dk)">${p.medals.legendary}</b></div>
          <div class="fact"><small>${esc(t("This week"))}</small><b>${wk?.games ? L(`${wk.wins}–${wk.games - wk.wins}`) : "—"}</b></div>
          <div class="fact"><small>${esc(t("Week avg rating"))}</small><b>${wk?.games ? pct(wk.avg_rating) : "—"}</b></div>
          ${p.last_game ? `<div class="fact"><small>${esc(t("Last squad game"))}</small><b><a class="btn" style="padding:3px 10px;font-size:16px" href="${matchHref(p.last_game.match_id, p.name)}">${esc(t(p.last_game.won ? "Win" : "Loss"))} · ${esc(p.last_game.hero)} · ${esc(ago(p.last_game.start))}</a></b></div>` : ""}
        </div>
        <nav class="subtabs" aria-label="${esc(p.name)}">${PTABS.map(([key, l]) => `<a href="/p/${slug(p.name)}/${key}" ${key === tab ? 'aria-current="page"' : ""}>${esc(t(l))}</a>`).join("")}</nav>
        <div id="ptab">${skeleton(6, 58)}</div>
      </div>
    </div>`;
  startRankFx($(".rank-show"));
  return fillTab($("#ptab"), p, tab, arg);
}
async function fillTab(box, p, tab, arg) {
  box.dataset.tab = tab;
  try {
    if (tab === "history") await tabHistory(box, p, Math.max(1, parseInt(arg, 10) || 1));
    else if (tab === "medals") await tabMedals(box, p, TIERS.includes(arg) ? arg : "legendary");
    else if (tab === "week") await tabWeek(box, p, arg === "last" ? "last" : "current");
    else tabPictures(box, p);
  } catch (e) { box.innerHTML = errorBox(e); }
  box.style.opacity = ""; box.style.minHeight = "";
}

async function tabHistory(box, p, page) {
  const h = await api(`type=history_page&player=${encodeURIComponent(p.name)}&page=${page}&warm=0`, 60000);
  const go = num => `/p/${slug(p.name)}/history/${num}`;
  const off = 'disabled aria-disabled="true" tabindex="-1"';
  const rows = h.games.map(g => `<tr class="${g.won ? "win" : "loss"}${g.street_brawl ? "" : " click"}" ${g.street_brawl ? "" : `data-href="${matchHref(g.match_id, p.name)}"`}>
      <td>#${g.n}</td>
      <td class="c-hero"><div class="hero-cell">${img(thumb(g.hero_image, 88, 88), g.hero)}<div><b>${g.street_brawl ? esc(g.hero) : `<a href="${matchHref(g.match_id, p.name)}" style="text-decoration:none">${esc(g.hero)}</a>`}</b><span>${esc(tx(g.mode))}${g.start_time ? ` · ${esc(Date.now() / 1000 - g.start_time > 30 * 86400 ? `${day(g.start_time)}` : ago(g.start_time))}` : ""}</span></div></div></td>
      <td><span class="kda">${L(esc(g.kda_line))}</span></td>
      <td class="c-souls num">${g.souls ? `${esc(t("{n} souls", { n: n(g.souls) }))}<br>` : ""}<span class="muted">${L(esc(g.duration))}</span></td>
      <td>${g.rating != null ? `<span class="rt">${seal(g.grade, g.grade_color)}${pct(g.rating)}${g.mvp ? ` <span class="mvp">MVP</span>` : g.key_player ? ` <span class="mvp">KEY</span>` : ""}</span>` : `<span class="muted num">${g.street_brawl ? esc(t("not rated")) : "—"}</span>`}</td>
      <td><span class="res ${g.won ? "win" : "loss"}">${esc(t(g.won ? "Win" : "Loss"))}</span>${g.rank_change ? `<div class="num" style="font-weight:600;color:${g.rank_change > 0 ? "var(--win)" : "var(--loss)"}">${L(signed(g.rank_change) + " RP")}</div>` : ""}</td>
    </tr>`).join("");
  box.innerHTML = h.games.length ? `
    <table class="hist"><thead><tr><th>${esc(t("Game"))}</th><th>${esc(t("Hero"))}</th><th>K / D / A</th><th class="c-souls">${esc(t("Souls · time"))}</th><th>${esc(t("Rating"))}</th><th class="end">${esc(t("Result"))}</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="pager">
      <a class="btn" href="${go(1)}" ${h.page <= 1 ? off : ""} aria-label="${esc(t("First page"))}">${esc(t("First"))}</a>
      <a class="btn" href="${go(h.page - 1)}" ${h.page <= 1 ? off : ""}>${esc(t("Newer"))}</a>
      <span class="where">${esc(t("Page {p} of {n}", { p: h.page, n: h.pages }))}</span>
      <a class="btn" href="${go(h.page + 1)}" ${h.page >= h.pages ? off : ""}>${esc(t("Older"))}</a>
      <a class="btn" href="${go(h.pages)}" ${h.page >= h.pages ? off : ""} aria-label="${esc(t("Last page"))}">${esc(t("Last"))}</a>
      <form class="row" id="jump" style="gap:6px"><label class="visually-hidden" for="jp">${esc(t("Page number"))}</label><input id="jp" type="number" inputmode="numeric" min="1" max="${h.pages}" placeholder="${h.page}"><button class="btn solid" type="submit">${esc(t("Go"))}</button></form>
    </div>
    <p class="muted num" style="text-align:center;margin:10px 0 0">${esc(t("{n} games on record. Pick a game to open its scoreboard.", { n: n(h.total_games) }))}</p>`
    : `<div class="note">${esc(t("No games on record for {name} yet.", { name: p.name }))}</div>`;
  const f = $("#jump", box);
  if (f) f.addEventListener("submit", e => { e.preventDefault(); const v = parseInt($("#jp", box).value, 10); if (v >= 1) navigate(go(Math.min(v, h.pages))); });
  // flipping pages from the buttons under the table: bring the table's top back into view
  if (box.getBoundingClientRect().top < 0) box.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  if (h.page < h.pages) api(`type=history_page&player=${encodeURIComponent(p.name)}&page=${h.page + 1}&warm=0`).catch(() => {});
}

// medals: one tier at a time, so the page stays short
// ---------- medals, drawn: a striped tier ribbon and a struck metal disc ----------
const METAL = { legendary: "gold", rare: "silver", uncommon: "bronze", common: "pewter" };
const EMBLEM = {
  legendary: "M30 51.5l3.1 6.4 7 .9-5.1 4.9 1.3 6.9-6.3-3.4-6.3 3.4 1.3-6.9-5.1-4.9 7-.9z",
  rare: "M30 50.5l8.5 11.5-8.5 11.5-8.5-11.5z",
  uncommon: "M21 58l9 7 9-7v5.5l-9 7-9-7z",
  common: "M30 55.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13z"
};
// The shared gradients live once in <body> (outside #view, which is replaced on every page change).
function medalDefs() {
  if (document.getElementById("medal-defs")) return "";
  const metal = (id, a, b, c, d) => `<radialGradient id="mt-${id}" cx="35%" cy="28%" r="80%"><stop offset="0" stop-color="${a}"/><stop offset=".45" stop-color="${b}"/><stop offset=".8" stop-color="${c}"/><stop offset="1" stop-color="${d}"/></radialGradient>`;
  const stripes = (id, list) => `<linearGradient id="rb-${id}" x1="0" x2="1">${list.flatMap(([c, a, b]) => [`<stop offset="${a}" stop-color="${c}"/>`, `<stop offset="${b}" stop-color="${c}"/>`]).join("")}</linearGradient>`;
  document.body.insertAdjacentHTML("beforeend", `<svg id="medal-defs" width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
    ${metal("gold", "#FFF3C4", "#E2B544", "#A8741C", "#5E3A0C")}${metal("silver", "#FFFFFF", "#C9D1DA", "#7F8A97", "#3C4550")}
    ${metal("bronze", "#FBE0C2", "#C98549", "#8A4E22", "#4A2A10")}${metal("pewter", "#F1ECE2", "#B3AB9C", "#7A7264", "#3F3A33")}
    ${stripes("legendary", [["#7A4E10", 0, .1], ["#D4A62A", .1, .32], ["#1C140D", .32, .4], ["#F2D27A", .4, .6], ["#1C140D", .6, .68], ["#D4A62A", .68, .9], ["#7A4E10", .9, 1]])}
    ${stripes("rare", [["#8E2119", 0, .12], ["#C7352B", .12, .38], ["#F4ECDA", .38, .46], ["#C7352B", .46, .54], ["#F4ECDA", .54, .62], ["#C7352B", .62, .88], ["#8E2119", .88, 1]])}
    ${stripes("uncommon", [["#1E4C80", 0, .12], ["#2F6FB5", .12, .42], ["#F4ECDA", .42, .58], ["#2F6FB5", .58, .88], ["#1E4C80", .88, 1]])}
    ${stripes("common", [["#C9A227", 0, .14], ["#2E8B57", .14, .86], ["#C9A227", .86, 1]])}
  </defs></svg>`);
  return "";
}
// state: "have" | "missing"; label: small engraved text on the disc (e.g. "3/5", "×4"), or the tier emblem
function medalArt(tier, state, label = "") {
  const m = METAL[tier] || "pewter";
  if (state === "missing") return `<svg class="medal-art blind" viewBox="0 0 60 88" aria-hidden="true">
    <path d="M14 1h32v30L30 41 14 31z" class="b-r"/><circle cx="30" cy="62" r="21" class="b-d"/><circle cx="30" cy="62" r="15.5" class="b-i"/>
    <text x="30" y="68" text-anchor="middle" class="b-q">?</text></svg>`;
  return `<svg class="medal-art" viewBox="0 0 60 88" aria-hidden="true">
    <path d="M14 1h32v30L30 41 14 31z" fill="url(#rb-${tier})"/><path d="M14 1h32v30L30 41 14 31z" fill="none" stroke="rgba(28,20,13,.45)" stroke-width="1"/>
    <path d="M14 1h32v3H14z" fill="rgba(255,255,255,.25)"/>
    <circle cx="30" cy="42" r="3.2" fill="none" stroke="url(#mt-${m})" stroke-width="2.2"/>
    <circle cx="30" cy="63" r="21" fill="rgba(28,20,13,.28)"/>
    <circle cx="30" cy="62" r="21" fill="url(#mt-${m})"/>
    <circle cx="30" cy="62" r="17.5" fill="none" stroke="rgba(28,20,13,.35)" stroke-width="1"/>
    <circle cx="30" cy="62" r="16.5" fill="none" stroke="rgba(255,255,255,.45)" stroke-width=".8"/>
    ${label ? `<text x="30" y="67" text-anchor="middle" class="m-lbl ${m}">${esc(label)}</text>` : `<path d="${EMBLEM[tier]}" fill="rgba(28,20,13,.32)" transform="translate(.6 .8)"/><path d="${EMBLEM[tier]}" class="m-emb ${m}"/>`}
    <path d="M14 55a17 17 0 0 1 14-13" fill="none" stroke="rgba(255,255,255,.7)" stroke-width="1.6" stroke-linecap="round"/></svg>`;
}
// a player's collection as a ribbon rack: one striped bar per tier, as wide as the medals held
function ribbonRack(counts, total) {
  return `<span class="rack">${TIERS.map(x => counts[x] ? `<i class="rb ${x}" style="flex:${counts[x]} 0 0" title="${esc(t(TIER_NAME[x]))}: ${counts[x]}"></i>` : "").join("")}<i class="rb-empty" style="flex:${Math.max(0, total - TIERS.reduce((a, x) => a + (counts[x] || 0), 0))} 0 0"></i></span>`;
}

function tierTabs(tier, hrefOf, countOf) {
  return `${medalDefs()}<nav class="tiers" aria-label="${esc(t("Medal tier"))}">${TIERS.map(x => `<a href="${hrefOf(x)}" style="--tc:${TIER_COLOR[x]}" ${x === tier ? 'aria-current="page"' : ""}>${medalArt(x, "have")}<span class="tt"><b>${esc(t(TIER_NAME[x]))}</b><span>${countOf(x)}</span></span></a>`).join("")}</nav>`;
}
function holderRow(b, squad) {
  const have = squad.filter(nm => b.players[nm]?.times).sort((x, y) => b.players[y].times - b.players[x].times);
  if (!have.length) return "";
  return `<div class="holders">${have.map(nm => { const x = b.players[nm];
    return `<a class="hchip" href="/p/${slug(nm)}/medals/${b.tier}" title="${esc(t("{name}: earned {n}×", { name: nm, n: x.times }))}">${img(thumb(photoOf(nm), 60, 60), nm)}<span>${esc(nm)}</span>${x.times > 1 ? `<i>${L("×" + x.times)}</i>` : ""}</a>`; }).join("")}</div>`;
}
// the medal hangs from the card's top edge; claimed ones tilt and catch the light under the mouse
const hang = (tier, state, label) => `<span class="hang ${state}">${medalArt(tier, state, label)}<span class="shine" aria-hidden="true"></span></span>`;
// The top of a medal card. Claimed: the medal on velvet under a spotlight (it turns toward the mouse).
// Not claimed: a ring that fills with how close the best attempt is, with that player's face inside.
function medalCase(tier, have, label, ring) {
  if (have) return `<div class="case velvet" aria-hidden="true"><span class="spot"></span>${hang(tier, "have", label)}</div>`;
  const pctv = Math.max(0, Math.min(99.9, ring?.pct || 0)), C = 2 * Math.PI * 40;
  return `<div class="case blank" aria-hidden="true"><svg class="ring" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" class="track"/><circle cx="50" cy="50" r="40" class="fill" stroke-dasharray="${(C * pctv / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 50 50)"/></svg>
    <span class="ring-in">${ring?.faces?.length ? `<span class="ring-faces n${Math.min(2, ring.faces.length)}">${ring.faces.slice(0, 2).map(nm => img(thumb(photoOf(nm), 96, 96), nm)).join("")}</span>` : `<span class="ring-q">?</span>`}</span>
    ${ring?.pct ? `<span class="ring-pct">${L(Math.floor(pctv) + "%")}</span>` : ""}</div>`;
}
function closest(b) {
  // compare the exact distance to the goal (not the rounded %), and name everyone tied for it
  let best = null;
  for (const [nm, x] of Object.entries(b.players)) {
    if (x.times || !x.goal) continue;
    const r = x.ratio != null ? x.ratio : x.pct / 100;
    if (!(r > 0)) continue;
    if (!best || r > best.r + 1e-9) best = { ...x, r, names: [nm] };
    else if (Math.abs(r - best.r) <= 1e-9) best.names.push(nm);
  }
  if (best) best.nm = best.names.join(" & ");
  return best;
}
let squadShow = "all";
async function viewMedals(soft, tier) {
  if (!TIERS.includes(tier)) tier = "legendary";
  const intro = `<div class="head"><div><h1>${esc(t("Medals"))}</h1><p class="lede">${esc(t("Who in the squad holds each medal and how many times, and who's closest to the ones nobody has yet."))}</p></div></div>`;
  if (!soft) view.innerHTML = intro + skeleton(6, 70);
  const [, m] = await Promise.all([siteData(), api("type=medal_case", 120000)]);
  const own = nm => m.badges.filter(b => b.players[nm]?.times);
  const standings = m.squad.map(nm => ({ nm, all: own(nm) })).sort((a, b) => b.all.length - a.all.length);
  const draw = () => {
    const list = m.badges.filter(b => b.tier === tier && (squadShow === "all" || (squadShow === "unclaimed" ? !b.holders : b.holders)));
    const claimed = x => m.badges.filter(b => b.tier === x && b.holders).length;
    view.innerHTML = intro + `
      ${medalDefs()}<div class="cabinet" aria-label="${esc(t("Medals collected"))}">${standings.map(({ nm, all }, i) => `<a class="cab ${i === 0 ? "lead" : ""}" href="/p/${slug(nm)}/medals" aria-label="${esc(t("{n} of {m} medals", { n: all.length, m: m.total }))}">
        <span class="cab-top">${img(thumb(photoOf(nm), 96, 96), nm)}<span><b>${esc(nm)}</b><span class="cab-n">${L(`${all.length}<small> / ${m.total}</small>`)}</span></span></span>
        <span class="cab-row">${TIERS.map(x => { const c = all.filter(b => b.tier === x).length; return `<span class="cab-m ${c ? "" : "none"}" title="${esc(t(TIER_NAME[x]))}">${medalArt(x, c ? "have" : "missing")}<b>${c}</b></span>`; }).join("")}</span>
        <span class="cab-bar"><i style="width:${(100 * all.length / m.total).toFixed(1)}%"></i></span></a>`).join("")}</div>
      ${tierTabs(tier, x => `/medals/${x}`, x => esc(t("{a} of {b} claimed", { a: claimed(x), b: m.tiers[x].total })))}
      <div class="toolbar"><div class="filters" role="group" aria-label="${esc(t("Show"))}">${[["all", "All"], ["claimed", "Claimed"], ["unclaimed", "Nobody has it"]].map(([key, l]) => `<button type="button" data-f="${key}" aria-pressed="${squadShow === key}">${esc(t(l))}</button>`).join("")}</div></div>
      <div class="medals">${list.map(b => {
        const c = b.holders ? null : closest(b);
        return `<div class="medal ${b.holders ? "have" : "missing"} ${b.tier}" style="--tc:${TIER_COLOR[b.tier]}">${medalCase(b.tier, !!b.holders, `${b.holders}/5`, c ? { pct: c.r * 100, faces: c.names } : null)}
          <div class="label"><b>${esc(medalName(b.id, b.name))}</b><div class="how">${esc(medalHow(b.id, b.how))}</div>
          ${holderRow(b, m.squad)}
          ${c ? `<div class="meta">${L(esc(`${c.nm} · ${c.best} / ${c.goal}`))}</div>` : !b.holders ? `<div class="meta">${esc(t("Nobody has come close yet."))}</div>` : ""}</div></div>`;
      }).join("") || `<div class="note">${esc(t("Nothing to show with this filter."))}</div>`}</div>`;
    view.querySelectorAll("[data-f]").forEach(btn => btn.addEventListener("click", () => { squadShow = btn.dataset.f; draw(); }));
  };
  draw();
}

let medalShow = "all";
async function tabMedals(box, p, tier) {
  const m = await api("type=medal_case", 120000);
  const mine = x => m.badges.filter(b => b.tier === x && b.players[p.name]?.times).length;
  const draw = () => {
    const list = m.badges.filter(b => b.tier === tier && (medalShow === "all" || (medalShow === "have" ? b.players[p.name]?.times : !b.players[p.name]?.times)));
    box.innerHTML = tierTabs(tier, x => `/p/${slug(p.name)}/medals/${x}`, x => esc(t("{a} of {b} unlocked", { a: mine(x), b: m.tiers[x].total }))) + `
      <div class="toolbar"><div class="filters" role="group" aria-label="${esc(t("Show"))}">${[["all", "All"], ["have", "Unlocked"], ["missing", "Still to get"]].map(([key, l]) => `<button type="button" data-f="${key}" aria-pressed="${medalShow === key}">${esc(t(l))}</button>`).join("")}</div></div>
      <div class="medals">${list.map(b => medalTile(b, p.name)).join("") || `<div class="note">${esc(t("Nothing to show with this filter."))}</div>`}</div>`;
    box.querySelectorAll("[data-f]").forEach(btn => btn.addEventListener("click", () => { medalShow = btn.dataset.f; draw(); }));
  };
  draw();
}
function medalTile(b, who) {
  const me = b.players[who] || { times: 0 };
  const others = b.holders - (me.times ? 1 : 0);
  const style = `style="--tc:${TIER_COLOR[b.tier]}"`;
  const head = `<b>${esc(medalName(b.id, b.name))}</b><div class="how">${esc(medalHow(b.id, b.how))}</div>`;
  if (me.times) {
    return `<div class="medal have ${b.tier}" ${style}>${medalCase(b.tier, true, `×${me.times}`)}<div class="label">${head}
      <div class="meta">${me.first_time ? `${esc(t("First on {d}", { d: day(me.first_time) }))} · ` : ""}${esc(b.holders === 1 ? t("Only one in the squad") : t("{n} of 5 have it", { n: b.holders }))}</div></div></div>`;
  }
  return `<div class="medal missing ${b.tier}" ${style}>${medalCase(b.tier, false, "", me.goal ? { pct: me.ratio != null ? me.ratio * 100 : me.pct, faces: [who] } : null)}<div class="label">${head}
    ${me.goal ? `<div class="meta">${L(esc(t("Best so far {a} of {b}", { a: me.best, b: me.goal })))}</div>` : ""}
    <div class="meta">${esc(others ? t(others === 1 ? "{n} of the squad has it" : "{n} of the squad have it", { n: others }) : t("Nobody has it yet"))}</div></div></div>`;
}

async function tabWeek(box, p, which) {
  const w = await api(`type=weekly_report&player=${encodeURIComponent(p.name)}${which === "current" ? "&week=current" : ""}`, 60000);
  const seg = `<div class="seg" role="group" aria-label="${esc(t("Which week"))}"><button type="button" data-w="current" aria-pressed="${which === "current"}">${esc(t("This week"))}</button><button type="button" data-w="last" aria-pressed="${which === "last"}">${esc(t("Last week"))}</button></div>`;
  box.innerHTML = `<div class="head" style="margin-bottom:6px"><div class="num muted" style="font:600 17px var(--cond)">${L(esc(w.period))}</div>${seg}</div>
    ${w.games ? `<div class="strip" style="grid-template-columns:repeat(4,minmax(0,1fr));margin-top:10px">
      <div class="stat"><small>${esc(t("Games"))}</small><b>${w.games}</b></div>
      <div class="stat"><small>${esc(t("Record"))}</small><b>${L(`${w.wins}–${w.losses}`)}</b></div>
      <div class="stat"><small>${esc(t("Avg rating"))}</small><b>${pct(w.avg_rating)}</b></div>
      <div class="stat"><small>KDA</small><b>${w.kda == null ? "—" : Number(w.kda).toFixed(2)}</b></div>
      <div class="stat"><small>${esc(t("Kills / deaths / assists"))}</small><b>${L(`${w.kills}/${w.deaths}/${w.assists}`)}</b></div>
      <div class="stat"><small>${esc(t("Hours"))}</small><b>${w.hours}</b></div>
      <div class="stat"><small>${esc(t("Rank points"))}</small><b style="color:${w.rank_points > 0 ? "var(--win)" : w.rank_points < 0 ? "var(--loss)" : "inherit"}">${L(signed(w.rank_points || 0))}</b></div>
      <div class="stat"><small>${esc(t("Valve MVPs"))}</small><b>${w.mvps || 0}</b></div>
    </div>
    ${w.awards_won?.length ? `<h3 style="margin:4px 0 10px">${esc(t("Awards this week"))}</h3><div class="row">${w.awards_won.map(a => `<span class="chip" style="font-size:16px;padding:7px 11px">${esc(tx(a.replace(/^\S+\s/, "")))}</span>`).join("")}</div>` : ""}
    <div class="row" style="margin-top:20px">
      <button class="btn" type="button" data-pic="${esc(w.week_image_url)}" data-cap="${esc(t("{name}'s week", { name: p.name }))}">${esc(t("Week picture for Discord"))}</button>
    </div>` : `<div class="note" style="margin-top:12px">${esc(t(which === "current" ? "{name} hasn't played a game since Friday." : "{name} didn't play a game that week.", { name: p.name }))}</div>`}`;
  box.querySelectorAll("[data-w]").forEach(b => b.addEventListener("click", () => navigate(`/p/${slug(p.name)}/week/${b.dataset.w}`)));
}

function shot(src, cap, full) {
  return `<figure class="shot"><button type="button" data-pic="${esc(src)}" data-cap="${esc(cap)}" data-full="${esc(full || src)}" aria-label="${esc(t("Open {x}", { x: cap }))}">${img(src, cap)}<div class="drawing">${esc(t("Drawing…"))}</div></button>
    <figcaption><span>${esc(cap)}</span><a href="${esc(full || src)}" target="_blank" rel="noopener">${esc(t("Link"))}</a></figcaption></figure>`;
}
function tabPictures(box, p) {
  const q = encodeURIComponent(p.name), A = "https://api.fairfaxstats.com";
  box.innerHTML = `<p class="lede" style="margin:0 0 16px">${esc(t("The pictures the Discord bot posts. Use “Link” to copy one into a message."))}</p>
    <div class="shots">
      ${shot(`/?type=player_card&player=${q}`, t("{name}'s card", { name: p.name }), `${A}/?type=player_card&player=${q}`)}
      ${shot(`/?type=badge_image&player=${q}&page=1`, t("Medal case: Legendary and Rare"), `${A}/?type=badge_image&player=${q}&page=1`)}
      ${shot(`/?type=badge_image&player=${q}&page=2`, t("Medal case: Uncommon and Common"), `${A}/?type=badge_image&player=${q}&page=2`)}
      ${shot(`/?type=week_image&player=${q}&week=current`, t("This week"), `${A}/?type=week_image&player=${q}&week=current`)}
      ${shot(`/?type=history_image&player=${q}&page=1`, t("Match history, page 1"), `${A}/?type=history_image&player=${q}&page=1`)}
    </div>`;
}

// weekly
const cluster = names => { const l = (names || []).slice(0, 4); return `<span class="cluster n${Math.max(1, l.length)}" aria-hidden="true">${l.map(nm => img(thumb(photoOf(nm), 192, 192), nm)).join("") || `<span class="blank"></span>`}</span>`; };
const awardCard = (a, crown) => `<div class="award ${a.shame ? "shame" : ""} ${crown ? "crown" : ""}">${cluster(a.who)}<div><small>${esc(tx(a.title))}</small><b>${esc(tx(a.name || (a.who || []).join(" & ")))}</b><div><span class="big">${L(esc(a.big ?? ""))}</span> <span class="detail">${esc(tx(a.detail))}</span></div></div></div>`;
// ---------- The Fairfax Weekly: a front page ----------
const SEASON_FRI = Date.UTC(2026, 6, 31, 8) / 1000; // issue No. 1 = the first Friday-to-Friday week of the season
const md = str => esc(str).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");          // the report's **bold** marks
const awardText = a => { const i = String(a.line || "").indexOf(" — "); return i >= 0 ? a.line.slice(i + 3) : ""; };
const STORY = {
  gotw: "Game of the week belonged to {name}: {big} on {detail}.",
  climber: "{name} climbed {big} rank points.",
  hot: "{name} won {num} games in a row.",
  duo: "The pair to queue with was {name}: {big} together.",
  mvp: "Valve's end-of-game MVP went to {name} {big} times.",
  badges: "{name} unlocked {big} new medals.",
  medic: "{name} kept everyone standing with {big} healing.",
  demo: "{name} knocked down {big} objective damage.",
  grind: "{name} spent {big} in game, more than anyone."
};
function weeklyHeadline(s, potw, which) {
  const rec = L(`${s.wins}–${s.losses}`), wr = s.wins + s.losses ? s.wins / (s.wins + s.losses) : 0, name = esc(potw?.name || "");
  if (wr >= .62 && name) return t("{name} leads a {rec} rampage", { name, rec });
  if (wr >= .52 && name) return t("{name} carries the squad to {rec}", { name, rec });
  if (wr >= .45) return t("A coin-flip week: {rec}", { rec });
  return t(which === "current" ? "Rough start to the week: {rec}" : "Rough week at Fairfax: {rec}", { rec });
}
async function viewWeekly(soft, which = "last") {
  const title = t("The Fairfax Weekly");
  if (!soft) view.innerHTML = `<div class="head"><div><h1>${esc(title)}</h1></div></div>${skeleton(5, 90)}`;
  const [, r] = await Promise.all([siteData(), api(`type=weekly_report${which === "current" ? "&week=current" : ""}`, 60000)]);
  const s = r.summary || {}, prev = r.previous_summary;
  const wr = s.wins + s.losses ? Math.round(100 * s.wins / (s.wins + s.losses)) : null;
  const delta = key => prev && prev[key] != null && prev[key] !== s[key] ? `<span class="delta ${s[key] > prev[key] ? "up" : "down"}">${s[key] > prev[key] ? "▲" : "▼"} ${Math.abs(s[key] - prev[key])}</span>` : "";
  const potw = r.awards.find(a => a.key === "potw");
  const A = key => r.awards.find(a => a.key === key);
  const pw = r.player_of_the_week;
  const seg = `<div class="seg" role="group" aria-label="${esc(t("Which week"))}"><button type="button" data-w="last" aria-pressed="${which === "last"}">${esc(t("Last week"))}</button><button type="button" data-w="current" aria-pressed="${which === "current"}">${esc(t("This week so far"))}</button></div>`;
  const table = (r.squad_table || []).filter(x => x.games).sort((a, b) => (b.avg_rating ?? 0) - (a.avg_rating ?? 0));
  const period = periodText(r), issue = Math.max(1, Math.floor((r.start - SEASON_FRI) / 604800) + 1);
  const mast = `<header class="masthead">
      <div class="ear"><b>${esc(t(which === "current" ? "Late edition" : "Friday edition"))}</b><span>${esc(period)}</span></div>
      <h1 class="mh-title">${esc(title)}</h1>
      <div class="ear end"><b>${esc(t("No. {n}", { n: issue }))}</b><span>${esc(t("Price: one rank point"))}</span></div>
    </header>
    <div class="mh-strip"><span>${esc(t("Weeks run Friday to Friday"))}${r.log_complete === false ? ` · ${esc(t("still filling in older games"))}` : ""}</span>${seg}</div>`;
  if (!s.games) {
    view.innerHTML = `<article class="paper">${mast}<div class="note" style="margin-top:20px">${esc(t(which === "current" ? "No squad games since Friday yet. The first game of the week will show up here." : "No squad games were played that week."))}</div></article>`;
    view.querySelectorAll("[data-w]").forEach(b => b.addEventListener("click", () => navigate(`/weekly/${b.dataset.w}`)));
    return;
  }
  const climber = A("climber"), hot = A("hot");
  // deck: HTML - names escaped, numbers kept left-to-right for the Arabic edition
  const deck = [pw ? t("{name} averaged {avg} over {n} games ({rec}).", { name: esc(pw.nickname), avg: L(`${pw.avg_rating}%`), n: pw.games, rec: L(`${pw.wins}–${pw.games - pw.wins}`) }) : "",
    climber && climber.who[0] !== pw?.nickname ? t("{name} climbed {rp} rank points.", { name: esc(tx(climber.name)), rp: L(esc(climber.big)) }) : "",
    t("The squad logged {n} games and {h} hours, {k} kills in all.", { n: s.games, h: (s.secs / 3600).toFixed(1), k: n(s.kills) })].filter(Boolean).join(" ");
  const LEAD_KEYS = ["gotw", "climber", "hot", "duo", "mvp", "grind"];
  const leads = LEAD_KEYS.map(A).filter(Boolean).slice(0, 3);
  const story = r.awards.filter(a => a.key !== "potw" && STORY[a.key]).map(a => `<p>${t(STORY[a.key], { name: `<b>${esc(tx(a.name))}</b>`, big: `<b>${L(esc(a.big))}</b>`, num: `<b>${esc(String(a.big).replace(/\D/g, ""))}</b>`, detail: esc(tx(a.detail)) })}</p>`).join("");
  const nums = [["Games", n(s.games), delta("games")], ["Record", L(`${n(s.wins)}–${n(s.losses)}`), ""], ["Win rate", wr == null ? "—" : L(wr + "%"), ""],
    ["Hours", (s.secs / 3600).toFixed(1), ""], ["Kills", n(s.kills), delta("kills")], ["New medals", n(s.badges), delta("badges")]];
  const clip = (a, i) => `<div class="clip ${a.shame ? "shame" : ""}" style="--r:${[-1.4, .9, -.6, 1.3, -1, .5][i % 6]}deg">${cluster(a.who)}<div><small>${esc(tx(a.title))}</small><b>${esc(tx(a.name || (a.who || []).join(" & ")))}</b><span class="big">${L(esc(a.big ?? ""))}</span><span class="detail">${esc(tx(a.detail))}</span></div></div>`;
  const gossip = a => `<div class="gos ${a.shame ? "shame" : "fame"}">${cluster(a.who)}<div class="gos-t"><small>${esc(tx(a.title))}</small><span class="gbig">${L(esc(a.big ?? ""))}</span><span class="gwho"><b>${esc(tx(a.name))}</b> · ${esc(tx(a.detail))}</span></div><span class="gstamp" aria-hidden="true"><span>${esc(t(a.shame ? "Shame" : "Fame"))}</span></span></div>`;
  view.innerHTML = `<article class="paper">${mast}
    <section class="front">
      <div class="kicker">${esc(t(which === "current" ? "Stop press · the week so far" : "The week in review"))}</div>
      <h2 class="headline">${weeklyHeadline(s, pw ? { name: pw.nickname } : null, which)}</h2>
      <div class="front-grid">
        ${pw ? `<figure class="press">${img(thumb(photoOf(pw.nickname), 420, 520), pw.nickname)}<i class="tape a"></i><i class="tape b"></i>
          <figcaption><b>${esc(t("Player of the Week"))}</b>${L(`${pw.avg_rating}%`)} · ${L(`${pw.wins}–${pw.games - pw.wins}`)}</figcaption></figure>` : ""}
        <div class="leads">${leads.map(a => `<div class="lead-stat ${a.shame ? "shame" : ""}">${cluster(a.who)}<div><small>${esc(tx(a.title))}</small><span class="huge">${L(esc(a.big ?? ""))}</span><b>${esc(tx(a.name))}</b></div></div>`).join("")}</div>
        <aside class="numbers" aria-label="${esc(t("By the numbers"))}"><h3>${esc(t("By the numbers"))}</h3>
          ${nums.map(([l, v, d]) => `<div class="num-row"><small>${esc(t(l))}</small><b>${v}</b>${d}</div>`).join("")}</aside>
      </div>
    </section>
    ${r.awards.filter(a => a !== potw && !leads.includes(a)).length ? `<section class="honours"><h2 class="sec">${esc(t("The honours list"))}</h2><div class="clips">${r.awards.filter(a => a !== potw && !leads.includes(a)).map(clip).join("")}</div></section>` : ""}
    ${r.funny_awards.length ? `<section class="gossip"><h2>${esc(t("Hall of Fame & Shame"))}</h2><div class="gos-grid">${r.funny_awards.map(gossip).join("")}</div></section>` : ""}
    ${table.length ? `<section><h2 class="sec">${esc(t("Box score"))}</h2><div class="scroll-x"><table class="sqtable box"><thead><tr><th>${esc(t("Player"))}</th><th>${esc(t("Games"))}</th><th>${esc(t("Record"))}</th><th>${esc(t("Avg rating"))}</th><th class="hide-s">KDA</th><th class="hide-s">${esc(t("Hours"))}</th><th>${esc(t("Rank pts"))}</th><th class="hide-s">${esc(t("Heroes"))}</th></tr></thead><tbody>
      ${table.map(x => `<tr><td><a href="/p/${slug(x.name)}/week/${which}">${img(thumb(photoOf(x.name), 68, 68), x.name)}${esc(x.name)}</a></td><td>${x.games}</td><td>${L(`${x.wins}–${x.games - x.wins}`)}</td><td>${pct(x.avg_rating)}</td><td class="hide-s">${x.kda == null ? "—" : Number(x.kda).toFixed(2)}</td><td class="hide-s">${x.hours}</td>
        <td style="color:${x.rank_points > 0 ? "var(--win)" : x.rank_points < 0 ? "var(--loss)" : "inherit"}">${L(signed(x.rank_points))}</td><td class="hide-s"><span class="minis">${x.top_heroes.map(h => img(thumb(h.hero_image, 52, 52), `${h.hero} ×${h.games}`)).join("")}</span></td></tr>`).join("")}
      </tbody></table></div></section>` : ""}
    ${orn()}<h2 class="sec">${esc(t("Pictures for Discord"))}</h2>
    <div class="shots">${shot(r.report_image_url, t("The weekly report"), r.report_image_url)}${shot(r.funny_image_url, t("Hall of Fame & Shame"), r.funny_image_url)}</div>
  </article>`;
  view.querySelectorAll("[data-w]").forEach(b => b.addEventListener("click", () => navigate(`/weekly/${b.dataset.w}`)));
}

// ---------- rank showcase (player file, top right) ----------
// The emblem on a halo. The higher the rank, the stronger the aura, the more embers rise from it;
// Oracle and up also throw light rays. Hover: the emblem lifts toward the mouse and the embers speed up.
const RANK_TIERS = ["Obscurus", "Initiate", "Seeker", "Acolyte", "Sentinel", "Mystic", "Ritualist", "Emissary", "Oracle", "Phantom", "Ascendant", "Eternus"];
const RANK_COLOR = ["#7A746C", "#A39684", "#C58D5C", "#8FB8A2", "#CDAA68", "#72B4DE", "#E2B04A", "#A3D6F2", "#E8605A", "#A487FF", "#FFD873", "#7FF6FF"];
const rankTier = name => Math.max(0, RANK_TIERS.findIndex(x => String(name || "").startsWith(x)));
const ROMAN = ["", "I", "II", "III", "IV", "V", "VI"];
function rankShow(p) {
  const r = p.rank;
  if (!r?.name) return "";
  const tier = rankTier(r.name), lvl = (tier / 11).toFixed(3), src = r.image_live || r.image;
  const pips = r.subrank ? `<span class="rs-pips" aria-hidden="true">${[1, 2, 3, 4, 5, 6].map(i => `<i class="${i <= r.subrank ? "on" : ""}"></i>`).join("")}</span>` : "";
  return `<div class="rank-show t${tier}${tier >= 9 ? " hi" : ""}" style="--rc:${RANK_COLOR[tier]};--lvl:${lvl}" data-tier="${tier}" tabindex="0" aria-label="${esc(t("Rank: {r}", { r: r.name }))}">
    <canvas class="rs-fx" aria-hidden="true"></canvas>${tier >= 9 ? `<svg class="rs-cracks" aria-hidden="true"></svg>` : ""}
    <span class="rs-stage" aria-hidden="true">${tier >= 8 ? `<span class="rs-rays"></span>` : ""}<span class="rs-halo"></span>
      ${src ? `<img class="rs-emblem" src="${esc(src)}" data-alt="${esc(r.image_live && r.image ? r.image : "")}" alt="" onerror="if(this.dataset.alt){this.src=this.dataset.alt;this.dataset.alt=''}else{this.remove()}">` : ""}</span>
    <span class="rs-name">${esc(r.name)}</span>${pips}
    <span class="rs-pts">${r.points != null ? esc(t("{n} pts", { n: n(r.points) })) : ""}${r.subrank && r.subrank < 6 ? "" : ""}</span>
  </div>`;
}
// Phantom and up: the aura has cracked the plaque. Jagged glowing cracks run from the emblem
// out through the frame, with shards of the plaque drifting off where they break through.
// Seeded by tier so the same rank always cracks the same way.
function breakBox(el) {
  const svg = el.querySelector(".rs-cracks"), stage = el.querySelector(".rs-stage");
  if (!svg || !stage) return;
  const tier = +el.dataset.tier, W = el.offsetWidth, H = el.offsetHeight, P = 48;
  const sr = stage.getBoundingClientRect(), er = el.getBoundingClientRect();
  const cx = sr.left - er.left + sr.width / 2 + P, cy = sr.top - er.top + sr.height / 2 + P;
  let seed = tier * 9973 + 7;
  const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const inside = (x, y) => x > P && x < W + P && y > P && y < H + P;
  const n = tier >= 11 ? 8 : tier >= 10 ? 6 : 4;
  const paths = [], flares = [], shards = [];
  const walk = (x, y, a, len, ext, main) => {
    const pts = [[x, y]]; let out = 0, exit = null;
    for (let i = 0; i < 60 && len > 0; i++) {
      a += (rnd() - .5) * .55; const st = 10 + rnd() * 14;
      x += Math.cos(a) * st; y += Math.sin(a) * st; len -= st; pts.push([x, y]);
      if (!inside(x, y)) { if (!exit) exit = [x, y, a]; out += st; if (out > ext) break; }
      if (main && i > 1 && rnd() < .2) paths.push({ d: walk(x, y, a + (rnd() < .5 ? -1 : 1) * (.5 + rnd() * .5), 26 + rnd() * 40, 10, false).d, w: .65 });
    }
    return { d: "M" + pts.map(p => p[0].toFixed(1) + " " + p[1].toFixed(1)).join("L"), exit };
  };
  for (let i = 0; i < n; i++) {
    let a = -Math.PI / 2 + (i / n) * Math.PI * 2 + (rnd() - .5) * .5; const r0 = 72 + rnd() * 10;
    const down = Math.atan2(Math.sin(a - Math.PI / 2), Math.cos(a - Math.PI / 2));   // keep the name and points clear
    if (Math.abs(down) < .75) a = Math.PI / 2 + Math.sign(down || 1) * .8;
    const c = walk(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0, a, 900, 18 + rnd() * 26, true);
    paths.push({ d: c.d, w: 1 });
    if (c.exit) {
      const [ex, ey, ea] = c.exit; flares.push([ex, ey]);
      const k = 2 + (rnd() * 2 | 0);
      for (let j = 0; j < k; j++) {
        const da = ea + (rnd() - .5) * 1.1, dist = 12 + rnd() * 30, sx = ex + Math.cos(da) * dist, sy = ey + Math.sin(da) * dist, sz = 4 + rnd() * 7;
        const pts = [0, 1, 2].map(m => { const aa = rnd() * 6.28 + m * 2.1; return `${(sx + Math.cos(aa) * sz).toFixed(1)},${(sy + Math.sin(aa) * sz * .8).toFixed(1)}`; }).join(" ");
        shards.push(`<polygon class="rs-shard" points="${pts}" style="--dx:${(Math.cos(da) * (8 + rnd() * 14)).toFixed(1)}px;--dy:${(Math.sin(da) * (8 + rnd() * 14) - 6).toFixed(1)}px;--rot:${((rnd() - .5) * 70).toFixed(0)}deg;--d:${(2.6 + rnd() * 2.4).toFixed(2)}s;--del:${(-rnd() * 4).toFixed(2)}s"/>`);
      }
    }
  }
  svg.setAttribute("viewBox", `0 0 ${W + 2 * P} ${H + 2 * P}`);
  svg.style.cssText = `left:${-P}px;top:${-P}px;width:${W + 2 * P}px;height:${H + 2 * P}px`;
  svg.innerHTML = `<g class="rs-crack-ink">${paths.map(p => `<path d="${p.d}" stroke-width="${(3.6 * p.w).toFixed(2)}"/>`).join("")}</g>
    <g class="rs-crack-glow">${paths.map((p, i) => `<path d="${p.d}" pathLength="1" style="--i:${i}" stroke-width="${(3.2 * p.w).toFixed(2)}"/>`).join("")}</g>
    <g class="rs-crack-core">${paths.map((p, i) => `<path d="${p.d}" pathLength="1" style="--i:${i}" stroke-width="${(1.1 * p.w).toFixed(2)}"/>`).join("")}</g>
    ${flares.map(([x, y], i) => `<circle class="rs-flare" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="13" style="--i:${i}"/>`).join("")}
    <g class="rs-shards">${shards.join("")}</g>`;
}
function startRankFx(el) {
  if (!el) return;
  const cv = el.querySelector(".rs-fx"), tier = +el.dataset.tier;
  if (tier < 9) return;                      // below Phantom the plaque stays still
  breakBox(el);
  const count = Math.round(Math.pow(tier / 11, 1.4) * 80) + 6;
  if (!cv || !count || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const ctx = cv.getContext("2d"), dpr = Math.min(2, devicePixelRatio || 1);
  const col = getComputedStyle(el).getPropertyValue("--rc").trim() || "#D9B866";
  let W = 0, H = 0, CX = 0, CY = 0, hot = false, last = performance.now();
  const size = () => { const b = cv.getBoundingClientRect(), s = el.querySelector(".rs-stage").getBoundingClientRect(); W = b.width; H = b.height; CX = s.left - b.left + s.width / 2; CY = s.top - b.top + s.height / 2; cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size();
  const spawn = (p, fresh) => { const a = Math.random() * Math.PI * 2, r0 = 46 + Math.random() * 60;
    p.x = CX + Math.cos(a) * r0; p.y = CY + Math.sin(a) * r0 * .8 + (fresh ? 0 : Math.random() * 30);
    p.vx = (Math.random() - .5) * 14; p.vy = -(14 + Math.random() * 26) * (.7 + tier / 16); p.life = 0; p.max = 1.4 + Math.random() * 1.8;
    p.r = (.9 + Math.random() * 1.9) * (tier >= 10 ? 1.3 : 1); p.tw = Math.random() * 6; return p; };
  const ps = Array.from({ length: count }, () => { const p = spawn({}, false); p.life = Math.random() * p.max; return p; });
  el.addEventListener("pointerenter", () => { hot = true; });
  el.addEventListener("pointerleave", () => { hot = false; });
  el.addEventListener("focus", () => { hot = true; }); el.addEventListener("blur", () => { hot = false; });
  const frame = now => {
    if (!el.isConnected) return;
    const dt = Math.min(.05, (now - last) / 1000) * (hot ? 2.1 : 1); last = now;
    if (cv.width !== Math.round(cv.getBoundingClientRect().width * dpr)) size();
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = "lighter";
    for (const p of ps) {
      p.life += dt; if (p.life > p.max) spawn(p, true);
      p.x += p.vx * dt + Math.sin((p.life + p.tw) * 3) * .25; p.y += p.vy * dt;
      const k = p.life / p.max, a = Math.sin(Math.PI * k) * (hot ? 1 : .8);
      const tw = tier >= 10 ? .6 + .4 * Math.sin(now / 90 + p.tw * 10) : 1;
      ctx.globalAlpha = Math.max(0, a * tw);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4);
      g.addColorStop(0, "#FFF8E6"); g.addColorStop(.25, col); g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// boards: real tables, the picture is one button away
const GROUPS = [["standings", "Standings"], ["records", "Records"], ["week", "This week"], ["together", "Together"], ["medals", "Medals"]];
// Five-player boards as the Discord poster: portrait cards with a numbered seal, the main number
// and a grid of stats. Cards tilt toward the mouse (see the pointer-follow at the bottom).
function boardPoster(b) {
  const live = b.rows.filter(r => !r.empty);
  if (!live.length) return "";
  return `<div class="poster" style="--cols:${b.rows.length}">${b.rows.map((r, i) => {
    const place = r.empty ? "" : i + 1, tag = r.match_id ? "a" : "div";
    const cls = `pcard ${!r.empty && i < 3 ? `p${i + 1}` : "pn"} ${r.empty ? "empty" : ""}`;
    return `<${tag} class="${cls}" ${r.match_id ? `href="${matchHref(r.match_id, r.name)}"` : ""} style="--d:${i}">
      ${!r.empty && i === 0 ? `<span class="pc-star" aria-hidden="true"></span>` : ""}
      <span class="pc-frame"><span class="pc-sun" aria-hidden="true"></span>${img(thumb(r.photo, 360, 420), r.name, "pc-photo")}
        ${place ? `<span class="pc-num">${place}</span>` : ""}
        ${r.badge ? `<img class="pc-badge" src="${esc(r.badge)}" alt="" loading="lazy" onerror="this.remove()">` : r.hero_image ? `<span class="pc-hero">${img(thumb(r.hero_image, 96, 96), "")}</span>` : ""}</span>
      <span class="pc-body">
        <span class="pc-name">${esc(r.name)}</span>
        <span class="pc-label">${esc(tx(r.label))}</span>
        <span class="pc-value ${r.text ? "text" : ""} ${r.tone || ""}">${r.grade ? seal(r.grade, r.grade_color) : ""}${r.text ? esc(tx(r.value)) : L(esc(r.value))}</span>
        ${r.pct != null && !r.empty ? `<span class="bar"><i style="width:${Math.round(100 * r.pct)}%"></i></span>` : ""}
        ${r.tiers ? `<span class="pc-rack">${ribbonRack(Object.fromEntries(r.tiers.map(x => [x.tier, x.have])), r.tiers.reduce((a, x) => a + x.of, 0))}</span>` : ""}
        ${(r.chips || []).length ? `<dl class="pc-stats">${r.chips.map(([l, v]) => `<div><dt>${esc(tx(l))}</dt><dd>${L(esc(tx(String(v))))}</dd></div>`).join("")}</dl>` : ""}
        ${r.foot ? `<span class="pc-foot">${esc(tx(r.foot))}</span>` : ""}
      </span>
    </${tag}>`; }).join("")}</div>`;
}
function boardRows(b) {
  if (b.kind === "moments") return b.rows.length ? `<div class="awards">${b.rows.map(a => awardCard(a)).join("")}</div>` : "";
  if (b.kind === "pairs") return b.rows.length ? `<div class="lbd">${b.rows.map((r, i) => `<div class="pair ${i < 3 ? "p" + (i + 1) : ""}">
      <span class="lb-place">${i + 1}</span>
      <span class="faces">${r.people.map(x => img(thumb(x.image, 88, 88), x.hero || x.name)).join("")}</span>
      <div class="info" style="min-width:0"><b>${esc(r.people.map(x => x.hero ? `${x.name} (${x.hero})` : x.name).join(" · "))}</b><span>${L(`${r.wins}–${r.losses}`)}${r.note ? ` · ${esc(tx(r.note))}` : ""}</span><div class="bar"><i style="width:${r.win_rate}%"></i></div></div>
      <div class="pct">${L(r.win_rate + "%")}<small>${esc(t("win rate"))}</small></div></div>`).join("")}</div>` : "";
  const live = b.rows.filter(r => !r.empty);
  if (!live.length) return "";
  if (b.rows.length <= 6) { medalDefs(); return boardPoster(b); }
  return `<div class="lbd">${b.rows.map((r, i) => {
    const place = r.empty ? "–" : i + 1;
    const tag = r.match_id ? "a" : "div";
    return `<${tag} class="lb-row ${!r.empty && i < 3 ? `p${i + 1}` : ""} ${!r.empty && i === 0 ? "top" : ""} ${r.empty ? "empty" : ""}" ${r.match_id ? `href="${matchHref(r.match_id, r.name)}"` : ""}>
      <span class="lb-place">${place}</span>
      <span class="lb-face">${img(thumb(r.photo, 112, 112), r.name)}${r.hero_image ? img(thumb(r.hero_image, 52, 52), "", "hero") : ""}</span>
      <span class="lb-who"><b>${esc(r.name)}</b>${r.foot ? `<span>${esc(tx(r.foot))}</span>` : ""}</span>
      <span class="lb-chips">${r.tiers ? `<span class="tiers-mini">${r.tiers.map(x => `<span><span class="dot" style="background:${TIER_COLOR[x.tier]}"></span>${L(`${x.have}/${x.of}`)}</span>`).join("")}</span>` : ""}${(r.chips || []).map(([l, v]) => `<span class="chip">${esc(tx(l))} <b>${L(esc(tx(String(v))))}</b></span>`).join("")}</span>
      <span class="lb-value"><small>${esc(tx(r.label))}</small><b class="${r.text ? "text" : ""} ${r.tone || ""}">${r.badge ? `<img src="${esc(r.badge)}" alt="" loading="lazy" onerror="this.remove()">` : ""}${r.grade ? seal(r.grade, r.grade_color) : ""}${r.text ? esc(tx(r.value)) : L(esc(r.value))}</b>${r.pct != null && !r.empty ? `<div class="bar"><i style="width:${Math.round(100 * r.pct)}%"></i></div>` : ""}</span>
    </${tag}>`; }).join("")}</div>`;
}
async function viewBoards(soft, key) {
  const intro = `<div class="head"><div><h1>${esc(t("Boards"))}</h1><p class="lede">${esc(t("The squad's leaderboards, with the numbers behind the bot's pictures."))}</p></div></div>`;
  const panel = $("#board-panel");
  if (soft && panel) panel.style.opacity = ".55";
  else view.innerHTML = intro + `<div class="boards"><div></div><div id="board-panel">${skeleton(5, 80)}</div></div>`;
  const [, b] = await Promise.all([siteData(), api(`type=site_board&board=${encodeURIComponent(key || "squad")}`, 60000)]);
  const [title, sub] = boardText(b.key);
  const list = `<nav class="board-list" aria-label="${esc(t("Boards"))}">${GROUPS.map(([g, gl]) => { const items = b.boards.filter(x => x.group === g); return items.length ? `<h4>${esc(t(gl))}</h4>${items.map(x => `<a href="/boards/${x.key}" ${x.key === b.key ? 'aria-current="page"' : ""}>${esc(boardText(x.key)[0])}</a>`).join("")}` : ""; }).join("")}</nav>`;
  const body = boardRows(b) || `<div class="note">${esc(t("No numbers for this board yet. They fill in as games are played."))}</div>`;
  const content = `<div id="board-panel"><div class="head" style="margin-bottom:16px"><div><h2 style="margin:0">${esc(title)}</h2><p class="lede" style="margin-top:4px">${esc(sub)}</p></div>
      <button class="btn" type="button" data-pic="${esc(b.picture)}" data-cap="${esc(title)}" data-full="${esc(b.picture)}">${esc(t("Picture for Discord"))}</button></div>${body}</div>`;
  if (soft && $("#board-panel") && $(".board-list")) {
    $(".board-list").outerHTML = list;
    $("#board-panel").outerHTML = content;
  } else view.innerHTML = intro + `<div class="boards">${list}${content}</div>`;
  const cur = $(".board-list a[aria-current]");
  if (cur && matchMedia("(max-width: 1000px)").matches) cur.scrollIntoView({ inline: "center", block: "nearest" });
}

// ---------- memories: the squad's clips and pictures ----------
// Kept in R2 by the worker. Anyone with the squad's upload password can post; only the admin
// password can delete. Passwords stay in this browser (localStorage) once they've worked.
const MEM_KEY = "ffx-mem-key", MEM_ADMIN = "ffx-mem-admin", MEM_BY = "ffx-mem-by";
const store = { get: k => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }, set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} } };
const memFile = (id, poster) => `/?type=memory_file&id=${encodeURIComponent(id)}${poster ? "&part=poster" : ""}`;
const mb = b => `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} MB`;
const clock = s => s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "";
let memState = { list: null, open: false, admin: false };

async function memPost(q, body, headers) {
  const res = await fetch(`/?${q}`, { method: "POST", headers, body });
  let j = {}; try { j = await res.json(); } catch (e) {}
  if (!res.ok || j.error) throw new Error(t(j.error || `HTTP ${res.status}`));
  return j;
}
// a still frame (videos) or a small copy (pictures) for the gallery grid, as a JPEG
function memCover(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file), done = v => { URL.revokeObjectURL(url); resolve(v); };
    const draw = (src, w, h, extra) => {
      const scale = Math.min(1, 960 / Math.max(w, h)), c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
      try { c.getContext("2d").drawImage(src, 0, 0, c.width, c.height); c.toBlob(b => done(b ? { blob: b, w, h, ...extra } : { w, h, ...extra }), "image/jpeg", .82); }
      catch (e) { done({ w, h, ...extra }); }
    };
    setTimeout(() => done(null), 15000);
    if (file.type.startsWith("image/")) {
      const im = new Image(); im.onload = () => draw(im, im.naturalWidth, im.naturalHeight, {}); im.onerror = () => done(null); im.src = url; return;
    }
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto";
    v.onloadedmetadata = () => { v.currentTime = Math.min(Math.max(.1, v.duration * .3), 4); };
    v.onseeked = () => draw(v, v.videoWidth, v.videoHeight, { secs: v.duration });
    v.onerror = () => done(null);
    v.src = url;
  });
}
function memUpload(file, meta, key, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", "/?type=memory_upload");
    x.setRequestHeader("Content-Type", file.type);
    x.setRequestHeader("X-Upload-Key", key);
    x.setRequestHeader("X-Memory-Meta", encodeURIComponent(JSON.stringify(meta)));
    x.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch (e) {} x.status < 300 && !j.error ? resolve(j) : reject(new Error(t(j.error || `HTTP ${x.status}`))); };
    x.onerror = () => reject(new Error(t("The upload stopped. Check your connection and try again.")));
    x.send(file);
  });
}

function memCard(p, i) {
  const tilt = [-1.6, 1.1, -0.6, 1.8, -1.2, 0.7][i % 6];
  const cover = p.poster ? memFile(p.id, true) : p.kind === "image" ? memFile(p.id) : "";
  const faces = (p.with || []).slice(0, 4);
  return `<article class="mem ${p.kind}" style="--tilt:${tilt}deg">
    <button class="mem-shot" type="button" data-mem="${esc(p.id)}" aria-label="${esc(p.title || t(p.kind === "video" ? "Play clip" : "Open picture"))}">
      ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async">` : `<span class="mem-none">${esc(t(p.kind === "video" ? "Clip" : "Picture"))}</span>`}
      ${p.kind === "video" ? `<span class="mem-play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg></span>${p.secs ? `<span class="mem-len">${L(clock(p.secs))}</span>` : ""}` : ""}
    </button>
    <div class="mem-cap">
      <b>${esc(p.title || t(p.kind === "video" ? "Untitled clip" : "Untitled picture"))}</b>
      <span class="mem-meta">${faces.length ? `<span class="mem-faces">${faces.map(nm => img(thumb(photoOf(nm), 56, 56), nm)).join("")}</span>` : ""}<span>${esc(faces.join(", "))}${faces.length ? " · " : ""}${esc(day(p.when || p.at))}</span></span>
      ${p.by ? `<span class="mem-by">${esc(t("Posted by {name}", { name: p.by }))}</span>` : ""}
    </div>
    ${memState.admin ? `<button class="mem-del" type="button" data-del="${esc(p.id)}">${esc(t("Delete"))}</button>` : ""}
  </article>`;
}
function memForm(d, m) {
  const by = store.get(MEM_BY), key = store.get(MEM_KEY) || store.get(MEM_ADMIN);
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  return `<form class="mem-form" id="mem-form" novalidate>
    <label class="mem-drop" id="mem-drop"><input type="file" id="mem-file" accept="video/mp4,video/webm,video/quicktime,image/jpeg,image/png,image/webp,image/gif">
      <span class="mem-drop-in" id="mem-pick"><b>${esc(t("Choose a clip or picture"))}</b><span>${esc(t("or drop it here · MP4, WebM, MOV, JPG, PNG, WebP or GIF · up to {n}", { n: "95 MB" }))}</span></span></label>
    <div class="mem-fields">
      <label class="fld wide"><span>${esc(t("Title"))}</span><input id="mem-title" maxlength="90" placeholder="${esc(t("What happened?"))}"></label>
      <label class="fld"><span>${esc(t("Date"))}</span><input id="mem-when" type="date" value="${today}" max="${today}"></label>
      <label class="fld"><span>${esc(t("Posted by"))}</span><select id="mem-by">${d.players.map(p => `<option ${p.name === by ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
      <div class="fld wide"><span>${esc(t("Who's in it"))}</span><div class="who-pick" id="mem-with">${d.players.map(p => `<button type="button" aria-pressed="false" data-who="${esc(p.name)}">${img(thumb(p.photo, 56, 56), p.name)}${esc(p.name)}</button>`).join("")}</div></div>
      <label class="fld"><span>${esc(t("Upload password"))}</span><input id="mem-key" type="password" autocomplete="current-password" value="${esc(key)}"></label>
    </div>
    <div class="mem-go"><button class="btn solid" type="submit" id="mem-send">${esc(t("Post it"))}</button><span class="mem-progress" id="mem-progress" hidden><i></i></span><span class="mem-msg" id="mem-msg" role="status"></span></div>
  </form>`;
}
async function viewMemories(soft) {
  const intro = `<div class="head"><div><h1>${esc(t("Memories"))}</h1><p class="lede">${esc(t("The squad's clips and screenshots: the plays, the throws and the nights worth keeping."))}</p></div>`;
  if (!soft) view.innerHTML = intro + `</div>` + skeleton(3, 160);
  const [d, m] = await Promise.all([siteData(), api("type=memories", 15000)]);
  memState.admin = !!store.get(MEM_ADMIN) && m.can?.delete;
  const used = m.bytes || 0, cap = m.limit_bytes || 10737418240;
  const draw = () => {
    view.innerHTML = intro + `${m.ready && m.can?.upload ? `<button class="btn solid" type="button" id="mem-add" aria-expanded="${memState.open}">${esc(t(memState.open ? "Close the form" : "Add a memory"))}</button>` : ""}</div>
      ${!m.ready ? `<div class="note">${esc(t("The gallery's storage isn't connected yet. Once the R2 bucket is linked, uploads open here."))}</div>`
        : !m.can?.upload ? `<div class="note">${esc(t("Uploads aren't switched on yet: the upload password hasn't been set."))}</div>` : ""}
      ${memState.open ? memForm(d, m) : ""}
      ${m.posts?.length ? `<div class="mem-grid">${m.posts.map(memCard).join("")}</div>`
        : m.ready ? `<div class="mem-empty"><b>${esc(t("Nothing here yet"))}</b><span>${esc(t("Post the first clip: a clutch, a team wipe, a disaster. It all counts."))}</span></div>` : ""}
      <div class="mem-foot"><span>${esc(t("{a} of {b} used", { a: mb(used), b: "10 GB" }))}</span><span class="mem-bar"><i style="width:${Math.min(100, 100 * used / cap).toFixed(1)}%"></i></span>
        ${m.can?.delete ? (memState.admin ? `<button class="linkish" type="button" id="mem-admin-off">${esc(t("Stop managing"))}</button>` : `<button class="linkish" type="button" id="mem-admin">${esc(t("Manage posts"))}</button>`) : ""}
        <span id="mem-admin-box"></span></div>`;
    wire();
  };
  const refresh = async () => { memo.delete("type=memories"); const fresh = await api("type=memories", 0); Object.assign(m, fresh); memState.admin = !!store.get(MEM_ADMIN) && m.can?.delete; draw(); };
  const wire = () => {
    $("#mem-add")?.addEventListener("click", () => { memState.open = !memState.open; draw(); if (memState.open) $("#mem-form")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); });
    view.querySelectorAll("[data-mem]").forEach(b => b.addEventListener("click", () => memOpen(m.posts.find(p => p.id === b.dataset.mem), refresh)));
    view.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => {
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = t("Sure? Delete for good"); b.classList.add("sure"); setTimeout(() => { if (b.isConnected) { b.dataset.sure = ""; b.textContent = t("Delete"); b.classList.remove("sure"); } }, 4000); return; }
      b.disabled = true; b.textContent = t("Deleting…");
      try { await memPost(`type=memory_delete&id=${encodeURIComponent(b.dataset.del)}`, null, { "X-Admin-Key": store.get(MEM_ADMIN) }); await refresh(); }
      catch (e) { b.disabled = false; b.textContent = e.message; }
    }));
    $("#mem-admin-off")?.addEventListener("click", () => { store.set(MEM_ADMIN, ""); memState.admin = false; draw(); });
    $("#mem-admin")?.addEventListener("click", () => {
      const box = $("#mem-admin-box");
      box.innerHTML = `<form class="mem-adm" id="mem-adm"><input type="password" id="mem-adm-key" placeholder="${esc(t("Admin password"))}" autocomplete="current-password"><button class="btn" type="submit">${esc(t("Unlock"))}</button><span class="mem-msg" id="mem-adm-msg"></span></form>`;
      $("#mem-adm-key").focus();
      $("#mem-adm").addEventListener("submit", async e => {
        e.preventDefault();
        const k2 = $("#mem-adm-key").value.trim();
        try { const r = await memPost("type=memory_check", null, { "X-Admin-Key": k2 }); if (!r.admin) throw new Error(t("That admin password isn't right.")); store.set(MEM_ADMIN, k2); memState.admin = true; draw(); }
        catch (err) { $("#mem-adm-msg").textContent = err.message; }
      });
    });
    const form = $("#mem-form");
    if (!form) return;
    const fileIn = $("#mem-file"), drop = $("#mem-drop"), msg = $("#mem-msg");
    let chosen = null;
    const pick = f => {
      chosen = f || null;
      if (!f) return;
      const big = f.size > (m.max_file || 99614720);
      $("#mem-pick").innerHTML = `<b>${esc(f.name)}</b><span class="${big ? "bad" : ""}">${esc(big ? t("That's {s}: over the 95 MB limit. Trim or compress it first.", { s: mb(f.size) }) : mb(f.size))}</span>`;
      if (!$("#mem-title").value) $("#mem-title").value = f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 90);
    };
    fileIn.addEventListener("change", () => pick(fileIn.files[0]));
    ["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", e => pick(e.dataTransfer.files[0]));
    form.querySelectorAll("[data-who]").forEach(b => b.addEventListener("click", () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))));
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const key = $("#mem-key").value.trim(), send = $("#mem-send"), bar = $("#mem-progress");
      if (!chosen) { msg.textContent = t("Pick a clip or picture first."); return; }
      if (!/^(video\/(mp4|webm|quicktime)|image\/(jpeg|png|webp|gif))$/.test(chosen.type)) { msg.textContent = t("Only videos (MP4, WebM, MOV) and pictures (JPG, PNG, WebP, GIF) can be added."); return; }
      if (chosen.size > (m.max_file || 99614720)) { msg.textContent = t("That's {s}: over the 95 MB limit. Trim or compress it first.", { s: mb(chosen.size) }); return; }
      if (!key) { msg.textContent = t("Enter the upload password."); $("#mem-key").focus(); return; }
      send.disabled = true; msg.textContent = t("Getting it ready…");
      try {
        const cover = await memCover(chosen);
        const when = $("#mem-when").value ? Math.floor(new Date($("#mem-when").value + "T12:00:00").getTime() / 1000) : 0;
        const meta = { title: $("#mem-title").value.trim(), by: $("#mem-by").value, with: [...form.querySelectorAll('[data-who][aria-pressed="true"]')].map(b => b.dataset.who), when, w: cover?.w, h: cover?.h, secs: cover?.secs };
        bar.hidden = false; msg.textContent = t("Uploading…");
        const r = await memUpload(chosen, meta, key, f => { bar.firstElementChild.style.width = `${(f * 100).toFixed(1)}%`; msg.textContent = t("Uploading… {p}%", { p: Math.round(f * 100) }); });
        store.set(MEM_KEY, key); store.set(MEM_BY, meta.by);
        if (cover?.blob) { msg.textContent = t("Saving the cover…"); try { await memPost(`type=memory_poster&id=${encodeURIComponent(r.post.id)}`, cover.blob, { "Content-Type": "image/jpeg", "X-Upload-Key": key }); } catch (err) {} }
        memState.open = false; await refresh();
      } catch (err) { msg.textContent = err.message; send.disabled = false; bar.hidden = true; }
    });
  };
  draw();
}
// the viewer: plays the clip (or shows the picture) over the page
function memOpen(p, after) {
  if (!p) return;
  let dlg = $("#mem-lb");
  if (!dlg) { dlg = document.createElement("dialog"); dlg.id = "mem-lb"; dlg.className = "mem-lb"; document.body.appendChild(dlg);
    dlg.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener("close", () => { dlg.innerHTML = ""; }); }
  const src = memFile(p.id);
  dlg.innerHTML = `<div class="mem-stage">${p.kind === "video"
      ? `<video src="${esc(src)}" controls autoplay playsinline ${p.poster ? `poster="${esc(memFile(p.id, true))}"` : ""}></video>`
      : `<img src="${esc(src)}" alt="${esc(p.title || "")}">`}</div>
    <div class="lb-bar"><span><b>${esc(p.title || "")}</b> <span class="muted">${esc([(p.with || []).join(", "), day(p.when || p.at), p.by ? t("Posted by {name}", { name: p.by }) : ""].filter(Boolean).join(" · "))}</span></span>
      <span class="row"><a href="${esc(src)}" download target="_blank" rel="noopener">${esc(t("Download"))}</a>
      ${memState.admin ? `<button class="lb-close" type="button" data-lbdel>${esc(t("Delete"))}</button>` : ""}<button class="lb-close" type="button" data-lbclose>${esc(t("Close"))}</button></span></div>`;
  dlg.querySelector("[data-lbclose]").addEventListener("click", () => dlg.close());
  dlg.querySelector("[data-lbdel]")?.addEventListener("click", async e => {
    const b = e.currentTarget;
    if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = t("Sure? Delete for good"); return; }
    b.disabled = true;
    try { await memPost(`type=memory_delete&id=${encodeURIComponent(p.id)}`, null, { "X-Admin-Key": store.get(MEM_ADMIN) }); dlg.close(); after(); }
    catch (err) { b.textContent = err.message; }
  });
  dlg.showModal();
}

// ---------- test bench: every rank, slip and medal state in one place ----------
const RANK_REPO = new Set(["Obscurus", "Seeker", "Acolyte", "Sentinel", "Mystic", "Ritualist", "Emissary", "Oracle", "Phantom", "Ascendant", "Eternus"]);
const RANK_WIKI = { Obscurus: "a/aa", Initiate: "5/59", Seeker: "6/64", Acolyte: "f/f9", Sentinel: "a/a7", Mystic: "0/08", Ritualist: "6/6a", Emissary: "7/7d", Oracle: "0/08", Phantom: "3/3b", Ascendant: "c/cb", Eternus: "4/47" };
function fakeRank(label) {
  const [nm, subRaw] = String(label).split(/\s+/), tier = RANK_TIERS.indexOf(nm);
  if (tier < 0) return null;
  const sub = Math.max(1, Math.min(6, Number(subRaw) || 3));
  return { name: `${nm} ${sub}`, subrank: sub, points: tier * 4800 + sub * 700, position: null, peak: null,
    image_live: RANK_REPO.has(nm) ? `https://raw.githubusercontent.com/teacup4k/deadlock-proxy/refs/heads/main/${nm}.png` : null,
    image: `https://deadlock.wiki/images/thumb/${RANK_WIKI[nm]}/Rank_${nm}_Badge.webp/120px-Rank_${nm}_Badge.webp` };
}
let benchSub = 3, benchWho = "";
async function viewTest() {
  const [d, m] = await Promise.all([siteData(), api("type=medal_case", 120000).catch(() => null)]);
  if (!benchWho) benchWho = d.players[0]?.name || "";
  const games = d.games || [];
  const pickGames = [games.find(g => g.result === "win"), games.find(g => g.result === "loss"), games.slice().sort((a, b) => b.rows.length - a.rows.length)[0]].filter(Boolean)
    .filter((g, i, a) => a.indexOf(g) === i);
  const medalPicks = m ? TIERS.flatMap(tr => { const all = m.badges.filter(b => b.tier === tr); const mine = all.find(b => b.players[benchWho]?.times), not = all.find(b => !b.players[benchWho]?.times); return [mine, not].filter(Boolean); }) : [];
  const draw = () => {
    view.innerHTML = `<div class="head"><div><h1>${esc(t("Test bench"))}</h1><p class="lede">${esc(t("Every rank plaque, game slip and medal state in one place. The ranks here are made up; nothing on this page changes real data."))}</p></div></div>
      <h2 class="bench-h">${esc(t("Rank plaques"))}</h2>
      <div class="toolbar"><div class="filters" role="group" aria-label="${esc(t("Sub-rank"))}">${[1, 2, 3, 4, 5, 6].map(s => `<button type="button" data-sub="${s}" aria-pressed="${s === benchSub}">${esc(t("Sub-rank {n}", { n: s }))}</button>`).join("")}</div>
        <div class="pick">${d.players.map(p => `<a href="#" data-benchwho="${esc(p.name)}" ${p.name === benchWho ? 'aria-current="page"' : ""}>${img(thumb(p.photo, 56, 56), p.name)}${esc(p.name)}</a>`).join("")}</div></div>
      <p class="muted bench-tip">${esc(t("Phantom and up move and crack the box; everything below stays still. Open any rank inside {name}'s real profile to see it in place.", { name: benchWho }))}</p>
      <div class="bench-ranks">${RANK_TIERS.map((nm, i) => `<div class="bench-rank">${rankShow({ rank: fakeRank(`${nm} ${benchSub}`) })}
        <a class="btn" href="/p/${slug(benchWho)}?rank=${encodeURIComponent(`${nm} ${benchSub}`)}">${esc(t("In {name}'s profile", { name: benchWho }))}</a></div>`).join("")}</div>
      <h2 class="bench-h">${esc(t("Squad game slips"))}</h2>
      <p class="muted bench-tip">${esc(t("A recent win, a recent loss and the biggest squad game, full size and compact."))}</p>
      <div class="games">${pickGames.map(g => gameSlip(g)).join("")}</div>
      <div class="games" style="margin-top:14px">${pickGames.map(g => gameSlip(g, true)).join("")}</div>
      ${medalPicks.length ? `<h2 class="bench-h">${esc(t("Medals"))}</h2><p class="muted bench-tip">${esc(t("One medal {name} has and one they don't, for each tier.", { name: benchWho }))}</p>
        ${medalDefs()}<div class="medals">${medalPicks.map(b => medalTile(b, benchWho)).join("")}</div>` : ""}
      <h2 class="bench-h">${esc(t("Other pages"))}</h2>
      <div class="row">${[["/weekly", "The Weekly (newspaper)"], ["/weekly/current", "This week so far"], ["/boards", "Boards"], ["/memories", "Memories"], ["/medals", "Medals"]].map(([h, l]) => `<a class="btn" href="${h}">${esc(t(l))}</a>`).join("")}</div>`;
    view.querySelectorAll("[data-sub]").forEach(b => b.addEventListener("click", () => { benchSub = +b.dataset.sub; draw(); }));
    view.querySelectorAll("[data-benchwho]").forEach(a => a.addEventListener("click", e => { e.preventDefault(); benchWho = a.dataset.benchwho; draw(); }));
    view.querySelectorAll(".rank-show").forEach(startRankFx);
  };
  draw();
}

// ---------- router: real addresses (fairfaxstats.com/weekly, /p/teacup/medals …) ----------
let token = 0, lastSection = null;
const sectionOf = parts => { const top = parts[0] || ""; return top === "p" ? `p:${(parts[1] || "").toLowerCase()}` : top === "match" ? `match:${parts[1]}` : top === "site" ? "" : top; };
function navigate(href, replace) {
  try { history.replaceState({ ...(history.state || {}), y: scrollY }, ""); } catch (e) {}
  if (replace) history.replaceState({ y: 0 }, "", href); else history.pushState({ y: 0 }, "", href);
  route();
}
async function route(restoreY) {
  const parts = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const top = parts[0] === "site" ? "" : (parts[0] || "");
  const section = sectionOf(parts);
  const soft = section === lastSection;          // same page, different tab/filter: keep the scroll position
  lastSection = section;
  const tab = top === "match" ? "games" : top === "p" ? "home" : top || "home";
  document.querySelectorAll(".tabs a").forEach(a => { if (a.dataset.tab === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  const me = ++token;
  if (!soft && restoreY == null) window.scrollTo({ top: 0 });
  if (!soft) { delete view.dataset.file; }
  view.classList.toggle("news", top === "weekly");
  try {
    if (top === "p" && parts[1]) await viewPlayer(soft, parts[1], parts[2], parts[3]);
    else if (top === "games") await viewGames(soft);
    else if (top === "match" && parts[1]) await viewMatch(soft, parts[1], parts[2]);
    else if (top === "medals") await viewMedals(soft, parts[1]);
    else if (top === "weekly") await viewWeekly(soft, parts[1] === "current" ? "current" : "last");
    else if (top === "boards") await viewBoards(soft, parts[1]);
    else if (top === "memories") await viewMemories(soft);
    else if (top === "test") await viewTest();
    else await viewHome(soft);
    const titles = { games: "Squad games", medals: "Medals", weekly: "Weekly", boards: "Boards", match: "Scoreboard", memories: "Memories", test: "Test bench" };
    document.title = `${top === "p" && parts[1] ? parts[1] + " · " : titles[top] ? t(titles[top]) + " · " : ""}Fairfax Squad Ledger`;
    if (restoreY != null && me === token) window.scrollTo({ top: restoreY });
  } catch (e) {
    if (me !== token) return;
    view.innerHTML = errorBox(e);
  }
}
// in-site links change the page without reloading
document.addEventListener("click", e => {
  const pic = e.target.closest("[data-pic]");
  if (pic) { e.preventDefault(); openPicture(pic.dataset.pic, pic.dataset.cap, pic.dataset.full); return; }
  const lang = e.target.closest("[data-lang]");
  if (lang) {
    if (lang.dataset.lang === LANG) return;
    LANG = lang.dataset.lang;
    try { localStorage.setItem("ffx-lang", LANG); } catch (err) {}
    applyLang(); setStatus(site);
    lastSection = sectionOf(location.pathname.split("/").filter(Boolean)); // redraw in place, same scroll
    route();
    return;
  }
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest("a[href]");
  const row = !a && e.target.closest("tr[data-href]");
  const href = a ? a.getAttribute("href") : row ? row.dataset.href : null;
  if (!href || !href.startsWith("/") || href.startsWith("//") || href.startsWith("/?") || (a && (a.target || a.hasAttribute("download")))) return;
  if (a && a.hasAttribute("disabled")) { e.preventDefault(); return; }
  e.preventDefault();
  if (href !== location.pathname + location.search) navigate(href);
});
view.addEventListener("click", e => { if (e.target.closest("[data-retry]")) { memo.clear(); site = null; lastSection = null; route(); } });
view.addEventListener("keydown", e => {
  const tt = e.target.closest("[data-pic][tabindex]");
  if (tt && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openPicture(tt.dataset.pic, tt.dataset.cap, tt.dataset.full); }
});
window.addEventListener("popstate", e => { lastSection = null; route(e.state?.y ?? 0); });
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
// old links like ...#/weekly still work
if (location.hash.startsWith("#/")) history.replaceState({ y: 0 }, "", location.hash.slice(1));
applyLang();
// keep the status line honest while the page stays open
setInterval(() => { siteData(true).catch(() => {}); }, 120000);
route();
})();

// Pointer-follow for the game slips and board cards: sets --mx/--my (-1..1) on the card under the mouse.
// Mouse only, and nothing at all for people who ask for reduced motion.
(() => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let cur = null, raf = 0, ev = null;
  const clear = el => { if (el) { el.style.removeProperty("--mx"); el.style.removeProperty("--my"); } };
  document.addEventListener("pointermove", e => {
    if (e.pointerType !== "mouse") return;
    ev = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const el = ev.target.closest?.(".slip, .pcard, .medal.have, .rank-show.hi");
      if (el !== cur) { clear(cur); cur = el; }
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", (((ev.clientX - r.left) / r.width) * 2 - 1).toFixed(3));
      el.style.setProperty("--my", (((ev.clientY - r.top) / r.height) * 2 - 1).toFixed(3));
    });
  }, { passive: true });
  document.addEventListener("pointerleave", () => { clear(cur); cur = null; });
})();
