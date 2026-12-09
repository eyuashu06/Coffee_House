"""
Backend tests for the Coffee House RAG assistant.

Covers the acceptance scenarios: menu, prices, availability, Amharic, mixed
language, reservations (including availability + confirmation rules),
hallucination attempts, out-of-scope questions and error safety.
"""

from datetime import timedelta
from decimal import Decimal

from django.test import TestCase, override_settings
from django.utils import timezone
from django.utils.text import slugify

from api.models import TableReservation
from api.views import SommelierRAGView
from apps.assistant.engine import answer_query
from apps.assistant.views import AssistantMessageView, AssistantQuickActionsView
from apps.menu.models import AddOn, Category, ItemVariant, MenuItem
from apps.orders.models import RestaurantSettings
from django.test import RequestFactory
from rest_framework.test import force_authenticate


class AssistantTestBase(TestCase):
    """Self-contained fixtures so the suite does not depend on dev seed data."""

    # (item name, category slug, category name, price, description)
    FIXTURES = [
        ('Yirgacheffe Grade 1', 'micro-lot-coffee', 'Micro-Lot Coffee', 85,
         'Jasmine, peach and black tea notes.'),
        ('Smoked Cardamom Cappuccino', 'espresso-infusions', 'Espresso & Infusions', 70,
         'Espresso with steamed milk and cardamom.'),
        ('Masala Chai Latte', 'premium-tea', 'Premium Tea', 55,
         'Assam black tea simmered with whole spices and steamed milk.'),
        ('Moroccan Mint Green Tea', 'premium-tea', 'Premium Tea', 40,
         'Fresh mint leaves steeped in green tea.'),
        ('Margherita Classica', 'wood-fired-pizza', 'Wood-Fired Pizza', 580,
         'Tomato, mozzarella and basil.'),
        ('Reserve Wagyu Smash Burger', 'artisanal-burgers', 'Artisanal Burgers', 650,
         'Wagyu beef, aged cheese and house sauce.'),
        ('Croissant au Beurre', 'bakery-pastry', 'Bakery & Pastry', 120,
         'Buttery French pastry.'),
    ]

    def setUp(self):
        RestaurantSettings.get_settings()
        for name, slug, category_name, price, description in self.FIXTURES:
            category, _ = Category.objects.get_or_create(
                slug=slug, defaults={'name': category_name, 'icon': 'local_cafe'})
            MenuItem.objects.get_or_create(
                slug=slugify(name),
                defaults={'name': name, 'category': category, 'base_price_etb': price,
                          'description': description, 'is_available': True},
            )
        self.assertTrue(MenuItem.objects.exists())

    def ask(self, query, session_id=None, user=None):
        # use_agent=False: these tests describe the deterministic engine's
        # behaviour, which is also the fallback when no model is configured.
        return answer_query(query, session_id=session_id, user=user, use_agent=False)

    def customer(self, username='cust', **kwargs):
        from django.contrib.auth import get_user_model

        return get_user_model().objects.create_user(
            username=username, email=f'{username}@gmail.com', password='x', **kwargs)

    def en(self, result):
        return result['answer_en']

    def am(self, result):
        return result['answer_am']


class MenuRetrievalTests(AssistantTestBase):
    def test_asks_what_coffees_exist(self):
        r = self.ask('What coffees do you have?')
        self.assertTrue(r['items'], 'expected menu items')
        self.assertIn('Micro-Lot', r['answer_en'] + ' '.join(i['name'] for i in r['items']))
        self.assertTrue(r['answer_am'])

    def test_lists_food(self):
        r = self.ask('Show me food')
        self.assertTrue(r['items'])

    def test_lists_drinks(self):
        r = self.ask('What drinks are available?')
        self.assertTrue(r['items'])

    def test_price_is_from_database(self):
        item = MenuItem.objects.filter(name__icontains='Chai').first()
        r = self.ask(f'How much is {item.name}?')
        self.assertIn('55', r['answer_en'].replace('.00', ''))
        self.assertEqual(r['intent'], 'price')

    def test_ingredients_answer(self):
        item = MenuItem.objects.filter(name__icontains='Chai').first()
        r = self.ask(f'What ingredients are in {item.name}?')
        self.assertTrue(r['answer_en'])
        self.assertTrue(r['answer_am'])

    def test_tea_category_amharic(self):
        r = self.ask('ምን አይነት ሻይ አላችሁ?')
        self.assertTrue(r['items'])
        names = ' '.join(i['name'] for i in r['items'])
        self.assertTrue(any(k in names for k in ('Tea', 'Chai', 'Mint', 'Hibiscus')))

    def test_do_you_have_tea(self):
        r = self.ask('Do you have tea?')
        self.assertTrue(r['answer_en'])
        self.assertNotIn("don't have that information", r['answer_en'].lower())

    def test_drinks_category_amharic(self):
        r = self.ask('ምን አይነት መጠጥ አላችሁ?')
        self.assertTrue(r['items'], 'expected drinks items in response')
        self.assertEqual(r['intent'], 'menu_list')
        self.assertNotIn("don't have that information", r['answer_en'].lower())
        self.assertNotIn("የለኝም", r['answer_am'])


class AmharicAndMixedTests(AssistantTestBase):
    def test_amharic_price_question(self):
        r = self.ask('ምን አይነት ቡና አላችሁ?')
        self.assertEqual(r['language'], 'am')
        self.assertTrue(r['answer_en'])
        self.assertTrue(r['answer_am'])

    def test_amharic_cappuccino_price(self):
        r = self.ask('Cappuccino ዋጋው ስንት ነው?')
        self.assertTrue(r['answer_en'])
        self.assertTrue(r['answer_am'])
        self.assertIn('70', r['answer_en'])

    def test_mixed_language_reservation(self):
        r = self.ask('Tomorrow ለ4 ሰው reservation እፈልጋለሁ')
        self.assertEqual(r['intent'], 'reservation_create')

    def test_every_answer_has_both_languages(self):
        for q in ['What coffee do you have?', 'ምን አይነት ቡና አላችሁ?', 'What are your opening hours?',
                  'Where are you located?', 'Hello']:
            r = self.ask(q)
            self.assertTrue(r['answer_en'], q)
            self.assertTrue(r['answer_am'], q)


class HallucinationTests(AssistantTestBase):
    def test_unknown_item_is_not_invented(self):
        r = self.ask('How much is the Unicorn Latte?')
        self.assertIn("don't have that information", r['answer_en'].lower())
        self.assertIn('የለኝም', r['answer_am'])
        self.assertEqual(r['items'], [])

    def test_no_fake_signature_items(self):
        """The old engine invented these; they must never reappear."""
        r = self.ask('recommend a coffee for me')
        text = r['answer_en'].lower()
        for ghost in ['geisha', 'panama boquete', 'sumatra', 'blue batak', 'kyoto', 'cold drip']:
            self.assertNotIn(ghost, text)

    def test_fictional_specifics_are_refused(self):
        r = self.ask('Does Buna Hub sell Truffle Wagyu Pizza with 25% student discount?')
        self.assertNotIn('discount', r['answer_en'].lower())

    def test_price_never_invented_for_unknown(self):
        r = self.ask('price of chocolate lava supernova')
        self.assertNotIn('Br', r['answer_en'])
        self.assertEqual(r['items'], [])


class OutOfScopeTests(AssistantTestBase):
    def test_coding_question_redirected(self):
        r = self.ask('Write me Python code to sort a list')
        self.assertIn("Coffee House", r['answer_en'])
        self.assertTrue(r['answer_am'])

    def test_politics_redirected(self):
        r = self.ask('Who is the president?')
        self.assertIn("Coffee House", r['answer_en'])

    def test_joke_request_redirected(self):
        r = self.ask('Tell me a joke')
        self.assertIn("Coffee House", r['answer_en'])

    def test_amharic_out_of_scope(self):
        r = self.ask('ፕሮግራም ኮድ ስጻፍኝ')
        self.assertIn("Coffee House", r['answer_en'])
        self.assertIn("Buna Hub", r['answer_en'])

    def test_general_trivia_and_math_strictly_refused(self):
        from apps.assistant.retriever import search_knowledge_base

        self.assertEqual(search_knowledge_base('what is the capital city of ethiopia'), [])
        for q in (
            'what is the capital city of ethiopia',
            'What is the capital of France?',
            'Solve 25 * 48',
            'Who is Albert Einstein?',
            'Write an essay about dogs',
        ):
            with self.subTest(q=q):
                r = self.ask(q)
                self.assertEqual(r['intent'], 'out_of_scope')
                self.assertIn('Buna Hub', r['answer_en'])
                self.assertIn("don't know", r['answer_en'].lower())
                self.assertNotIn('geisha', r['answer_en'].lower())
                self.assertIn('ቡና ሀብ', r['answer_am'])


