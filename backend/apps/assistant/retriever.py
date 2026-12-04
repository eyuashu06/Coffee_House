"""
Retrieval layer for the Coffee House assistant.

Everything returned here comes from the application database. The generator never
sees admin data, other customers' orders, payments or credentials.
"""

import re
from datetime import datetime
from difflib import SequenceMatcher

from django.db.models import Q
from django.utils import timezone

from apps.menu.models import MenuItem
from apps.orders.models import RestaurantSettings
from api.models import KnowledgeBase

from .lexicon import (
    AMHARIC_DIGITS,
    CATEGORY_KEYWORD_WORDS,
    AMHARIC_NUMBER_WORDS,
    CATEGORY_KEYWORDS,
    DAYS_OF_WEEK,
    INTENT_KEYWORDS,
    OUT_OF_SCOPE,
    QUESTION_WORDS,
    TOMORROW_WORDS,
)

_WORD_RE = re.compile(r'[\wሀ-፿]+', re.UNICODE)

#: Question filler words that must never match a menu item ("is" is inside "croissant").
STOPWORDS = {
    'is', 'are', 'am', 'the', 'a', 'an', 'of', 'for', 'to', 'in', 'on', 'at', 'and', 'or',
    'do', 'does', 'did', 'you', 'i', 'we', 'my', 'me', 'it', 'this', 'that', 'there',
    'how', 'much', 'many', 'what', 'which', 'who', 'can', 'could', 'would', 'please',
    'have', 'has', 'had', 'with', 'about', 'any', 'some', 'get', 'give', 'tell', 'know',
    'available', 'price', 'want', 'need', 'like', 'best', 'good', 'day', 'today', 'now',
    # Conversational filler that names no product. Left in, "i wanna cheese burger
    # for me and my friend" scored 'wanna' and 'friend' as product words, every
    # menu item was discarded as a mismatch, and the customer was told we had no
    # such information.
    'wanna', 'let', 'us', 'friend', 'friends', 'buddy', 'plus', 'together', 'also',
    'well', 'just', 'really', 'maybe', 'actually', 'tonight', 'soon', 'ordering',
    'ordered', 'buy', 'purchase', 'grab', 'love', 'prefer', 'instead', 'anything',
    'else', 'something', 'everything', 'ok', 'okay', 'yeah', 'yep', 'sure',
}


def _contains_word(haystack, needle):
    """Word-boundary containment so 'is' does not match 'croissant'."""
    if not needle:
        return False
    try:
        return re.search(rf'(?<!\w){re.escape(needle)}(?!\w)', haystack) is not None
    except re.error:
        return needle in haystack


# ── Text utilities ────────────────────────────────────────────────────

def normalize_amharic_digits(text):
    """
    Convert standalone Amharic numerals to digits.

    Ethiopic digits share codepoints with Ethiopic letters (e.g. 'አ' is both zero
    and the first letter of 'አላችሁ'), so a blanket replace corrupts words. Only runs
    that are entirely numeric characters are converted.
    """
    text = (text or '')
    if not any(ch in text for ch in '፩፪፫፬፭፮፯፰፱፲፳፴፵፶፷፸፹፺፻፼፽፾፿'):
        return text
    out = []
    for word in re.split(r'(\s+)', text):
        if word and not word.isspace() and all(ch in AMHARIC_DIGITS for ch in word):
            out.append(''.join(AMHARIC_DIGITS[ch] for ch in word))
        else:
            out.append(word)
    return ''.join(out)


def tokenize(text):
    """Lowercase word tokens (Amharic is preserved as written)."""
    return _WORD_RE.findall((text or '').lower())


def _english_form_variants(word):
    """
    The inflected English forms of a keyword.

    Only regular plurals are generated. General prefix matching is wrong here:
    it made "cancellation" match the token "cancel", so "cancel my order" scored
    as a reservation cancellation.
    """
    forms = {word}
    if len(word) > 3 and word.endswith('es'):
        forms.add(word[:-2])
    if len(word) > 3 and word.endswith('s'):
        forms.add(word[:-1])
    return forms


def _amharic_prefix_match(token, keyword):
    """
    Match a message token against one lexicon keyword.

    Amharic matches on a shared prefix, because verbs inflect (አላችሁ / አላችሁን /
    አለህ) and the lexicon cannot list every form. English matches exactly, or
    across a regular plural, which is how customers actually write ("coffees").
    Transliterated Amharic (Amglish) matches exact words, stem variants or
    shared prefixes.
    """
    if token == keyword:
        return True
    if keyword.isascii() and token.isascii():
        if token in _english_form_variants(keyword):
            return True
        return False
    shorter, longer = sorted([token, keyword], key=len)
    if len(shorter) >= 3 and longer.startswith(shorter):
        return True
    return False


def _hits(token, keywords):
    return any(_amharic_prefix_match(token, kw) for kw in keywords)


# ── Transliterated Amharic (Amglish) vocabulary ───────────────────────

STRONG_TRANSLITERATED_AMHARIC_WORDS = {
    # Greetings & politeness (excluding 'selam' alone when used as a person's name in English)
    'selamta', 'selamno', 'selamnesh', 'selamneh', 'selamnachehu', 'selamnachu',
    'tadiya', 'tadiyas', 'kemey', 'kemeyelkum', 'endet', 'endiet', 'endemin', 'dehina', 'dehna',
    'tena', 'tenayistilign', 'tenayistilin', 'ameseginalew', 'ameseginalehu', 'ameseginalehugn',
    'amesegnalew', 'amesegnalehu', 'amesegenalehu', 'amesegnalehugn', 'eshi', 'ishi', 'betam',
    'ezaw', 'enazalen', 'endersalen',
    # Interrogatives & pronouns (excluding English words like 'man')
    'minden', 'mindin', 'minder', 'mindenew', 'mindinew', 'menew', 'minew',
    'sint', 'sintu', 'sintnew', 'sintinew', 'yetew', 'yetnew', 'manew', 'lemin',
    'yene', 'ante', 'anchi', 'innante', 'enante', 'egna', 'erso', 'issu', 'issua',
    # Copula, existence & verbs (excluding English words like 'are', 'new', 'ale')
    'naw', 'nat', 'nech', 'nachehu', 'nachu', 'nen', 'neber', 'nebere', 'nabar',
    'alle', 'alew', 'aleh', 'alesh', 'alachu', 'alachehu', 'alachun', 'alewum', 'yelem',
    'feleku', 'felegi', 'felegie', 'felegu', 'felaghu', 'felge', 'efelegalehu', 'efelegalo', 'ifelegalehu',
    'asayegn', 'asayugn', 'asayun', 'nageregn', 'negerugn', 'nagerugn', 'astawisegn', 'sertu',
    'megezat', 'magegnot', 'litredugn', 'litredagn', 'mitredugn', 'masyaz', 'asyaz', 'meyaz', 'mazaz',
    'azezku', 'tizaz', 'tizaze', 'tizazen', 'ametalign', 'asgebalign', 'tekelbelugn',
    'marte', 'konjo', 'tiru', 'gobez', 'ayzo', 'ayzosh', 'ayzoch',
    # Time, date & party words (excluding English 'seat')
    'nege', 'zare', 'sehat', 'sewoch', 'botawn', 'yazklign', 'yazilign', 'lehulet',
    # Cafe Amharic words (unambiguously Amharic)
    'megeb', 'megeboch', 'migib', 'migiboch', 'metet', 'metetoch',
    'waga', 'wagaw', 'waha', 'wuha', 'bota', 'adrashe', 'adrasha', 'adrashachu',
    'kift', 'zig', 'tarik', 'tarikachehu', 'tarikachu', 'trapeza',
}

