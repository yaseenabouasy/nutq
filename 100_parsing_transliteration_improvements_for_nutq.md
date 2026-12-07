# 100 Concrete Parsing & Transliteration Improvements for Nutq

A grounded engineering & Arabic-linguistics roadmap—no buzzwords, just real edge cases that happen in Apple Music / AMLL `.ttml` lyric files and spoken Arabic music.

---

## 1. TTML XML Parsing & Structural Edge Cases (1–15)

1. **Nested `ttm:role="x-bg"` multi-span background vocals** — Preserve exact nesting when background vocals sit mid-line or wrap multiple syllable spans, including parenthesized `(وآه يا ليل)` ad-libs.
2. **Preserve existing `ttm:role="x-translation"` & `x-roman` spans** — Never accidentally strip or transliterate inline English/other-language translation spans embedded inside `<p>`.
3. **Full `itunes:timing` mode awareness (`Word` / `Line` / `None`)** — Respect line-timed and unsynced TTML files cleanly instead of assuming word spans always exist.
4. **Strict `xml:space="preserve"` handling** — Keep intentional double-spaces, leading/trailing spaces inside `<span>` tags (common in AMLL exports like `<span>ألف </span>`), and never collapse or duplicate whitespace.
5. **All TTML time-expression formats** — Parse and preserve `HH:MM:SS.mmm`, `MM:SS.mmm`, offset seconds (`12.45s`), milliseconds (`12450ms`), ticks (`1000000t`), and SMPTE frames (`00:01:02:15`).
6. **Multi-section `<div>` & `itunes:songPart` preservation** — Group lines visually by `Verse`, `Chorus`, `Bridge`, `Intro`, and `Outro` while maintaining original `<div>` boundaries on export.
7. **Multi-language `<transliterations>` coexistence** — Target only `xml:lang="ar-Latn"` (or a chosen tag) when replacing, leaving Japanese/Korean/Russian transliteration tracks untouched on bilingual tracks.
8. **Inline `<br/>` line breaks inside `<p>`** — Handle multi-line `<p>` elements containing `<br/>` tags without merging the last word of line 1 with the first word of line 2.
9. **Empty / instrumental `<p>` & pause spans** — Keep empty timing blocks or `♪` / `...` instrumental markers intact without choking the word tokenizer.
10. **XML entity & numeric character reference fidelity** — Safely round-trip `&amp;`, `&apos;`, `&quot;`, `&#x627;`, and mixed RTL punctuation without double-escaping.
11. **Duplicate or missing `itunes:key` repair** — Auto-detect duplicate `L1` keys or missing keys and assign sequential `L1..Ln` safely across both `<body>` and `<transliteration>`.
12. **Invisible Unicode bidi & BOM sanitizer** — Strip `\uFEFF` (BOM), `\u200E` (LRM), `\u200F` (RLM), `\u202A-\u202E`, and zero-width joiners (`\u200B`/`\u200C`) before dictionary lookup so hidden characters never break matches.
13. **Enhanced LRC / SRT / ASS direct import** — Accept `.lrc` (including `<00:12.34>` word-level ELRC), `.srt`, and `.ass` karaoke files and convert them straight into valid Apple Music TTML.
14. **AMLL metadata & `ttml-db` round-tripping** — Preserve all `<amll:meta>`, `<songwriters>`, `<audio>`, and custom namespaces byte-for-byte in `<head><metadata>`.
15. **Broken-namespace recovery parser** — Gracefully recover TTML files missing `xmlns:itunes` or `xmlns:ttm` declarations on `<tt>` (very common in hand-edited lyric files) instead of throwing a hard XML parse error.

---

## 2. Syllable-Span Alignment & Singing Phonetics (16–25)