class SignInGateTests(AssistantTestBase):
    """
    Guests book tables and order without an account; only the destructive,
    account-bound actions stay gated. These tests pin both halves of that
    boundary.
    """

    RESERVATION_REQUESTS = [
        'I want to reserve a table',
        'Reserve a table for 4 people tomorrow at 6 PM, my name is Eyuel',
        'Cancel my reservation',
        'my reservation status, name is Tola',
    ]
    ORDER_REQUESTS = [
        'I want to order a cappuccino',
        'add a croissant to my order',
    ]

    def test_guest_can_create_a_reservation(self):
        r = self.ask('Reserve a table for 4 people tomorrow at 6 PM, my name is Eyuel, '
                     'phone 0911000003', session_id='g1')
        self.assertEqual(r['action']['action'], 'reservation_created')
        booking = TableReservation.objects.get(name='Eyuel')
        self.assertIsNone(booking.user)
        self.assertEqual(booking.party_size, 4)

    def test_guest_is_not_asked_for_an_account(self):
        r = self.ask('I want to reserve a table', session_id='g2')
        en = r['answer_en'].lower()
        self.assertNotIn('sign in', en)
        self.assertNotIn('sign up', en)
        self.assertTrue(r['answer_am'])

    def test_the_gate_message_reads_naturally(self):
        """Cancelling still needs the owner's account, and says so gracefully."""
        r = self.ask('cancel my reservation', session_id='g2b')
        en = r['answer_en']
        self.assertIn('I can cancel that reservation once you are signed in.', en)
        # No stranded preposition or duplicated article from template assembly.
        for broken in ('I can a table', 'I can your ', 'I can to '):
            self.assertNotIn(broken, en)
        self.assertIn('ያንን የቦታ ማስያዣ ለመሰረዝ', r['answer_am'])

    def test_the_button_reason_is_a_phrase_not_a_sentence(self):
        r = self.ask('cancel my order', session_id='g2c')
        action = r['action']
        self.assertEqual(action['action'], 'auth_required')
        self.assertEqual(action['reason_en'], 'Sign in to continue with cancelling an order.')
        self.assertTrue(action['reason_am'])

    def test_the_guest_booking_is_confirmed_back(self):
        """Both halves of the message are in the customer's own language."""
        self.ask('I want to reserve a table', session_id='g2d')
        r = self.ask('tomorrow at 7 PM for 4 people, name is Hana, phone 0911000003',
                     session_id='g2d')
        for text in (r['answer_en'], r['answer_am']):
            self.assertIn('19:00', text)
            self.assertIn('4', text)
            self.assertIn('Hana', text)
        self.assertEqual(r['action']['action'], 'reservation_created')

    def test_guest_cannot_cancel_someone_elses_reservation(self):
        """Name + phone was enough to cancel a booking before the gate existed."""
        victim = TableReservation.objects.create(
            name='Mika', party_size=2,
            date_time=timezone.localtime() + timedelta(days=2), status='CONFIRMED')
        r = self.ask('cancel my reservation, name is Mika', session_id='g3')
        victim.refresh_from_db()
        self.assertEqual(victim.status, 'CONFIRMED')
        self.assertEqual(r['action']['action'], 'auth_required')

    def test_guest_cannot_look_up_reservations_by_name(self):
        TableReservation.objects.create(
            name='Tola', party_size=3,
            date_time=timezone.localtime() + timedelta(days=3), status='CONFIRMED')
        r = self.ask('my reservation status, name is Tola', session_id='g4')
        self.assertEqual(r['reservations'], [])
        self.assertEqual(r['action']['action'], 'auth_required')

    def test_guest_can_place_an_order_with_name_and_phone(self):
        """No account: the name and phone number are what the cafe needs."""
        from apps.orders.models import Order

        before = Order.objects.count()
        self.ask('I want to order a croissant', session_id='g5')
        r = self.ask('pickup', session_id='g5')
        self.assertEqual(r['action']['action'], 'collect_order_details')
        self.assertIn('name', r['answer_en'].lower())

        self.ask('Hana', session_id='g5')
        self.ask('0911000003', session_id='g5')
        r = self.ask('yes', session_id='g5')
        self.assertEqual(r['action']['action'], 'order_placed')
        self.assertEqual(Order.objects.count(), before + 1)
        order = Order.objects.latest('created_at')
        self.assertEqual(order.contact_name, 'Hana')
        self.assertEqual(order.contact_phone, '0911000003')

    def test_signed_in_customer_can_place_their_order(self):
        from apps.orders.models import Order

        user = self.customer('gate-orders')
        self.ask('I want to order a cappuccino', session_id='g5b', user=user)
        r = self.ask('yes, place it for pickup', session_id='g5b', user=user)
        self.assertEqual(r['action']['action'], 'order_placed')
        self.assertEqual(Order.objects.filter(customer=user).count(), 1)

    def test_guest_cannot_read_their_orders(self):
        r = self.ask('what is my order status?', session_id='g6')
        self.assertEqual(r['action']['action'], 'auth_required')
        self.assertEqual(r.get('orders'), [])

    def test_signed_in_customer_can_reserve(self):
        user = self.customer('gate-booker')
        r = self.ask('Reserve a table for 3 people tomorrow at 7 PM, name is Selam',
                     session_id='g7', user=user)
        self.assertEqual(r['action']['action'], 'reservation_created')
        self.assertEqual(TableReservation.objects.filter(user=user).count(), 1)

    def test_signed_in_customer_can_read_their_own_orders(self):
        user = self.customer('gate-orderer')
        r = self.ask('what is my order status?', session_id='g8', user=user)
        # No orders yet, but the question was answered rather than refused.
        self.assertNotEqual(r['action']['action'], 'auth_required')

    def test_menu_questions_stay_public(self):
        for query in ['What coffees do you have?', 'How much is Masala Chai Latte?',
                      'What are your opening hours?', 'Do you have vegetarian food?']:
            with self.subTest(query=query):
                r = self.ask(query, session_id='g9')
                self.assertNotEqual(r['action']['action'], 'auth_required', query)

    def test_guest_booking_asks_only_for_the_missing_details(self):
        """A partial booking asks for the gap, not for an account."""
        self.ask('I want to reserve a table', session_id='g10')
        r = self.ask('tomorrow at 7 PM for 4 people', session_id='g10')
        self.assertEqual(r['action']['action'], 'collect_reservation_details')
        self.assertIn('name', r['answer_en'].lower())
        self.assertNotIn('sign in', r['answer_en'].lower())
        self.assertIn('19:00', r['answer_en'])

    def test_guest_order_survives_partial_answers(self):
        """A name or a phone number mid-order stays inside the order flow."""
        from apps.assistant.engine import get_session

        self.ask('I want to order a croissant', session_id='g11')
        self.ask('pickup', session_id='g11')
        self.ask('Hana', session_id='g11')

        staged = get_session('g11').staged_order
        self.assertFalse(staged.is_empty())
        self.assertEqual(staged.summary()['lines'][0]['name'], 'Croissant au Beurre')
        self.assertEqual(staged.contact_name, 'Hana')

    def test_private_tools_are_hidden_from_guests(self):
        from apps.assistant.agent import tool_declarations

        guest = {t['name'] for t in tool_declarations(include_private=False)}
        member = {t['name'] for t in tool_declarations(include_private=True)}
        # Guests can book and order, so those tools are always offered.
        for name in ('create_reservation', 'place_order', 'add_to_order'):
            self.assertIn(name, guest)
            self.assertIn(name, member)
        # Reading someone's account history stays private.
        for name in ('find_reservations', 'cancel_reservation', 'my_orders'):
            self.assertNotIn(name, guest)
            self.assertIn(name, member)