TRANSLITERATED_AMHARIC_WORDS = STRONG_TRANSLITERATED_AMHARIC_WORDS

ENGLISH_DETECTION_WORDS = {
    'the', 'a', 'an', 'is', 'are', 'was', 'were', 'am', 'be', 'been',
    'what', 'which', 'who', 'where', 'when', 'why', 'how', 'much', 'many',
    'do', 'does', 'did', 'can', 'could', 'would', 'should', 'will',
    'have', 'has', 'had', 'you', 'your', 'me', 'my', 'i', 'we', 'our',
    'they', 'it', 'its', 'this', 'that', 'for', 'of', 'to', 'in', 'on',
    'at', 'from', 'with', 'about', 'show', 'tell', 'give', 'want', 'need',
    'like', 'order', 'reserve', 'book', 'booking', 'table', 'menu', 'price',
    'prices', 'cost', 'drink', 'drinks', 'food', 'coffee', 'tea', 'hours',
    'open', 'close', 'closed', 'available', 'availability', 'please',
    'thanks', 'thank', 'hello', 'hi', 'hey', 'tomorrow', 'today', 'name',
    'people', 'guests', 'status', 'cancel', 'check', 'new', 'seat', 'man',
}


def is_transliterated_amharic(text):
    """Detect whether a Latin-script text represents transliterated Amharic (Amglish)."""
    tokens = tokenize(text)
    if not tokens:
        return False
    strong_hits = 0
    en_hits = 0
    for tok in tokens:
        if tok in ENGLISH_DETECTION_WORDS:
            en_hits += 1
        if tok in STRONG_TRANSLITERATED_AMHARIC_WORDS:
            strong_hits += 1
            continue
        for kw in STRONG_TRANSLITERATED_AMHARIC_WORDS:
            if len(kw) >= 4 and len(tok) >= 4 and tok.startswith(kw[:4]):
                if (tok.startswith('tarik') or tok.startswith('feleg') or tok.startswith('asay') or
                        tok.startswith('alach') or tok.startswith('nach')):
                    strong_hits += 1
                    break
    if tokens == ['selam']:
        return True
    if strong_hits >= 1 and en_hits == 0:
        return True
    return strong_hits >= 2 and strong_hits > en_hits


# ── Intent detection ──────────────────────────────────────────────────

def detect_language(text, default_language='en'):
    base = 'am' if default_language == 'am' else 'en'
    if not text:
        return base
    amharic = len([c for c in text if 'ሀ' <= c <= '፿'])
    latin = len([c for c in text if c.isascii() and c.isalpha()])
    if amharic > latin and amharic >= 2:
        return 'am'
    if amharic and not latin:
        return 'am'
    if amharic >= 2:
        return 'am'
    if is_transliterated_amharic(text):
        return 'am'
    tokens = tokenize(text)
    if any(tok in ENGLISH_DETECTION_WORDS for tok in tokens):
        return 'en'
    return base


DOMAIN_SCOPE_HINTS = {
    'buna', 'coffee', 'hub', 'house', 'cafe', 'espresso', 'latte', 'cappuccino', 'mocha',
    'tea', 'shai', 'shay', 'chai', 'hibiscus', 'mint', 'ginger', 'cold brew',
    'burger', 'pizza', 'shawarma', 'wrap', 'sandwich', 'fries', 'wings', 'nachos', 'hot dog',
    'croissant', 'tiramisu', 'pastry', 'bakery', 'cake', 'dabo', 'water', 'ambo', 'soda', 'cola', 'fanta', 'sprite',
    'menu', 'food', 'drink', 'drinks', 'beverage', 'eat', 'meal', 'snack', 'vegetarian', 'vegan',
    'price', 'cost', 'etb', 'birr', 'cheap', 'cheapest', 'expensive', 'available', 'availability',
    'order', 'cart', 'delivery', 'pickup', 'dine', 'pay', 'payment', 'chapa', 'telebirr', 'cbe', 'cash',
    'reserve', 'reservation', 'book', 'booking', 'table', 'guest', 'guests', 'party', 'people',
    'open', 'close', 'closed', 'hours', 'hour', 'time', 'ceremony', 'jebena', 'sini', 'abol', 'tona', 'baraka',
    'location', 'address', 'where', 'piassa', 'bole', 'addis', 'phone', 'call', 'contact', 'email',
    'track', 'status', 'cancel', 'hello', 'hi', 'hey', 'thanks', 'thank', 'help', 'recommend', 'suggest',
    'ቡና', 'ሀብ', 'ሁብ', 'ካፌ', 'ሜኑ', 'ምግብ', 'መጠጥ', 'ሻይ', 'በርገር', 'ፒዛ', 'ሸዋርማ', 'ሳንድዊች',
    'ውሃ', 'ኬክ', 'ዋጋ', 'ስንት', 'ትዕዛዝ', 'ይዘዙ', 'ቦታ', 'ጠረጴዛ', 'ማስያዝ', 'ሰዓት', 'ክፍት', 'ዝግ',
    'አድራሻ', 'ፒያሳ', 'ስልክ', 'ሰላም', 'አመሰግናለሁ', 'እርዳታ', 'ጀበና', 'ሲኒ',
}

OFF_TOPIC_PATTERNS = (
    r'^(?:who\s+is|who\s+was|who\s+are|what\s+is\s+the\s+capital|what\s+is\s+\d+\s*[\+\-\*\/])',
    r'^(?:write|generate|create|explain|define|summarize|translate|solve|calculate|compute)\b',
    r'\b(?:capital\s+city|capital\s+of|population\s+of|president\s+of|prime\s+minister\s+of)\b',
    r'\b(?:einstein|newton|shakespeare|messi|ronaldo|elon\s+musk|paris|london|tokyo|mars|jupiter|earth|moon)\b',
)