16. **Leading/trailing space normalization inside spans** — Many TTML editors put spaces *inside* the end of a span (`<span>يا </span><span>قمر</span>`) instead of between spans; detect both styles so word boundaries stay exact.
17. **Sustained sung vowel elongation (`آاااه`, `يااااا`, `حبييييبي`)** — Detect repeated Arabic letters (`ا`, `و`, `ي`, `ه`) and proportionally stretch the matching Latin vowel (`aaaah`, `yaaaa`, `habeeeebi`) across the exact spans holding the note.
18. **Arabic Tatweel (`ـ`) elongation mapping** — Instead of blindly deleting `ـ` (`حبيـــبي`), optionally map long tatweels across split spans to smooth vowel extension.
19. **Phonetic syllable-nucleus aligner** — Upgrade span splitting from character-ratio weighting to Arabic CV/CVC/CVV syllable boundary detection so `حيا`+`تي` always splits `haya` + `ti` and `نور`+`لي` splits `nawar` + `li`.
20. **Clitic-span pinning (`و`+`قلبي`, `ب`+`جمالك`)** — When a single-letter clitic sits in its own `<span>`, pin its exact prefix (`we` / `wa` / `b`) to that span instead of letting proportional splitting bleed characters across.
21. **Definite-article span pinning (`ال`+`ليلة`, `وال`+`ليل`)** — If `ال` is timed separately from its noun, keep `el-` / `al-` / `es-` cleanly inside the first span and the noun inside the second.
22. **Suffix-pronoun span pinning (`حيا`+`تي`, `شا`+`فك`, `نور`+`لي`)** — Detect attached suffixes (`تي`, `لي`, `ني`, `ها`, `هم`, `كم`, `نا`) isolated in trailing spans and lock their Latin equivalents (`ti`, `li`, `ni`, `ha`, `hom`/`on`) to those exact spans.
23. **Glottal/apostrophe attachment guard** — Never let a split leave a bare `'` or `-` orphaned alone in a `<span>` (e.g., never `<span>'</span><span>amar</span>`).
24. **Digraph & geminate split protection** — Never slice through `sh`, `kh`, `gh`, `th`, `dh`, `ch`, `oo`, `ee`, `aa`, or doubled sun letters (`ss`, `rr`, `nn`) unless a syllable boundary truly falls between doubled consonants (`Sat`+`tar`).
25. **Drag-to-shift syllable boundary editor** — Inside the word modal, let users tap `◀ / ▶` to nudge a letter left or right between adjacent timing spans in one click.

---

## 3. Arabic Nahw (Syntax) & Grammatical Context (26–40)

26. **Full Vocative (`أدوات النداء`) & Epithet Engine** — Handle `يا`, `أيا`, `هيا`, `أيها`, `أيتها`, plus Gulf/Iraqi fused `يالـ` (`يالغالي → Yal-Ghali`, `يالحبيب → Yal-Habeeb`).
27. **Vocative Idafa (`المنادى المضاف`)** — Recognize 2- and 3-word vocative constructs like `يا حبيب الروح` (`Ya Habeeb er-Rooh`) and `يا نور عيني` (`Ya Noor 'Eini`) so both capitalization and Idafa rules fire together.
28. **Chained multi-word Idafa (`الإضافة المتتابعة`)** — Handle chains like `دقة قلب حبيبي` (`da''et 'alb habeebi`) or `نور شمس الصباح` without losing `ة → t` on the first noun.
29. **Strict Idafa vs `نعت` (Adjective) classifier** — Distinguish `ليلة العيد` (`leilet el-'eed`, Idafa) from `ليلة طويلة` (`leila taweela`, Noun + Adjective) using a dedicated feminine-adjective blocklist and `فعيل/فاعلة/فعلى` pattern check.
30. **`همزة الوصل` cross-word elision (Connected Singing Mode)** — Optionally connect prepositions to definite articles the way singers actually sing them: `في البيت → fil-beit`, `من القلب → mel-'alb` / `min al-qalb`, `على الباب → 'al-bab`, `أبو الـ → Abul-`.
31. **`تاء مربوطة` (`ة`) vs true `هاء` (`ه`) disambiguation** — Distinguish words ending in a real consonant `ه` (`وجه → wajh`, `إله → ilah`, `مياه → miyah`, `الله → Allah`, `عليه → 'aleih`) from lazily typed `ه` standing in for `ة` (`ليله`, `قصه`, `حلوه`).
32. **`لام الجر` + `ال` (`للـ`) double-lam assimilation** — Properly resolve `لله` (`Lillah`), `للناس` (`len-nas`), `لليل` (`lel-leil`), `للحب` (`lel-hobb`), and `للعمر` (`lel-'omr`).
33. **`إنّ` / `أنّ` vs conditional `إنْ`** — Differentiate emphatic `إنّي / إنّك / إن الله` (`enni` / `innak` / `inna Allah`) from conditional `إن شاء الله` / `إن رحت` (`in`).
34. **Contextual `ما` disambiguation** — Handle `ما` + verb (`ما أدري → madri`, `ما أعرف → ma'raf`), `ما شاء الله`, and `ما أجمل` (exclamative).
35. **`مِن` (preposition) vs `مَن` (who/whoever)** — Use following-word POS cues (e.g., verb after `من` like `من قال` → `man gal` vs noun/article after `من` like `من الليل` → `min al-lail`).
36. **Lam of `الله` (Tafkheem vs Tarqeeq)** — Distinguish heavy `Wallah` / `Ya Allah` / `Subhan Allah` from light `Bismillah` / `Lillah` / `Billah` (`l` vs `ll` and preceding vowel `i` vs `a`).
37. **Compound `عبد + الـ` & `أبو/أم + الـ` proper-name locking** — Recognize `عبد الله`, `عبد الرحمن`, `أبو العيون`, `أم الدنيا` as proper constructs with proper capitalization and assimilation.
38. **Dual (`المثنى`) endings vs plural (`ـين`)** — Recognize dual body-parts & pairs (`عينين → 'einein`, `إيدين → eidein`, `يومين → yomein`, `سنتين → sanatein`, `خطوتين → khatwetein`) instead of misreading `-ين` as plural `-een`.
39. **Definite `الـ` after `بـ / كـ / فـ / و`** — Consistently assimilate sun letters even after attached clitics (`بالشوق → besh-sho'`, `والنور → wan-noor`, `كالشمس → kash-shams`).
40. **Line-initial vs mid-line capitalization grammar** — Keep prepositions/particles lowercase mid-line (`fi`, `men`, `el-`) while capitalizing line starts, divine names, vocative targets, and proper nouns.