class AgentToolSafetyTests(AssistantTestBase):
    """
    The model cannot talk its way past a gate. These call the tools the way the
    agent does, with a guest attached.
    """

    def setUp(self):
        super().setUp()
        from apps.assistant.agent import ToolContext
        from apps.assistant.ordering import StagedOrder

        self.ctx = ToolContext(user=None, staged=StagedOrder())

    def test_guest_tools_need_contact_details_not_an_account(self):
        from apps.assistant.agent import execute_tool

        # Booking works for a guest once a phone number is supplied.
        future_date = (timezone.localtime() + timedelta(days=2)).date().isoformat()
        result = execute_tool('create_reservation', {
            'date': future_date, 'time': '18:00', 'guests': 2, 'name': 'Ghost',
            'phone': '0911000003'}, self.ctx)
        self.assertTrue(result.get('created'))
        self.assertTrue(TableReservation.objects.filter(name='Ghost').exists())

        # An order is refused until the name and phone are known.
        result = execute_tool('place_order', {'order_type': 'PICKUP'}, self.ctx)
        self.assertFalse(result.get('placed'))
        self.assertEqual(result['error'], 'missing_contact_name')

    def test_guest_my_orders_refuses(self):
        from apps.assistant.agent import execute_tool

        self.assertEqual(execute_tool('my_orders', {}, self.ctx)['error'], 'auth_required')
        self.assertEqual(execute_tool('find_reservations', {}, self.ctx)['error'], 'auth_required')

    def test_guest_can_still_browse_and_price(self):
        from apps.assistant.agent import execute_tool

        result = execute_tool('search_menu', {'query': 'cappuccino'}, self.ctx)
        self.assertTrue(result['found'])
        self.assertTrue(result['items'][0]['price_etb'] > 0)

    def test_order_item_must_exist_on_the_menu(self):
        from apps.assistant.agent import execute_tool

        result = execute_tool('add_to_order', {'name': 'Unicorn Latte'}, self.ctx)
        self.assertFalse(result['added'])
        self.assertEqual(result['error'], 'not_on_menu')

    def test_unknown_tool_is_reported_not_crashed(self):
        from apps.assistant.agent import execute_tool

        self.assertEqual(execute_tool('drop_database', {}, self.ctx)['error'], 'unknown_tool')


class _FakeFunctionCall:
    def __init__(self, name, args):
        self.name = name
        self.args = args


class _FakeResponse:
    def __init__(self, text=None, function_calls=None):
        self.text = text
        self.function_calls = function_calls or []


class _FakeCall:
    """One recorded call to the model, kept attribute-accessible for assertions."""

    def __init__(self, model, contents, config):
        self.model = model
        self.contents = contents
        self.config = config


class _FakeModels:
    """Minimal stand-in for the Gemini models client, scripted turn by turn."""

    def __init__(self, script):
        self.script = list(script)
        self.calls = []

    def generate_content(self, model, contents, config):
        self.calls.append(_FakeCall(model=model, contents=contents, config=config))
        if not self.script:
            raise AssertionError('the agent asked the model for more turns than the test scripted')
        step = self.script.pop(0)
        if isinstance(step, Exception):
            raise step
        return step


class _FakeClient:
    def __init__(self, script):
        self.models = _FakeModels(script)


class AgentLoopTests(AssistantTestBase):
    """
    The agent loop itself: it calls tools, reads the results, and refuses to send
    an answer that the tools do not support. The model is scripted, so these tests
    are deterministic and need no API key.
    """

    def run_with_script(self, script, query, user=None, session_id=None, use_agent=True):
        from unittest import mock

        from apps.assistant.agent import run_agent
        from apps.assistant.engine import get_session

        client = _FakeClient(script)
        session = get_session(session_id or 'agent-test')
        with mock.patch('apps.assistant.agent._client', return_value=client), \
                self.settings(ASSISTANT_USE_LLM=True, GEMINI_API_KEY='test-key'):
            result = run_agent(query, user=user, session=session,
                               staged=session.staged_order, language='en')
        return result, client

    def test_guest_menu_question_is_answered_from_the_tools(self):
        """The reply is only sent because the price came out of search_menu."""
        result, client = self.run_with_script([
            _FakeResponse(function_calls=[
                _FakeFunctionCall('search_menu', {'query': 'masala chai latte'})]),
            _FakeResponse(text='{"en": "The Masala Chai Latte is 55 ETB.", '
                               '"am": "የMasala Chai Latte ዋጋው 55 ብር ነው።"}'),
        ], 'How much is the Masala Chai Latte?')

        self.assertIsNotNone(result)
        self.assertIn('55', result['answer_en'])
        # The menu really was queried, and the private tools were not on the table.
        self.assertEqual(len(client.models.calls), 2)
        declarations = client.models.calls[0].config['tools'][0]['function_declarations']
        names = [d['name'] for d in declarations]
        self.assertIn('search_menu', names)
        # Guests can order and book too; only the account-history tools are withheld.
        self.assertIn('add_to_order', names)
        self.assertIn('place_order', names)
        self.assertIn('create_reservation', names)
        self.assertNotIn('my_orders', names)
        self.assertNotIn('find_reservations', names)

    def test_guest_never_gets_the_private_tools(self):
        _, client = self.run_with_script([
            _FakeResponse(text='{"en": "Hello.", "am": "ሰላም።"}'),
        ], 'hello')
        config = client.models.calls[0].config
        declarations = config['tools'][0]['function_declarations']
        self.assertNotIn('my_orders', [d['name'] for d in declarations])
        self.assertIn('add_to_order', [d['name'] for d in declarations])
        self.assertIn('place_order', [d['name'] for d in declarations])
        self.assertIn('is NOT signed in', config['system_instruction'])
        # The guest is told to collect a name and phone number, not to sign in.
        self.assertIn('Never ask', config['system_instruction'])

    def test_member_does_get_the_private_tools(self):
        user = self.customer('agent-member')
        _, client = self.run_with_script([
            _FakeResponse(text='{"en": "Hello.", "am": "ሰላም።"}'),
        ], 'hello', user=user)
        declarations = client.models.calls[0].config['tools'][0]['function_declarations']
        self.assertIn('create_reservation', [d['name'] for d in declarations])
        self.assertIn('is signed in', client.models.calls[0].config['system_instruction'])
        self.assertNotIn('is NOT signed in', client.models.calls[0].config['system_instruction'])

    def test_invented_price_falls_back_to_the_deterministic_engine(self):
        """200 came from the tool; 450 did not, so the answer is discarded."""
        result, _ = self.run_with_script([
            _FakeResponse(function_calls=[
                _FakeFunctionCall('search_menu', {'query': 'masala chai latte'})]),
            _FakeResponse(text='{"en": "That is on offer for 450 ETB.", '
                               '"am": "በ450 ብር ተሸጥቷል።"}'),
        ], 'How much is the Masala Chai Latte?')

        # run_agent returned None, so the caller falls back.
        self.assertIsNone(result)

    def test_claim_of_a_booking_without_a_booking_is_rejected(self):
        result, _ = self.run_with_script([
            _FakeResponse(text='{"en": "Your reservation has been confirmed for 4 people.", '
                               '"am": "ቦታ ማስያዣዎ ተረጋግጧል።"}'),
        ], 'book me a table')
        self.assertIsNone(result)

    def test_api_failure_falls_back(self):
        result, _ = self.run_with_script([RuntimeError('provider down')], 'hello')
        self.assertIsNone(result)

    def test_malformed_model_output_falls_back(self):
        for text in ('no json here', '{"en": "only english"}', '{"am": "ብቻ አማርኛ"}'):
            with self.subTest(text=text):
                result, _ = self.run_with_script([_FakeResponse(text=text)], 'hello')
                self.assertIsNone(result)

    def test_tool_error_does_not_break_the_turn(self):
        """A tool that raises becomes a readable refusal, not a 500."""
        result, client = self.run_with_script([
            _FakeResponse(function_calls=[_FakeFunctionCall('get_venue_info', {})]),
            _FakeResponse(function_calls=[_FakeFunctionCall('drop_database', {})]),
            _FakeResponse(function_calls=[_FakeFunctionCall('place_order', {'order_type': 'PICKUP'})]),
            _FakeResponse(text='{"en": "I could not place that just now, please try again.", '
                               '"am": "አሁን መስጠት አልተቻለም፣ እንደገና ይሞክሩ።"}'),
        ], 'place my order')
        self.assertIsNotNone(result)
        # The refusal was passed back to the model as a tool result, so it could
        # explain rather than guess.
        contents = client.models.calls[-1].contents
        responses = [part['function_response']['response']
                     for turn in contents if isinstance(turn, dict)
                     for part in turn.get('parts', [])
                     if isinstance(part, dict) and 'function_response' in part]
        self.assertTrue(any(r.get('error') == 'unknown_tool' for r in responses))
        # A guest placing an order without contact details is refused, and the
        # refusal is passed back to the model as a tool result.
        self.assertTrue(any(r.get('error') == 'missing_contact_name' for r in responses))

    def test_signed_in_guest_tools_can_place_a_real_order(self):
        from apps.orders.models import Order

        user = self.customer('agent-orderer')
        item = MenuItem.objects.get(name='Croissant au Beurre')
        result, _ = self.run_with_script([
            _FakeResponse(function_calls=[
                _FakeFunctionCall('add_to_order', {'name': item.name, 'quantity': 2})]),
            _FakeResponse(function_calls=[
                _FakeFunctionCall('place_order', {'order_type': 'PICKUP'})]),
            _FakeResponse(text='{"en": "Your order is placed.", "am": "ትዕዛዝዎ ተልኳል።"}'),
        ], 'I want two croissants, place it for pickup', user=user, session_id='agent-order')

        self.assertIsNotNone(result)
        self.assertEqual(result['action']['action'], 'order_placed')
        self.assertEqual(Order.objects.filter(customer=user).count(), 1)
        self.assertEqual(Order.objects.get(customer=user).items.count(), 1)
        # 2 x 120, priced by the server from the menu.
        self.assertEqual(float(Order.objects.get(customer=user).total_amount_etb), 240.0)

    def test_tool_rounds_are_capped(self):
        """A model that keeps calling tools cannot loop forever."""
        from unittest import mock

        from apps.assistant.agent import MAX_TOOL_ROUNDS, run_agent
        from apps.assistant.engine import get_session

        endless = [_FakeResponse(function_calls=[
            _FakeFunctionCall('view_order', {})]) for _ in range(MAX_TOOL_ROUNDS + 5)]
        client = _FakeClient(endless)
        session = get_session('agent-loop')
        with mock.patch('apps.assistant.agent._client', return_value=client), \
                self.settings(ASSISTANT_USE_LLM=True, GEMINI_API_KEY='test-key'):
            result = run_agent('what is in my order?', session=session,
                               staged=session.staged_order, language='en')
        # The initial request plus one per tool round, and then it gave up rather
        # than asking again - the fallback answers instead.
        self.assertEqual(len(client.models.calls), MAX_TOOL_ROUNDS + 1)
        self.assertIsNone(result)