# Multi-word phrases checked as phrases; single words checked strictly on word boundaries
# so e.g. 'hi' never matches 'ethiopia' and 'tea' never matches 'create'.
DOMAIN_SCOPE_PHRASES = ('buna hub', 'coffee house', 'cold brew', 'hot dog')


def has_domain_scope_hint(text):
    low = (text or '').lower().strip()
    if not low:
        return False
    if any(phrase in low for phrase in DOMAIN_SCOPE_PHRASES):
        return True
    tokens = set(tokenize(low))
    return bool(tokens & DOMAIN_SCOPE_HINTS)


def is_out_of_scope(text):
    low = (text or '').lower().strip()
    if not low:
        return False
    has_domain_hint = has_domain_scope_hint(low)
    tokens = set(tokenize(low))
    for kw in OUT_OF_SCOPE['en'] + OUT_OF_SCOPE['am']:
        kw_low = kw.strip().lower()
        if ' ' in kw_low or not kw_low.isascii():
            matched = kw_low in low
        else:
            matched = kw_low in tokens or bool(re.search(r'\b' + re.escape(kw_low) + r'\b', low))
        if matched:
            if kw_low == 'weather' and has_domain_hint:
                continue
            # Explicit off-topic queries (e.g. capital city, president, coding) are blocked
            # unless the user is explicitly asking about Buna Hub / Coffee House itself.
            if any(p in low for p in ('buna hub', 'coffee house')):
                continue
            return True
    if not has_domain_hint:
        for pat in OFF_TOPIC_PATTERNS:
            if re.search(pat, low):
                return True
    return False


def detect_intent(text):
    """
    Return (intent, matched_tokens, detected_category_slug).

    Longer keywords win, so "how much is cappuccino" resolves to `price` while
    "recommend a coffee" resolves to `recommend`.
    """
    tokens = tokenize(text)
    token_set = set(tokens)
    low = (text or '').lower()

    scores = {}
    for intent, groups in INTENT_KEYWORDS.items():
        score = 0
        # Each token is counted once per intent. Keyword lists deliberately hold
        # variants ("cancel", "cancellation"), and the Amharic-aware prefix
        # matcher resolves several of them onto the same token; without this the
        # same word scored two or three times and "cancel my order" was read as a
        # reservation.
        seen = set()
        matched_tokens = set()
        for lang in ('en', 'am'):
            for kw in groups.get(lang, []):
                kw_low = kw.lower()
                if ' ' in kw_low:
                    if kw_low in low and kw_low not in seen:
                        score += 3
                        seen.add(kw_low)
                else:
                    for t in token_set:
                        if t not in matched_tokens and _amharic_prefix_match(t, kw_low):
                            score += 2
                            matched_tokens.add(t)
                            break
        if score:
            scores[intent] = score

    # Category detection (independent of intent)
    category = None
    best = 0
    for slug, groups in CATEGORY_KEYWORDS.items():
        cat_score = 0
        for lang in ('en', 'am'):
            for kw in groups.get(lang, []):
                kw_low = kw.lower()
                if ' ' in kw_low:
                    if kw_low in low:
                        cat_score += 2
                elif _hits(kw_low, token_set):
                    cat_score += 2
        if cat_score > best:
            best, category = cat_score, slug

    if not scores:
        # No intent keyword. Three ways to still know what is being asked:
        # a quantity with an ordering word is an order, a bare instruction is
        # the next step of one, and anything else naming a product is a
        # price/detail lookup.
        if _looks_like_order(low, token_set) or _looks_like_order_step(low, token_set):
            return 'order_create', tokens, category
        # An indirect buy request with no quantity ("i wanna cheese burger for me
        # and my friend", "i wanna sushi") is an order, not a dead end - the
        # order flow then explains what we do sell. Anything asking for
        # information is excluded by _looks_like_buy_request itself.
        if _looks_like_buy_request(low, token_set):
            return 'order_create', tokens, category
        if category or find_menu_items(text, limit=1):
            return 'price', tokens, category
        return 'unknown', tokens, category

    priority = {
        'reservation_cancel': 3, 'reservation_create': 2, 'reservation_status': 2,
        'order_cancel': 4, 'order_status': 3, 'order_create': 2,
        'cheapest': 2, 'recommend': 1, 'diet': 6, 'location': 0, 'hours': 0, 'about': 0,
        'greeting': 0, 'thanks': 0, 'order_help': 0, 'menu_list': 1,
    }
    intent = max(scores.items(), key=lambda kv: (kv[1] + priority.get(kv[0], 0), kv[1]))[0]

    # A product name can contain a trigger word on its own ("Reserve Wagyu Smash
    # Burger"). When the customer explicitly named an item that we sell, that is
    # a question about the item, not a booking, so availability, price or
    # ingredients all beat a reservation keyword.
    if intent in ('reservation_create', 'reservation_cancel', 'reservation_status'):
        named = _explicit_item_name(text)
        if named:
            low_text = (text or '').lower()
            if any(word in low_text for word in
                   ('available', 'availability', 'ይገኛል', 'አለ', 'አይገኝም')):
                intent = 'availability'
            elif any(word in low_text for word in
                     ('ingredient', 'ይዘት', 'መሣሪያ', 'made of', 'contains')):
                intent = 'ingredients'
            else:
                intent = 'price'

    # "cheapest latte" -> cheapest wins over price
    if intent == 'price' and scores.get('cheapest', 0) >= scores.get('price', 0):
        intent = 'cheapest'

    # "I want 2 mint teas" asks for no price and names a quantity, so it is an
    # order rather than a price question. Without this the customer is quoted a
    # price for something they did not ask about.
    if intent in ('price', 'unknown', 'menu_list') and _looks_like_order(low, token_set):
        intent = 'order_create'

    # A bare confirmation or instruction ("yes, place it for pickup", "delivery
    # please") says nothing about what the customer wants to know, and naming no
    # product means it can only be the next step of an order they are already
    # building.
    if intent == 'unknown' and not category and _looks_like_order_step(low, token_set):
        intent = 'order_create'

    return intent, tokens, category


#: Instructions that continue an order the customer has already started.
_ORDER_STEP_WORDS = {
    'yes', 'yeah', 'yep', 'sure', 'confirm', 'ok', 'okay', 'place', 'order', 'please',
    'delivery', 'deliver', 'pickup', 'takeaway', 'take', 'collect', 'dine', 'dinein',
    'አዎ', 'እሺ', 'ተረጋግጧል', 'አረጋግጥ', 'እባክዎ',
}