---

## 4. Arabic Sarf (Morphology) & Wazn Engine (41–52)

41. **Derived verb-form (`أوزان الأفعال`) stemmer (Forms II–X)** — Recognize `تفعيل` (`تقدير`), `مفاعلة` (`مغامرة`), `انفعال` (`انتظار`), `افتعال` (`اشتياق`, `ابتسامة`), and `استفعال` (`استسلام`) to assign exact internal vowels automatically.
42. **Broken plural (`جمع التكسير`) templates** — Map common lyric broken plurals (`أفعال` `أحلام/أيام/أشواق`, `فعول` `قلوب/عيون/جروح/دروب`, `فعائل` `رسائل/قصائد`, `مفاعل` `مشاعر/أماكن`, `مفاعيل` `مواعيد/أغاني`) without hardcoding every word.
43. **Hollow & defective verb roots (`أجوف / ناقص`)** — Handle medial/final weak verbs (`قال/يقول`, `نام/ينام`, `راح/يروح`, `بكى/يبكي`, `نسى/ينسى`, `مشى/يمشي`) with accurate long vowels (`oo`, `ee`, `a`).
44. **Geminated (`مضعّف`) root shadda restoration** — Automatically double the final consonant on doubled roots (`حبّ → hobb`, `حنّ → hann`, `شدّ → shadd`, `مرّ → marr`, `ظنّ → dhann`, `ردّ → radd`, `ضمّ → damm`).
45. **Recursive affix peeling (`و + ب + ما + stem + ها + ش`)** — Peel stacked clitics cleanly from outside in (e.g., `ومبحبهاش` → `we` + `ma` + `bahebb` + `ha` + `sh` → `wemabahebbahash`).
46. **Active vs passive participle patterns** — Distinguish `مُفْعِل` (`مسلم`, `مؤمن`, `مخلص`), `مفعول` (`مكتوب`, `مجنون`, `مسحور`), and `مُفتعل` (`مشتاق`, `محتار`, `مرتاح`).
47. **Elative (`أفعل التفضيل`) template** — Recognize `أجمل` (`ajmal`/`agmal`), `أحلى` (`ahla`), `أغلى` (`aghla`), `أقوى` (`aqwa`/`agwa`), `أكبر` (`akbar`), `أطول` (`atwal`) so they never get mis-segmented as 1st-person verbs.
48. **`ياء النسبة` vs 1st-person possessive `-ي`** — Distinguish nisba adjectives (`عربي → 'arabi`, `خليجي → khaleeji`, `مصري → masri`, `غربي → gharbi`) from possessed nouns (`قلبي`, `روحي`, `حياتي`) when suffixes follow (`عربية → 'arabiyya`).
49. **Past-tense feminine verb `-ت` (`تاء التأنيث`)** — Correctly vocalize `قالت` (`galat`/`'alet`), `راحت` (`rahat`/`rahet`), `صارت` (`sarat`/`saret`), `غابت` (`ghabat`/`ghabet`), `ضاعت` (`dha'at`/`da'et`).
50. **Attached object pronoun `-ني` (`نون الوقاية`) & `-هم/-كم/-ها`** — Ensure `كلمني`, `خذني`, `خليني`, `سهرني`, `توحشني` end cleanly in `-ni` with dialect-matched stem vowels.
51. **Partial `تشكيل` (hybrid diacritic) merger** — When an Arabic word has just one hint diacritic (like a single shadda `حبّ` or damma `عُمر`), honor that diacritic while still using the dialect lexicon/stemmer for the rest of the word.
52. **Hamza seat normalizer (`أ إ آ ؤ ئ ء`)** — Correctly handle medial hamza on `ئ` (`دايم/دائم`, `قايل/قائل`, `خايف/خائف` → `dayem`, `khayef` in dialects vs `da'im`, `kha'if` in Fusha) and `ؤ` (`سؤال → so'al`, `فؤاد → fo'ad`).