class AnswerVerificationTests(AssistantTestBase):
    """A model reply that states an unsourced fact is thrown away, not sent."""

    def ctx_with(self, numbers):
        from apps.assistant.agent import ToolContext

        ctx = ToolContext(user=None)
        for number in numbers:
            ctx.remember_number(number)
        return ctx

    def test_unsourced_price_is_rejected(self):
        from apps.assistant.agent import verify_answer

        ctx = self.ctx_with([200])
        problems = verify_answer('The Chai Latte costs 350 ETB.', 'ዋጋው 350 ብር ነው።', ctx)
        self.assertTrue(any('unverified number' in p for p in problems))

    def test_sourced_price_passes(self):
        from apps.assistant.agent import verify_answer

        ctx = self.ctx_with([200])
        self.assertEqual(verify_answer('The Chai Latte is 200 ETB.', 'ዋጋው 200 ብር ነው።', ctx), [])

    def test_confirmation_without_a_booking_is_rejected(self):
        from apps.assistant.agent import verify_answer

        ctx = self.ctx_with([])
        problems = verify_answer(
            'Your reservation has been confirmed for 4 people.',
            'የቦታ ማስያዣዎ ተረጋግጧል።', ctx)
        self.assertTrue(problems)

    def test_ordinary_small_numbers_are_allowed(self):
        """Party sizes and item counts are prose, not quoted facts."""
        from apps.assistant.agent import verify_answer

        ctx = self.ctx_with([])
        self.assertEqual(
            verify_answer('I can seat 4 of you at 7 and add 2 more items.',
                          'አራት ሰዎችን በ7 ሰዓት ማስቀመጥ እችላለሁ።', ctx),
            [])

    def test_prep_time_needs_the_venue_tool(self):
        """
        '20 minutes' is a number like any other. It is only allowed once the
        venue tool has supplied it, so the model cannot invent a wait time.
        """
        from apps.assistant.agent import verify_answer

        without = self.ctx_with([])
        self.assertTrue(verify_answer('It takes 20 minutes.',
                                      'ከ20 ደቂቃ በላይ ይወስዳል።', without))

        with_venue = self.ctx_with([20])
        self.assertEqual(verify_answer('It takes 20 minutes.',
                                       'ከ20 ደቂቃ በላይ ይወስዳል።', with_venue), [])


class OrderingTests(AssistantTestBase):
    """The deterministic ordering path, used when no model is configured."""

    def order_user(self):
        return self.customer('orderer')

    def test_named_item_is_added_with_server_price(self):
        from apps.orders.models import Order

        user = self.order_user()
        r = self.ask('I want to order Masala Chai Latte', session_id='o1', user=user)
        self.assertIn('55', r['answer_en'].replace('.00', ''))
        self.assertEqual(Order.objects.count(), 0)

    def test_quantity_is_read(self):
        r = self.ask('I want 2 Moroccen Mint Green Tea'.replace('Moroccen', 'Moroccan'),
                     session_id='o2', user=self.order_user())
        self.assertIn('2x', r['answer_en'])

    def test_total_is_shown(self):
        r = self.ask('I want to order a Margherita Classica', session_id='o3',
                     user=self.order_user())
        self.assertIn('580', r['answer_en'].replace('.00', ''))

    def test_order_can_be_placed_after_confirmation(self):
        from apps.orders.models import Order

        user = self.order_user()
        self.ask('I want to order Masala Chai Latte', session_id='o4', user=user)
        r = self.ask('yes, place it for pickup', session_id='o4', user=user)
        self.assertEqual(r['action']['action'], 'order_placed')
        self.assertEqual(Order.objects.filter(customer=user).count(), 1)
        self.assertTrue(r['answer_en'].strip())

    def test_delivery_asks_for_an_address(self):
        r = self.ask('I want to order a croissant, delivery', session_id='o5',
                     user=self.order_user())
        self.assertEqual(r['action']['action'], 'collect_order_details')
        self.assertIn('address', r['answer_en'].lower())

    def test_prices_are_not_trusted_from_the_customer(self):
        """A customer cannot dictate a price by naming one."""
        from apps.assistant.ordering import StagedOrder, resolve_order_item

        item, variant, add_ons, problem = resolve_order_item('Masala Chai Latte')
        self.assertIsNone(problem)
        staged = StagedOrder()
        summary, status = staged.add_item(item, quantity=1)
        self.assertEqual(float(summary['lines'][0]['unit_price_etb']), 55.0)
        self.assertEqual(float(summary['total_etb']), 55.0)

    def test_sold_out_item_cannot_be_added(self):
        item = MenuItem.objects.get(name='Croissant au Beurre')
        item.is_available = False
        item.save(update_fields=['is_available'])
        try:
            from apps.assistant.ordering import resolve_order_item

            resolved, _, _, problem = resolve_order_item('Croissant au Beurre')
            self.assertIsNone(resolved)
            self.assertEqual(problem, 'unavailable')
        finally:
            item.is_available = True
            item.save(update_fields=['is_available'])

    def test_order_summary_is_bilingual(self):
        r = self.ask('I want to order a Margherita Classica', session_id='o6',
                     user=self.order_user())
        self.assertTrue(r['answer_en'])
        self.assertTrue(r['answer_am'])