def _looks_like_order_step(low, token_set):
    """True for a message that continues an existing order rather than asks."""
    # "delivery to Bole Road, house 12" carries a number but is still the
    # fulfilment step of an order, not a quantity question. A bare number
    # ("9") or a time ("tomorrow at 9") matches no step word and stays out.
    return bool(token_set & _ORDER_STEP_WORDS)


#: Words that mark a message as a question about information rather than a
#: request to buy something.
_INFO_WORDS = {'price', 'prices', 'cost', 'costs', 'how', 'much', 'many', 'available',
               'availability', 'is', 'are', 'does', 'do', 'what', 'which', 'have',
               'ingredient', 'ingredients', 'recommend', 'cheapest', 'sell', 'stock',
               'question', 'questions'}

#: Words that mean "buy", as opposed to "tell me".
_ORDER_WORDS = {'order', 'add', 'cart', "i'll", 'ill', 'give', 'want', 'like', 'have',
                'wanna', 'get', 'take', 'buy',
                'እፈልጋለሁ', 'ይስጡኝ', 'አምጣልኝ'}


def _looks_like_order(low, token_set):
    """
    Decide whether a message with no explicit ordering verb is still an order.

    The signal is a quantity next to a product name ("2 mint teas", "three
    croissants") with nothing in the message asking for information about it.
    A price question ("how much are 2 teas?") is left to the price intent.
    """
    if token_set & _INFO_WORDS:
        return False
    if not re.search(r'\b\d{1,2}\b', low):
        return False
    return bool(token_set & _ORDER_WORDS)


def _looks_like_buy_request(low, token_set):
    """
    An indirect order with no quantity digit: "i wanna cheese burger for me and
    my friend".

    Requires a buy word and rules out anything asking for information, so
    "i want to know the price" and "do you have tea" are still questions.
    """
    if token_set & _INFO_WORDS:
        return False
    return bool(token_set & _ORDER_WORDS)


def _explicit_item_name(text):
    """
    The name of a menu item the customer wrote out in full, if any.

    Only a complete name counts. A shared word ("Reserve") appearing on its own
    must not qualify, which is why this compares against the whole name rather
    than scoring tokens.
    """
    low = (text or '').lower()
    for item in MenuItem.objects.all():
        name = item.name.lower()
        if len(name) >= 6 and re.search(rf'(?<!\w){re.escape(name)}(?!\w)', low):
            return item.name
    return None


# ── Menu retrieval ───────────────────────────────────────────────────

def _item_document(item):
    parts = [item.name, item.category.name, item.category.slug.replace('-', ' '), item.description]
    parts += [v.name for v in item.variants.all()]
    parts += [a.name for a in item.add_ons.all()]
    return ' '.join(p for p in parts if p).lower()


def find_menu_items(text, limit=5, category_slug=None, available_only=False, min_score=4):
    """
    Score menu items against the query using word-boundary token overlap plus fuzzy
    name matching. Only returns items that genuinely exist in the database.
    """
    tokens = [t for t in tokenize(text) if len(t) > 1]
    qs = MenuItem.objects.select_related('category').prefetch_related('variants', 'add_ons')
    if category_slug:
        qs = qs.filter(category__slug=category_slug)
    if available_only:
        qs = qs.filter(is_available=True)

    # Match simple plurals too ("coffees" -> "coffee", "teas" -> "tea")
    def _variants(token):
        out = {token}
        if len(token) > 3 and token.endswith('s'):
            out.add(token[:-1])
        if len(token) > 3 and token.endswith('es'):
            out.add(token[:-2])
        return out

    query_tokens = []
    for token in tokens:
        if token.isascii() and token in STOPWORDS:
            continue
        query_tokens.append(token)

    # Content words carry the customer's actual subject ("Unicorn", "Discount").
    # Question vocabulary ("ዋጋው", "cappuccino" is kept) is excluded so mixed-language
    # questions still resolve to the right product.
    content_tokens = [t for t in query_tokens if len(t) >= 3 and t not in QUESTION_WORDS]

    text_low = (text or '').lower()
    scored = []
    for item in qs:
        doc = _item_document(item)
        name_low = item.name.lower()
        score = 0

        for token in query_tokens:
            forms = _variants(token)
            if any(_contains_word(doc, form) for form in forms):
                score += 2
            elif len(token) >= 4 and token in doc:
                # Compound words: "cheese burger" has to find "Cheeseburger",
                # whose parts sit inside one word with no boundary between them.
                score += 2
            if any(_contains_word(name_low, form) for form in forms):
                score += 3
            elif len(token) >= 4 and token in name_low:
                score += 3
            # Amharic / typo tolerance on the item name
            if len(token) >= 4:
                best = SequenceMatcher(None, token, name_low).ratio()
                if best > 0.8:
                    score += 4
                elif best > 0.6:
                    score += 1

        # Whole-name phrase match is decisive
        if name_low and name_low in text_low:
            score += 10

        # Never substitute a different product: if the customer named something we
        # do not have ("Unicorn Latte", "25% discount"), do not answer with a
        # near-miss item. Every content word must be accounted for.
        unmatched = False
        for token in content_tokens:
            forms = _variants(token)
            hit = any(_contains_word(doc, f) or _contains_word(name_low, f) for f in forms)
            if not hit and len(token) >= 4:
                # A part of a compound name ("cheese" in "Cheeseburger") is a
                # plausible match; a different product name is not.
                if token in name_low or token in doc:
                    hit = True
                elif SequenceMatcher(None, token, name_low).ratio() >= 0.6:
                    hit = True
            if not hit:
                unmatched = True
                break
        if unmatched and content_tokens:
            continue

        if score >= min_score:
            scored.append((score, item))

    scored.sort(key=lambda kv: (-kv[0], kv[1].name))
    return [item for _, item in scored[:limit]]


def list_menu(category_slug=None, available_only=True, limit=40):
    qs = MenuItem.objects.select_related('category')
    if category_slug:
        qs = qs.filter(category__slug=category_slug)
    if available_only:
        qs = qs.filter(is_available=True)
    return list(qs[:limit])


def get_item_by_name(name):
    qs = MenuItem.objects.select_related('category').prefetch_related('variants', 'add_ons')
    for item in qs:
        if item.name.lower() == (name or '').strip().lower():
            return item
    return None


# ── Knowledge base retrieval ─────────────────────────────────────────