---

## 5. Dialect Phonology & Regional Nuances (53–68)

53. **Khaleeji `ك → ch` kaskasa with lexical exceptions** — Apply `-ich` to feminine 2nd-person suffixes (`حبچ/حبك`, `عيونچ/عيونك`) and lexical Gulf words (`چان`, `چذب`, `چبدي`) without corrupting words like `ملك` or `هلاك`.
54. **Khaleeji `ج → y` contextual filter** — Apply soft `y` on authentic Gulf stems (`نجم → naym`, `فجر → fayr`, `واجد → wayed`, `رجع → raya'`, `مجنون → maynoon`) while protecting classical/loan stems.
55. **Khaleeji sub-dialect presets** — Optional fine tuning for **Najdi** (`al-`, harder `j`, `تس/تش`), **Hijazi** (closer to urban `g`, `إيش`, `دحين`), and **Lower Gulf (Qatari/Emirati/Kuwaiti/Bahraini)** (`y`, `ch`, `شحالك/شلونك`).
56. **Egyptian `ق` lexical register split** — Keep `'` in everyday/poetic core (`قمر → 'amar`, `قلب → 'alb`, `قول → 'ool`, `وقت → wa't`) and `q` in formal/elevated vocabulary (`قصة → qessa`, `حقيقة → haqeeqa`, `قرآن → qor'an`, `عشق → 'eshq`, `قرار → qarar`, `قدر → qadar`).
57. **Egyptian `ث/ذ` dual-layer reflex** — Map vernacular roots to `t/d` (`كتير`, `تاني`, `دهب`, `كدب`, `دوب`) and elevated/modern loans to `s/z` (`ثقة → seqa`, `عذاب → 'azab`, `ذكرى → zekra`, `مثلاً → masalan`).
58. **Egyptian vowel shortening before double consonants** — Reflect real Egyptian singing rhythm (`قول + لي → 'olli`, `شاف + ني → shafni`, `عشان → 'ashan`, `ما + ليش → maleesh`).
59. **Egyptian `بـ` / `هـ` verbal prefixes & epenthesis** — Handle `بحبك`, `بتوحشني`, `بستناك`, `هقولك`, `هعيش`, `هفضل` with natural Egyptian connecting vowels (`ba-`, `bet-`, `ha-`, `hat-`).
60. **Levantine conditioned Imala (`ة → e` vs `a`)** — Apply `-e` after front consonants (`ليلة → leile`, `حلوة → helwe`, `كلمة → kelme`, `نجمة → nejme`) and `-a` after emphatics, gutturals, and back `ر` (`نظرة → nazra`, `ساعة → sa'a`, `فرحة → farha`).
61. **Levantine silent-`h` pronominal clitics** — Properly render `ـهم → -on`, `ـكم → -kon`, `ـها → -a` (after consonant), and `ـه → -o` (`قلبه → 'albo`, `عيونها → 'oyoona`, `معهم → ma'on`).
62. **Levantine urban vs rural/Jordanian toggle** — Let users switch between urban Lebanese/Syrian (`ق → '`, `ث → t/s`) and Jordanian/Rural Palestinian (`ق → g` or `k`, `ث → th`).
63. **Iraqi `گ / چ / پ` & final-cluster epenthesis** — Support Iraqi letters plus characteristic `-u-`/`-i-` cluster breaking (`گلب → galub`, `درب → darub`, `عمر → 'omur`, `صبر → sabur`, `وقت → wagit`).
64. **Iraqi Baghdadi lexicon & `آني / هسة / كلش / فدوة`** — Handle Iraqi staples (`آني → ani`, `وياك → wiyyak`, `شكو ماكو → shaku maku`, `هواية → hwaya`, `شگد → shgad`, `چان → chan`, `يمة → yumma`, `بوية → booya`).
65. **Maghrebi short-vowel syncope (Moroccan / Algerian / Tunisian)** — Accurately drop unstressed short vowels (`كبير → kbir`, `طريق → triq`, `حبيبي → hbibi`, `حياتي → hyati`, `نهار → nhar`, `بلاد → blad`, `زمان → zman`, `سلام → slam`) and toggle Moroccan `ق→q` vs Algerian Raï `ق→g`.
66. **Sudanese & Yemeni dialect profiles** — Add Sudanese (`ق→g`, `ج→j`, `هسي`, `شنو`, `زول`) and Yemeni (`ق→g/q`, `شـ` future, preserved `ث/ذ/ظ`).
67. **Fusha pausal (`وقف`) vs connected (`وصل`) mode** — Optionally output classical pausal forms at the end of lines (`al-layl`, `al-hayah`) while keeping short case vowels mid-line where vocalized.
68. **Per-line & per-agent dialect override** — Essential for Pan-Arab duets (e.g., an Egyptian singer on `v1` and a Khaleeji or Moroccan singer on `v2` in the exact same TTML file!).