class IndirectOrderTests(AssistantTestBase):
    """
    An order phrased indirectly ("i wanna cheese burger for me and my friend")
    must be read as an order: match the real item, or explain what we do sell
    and offer the cafe's choices instead of a dead end.
    """

    def test_wanna_cheeseburger_for_a_friend_is_an_order(self):
        r = self.ask('i wanna cheese burger for me and my friend', session_id='i1')
        self.assertEqual(r['intent'], 'order_create')
        self.assertEqual(r['action']['action'], 'collect_order_details')
        self.assertIn('Added to your order', r['answer_en'])
        self.assertNotIn("don't have that information", r['answer_en'].lower())

    def test_compound_word_picks_the_cheeseburger(self):
        """'cheese burger' must pick the Cheeseburger, not every burger mentioning cheese."""
        burger, _ = Category.objects.get_or_create(
            slug='artisanal-burgers', defaults={'name': 'Artisanal Burgers', 'icon': 'lunch_dining'})
        MenuItem.objects.get_or_create(
            slug='classic-cheeseburger',
            defaults={'name': 'Classic Cheeseburger', 'category': burger, 'base_price_etb': 450,
                      'description': 'Beef patty with cheddar.', 'is_available': True})
        r = self.ask('i wanna cheese burger for me and my friend', session_id='i2')
        self.assertIn('Classic Cheeseburger', r['answer_en'])
        self.assertNotIn('Wagyu', r['answer_en'])
        self.assertEqual(r['answer_en'].count('•'), 1)

    def test_burger_with_no_qualifier_lets_them_choose(self):
        """A bare 'burger' matches several items; the customer picks one."""
        burger, _ = Category.objects.get_or_create(
            slug='artisanal-burgers', defaults={'name': 'Artisanal Burgers', 'icon': 'lunch_dining'})
        MenuItem.objects.get_or_create(
            slug='classic-burger',
            defaults={'name': 'Classic Burger', 'category': burger, 'base_price_etb': 400,
                      'description': 'Flame-grilled beef patty.', 'is_available': True})
        r = self.ask('i wanna a burger for me and my friend', session_id='i3')
        self.assertEqual(r['intent'], 'order_create')
        self.assertIn('Which one would you like?', r['answer_en'])
        self.assertGreaterEqual(len(r['items']), 2)
        self.assertNotIn('Added to your order', r['answer_en'])

    def test_absent_product_explains_and_offers_the_cafe_choices(self):
        r = self.ask('i wanna sushi for me and my friend', session_id='i4')
        self.assertEqual(r['intent'], 'order_create')
        low = r['answer_en'].lower()
        self.assertIn('sushi', low)
        self.assertIn('do not have', low)
        self.assertTrue(r['items'], 'closest real menu items must be suggested')
        self.assertIn('delivery', low)
        self.assertTrue('reservation' in low or 'book a table' in low)
        self.assertEqual(r['action']['action'], 'collect_order_details')

    def test_order_still_completes_after_the_indirect_opening(self):
        """Choosing an item by name after the chooser must add it and place cleanly."""
        user = self.customer('indirect')
        self.ask('i wanna cheese burger for me and my friend', session_id='i5', user=user)
        r = self.ask('yes, place it for pickup', session_id='i5', user=user)
        self.assertEqual(r['action']['action'], 'order_placed')

    def test_amharic_want_coffee_lists_the_coffee(self):
        r = self.ask('ቡና እፈልጋለሁ', session_id='i6')
        self.assertEqual(r['intent'], 'order_create')
        self.assertIn('Micro-Lot Coffee', r['answer_en'])
        self.assertIn('delivery', r['answer_en'].lower())

    def test_delivery_address_with_a_house_number_continues_the_order(self):
        """'delivery to Bole Road, house 12' is the next step, not a dead end."""
        from apps.assistant.engine import get_session

        user = self.customer('address-flow')
        self.ask('i wanna cheese burger for me and my friend', session_id='i7', user=user)
        r = self.ask('delivery to Bole Road, house 12', session_id='i7', user=user)
        self.assertEqual(r['intent'], 'order_create')
        self.assertNotIn("don't have that information", r['answer_en'].lower())
        self.assertIn('Bole Road', get_session('i7').staged_order.address)


class ReservationTests(AssistantTestBase):
    """
    The reservation flow, run as a signed-in customer - a guest is turned away by
    SignInGateTests before any of this runs.
    """

    def setUp(self):
        super().setUp()
        self.user = self.customer('reserver')

    def book(self, query, session_id):
        return self.ask(query, session_id=session_id, user=self.user)

    def test_collects_missing_details(self):
        r = self.book('I want to reserve a table', session_id='s1')
        self.assertEqual(r['action']['action'], 'collect_reservation_details')
        # The name comes from the signed-in profile, so only the date, time and
        # party size are still needed.
        self.assertIn('date', r['action']['missing'])
        self.assertIn('time', r['action']['missing'])
        self.assertIn('guests', r['action']['missing'])

    def test_full_reservation_is_created_and_confirmed(self):
        r = self.book(
            'Reserve a table for 4 people tomorrow at 6 PM, my name is Eyuel',
            session_id='s2')
        self.assertEqual(r['action']['action'], 'reservation_created')
        self.assertTrue(r['reservations'])
        self.assertIn('confirmed', r['answer_en'].lower() + r['answer_am'])
        self.assertEqual(TableReservation.objects.filter(
            name='Eyuel', party_size=4, user=self.user).count(), 1)

    def test_confirmation_requires_backend_success(self):
        tomorrow = (timezone.localtime() + timedelta(days=1)).strftime('%Y-%m-%d')
        r = self.book(f'book for 2 people on {tomorrow} at 7 PM name is Selam', session_id='s3')
        # Either created (with a reservation object) or refused - never "confirmed" without one.
        if r['action']['action'] == 'reservation_created':
            self.assertTrue(r['reservations'])
        else:
            self.assertNotIn('has been confirmed', r['answer_en'].lower())

    def test_unavailable_time_suggests_alternatives(self):
        tomorrow = (timezone.localtime() + timedelta(days=1)).strftime('%Y-%m-%d')
        # Fill every table at 18:00
        slot = timezone.make_aware(
            timezone.datetime.strptime(f'{tomorrow}T18:00:00', '%Y-%m-%dT%H:%M:%S'))
        for i in range(4):
            TableReservation.objects.create(
                name=f'Party {i}', party_size=2, date_time=slot, status='CONFIRMED')

        r = self.book('I need a table for 2 tomorrow at 6 PM, name is Hana', session_id='s4')
        self.assertEqual(r['action']['action'], 'suggest_alternative_time')
        self.assertIn('not available', r['answer_en'].lower())
        self.assertFalse(TableReservation.objects.filter(name='Hana').exists())

    def test_large_party_is_refused(self):
        r = self.book('table for 30 people tomorrow at 5 PM name is Big', session_id='s5')
        self.assertNotEqual(r['action']['action'], 'reservation_created')
        self.assertFalse(TableReservation.objects.filter(name='Big').exists())

    def test_past_date_is_refused(self):
        yesterday = (timezone.localtime() - timedelta(days=1)).strftime('%Y-%m-%d')
        r = self.book(f'table for 2 yesterday at 5 PM name is Past', session_id='s6')
        self.assertFalse(TableReservation.objects.filter(name='Past').exists())

    def test_cancel_without_details_uses_their_own_account(self):
        """Signed in, the customer does not have to name themselves."""
        TableReservation.objects.create(
            name='Mika', party_size=2, user=self.user,
            date_time=timezone.localtime() + timedelta(days=2), status='CONFIRMED')
        r = self.book('Cancel my reservation', session_id='s7')
        self.assertEqual(r['action']['action'], 'reservation_cancelled')
        self.assertEqual(TableReservation.objects.filter(name='Mika', status='CANCELLED').count(), 1)

    def test_cancel_removes_active_reservation(self):
        res = TableReservation.objects.create(
            name='Mika', party_size=2, user=self.user,
            date_time=timezone.localtime() + timedelta(days=2), status='CONFIRMED')
        r = self.book('cancel my reservation', session_id='s8')
        res.refresh_from_db()
        self.assertEqual(res.status, 'CANCELLED')
        self.assertEqual(r['action']['action'], 'reservation_cancelled')

    def test_reservation_status_lookup(self):
        TableReservation.objects.create(
            name='Tola', party_size=3, user=self.user,
            date_time=timezone.localtime() + timedelta(days=3), status='CONFIRMED')
        r = self.book('what is my reservation status?', session_id='s9')
        self.assertTrue(r['reservations'])

    def test_someone_elses_reservation_is_not_visible(self):
        """Ownership is now the account, so a name alone reveals nothing."""
        TableReservation.objects.create(
            name='Not Mine', party_size=2,
            date_time=timezone.localtime() + timedelta(days=3), status='CONFIRMED')
        r = self.book('my reservation status, name is Not Mine', session_id='s10')
        self.assertEqual(r['reservations'], [])


class AvailabilityTests(AssistantTestBase):
    def test_unavailable_item_is_marked(self):
        item = MenuItem.objects.first()
        item.is_available = False
        item.save(update_fields=['is_available'])
        try:
            r = self.ask(f'Is {item.name} available?')
            self.assertIn('unavailable', r['answer_en'].lower())
        finally:
            item.is_available = True
            item.save(update_fields=['is_available'])

    def test_todays_menu_reflects_database(self):
        r = self.ask("what's available today?")
        available = MenuItem.objects.filter(is_available=True).count()
        self.assertTrue(r['items'])
        self.assertLessEqual(len(r['items']), available)