def _ensure_knowledge_base():
    try:
        if KnowledgeBase.objects.exists():
            return
        KnowledgeBase.objects.bulk_create([
            KnowledgeBase(
                title='Geisha & Floral Micro-Lots Guide',
                category='Origin & Science',
                content='Panama Geisha and Ethiopian Geisha varieties cultivated above 1,900 MASL produce intoxicating floral aromatics of jasmine, bergamot, peach, and guava. Best brewed using pour-over V60 or Chemex at 92-94°C with soft water (50-70 ppm) to accentuate volatile floral oils.',
                tags='geisha, ethiopia, panama, jasmine, pour over, v60, light roast, brew'
            ),
            KnowledgeBase(
                title='Cold Extraction & Dutch Tower Method',
                category='Brew Science',
                content='Kyoto Dutch cold drip extraction uses ice-cold water dripping drop-by-drop over 12-18 hours. This slow oxidation prevents tannin bitterness while concentrating heavy cocoa esters, whiskey oak notes, and a velvety syrupy mouthfeel.',
                tags='cold drip, kyoto, cold brew, dutch drip, dark roast, ice, dutch, brew'
            ),
            KnowledgeBase(
                title='Artisanal Pastry Pairing Science',
                category='Pairing',
                content='Butter croissants pair impeccably with high-acidity washed Geishas. Rich chocolate pastries like tiramisu and cocoa truffles balance deep volcanic dark roasts like Sumatra Blue Batak and Roasted Hazelnut Truffle Mocha.',
                tags='pairing, bakery, croissant, tiramisu, chocolate, breakfast, food'
            ),
            KnowledgeBase(
                title='Ethiopian Traditional Jebena Buna Ceremony',
                category='Heritage',
                content='Traditional Ethiopian Buna is prepared using clay jebena pots. Green beans are freshly washed, roasted over open charcoal coals, ground fine by hand, and brewed three times (Abol, Tona, Baraka) accompanied by burning frankincense and popped corn.',
                tags='jebena, buna, ceremony, abol, ethiopian tradition, roasting, clay pot'
            ),
        ])
    except Exception:
        pass


GENERIC_KB_TOKENS = {
    'ethiopia', 'ethiopian', 'panama', 'water', 'food', 'ice', 'tradition',
    'time', 'pot', 'pots', 'guide', 'method', 'science', 'origin',
}


def search_knowledge_base(text, limit=3):
    if is_out_of_scope(text):
        return []
    _ensure_knowledge_base()
    raw_tokens = set(tokenize(text))
    tokens = {
        t for t in raw_tokens
        if not t.isdigit()
        and (not t.isascii() or len(t) >= 3)
        and not (t.isascii() and t in STOPWORDS)
        and t not in QUESTION_WORDS
        and t not in GENERIC_KB_TOKENS
    }
    if not tokens:
        return []
    scored = []
    for doc in KnowledgeBase.objects.all():
        title_tokens = set(tokenize(doc.title))
        tag_tokens = set(tokenize(doc.tags)) - GENERIC_KB_TOKENS
        doc_tokens = set(tokenize(f"{doc.title} {doc.category} {doc.content} {doc.tags}")) - GENERIC_KB_TOKENS
        overlap = len(tokens & doc_tokens)
        title_or_tag_hit = len(tokens & (title_tokens | tag_tokens))
        if title_or_tag_hit == 0 and overlap < 2:
            continue
        score = overlap + (2 * title_or_tag_hit)
        scored.append((score, doc))
    scored.sort(key=lambda kv: -kv[0])
    return [doc for _, doc in scored[:limit]]


# ── Venue information ────────────────────────────────────────────────

def get_venue_info():
    """Opening hours, address, contact - straight from RestaurantSettings."""
    return RestaurantSettings.get_settings()


# ── Reservation field extraction ─────────────────────────────────────

#: Day-part words people use instead of am/pm ("9 morning", "7 evening").
#: Without these "at 9 morning" parsed as no time at all, so the assistant kept
#: re-asking for a time the customer had already given.
DAY_PART_WORDS = {
    'morning': 0, 'morning ': 0, 'ጠዋት': 0,
    'afternoon': 12, 'noon': 12, 'midday': 12, 'ከሰዓት': 12, 'ቀን ማታ': 12,
    'evening': 12, 'night': 12, 'ማታ': 12, 'ከሰዓት በኋላ': 12,
}


def _normalize_tomorrow_spelling(lowered):
    """
    Collapse the common misspellings of "tomorrow" onto the canonical word.

    People type "tommorow" / "tomorow" / "tmrw" constantly, and each variant used
    to fall through as if no date had been given at all - which is what made the
    assistant look like it was ignoring the customer and asking again.
    """
    squashed = re.sub(r'[^a-z]', '', lowered)
    # Only rewrite when the misspelling stands alone as its own word, so a real
    # word that merely contains those letters is never mangled.
    for typo in ('tommorow', 'tomorow', 'tommorrow', 'tmrw', 'tomarrow'):
        if typo in squashed:
            return re.sub(r'\b' + typo + r'\b', 'tomorrow', lowered)
    return lowered


def _convert_ethiopian_hour(hour, period_hint=None):
    """
    Convert an Ethiopian hour (1-12) to standard 24-hour clock.
    In Ethiopia:
      1 LT = 07:00 (morning) or 19:00 (7 PM night)
      2 LT = 08:00 (morning) or 20:00 (8 PM night)
      3 LT = 09:00 (morning) or 21:00 (9 PM night)
      4 LT = 10:00 (morning) or 22:00 (10 PM night)
      5 LT = 11:00 (morning) or 23:00 (11 PM night)
      6 LT = 12:00 (12:00 PM midday/lunch) or 00:00 (midnight)
      7 LT = 13:00 (1:00 PM afternoon)
      8 LT = 14:00 (2:00 PM afternoon)
      9 LT = 15:00 (3:00 PM afternoon)
      10 LT = 16:00 (4:00 PM afternoon)
      11 LT = 17:00 (5:00 PM afternoon)
      12 LT = 18:00 (6:00 PM dinner/evening) or 06:00 (dawn)
    """
    hour = int(hour)
    period = (period_hint or '').lower()
    is_night = any(w in period for w in ('night', 'evening', 'ማታ', 'ምሽት', 'ከሰዓት በኋላ', 'pm'))
    is_morning = any(w in period for w in ('morning', 'ጠዋት', 'ጥዋት', 'am'))

    if hour == 6:
        if is_night or 'ሌሊት' in period:
            return 0
        return 12
    elif hour == 12:
        if is_morning:
            return 6
        return 18
    elif 1 <= hour <= 5:
        if is_night or ('ከሰዓት' in period and not is_morning):
            return hour + 18
        elif is_morning:
            return hour + 6
        else:
            return hour + 18 if (hour in (1, 2, 3) and is_night) else hour + 6
    elif 7 <= hour <= 11:
        return hour + 6
    return hour % 24