---

## 6. Code-Switching, Loanwords & Mixed Scripts (69–76)

69. **Seamless English/French code-switching** — Pass Latin-script words through verbatim with smart spacing and no accidental Arabic-style lowercasing or apostrophe mangling.
70. **Arabicized foreign loanword dictionary** — Transliterate `تلفون → telefon`, `موسيقى → moseeqa`, `كاميرا → camera`, `تكنولوجيا → teknolojya`, `ستوديو → studio`, `راديو → radio` naturally instead of consonant-by-consonant.
71. **Arab city, country & proper-name gazetteer** — Cleanly render `الدوحة → ad-Doha`, `الرياض → ar-Riyadh`, `دبي → Dubai`, `القاهرة → el-Qahera`, `بيروت → Beirut`, `بغداد → Baghdad`, `الدار البيضاء → ad-Dar al-Bayda`, `عمان → 'Amman`, `القدس → al-Quds`.
72. **Franco-Maghrebi orthography option** — Optional French-leaning Latin style for Maghrebi/Raï tracks (`ou` instead of `oo`, `ch` instead of `sh`) when targeting Francophone listeners.
73. **Arabic-Indic numerals (`٠١٢٣٤٥٦٧٨٩`)** — Convert Eastern Arabic digits either to Western digits (`1, 2, 3`) or dialect spoken number words (`wahed`, `etnein`, `talata`).
74. **Arabic punctuation normalization** — Automatically convert `،` → `,`, `؟` → `?`, `؛` → `;`, and `« »` → `" "` in the generated Latin transliteration.
75. **Vocalizations & musical ad-libs** — Handle `آه / آاااه → Aah`, `أوف → Oof`, `يا ليل → Ya Leil`, `يا عين → Ya 'Ein`, `دانا → Dana`, `هيلا → Hayla`, `أمان → Aman`, `لا لا لا → La la la` cleanly.
76. **Songwriter / artist bilingual credit preservation** — Keep `<songwriter>` and `<amll:meta>` tags untouched while optionally offering a quick artist-name transliteration helper.

---

## 7. Orthography, Romanization Styles & Readability (77–84)