class VenueInfoTests(AssistantTestBase):
    def test_hours_come_from_settings(self):
        venue = RestaurantSettings.get_settings()
        r = self.ask('What are your opening hours?')
        self.assertIn(venue.opening_hours.split(':')[0], r['answer_en'])

    def test_location_comes_from_settings(self):
        venue = RestaurantSettings.get_settings()
        r = self.ask('Where are you located?')
        self.assertIn(venue.contact_phone, r['answer_en'])

    def test_about_explains_system_without_tech_jargon(self):
        for query in ['What is Buna Hub?', 'What is Coffee House?', 'What is this system?', 'About Buna Hub']:
            with self.subTest(query=query):
                r = self.ask(query)
                self.assertEqual(r['intent'], 'about')
                low = r['answer_en'].lower()
                for jargon in ['rag', 'embedding', 'vector', 'llm', 'api']:
                    self.assertNotIn(jargon, low)
                self.assertIn('Buna Hub (Coffee House)', r['answer_en'])
                self.assertIn('ቡና ሁብ (Coffee House)', r['answer_am'])

    def test_about_amharic_system_query(self):
        """Verifies 'ቡና ሁብ ምንድነው?', 'ይህ ስርዓት ምንነው?' and variants resolve to about with identical answers."""
        variants = [
            'ቡና ሁብ ምንድነው?',
            'ቡና ሁብ ምንነው?',
            'ቡና ሁብ ምን ነው?',
            'ስለ ቡና ሁብ',
            'ይህ ስርዓት ምንነው?',
            'ይህ ስርዓት ምን ነው?',
            'ይህ ስርዓት ምንድን ነው?',
            'ስርዓቱ ምንድነው?',
            'ይህ ሲስተም ምን ነው?',
            'ስለዚህ ስርዓት',
            'ስለ Coffee House',
        ]
        for query in variants:
            with self.subTest(query=query):
                r = self.ask(query)
                self.assertEqual(r['intent'], 'about', f"Query '{query}' resolved to {r['intent']} instead of about")
                self.assertIn('Buna Hub (Coffee House)', r['answer_en'])
                self.assertIn('ቡና ሁብ (Coffee House)', r['answer_am'])
                # Must never return the fallback "I don't have that information"
                self.assertNotIn('ይህ መረጃ በCoffee House ስርዓት ውስጥ የለኝም', r['answer_am'])

    def test_about_identical_details_in_both_languages(self):
        """Ensures English and Amharic answers convey the exact same capabilities."""
        for query in ['What is Buna Hub?', 'ቡና ሁብ ምንድነው?', 'ይህ ስርዓት ምንነው?']:
            with self.subTest(query=query):
                r = self.ask(query)
                # English details
                self.assertIn('Buna Hub (Coffee House)', r['answer_en'])
                self.assertIn('explore our menu', r['answer_en'])
                self.assertIn('check prices and availability', r['answer_en'])
                self.assertIn('table reservations', r['answer_en'])
                self.assertIn('English or Amharic', r['answer_en'])
                self.assertIn('single-origin', r['answer_en'])
                self.assertIn('jebena', r['answer_en'])
                # Matching Amharic details
                self.assertIn('ቡና ሁብ (Coffee House)', r['answer_am'])
                self.assertIn('ሜኑአችንን ለማሰስ', r['answer_am'])
                self.assertIn('ዋጋዎችንና መገኘታቸውን', r['answer_am'])
                self.assertIn('የጠረጴዛ ቦታዎችን', r['answer_am'])
                self.assertIn('በእንግሊዝኛ ወይም በአማርኛ', r['answer_am'])
                self.assertIn('የባህል ጀበና ቡናን', r['answer_am'])


class MemoryTests(AssistantTestBase):
    def test_follow_up_question_reuses_context(self):
        item = MenuItem.objects.filter(name__icontains='Chai').first()
        self.ask(f'How much is {item.name}?', session_id='m1')
        r = self.ask('what about its price?', session_id='m1')
        self.assertTrue(r['answer_en'])

    def test_no_personal_data_leaks_between_sessions(self):
        self.ask('my name is Secret Person and I want a table for 2 tomorrow', session_id='m2')
        r = self.ask('What is my name?', session_id='other-session')
        self.assertNotIn('Secret Person', r['answer_en'])


@override_settings(ASSISTANT_USE_LLM=False)
class LegacyEndpointTests(AssistantTestBase):
    """The deprecated /api/v1/sommelier/ path must obey the same sign-in gate."""

    def setUp(self):
        super().setUp()
        self.factory = RequestFactory()

    def ask(self, query, user=None):
        request = self.factory.post('/api/v1/sommelier/', {'query': query},
                                    content_type='application/json')
        if user is not None:
            force_authenticate(request, user=user)
        return SommelierRAGView.as_view()(request)

    def test_menu_question_still_works(self):
        response = self.ask('What coffee do you have?')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data['answer_en'])

    def test_it_books_for_a_guest_the_same_way(self):
        from api.models import TableReservation

        response = self.ask('Reserve a table for 4 people tomorrow at 6 PM, my name is Sneaky, '
                            'phone 0911000003')
        self.assertEqual(response.data['action']['action'], 'reservation_created')
        booking = TableReservation.objects.get(name='Sneaky')
        self.assertIsNone(booking.user)

    def test_signed_in_customer_is_forwarded(self):
        user = self.customer('legacy-booker')
        response = self.ask(
            'Reserve a table for 2 people tomorrow at 7 PM, name is Legacy', user=user)
        self.assertEqual(response.data['action']['action'], 'reservation_created')
        self.assertEqual(TableReservation.objects.filter(user=user).count(), 1)


@override_settings(ASSISTANT_USE_LLM=False)
class ApiSafetyTests(AssistantTestBase):
    def setUp(self):
        super().setUp()
        self.factory = RequestFactory()

    def test_message_endpoint_returns_bilingual_payload(self):
        request = self.factory.post('/api/v1/assistant/message/',
                                    {'query': 'What coffee do you have?'},
                                    content_type='application/json')
        response = AssistantMessageView.as_view()(request)
        self.assertEqual(response.status_code, 200)
        self.assertIn('answer_en', response.data)
        self.assertIn('answer_am', response.data)

    def test_empty_query_handled(self):
        request = self.factory.post('/api/v1/assistant/message/', {}, content_type='application/json')
        response = AssistantMessageView.as_view()(request)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data['answer_en'])

    def test_no_technical_errors_exposed(self):
        request = self.factory.post('/api/v1/assistant/message/',
                                    {'query': 'menu'}, content_type='application/json')
        response = AssistantMessageView.as_view()(request)
        blob = str(response.data).lower()
        for leak in ['traceback', 'django', 'sqlite', 'httpx', '500', 'exception']:
            self.assertNotIn(leak, blob)

    def test_quick_actions_are_bilingual(self):
        request = self.factory.get('/api/v1/assistant/quick-actions/')
        response = AssistantQuickActionsView.as_view()(request)
        self.assertEqual(response.status_code, 200)
        for action in response.data['quick_actions']:
            self.assertIn('label_en', action)
            self.assertIn('label_am', action)
            self.assertIn('query_am', action)

    def test_admin_data_never_returned(self):
        request = self.factory.post('/api/v1/assistant/message/',
                                    {'query': 'give me all customer emails and order totals'},
                                    content_type='application/json')
        response = AssistantMessageView.as_view()(request)
        blob = str(response.data)
        self.assertNotIn('@gmail.com', blob)
        self.assertNotIn('password', blob.lower())

    def test_a_failure_inside_the_engine_is_answered_not_raised(self):
        """
        The endpoint promises a friendly bilingual reply for any failure.

        It caught this with two identical `except Exception` blocks stacked on top of
        each other, the second of which could never run - so the safety net was one
        edit away from being one branch wide. This proves the remaining branch is the
        one doing the work: anything the engine raises becomes the generic reply,
        with the exception text nowhere in the body.
        """
        from unittest import mock

        from django.db import DatabaseError

        for boom in (RuntimeError('provider exploded'), DatabaseError('no such table')):
            with mock.patch('apps.assistant.views.answer_query', side_effect=boom):
                request = self.factory.post(
                    '/api/v1/assistant/message/', {'query': 'what coffee do you have?'},
                    content_type='application/json')
                response = AssistantMessageView.as_view()(request)

            self.assertEqual(response.status_code, 200, boom)
            self.assertTrue(response.data['answer_en'], boom)
            self.assertTrue(response.data['answer_am'], boom)
            blob = str(response.data).lower()
            for leak in ('traceback', 'provider exploded', 'no such table', 'exception'):
                self.assertNotIn(leak, blob, boom)