def _extract_date_and_time(text):
    """
    Extract a (date, time) pair from free text. Returns ISO date string and
    'HH:MM' string, or None. Handles 'tomorrow' (and its misspellings), weekdays,
    '6pm', '18:30', '9 morning', Amharic 'ነገ'/'ዛሬ' and Amharic numerals.
    """
    from datetime import date, timedelta

    lowered = normalize_amharic_digits((text or '').lower())
    lowered = _normalize_tomorrow_spelling(lowered)
    today = date.today()
    target_date = None

    # "today"/"ዛሬ" means today; "tomorrow"/"ነገ" means the next day. Checked
    # explicitly instead of the old nested-conditional chain, which double-counted
    # 'today' as a tomorrow word and then overrode it anyway.
    asked_for_today = bool(
        'today' in lowered or 'tonight' in lowered or 'ዛሬ' in lowered or re.search(r'\bzare\b', lowered)
    )
    if 'tomorrow' in lowered or 'ነገ' in lowered or re.search(r'\bnege\b', lowered):
        target_date = today + timedelta(days=1)
    elif asked_for_today:
        target_date = today

    if target_date is None:
        for name, offset in DAYS_OF_WEEK.items():
            if name in lowered:
                days_ahead = (int(offset) - today.weekday()) % 7
                target_date = today + timedelta(days=days_ahead or 7)
                break

    # explicit ISO date 2026-10-10
    iso = re.search(r'\b(20\d{2})-(\d{1,2})-(\d{1,2})\b', lowered)
    if iso:
        try:
            target_date = date(int(iso.group(1)), int(iso.group(2)), int(iso.group(3)))
        except ValueError:
            pass

    # time: 6pm / 18:30 / 9 morning / ከ18:00 / 6 ሰዓት / 1 at night LT / 1 night LT / seat 2 / at 10 in ethiopian / on the 4 at us
    target_time = None
    is_us = bool(re.search(r'\b(?:us|u\.s\.|usa|standard|western|american)\b', lowered))
    is_lt = not is_us and bool(
        re.search(r'\b(?:lt|local\s*time|seat|se\'at|saat|sa\'at|habesha|ethiopian?|ethiopia)\b', lowered)
        or 'በኢትዮጵያ' in lowered
        or 'የኢትዮጵያ' in lowered
    )

    time_match = re.search(r'(?<!\d)(\d{1,2})[:.](\d{2})(?!\d)', lowered)
    if time_match:
        h = int(time_match.group(1))
        m = time_match.group(2)
        if is_lt:
            h = _convert_ethiopian_hour(h, lowered)
        elif is_us:
            if h < 12 and ('pm' in lowered or 'night' in lowered or 'evening' in lowered or (1 <= h <= 6)):
                h += 12
            elif ('am' in lowered or 'morning' in lowered) and h == 12:
                h = 0
        target_time = f"{h:02d}:{m}"
    else:
        # 1. unit first: seat 10, ከሰዓት 4, ሰዓት 6, ማታ 1
        unit_first = re.search(
            r'(?<!\d)(ከሰዓት|ሰዓት|ማታ|ጠዋት|ሌሊት|seat|se\'at)\s*(?:ከ\s*|በ\s*)?(\d{1,2})(?!\d)', lowered)

        # 2. hour followed by marker/unit: 4 pm, 6 morning, 10 in ethiopian, 4 at us, 10 lt, 10 seat, 2 night LT
        marker = re.search(
            r'(?<!\d)(\d{1,2})\s*(?:at\s+|in\s+(?:the\s+)?|on\s+)?(am|pm|morning|afternoon|evening|night|noon|midday|ጠዋት|ከሰዓት|ማታ|ሌሊት|ethiopian?|ethiopia|us|usa|lt|local\s*time|seat|se\'at)(?![a-z])',
            lowered)

        # 3. prepositioned hour: at 6, on the 4, make it at 12, make it on the 4 at us, around 3, ከ6, በ6
        prep = re.search(
            r'(?:at|on\s+the|on|by|around|make\s+it\s+(?:at\s+|on\s+(?:the\s+)?)?|ከ|በ)\s*(\d{1,2})(?!\d|[:.])(?:\s*(?:in|at|on))?(?:\s*(am|pm|night|evening|morning|ጠዋት|ማታ|ሰዓት|ethiopian?|ethiopia|us|usa|lt|seat|se\'at))?',
            lowered)

        if unit_first:
            hour = int(unit_first.group(2))
            word = unit_first.group(1)
            if word in ('seat', 'se\'at', 'ከሰዓት') or is_lt:
                hour = _convert_ethiopian_hour(hour, word)
            else:
                if word == 'ማታ' and hour < 12:
                    hour += 12
                elif word == 'ጠዋት' and hour == 12:
                    hour = 0
            target_time = f"{hour:02d}:00"
        elif marker:
            hour = int(marker.group(1))
            word = marker.group(2).strip()
            if is_lt or word in ('lt', 'local time', 'seat', 'se\'at', 'ethiopian', 'ethiopia'):
                hour = _convert_ethiopian_hour(hour, word or lowered)
            elif is_us or word in ('us', 'usa'):
                if hour < 12 and (word in ('pm', 'night', 'evening', 'ማታ') or is_us or 1 <= hour <= 6):
                    hour += 12
                elif word in ('am', 'morning', 'ጠዋት') and hour == 12:
                    hour = 0
            else:
                if word in ('pm', 'night', 'evening', 'ማታ') and hour < 12:
                    hour += 12
                elif word in ('am', 'morning', 'ጠዋት') and hour == 12:
                    hour = 0
                elif word in ('afternoon', 'evening') and hour < 12:
                    hour += 12
                elif word in DAY_PART_WORDS and word not in ('am', 'pm', 'ጠዋት', 'ማታ'):
                    hour += DAY_PART_WORDS[word]
                    hour = min(hour, 23)
            target_time = f"{hour:02d}:00"
        elif prep:
            h = int(prep.group(1))
            period = (prep.group(2) or '').lower()
            if is_lt or period in ('lt', 'seat', 'se\'at', 'ethiopian', 'ethiopia'):
                h = _convert_ethiopian_hour(h, period or lowered)
            elif is_us or period in ('us', 'usa'):
                if h < 12 and (period in ('pm', 'night', 'evening', 'ማታ') or is_us or 1 <= h <= 6):
                    h += 12
                elif period in ('am', 'morning', 'ጠዋት') and h == 12:
                    h = 0
            else:
                if period in ('pm', 'night', 'evening', 'ማታ') and h < 12:
                    h += 12
                elif period in ('am', 'morning', 'ጠዋት') and h == 12:
                    h = 0
                elif not period:
                    # In a dining/cafe context without am/pm:
                    # "at 12" -> 12:00 lunch
                    # "at 6" -> 18:00 dinner
                    # "at 7" -> 19:00 dinner
                    # "at 8" -> 20:00 dinner
                    # "at 1", "at 2" -> 13:00, 14:00 lunch
                    if 1 <= h <= 6:
                        h += 12
                    elif h in (7, 8, 9) and h < 10:
                        h += 12
            target_time = f"{h:02d}:00"
        elif 'noon' in lowered or 'midday' in lowered or 'ቀን ማታ' in lowered:
            target_time = '12:00'

    # If "today" was requested but that clock time already passed, continue the
    # booking flow on the next day instead of dead-ending in "past date".
    if target_date == today and target_time and asked_for_today:
        try:
            parsed_time = datetime.strptime(target_time, '%H:%M').time()
            if parsed_time <= timezone.localtime().time():
                target_date = today + timedelta(days=1)
        except ValueError:
            pass

    return target_date, target_time