77. **Apple Music house-style preset** — Match real Apple Music Arabic transliteration conventions (clean `'`, `oo`/`ee`, natural hyphenation, capitalized line starts and vocatives).
78. **Academic / ALA-LC / DIN 31635 diacritic mode** — Toggle full scholarly Latin (`ḥ`, `ṣ`, `ṭ`, `ḍ`, `ẓ`, `ā`, `ī`, `ū`, `ʿ`, `ʾ`) for classical poetry, Nasheed, or archival projects.
79. **Zero-symbol "Sing-Along" mode** — Strip all apostrophes and hyphens with smooth phonetic spelling so non-Arabic speakers can sing along effortlessly.
80. **Exact letter-driven Arabizi mapper** — Map `ع→3`, `ح→7`, `خ→5`, `ط→6`, `ق/ء→2`, `ص→9`, `غ→3'` by inspecting the exact *source Arabic letter* at each character index rather than guessing from Latin `h` or `'`.
81. **Article hyphenation preference** — Let users choose `el-leila` (hyphenated), `el leila` (spaced), or `elleila` (fused) across the whole file.
82. **Homograph quick-pick chips** — When an unvocalized word has common competing readings (`عَلم / عِلم`, `شَعر / شِعر`, `مِن / مَن`, `حُب / حَب`, `قَبل / قُبل`, `غَير / غِير`), show one-tap alternate pills inside the word editor.
83. **Sun-letter style preference** — Toggle assimilated (`ash-shams` / `el-leila`) vs unassimilated (`al-shams`) for Fusha or learners.
84. **Smart line-start & chorus-consistency casing** — Ensure repeated chorus lines always receive identical casing and punctuation even if one instance had a trailing comma or split span.

---

## 8. QA, Diagnostics, Editing UX & Open-Source Extensibility (85–100)

85. **Per-word confidence indicator** — Quietly mark words resolved via **Custom Dict / Lexicon** vs **Morphological Guess** so a human editor immediately spots the 5–10 words worth double-checking.
86. **"Review uncertain words" filter** — One click to filter the lyrics list down to only unknown/guessed words so proofreading a 60-line song takes 30 seconds.
87. **Diff viewer against existing TTML transliteration** — If an uploaded `.ttml` already contains `<transliterations>`, highlight word-by-word differences between the original and Nutq's output.
88. **Side-by-side dialect A/B line comparison** — Compare how a single line reads across Khaleeji, Egyptian, Levantine, Iraqi, Maghrebi, and Fusha simultaneously.
89. **Local audio sync preview** — Drop an `.mp3` / `.m4a` / `.flac` file locally (zero upload) to play the song and watch the active line & syllable span highlight live while verifying pronunciation by ear.
90. **Keyboard-first editing & Undo/Redo (`Cmd+Z`)** — Navigate word-to-word with `Tab` / `Shift+Tab`, open editor with `Enter`, save with `Enter`, and keep a full undo/redo stack for edits and agent changes.
91. **Pattern / Regex rules in Custom Dictionary** — Allow users to define suffix or prefix rewrite rules (not just exact whole-word pairs) in their personal dictionary.
92. **Dialect-scoped Custom Dictionaries** — Store overrides under `global`, `khaleeji`, `egyptian`, `levantine`, `iraqi`, `maghrebi`, or `fusha` so an Egyptian override never pollutes a Khaleeji track.
93. **Shareable community dialect packs (JSON)** — Import/export versioned dialect lexicon packs with conflict merging so contributors can open PRs for regional slang.
94. **TTML structural validator** — Flag overlapping `<span begin/end>` timestamps, negative durations, mismatched span counts between `<body>` and `<transliteration>`, and invalid `xml:id` values before export.
95. **Batch multi-file converter** — Drag an entire album folder of `.ttml` files in, apply a dialect + dictionary, and export them all cleanly.
96. **Built-in golden linguistic test suite** — Ship a zero-dependency test harness verifying 200+ real Arabic lyric lines across all 6 dialects and Nahw edge cases so open-source PRs can't introduce regressions.
97. **Headless `nutq-core.js` ES module extraction** — Keep the transliteration + TTML parser decoupled from DOM code so anyone can run Nutq in Node.js, Bun, Deno, or a GitHub Action CLI (`npx nutq song.ttml --dialect khaleeji`).
98. **Optional vocalized-text sidecar paste** — Let users paste a vocalized (`مشكّل`) version of the lyrics to drive 100% deterministic transliteration onto unvocalized TTML timestamps.
99. **Duets & agent-scoped export tools** — Filter lines by `ttm:agent` (`v1`, `v2`, `Chorus`, `Composer`), bulk-assign ranges (`L1–L12 → v1`), and validate that every referenced `ttm:agent` has a matching `<ttm:agent>` in `<head><metadata>`.
100. **Line-level memoization & virtualized rendering** — Cache processed lines by `(arabic, dialect, optionsHash)` so switching dialects or editing a single word on a 250-line track updates instantaneously at 60fps.