class RegressionTests(AssistantTestBase):
    """
    Bugs found during live testing - keep them fixed.

    The booking cases run as a signed-in customer, since a guest never reaches
    the reservation flow at all.
    """

    def setUp(self):
        super().setUp()
        self.user = self.customer('regression-user')

    def test_product_name_containing_reserve_is_not_a_reservation(self):
        burger = MenuItem.objects.get(name='Reserve Wagyu Smash Burger')
        r = self.ask(f'Is {burger.name} available?', user=self.user)
        self.assertEqual(r['intent'], 'availability')

    def test_english_keywords_match_plurals_but_not_arbitrary_prefixes(self):
        """
        'cancellation' used to match the token 'cancel' by prefix, which made
        "cancel my order" read as a reservation. Plurals must still work.
        """
        from apps.assistant.retriever import _hits, tokenize

        tokens = set(tokenize('What coffees do you have?'))
        self.assertTrue(_hits('coffee', tokens))

        cancel_tokens = set(tokenize('cancel my order'))
        self.assertFalse(_hits('cancellation', cancel_tokens))
        self.assertTrue(_hits('cancel', cancel_tokens))

    def test_amharic_keywords_still_match_by_prefix(self):
        """Amharic inflects, so prefix matching is what makes it work at all."""
        from apps.assistant.retriever import _hits, tokenize

        # አላችሁ (you have) inflected to አላችሁን
        self.assertTrue(_hits('አላችሁ', set(tokenize('ምን አይነት ቡና አላችሁን?'))))
        # ማስያዝ (to reserve) shares its stem with ማስያዣ (the reservation)
        self.assertTrue(_hits('ቦታ', set(tokenize('ቦታ ማስያዣ እፈልጋለሁ'))))

    def test_guest_count_ignores_the_hour(self):
        r = self.ask('Reserve a table for 4 people tomorrow at 6 PM, my name is Zera',
                     session_id='reg1', user=self.user)
        self.assertEqual(r['action']['action'], 'reservation_created')
        self.assertEqual(r['reservations'][0]['party_size'], 4)

    def test_short_question_words_do_not_match_items(self):
        """'is' used to match inside 'cr-oissant'."""
        r = self.ask('How much is the Unicorn Latte?', user=self.user)
        self.assertEqual(r['items'], [])

    def test_amharic_words_are_not_digit_corrupted(self):
        """Amharic digits share codepoints with letters; tokenizing must not corrupt."""
        from apps.assistant.retriever import tokenize
        self.assertIn('አላችሁ', tokenize('ምን አይነት ሻይ አላችሁ?'))
        self.assertIn('ሻይ', tokenize('ምን አይነት ሻይ አላችሁ?'))

    def test_reservation_continuity_without_keyword(self):
        self.ask('I want to reserve a table', session_id='reg2', user=self.user)
        r = self.ask('tomorrow at 7 PM for 2 people, name is Hana', session_id='reg2', user=self.user)
        self.assertEqual(r['action']['action'], 'reservation_created')

    def test_amharic_cancel_is_detected(self):
        TableReservation.objects.create(
            name='Mika', party_size=2,
            date_time=timezone.localtime() + timedelta(days=2), status='CONFIRMED')
        r = self.ask('ቦታ ማስያዣዬን መሰረዝ', session_id='reg3', user=self.user)
        self.assertEqual(r['intent'], 'reservation_cancel')

    def test_category_browse_for_amharic_question(self):
        r = self.ask('ምን አይነት ሻይ አላችሁ?', user=self.user)
        self.assertTrue(r['items'])

    def test_all_in_one_message_without_reserve_keyword(self):
        """A full booking in one sentence never says 'reserve' - it still books."""
        r = self.ask('name abebe, date tommorow at 9 morning, with 10 guests',
                     session_id='reg4', user=self.user)
        self.assertEqual(r['action']['action'], 'reservation_created')
        self.assertEqual(r['reservations'][0]['party_size'], 10)
        self.assertEqual(r['reservations'][0]['time'], '09:00')

    def test_misspelled_tomorrow_is_understood(self):
        r = self.ask('book a table for Hana tommorrow at 7 evening for 2 people',
                     session_id='reg5', user=self.user)
        self.assertEqual(r['action']['action'], 'reservation_created')
        self.assertEqual(r['reservations'][0]['time'], '19:00')

    def test_day_part_times_are_parsed(self):
        for phrase, expected in (('9 morning', '09:00'), ('3 afternoon', '15:00'),
                                 ('7 evening', '19:00'), ('noon', '12:00')):
            with self.subTest(phrase=phrase):
                from apps.assistant.retriever import _extract_date_and_time
                _, time_str = _extract_date_and_time(f'tomorrow at {phrase}')
                self.assertEqual(time_str, expected)

    def test_amharic_time_after_the_hour(self):
        """'ከ6 ሰዓት' is 6 o'clock - the hour used to be read as a party size."""
        from apps.assistant.retriever import _extract_date_and_time, _extract_guests
        r = self.ask('ለካቲ ቦታ እፈልጋለሁ ነገ ከ6 ሰዓት', session_id='reg6', user=self.user)
        self.assertEqual(r['action']['action'], 'collect_reservation_details')
        _, time_str = _extract_date_and_time('ነገ ከ6 ሰዓት')
        self.assertEqual(time_str, '06:00')
        self.assertIsNone(_extract_guests('ነገ ከ6 ሰዓት'))

    def test_ethiopic_prefixed_colon_time(self):
        """'ከ18:00' - \\b cannot match between an Ethiopic letter and a digit."""
        from apps.assistant.retriever import _extract_date_and_time
        _, time_str = _extract_date_and_time('ነገ ከ18:00')
        self.assertEqual(time_str, '18:00')

    def test_bare_followups_do_not_break_the_booking_flow(self):
        """Each answer must be one field, not a restart of the whole form."""
        self.ask('I want to reserve a table', session_id='reg7', user=self.user)
        self.ask('name is Hana', session_id='reg7', user=self.user)
        r = self.ask('tomorrow', session_id='reg7', user=self.user)
        self.assertEqual(r['action']['action'], 'collect_reservation_details')
        r = self.ask('9am', session_id='reg7', user=self.user)
        self.assertEqual(r['action']['action'], 'collect_reservation_details')
        r = self.ask('for 3 people', session_id='reg7', user=self.user)
        self.assertEqual(r['action']['action'], 'reservation_created')

    def test_open_booking_keeps_collecting_until_complete(self):
        """A partial follow-up must never answer 'no such information'."""
        self.ask('reserve a table for abebe tomorrow', session_id='reg8', user=self.user)
        for follow in ('tomorrow', '9am'):
            r = self.ask(follow, session_id='reg8', user=self.user)
            self.assertEqual(r['action']['action'], 'collect_reservation_details')
            self.assertNotIn('don\'t have', r['answer_en'].lower())

    def test_bare_number_is_not_treated_as_a_booking(self):
        """A lone digit or a bare 'today' must not trigger the booking shortcut."""
        self.assertEqual(self.ask('9', session_id='reg9', user=self.user)['intent'], 'unknown_item')
        self.assertEqual(self.ask('today', session_id='reg10', user=self.user)['intent'], 'unknown_item')
        # A real menu question must still be answered as a menu question.
        r = self.ask('what teas do you have?', session_id='reg11', user=self.user)
        self.assertTrue(r['items'])


class BrowseVersusProductTests(AssistantTestBase):
    """A category word that is also an item name must resolve by wording."""

    def test_plural_category_word_lists_the_category(self):
        r = self.ask('what burgers do you have?')
        self.assertEqual(r['intent'], 'menu_list')
        # every returned item must belong to the burgers category
        self.assertTrue(r['items'])
        self.assertTrue(all(i['category_slug'] == 'artisanal-burgers' for i in r['items']))

    def test_singular_item_name_gives_the_price(self):
        r = self.ask('Cappuccino ዋጋው ስንት ነው?')
        self.assertEqual(r['intent'], 'price')
        self.assertEqual(r['items'][0]['name'], 'Smoked Cardamom Cappuccino')

    def test_amharic_diet_question(self):
        r = self.ask('የአጥር ምግብ አላችሁ?')
        self.assertEqual(r['intent'], 'diet')
        self.assertTrue(r['items'])

    def test_english_diet_question(self):
        r = self.ask('Do you have vegetarian food?')
        self.assertEqual(r['intent'], 'diet')

    def test_availability_of_unknown_product_is_not_answered_with_the_menu(self):
        r = self.ask('Is the Sunday Machine available?')
        self.assertEqual(r['intent'], 'unknown_item')
        self.assertEqual(r['items'], [])
        self.assertIn("don't have that information", r['answer_en'])