def _extract_guests(text):
    """
    Extract the party size. Must not mistake the hour in "6 PM" or "on the 4 at us" for a guest count,
    so an explicit "4 people" / "ለ4 ሰው" pattern is required before any bare digit.
    """
    low = normalize_amharic_digits((text or '').lower())

    # 0) "me and my friend" / "me and a friend" / "me and my wife" / "for two" / "couple"
    if re.search(r'\b(?:me\s+and\s+(?:my\s+|a\s+)?(?:friend|partner|wife|husband|colleague|brother|sister|guest)|my\s+friend\s+and\s+(?:i|me)|for\s+two|couple|እኔና\s+ጓደኛዬ|ለሁለት|lehulet)\b', low):
        return 2

    # "me and my 2 friends" / "me and 3 others"
    multi_friends = re.search(r'\b(?:me\s+and\s+(?:my\s+)?(\d+)\s+(?:friends|people|colleagues|guests|others))\b', low)
    if multi_friends:
        return 1 + int(multi_friends.group(1))

    # 1) explicit "<n> people / ሰዎች / ሰው / sewoch"
    match = re.search(r'(\d+)\s*(?:people|persons?|guests?|pax|ሰዎች|ሰዎቻች|ሰው|sewoch|sew)\b', low)
    if match:
        return int(match.group(1))

    # 2) "table for 4" / "reservation for 4" / "party of 4" / "for 4 people" / "for 2, tomorrow" / "le 4 sewoch"
    match = re.search(
        r'(?:table\s+for|reservation\s+for|booking\s+for|party\s+of|ለ|le)\s*(\d+)\s*(?:people|persons?|guests?|ሰዎች|ሰው|sewoch|sew)?\b',
        low,
    )
    if match:
        return int(match.group(1))

    match = re.search(
        r'(?<!\w)for\s+(\d{1,2})\s*(?:people|persons?|guests?|ሰዎች|ሰው|sewoch|sew)?'
        r'(?=\s*(?:[,.;]|$|tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|at\b|on\b|in\b|reserve|book|ነገ|ዛሬ))'
        r'(?!\s*(?:am|pm|lt|seat|se\'at|morning|afternoon|evening|night|noon|minutes?|mins?|hours?|hrs?|etb|birr|ብር|:))',
        low,
    )
    if match:
        return int(match.group(1))

    # 3) Amharic number words ("ለአራት ሰው", "le arat sewoch")
    for word, value in AMHARIC_NUMBER_WORDS.items():
        if re.search(r'\b' + re.escape(word) + r'\b', low) or word in low:
            return value

    # 4) A standalone party-size digit ("2, tomorrow at 2 reserve", "tomorrow at 2, 4"):
    #    strip phone numbers, ISO dates, and time expressions first so clock digits
    #    ("at 2", "6 PM", "18:30", "seat 2") are never mistaken for guests.
    scrubbed = re.sub(r'(\+?251[\s\-]?[79]\d{8}|0[79]\d{8})', ' ', low)
    scrubbed = re.sub(r'\b20\d{2}-\d{1,2}-\d{1,2}\b', ' ', scrubbed)
    scrubbed = re.sub(r'(?<!\d)\d{1,2}[:.]\d{2}(?!\d)', ' ', scrubbed)
    scrubbed = re.sub(
        r'(?<!\d)(?:ከሰዓት|ሰዓት|ማታ|ጠዋት|ሌሊት|seat|se\'at)\s*(?:ከ\s*|በ\s*)?\d{1,2}(?!\d)',
        ' ', scrubbed,
    )
    scrubbed = re.sub(
        r'(?<!\d)\d{1,2}\s*(?:at\s+|in\s+(?:the\s+)?|on\s+)?(?:am|pm|morning|afternoon|evening|night|noon|midday|ጠዋት|ከሰዓት|ማታ|ሌሊት|ethiopian?|ethiopia|us|usa|lt|local\s*time|seat|se\'at)(?![a-z])',
        ' ', scrubbed,
    )
    scrubbed = re.sub(
        r'(?:at|on\s+the|on|by|around|make\s+it\s+(?:at\s+|on\s+(?:the\s+)?)?|ከ|በ)\s*\d{1,2}(?!\d|[:.])(?:\s*(?:in|at|on))?(?:\s*(?:am|pm|night|evening|morning|ጠዋት|ማታ|ሰዓት|ethiopian?|ethiopia|us|usa|lt|seat|se\'at))?',
        ' ', scrubbed,
    )
    if not re.search(r'\b(?:us|u\.s\.|usa|lt|seat|se\'at)\b', scrubbed):
        digits = re.findall(r'\b(\d{1,2})\b', scrubbed)
        for value in digits:
            if 1 <= int(value) <= 50:
                return int(value)
    return None