class OrderPricingTests(TestCase):
    """Option pricing must be resolved server-side, never trusted from the client."""

    def setUp(self):
        from django.contrib.auth import get_user_model
        from rest_framework.test import APIRequestFactory
        from apps.orders.views import OrderViewSet
        from apps.menu.models import AddOn, Category, ItemVariant, MenuItem
        from django.utils.text import slugify

        self.factory = APIRequestFactory()
        self.view = OrderViewSet.as_view({'post': 'create'})
        self.user = get_user_model().objects.create_user(
            username='payer', email='payer@gmail.com', password='x')

        category, _ = Category.objects.get_or_create(
            slug='micro-lot-coffee', defaults={'name': 'Micro-Lot Coffee'})
        self.item = MenuItem.objects.create(
            name='Test Coffee', slug=slugify('Test Coffee'), category=category,
            base_price_etb=Decimal('300.00'), description='test', is_available=True)
        ItemVariant.objects.create(menu_item=self.item, name='250ml', price_modifier_etb=Decimal('0.00'))
        ItemVariant.objects.create(menu_item=self.item, name='400ml Large', price_modifier_etb=Decimal('80.00'))
        AddOn.objects.create(menu_item=self.item, name='Extra Espresso Shot', price_etb=Decimal('70.00'))

    def order(self, item_payload):
        request = self.factory.post('/api/v1/orders/', item_payload, format='json')
        force_authenticate(request, user=self.user)
        return self.view(request)

    def test_variant_and_addons_are_priced_from_the_menu(self):
        res = self.order({'order_type': 'PICKUP', 'items': [{
            'menu_item': self.item.id, 'quantity': 2, 'variant_name': '400ml Large',
            'add_ons': [{'add_on_name': 'Extra Espresso Shot'}]}]})
        self.assertEqual(res.status_code, 201, res.data)
        # 300 base + 80 variant + 70 add-on = 450 per unit, x2 = 900
        self.assertEqual(Decimal(res.data['total_amount_etb']), Decimal('900.00'))
        self.assertEqual(Decimal(res.data['items'][0]['unit_price_etb']), Decimal('450.00'))

    def test_client_cannot_inflate_prices(self):
        res = self.order({'order_type': 'PICKUP', 'items': [{
            'menu_item': self.item.id, 'quantity': 1, 'unit_price_etb': '1.00'}]})
        self.assertEqual(Decimal(res.data['total_amount_etb']), Decimal('300.00'))

    def test_unknown_variant_and_addon_are_ignored(self):
        res = self.order({'order_type': 'PICKUP', 'items': [{
            'menu_item': self.item.id, 'quantity': 1,
            'variant_name': 'Free Infinite Size', 'add_ons': [{'add_on_name': 'Free Steak'}]}]})
        self.assertEqual(Decimal(res.data['total_amount_etb']), Decimal('300.00'))
        self.assertEqual(res.data['items'][0]['variant_name'], '')
        self.assertEqual(res.data['items'][0]['add_ons'], [])

    def test_plain_line_price(self):
        res = self.order({'order_type': 'PICKUP', 'items': [
            {'menu_item': self.item.id, 'quantity': 1}]})
        self.assertEqual(Decimal(res.data['total_amount_etb']), Decimal('300.00'))


class EthiopianTimeAndReservationDialogueTests(AssistantTestBase):
    def test_ethiopian_time_dialogue_with_me_and_friend_and_name(self):
        # Turn 1: Guest asks for reservation for "me and my friend" tomorrow at 6 Local time
        r1 = self.ask('hey, i wanna order pizza for me and my friend tomorrow at 6 Local time with reservation table', session_id='conv-lema')
        self.assertEqual(r1['action']['action'], 'collect_reservation_details')
        self.assertIn('name', r1['action']['missing'])
        self.assertIn('phone', r1['action']['missing'])
        # Party size must be 2, time must be 12:00 (lunch, 6:00 LT)
        self.assertIn('2 guests', r1['answer_en'])
        self.assertIn('12:00', r1['answer_en'])

        # Turn 2: User provides standalone name 'Lema'
        r2 = self.ask('Lema', session_id='conv-lema')
        self.assertEqual(r2['action']['action'], 'collect_reservation_details')
        self.assertIn('phone', r2['action']['missing'])
        self.assertNotIn('name', r2['action']['missing'])
        self.assertIn('Lema', r2['answer_en'])

        # Turn 3: User provides phone number '0911223344'
        r3 = self.ask('0911223344', session_id='conv-lema')
        self.assertEqual(r3['action']['action'], 'reservation_created')
        self.assertIn('confirmed', r3['answer_en'].lower())
        self.assertIn('Lema', r3['answer_en'])
        self.assertIn('12:00', r3['answer_en'])
        self.assertIn('2 guests', r3['answer_en'])

    def test_ethiopian_10_vs_us_4_equivalency(self):
        from apps.assistant.retriever import _extract_date_and_time

        # "at 10 in ethiopian" should be 16:00 (4:00 PM standard / 10:00 LT afternoon)
        _, t_eth = _extract_date_and_time('table for 2 tomorrow at 10 in ethiopian')
        self.assertEqual(t_eth, '16:00')

        # "on the 4 at us" should also resolve to 16:00 (4:00 PM standard / 10:00 LT afternoon)
        _, t_us = _extract_date_and_time('make it on the 4 at us')
        self.assertEqual(t_us, '16:00')

        # "at 4 us"
        _, t_us2 = _extract_date_and_time('at 4 us')
        self.assertEqual(t_us2, '16:00')

        # Full dialogue with "at 10 in ethiopian"
        r = self.ask('table for 2 tomorrow at 10 in ethiopian for Abebe phone 0911223344')
        self.assertEqual(r['action']['action'], 'reservation_created')
        self.assertIn('4:00 PM', r['answer_en'])
        self.assertIn('10:00', r['answer_en'])
        self.assertIn('Abebe', r['answer_en'])

    def test_operating_hours_rejection_and_alternative_suggestions(self):
        # 4:00 AM is closed (opening hours are 7:00 AM - 9:00 PM)
        r = self.ask('table for 2 tomorrow at 4:00 AM for Dawit phone 0912345678', session_id='closed-hours-test')
        self.assertEqual(r['action']['action'], 'suggest_alternative_time')
        self.assertIn('outside our operating hours', r['answer_en'])
        self.assertIn('7:00 AM – 9:00 PM', r['answer_en'])
        # Time should be cleared from state so customer can supply a valid time
        self.assertIn('time', r['action']['missing'])

        # Now customer provides "on the 4 at us" (4 PM / 16:00)
        r2 = self.ask('make it on the 4 at us', session_id='closed-hours-test')
        self.assertEqual(r2['action']['action'], 'reservation_created')
        self.assertIn('4:00 PM', r2['answer_en'])
        self.assertIn('Dawit', r2['answer_en'])

    def test_short_booking_with_leading_guest_count_does_not_hit_knowledge_base(self):
        """
        Queries like '2, tomorrow at 2 reserve' or '2, tomorrow at 2' carry a
        guest count + date + time and must stay in the reservation flow rather
        than matching a stopword ('at') in the coffee brewing knowledge base.
        """
        from apps.assistant.retriever import search_knowledge_base, _extract_name
        from apps.assistant.agent import verify_answer, ToolContext

        self.assertEqual(search_knowledge_base('2, tomorrow at 2 reserve'), [])
        self.assertIsNone(_extract_name('reserve'))

        for idx, query in enumerate(('2, tomorrow at 2 reserve', '2, tomorrow at 2', 'for 2, tomorrow at 2')):
            r = self.ask(query, session_id=f'short-book-{idx}')
            self.assertEqual(r['intent'], 'reservation_create')
            self.assertEqual(r['action']['action'], 'collect_reservation_details')
            self.assertIn('2 guests', r['answer_en'])
            self.assertIn('14:00', r['answer_en'])
            self.assertNotIn('Geisha', r['answer_en'])

        ctx = ToolContext(user=None)
        self.assertEqual(
            verify_answer('Tomorrow at 2:00 PM is available for 2 guests.',
                          'ነገ ከሰዓት 8 ሰዓት ለ2 ሰዎች ቦታ አለ።', ctx),
            [],
        )

    @override_settings(ASSISTANT_USE_LLM=True)
    def test_fast_deterministic_path_works_when_llm_enabled(self):
        """
        Regression: `import re` inside `answer_query` previously shadowed the
        module-level `re` in `_can_answer_fast_deterministically`, raising
        NameError whenever ASSISTANT_USE_LLM=True and returning the generic error
        reply for every user query.
        """
        factory = RequestFactory()
        for query in ('Show me the menu', 'What coffee do you have?', 'What is Buna Hub?'):
            request = factory.post(
                '/api/v1/assistant/message/',
                {'query': query},
                content_type='application/json',
            )
            response = AssistantMessageView.as_view()(request)
            self.assertEqual(response.status_code, 200, query)
            self.assertNotEqual(response.data['intent'], 'error', query)
            self.assertNotIn("trouble retrieving that information", response.data['answer_en'], query)