def _extract_name(text):
    """A reservation name is usually the short phrase after 'name is' / 'ስም' or a standalone name."""
    patterns = [
        r'(?:my name is|name is|under the name of|under the name|under|named|name)[:\s]+([A-Za-z\u1200-\u137F][A-Za-z\u1200-\u137F\s\-\.]{1,30})',
        r'\b(?:for|under)\s+([A-Za-z\u1200-\u137F]{2,20})(?=\s+(?:phone|tel|\+?251|0[79]|\d|at|on|$))',
        r'ስም(?:\s*ነው|\s*:\s*|\s+)\s*([^\s,.]{2,30})',
        r'ስሜ\s*([^\s,.]{2,30})',
    ]
    INVALID_NAME_WORDS = {
        'the', 'a', 'an', 'for', 'reservation', 'reserve', 'booking', 'book', 'booked',
        'table', 'people', 'guests', 'person', 'pax', 'wanna', 'want', 'make', 'today',
        'tomorrow', 'tonight', 'order', 'food', 'drink', 'drinks', 'coffee', 'buna',
        'tea', 'water', 'menu', 'hours', 'open', 'close', 'location', 'address', 'price',
        'cost', 'available', 'availability', 'check', 'status', 'cancel', 'cancelled',
        'confirm', 'help', 'at', 'on', 'with', 'please', 'hello', 'hi', 'hey', 'selam',
        'thanks', 'thank', 'bye', 'ok', 'okay', 'yes', 'no', 'pizza', 'burger',
        'pickup', 'pick', 'delivery', 'deliver', 'dine', 'dinein', 'dine-in', 'store',
        'lunch', 'dinner', 'breakfast', 'brunch', 'us', 'me', 'seat', 'two', 'three',
        'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
        'ማስያዝ', 'ቦታ', 'ጠረጴዛ', 'ሰዎች', 'ሰው', 'ነገ', 'ዛሬ', 'ማታ', 'ጠዋት', 'ሰላም', 'አዎ', 'አይ'
    }
    for pattern in patterns:
        match = re.search(pattern, (text or ''), re.IGNORECASE)
        if match:
            candidate = match.group(1).strip().split()
            while candidate and candidate[-1].lower() in ('at', 'for', 'tomorrow', 'today', 'tonight', 'please', 'በ', 'ነገ', 'with', 'on'):
                candidate.pop()
            if not candidate:
                continue
            first_word = candidate[0].lower()
            if first_word in INVALID_NAME_WORDS or any(w.lower() in ('reservation', 'booking', 'wanna', 'guests', 'table') for w in candidate):
                continue
            name_val = ' '.join(candidate).strip(' ,.')
            if len(name_val) >= 2:
                return name_val

    # Standalone 1-3 word name response (e.g. user answered "Lema" or "Lema Kebede" or "ለማ")
    cleaned = (text or '').strip(' ,.!?')
    words = cleaned.split()
    if 1 <= len(words) <= 3 and 2 <= len(cleaned) <= 30:
        if all(re.match(r'^[A-Za-z\u1200-\u137F\-\']+$', w) for w in words):
            lower_words = [w.lower() for w in words]
            if not any(w in INVALID_NAME_WORDS for w in lower_words):
                return ' '.join(w.capitalize() for w in words)
    return None


def _extract_phone(text):
    match = re.search(r'(\+?251[\s\-]?[79]\d{8}|0[79]\d{8}|\b[79]\d{8}\b)', (text or '').replace(' ', ''))
    if match:
        p = match.group(1).replace('-', '')
        if p.startswith('9') or p.startswith('7'):
            p = '0' + p
        return p
    return None


def extract_reservation_fields(text, session_state=None):
    """
    Pull whatever reservation details are present in the message, merging with
    anything already collected in the conversation (short-term memory).
    """
    state = dict(session_state or {})
    target_date, target_time = _extract_date_and_time(text)
    if target_date:
        state['date'] = target_date.isoformat()
    if target_time:
        state['time'] = target_time
    guests = _extract_guests(text)
    if guests:
        state['guests'] = guests
    name = _extract_name(text)
    if name:
        state['name'] = name
    phone = _extract_phone(text)
    if phone:
        state['phone'] = phone
    code_match = re.search(r'(RES-\d{8}-[A-Za-z0-9]{4})', text or '', re.IGNORECASE)
    if code_match:
        state['code'] = code_match.group(1).upper()
    return state

#: Wording used in menu names/descriptions for meat-free dishes.
VEGETARIAN_HINTS = [
    'vegetarian', 'vegan', 'plant-based', 'plant based', 'veggie', 'vegetable',
    'falafel', 'hummus', 'mushroom', 'margherita', 'garden', 'veggie shawarma',
]


def find_vegetarian_items(limit=8):
    """
    Return menu items whose own name/description indicates a meat-free dish.
    Grounded in the database text - the answer states that it is based on the
    menu descriptions rather than claiming a formal dietary guarantee.
    """
    matches = []
    for item in list_menu(available_only=False):
        text = f"{item.name} {item.description}".lower()
        if any(hint in text for hint in VEGETARIAN_HINTS):
            matches.append(item)
        if len(matches) >= limit:
            break
    return matches


def _plural_forms(word):
    forms = {word}
    if len(word) > 3 and word.endswith('s'):
        forms.add(word[:-1])
    if len(word) > 3 and word.endswith('es'):
        forms.add(word[:-2])
    return forms


def product_reference_tokens(text, item_names=None):
    """
    Words in the question that name a specific product (as opposed to question
    words or category words).

    "What coffees do you have?"       -> []              (browse the coffee menu)
    "How much is the Unicorn Latte?"  -> ['unicorn']     (a product we may not stock)
    "Is Reserve Wagyu Smash Burger available?" -> ['wagyu', 'smash']
    "Cappuccino ዋጋው ስንት ነው?"          -> ['cappuccino'] (an item that also names a
                                                            category -> still a product)
    """
    names = [n.lower() for n in (item_names or [])]
    result = []
    GENERIC_MENU_WORDS = {
        'drink', 'drinks', 'beverage', 'beverages', 'food', 'foods', 'meal', 'meals',
        'snack', 'snacks', 'dish', 'dishes', 'menu', 'menus', 'item', 'items', 'option', 'options',
        'system', 'assistant', 'bot', 'service', 'help', 'buna', 'hub', 'house',
        'መጠጥ', 'መጠጦች', 'ምግብ', 'ምግቦች', 'ሜኑ', 'አማራጭ', 'አማራጮች',
        'ስርዓት', 'ስርዓቱ', 'ሲስተም', 'ሲስተሙ', 'ረዳት', 'ረዳቱ', 'ምንነው', 'ምንድነው', 'ምንድን', 'ሁብ',
    }
    for token in tokenize(text):
        if len(token) < 3:
            continue
        if token.isascii() and token in STOPWORDS:
            continue
        if token in QUESTION_WORDS or token.lower() in QUESTION_WORDS:
            continue
        if token in GENERIC_MENU_WORDS or token.lower() in GENERIC_MENU_WORDS:
            continue

        is_category_word = any(form in CATEGORY_KEYWORD_WORDS for form in _plural_forms(token))
        if is_category_word:
            # "cappuccino" is both a category and one of our items. Singular wording
            # for something we actually sell is a product question; the plural form
            # ("what burgers do you have?") is a group question.
            is_plural = len(token) > 3 and token.endswith('s')
            names_item = any(_contains_word(name, token) for name in names)
            if not (names_item and not is_plural):
                continue
        result.append(token)
    return result
