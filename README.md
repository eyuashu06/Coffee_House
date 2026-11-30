# ☕ Buna Hub (Artisanal Reserve) — Full-Stack Food & Coffee Ordering Platform

A modern, production-ready coffee house and food ordering web application engineered for Ethiopian and international customers. The platform delivers an omnichannel ordering experience with store pickup, zone-based delivery across Addis Ababa, dine-in table reservations, 6-digit phone SMS OTP verification, integrated Ethiopian payment methods, live order tracking, an AI coffee concierge, and an administrative/staff management system.

---

## 🏗️ Architecture & How It Was Built

Buna Hub is architected as a decoupled, multi-tier system with a modern Next.js client, a high-throughput Django REST backend, relational data persistence, and external payment/SMS gateways:

```
┌───────────────────────────────────────────────────────────┐
│                    Customer & Staff UIs                   │
│   Next.js 14 (App Router) · React · Tailwind CSS · TS     │
└─────────────────────────────┬─────────────────────────────┘
                              │ HTTP / JSON (httpOnly JWT Cookies)
┌─────────────────────────────▼─────────────────────────────┐
│                      Backend REST API                     │
│         Django 5 · Django REST Framework · SimpleJWT      │
├──────────────────────┬──────────────────────┬─────────────┤
│   SMS OTP Gateway    │    Payment Engines   │  Gemini AI  │
│  eSMS Africa/TextBee │ Chapa & Mobile Money │ Buna Bot LLM│
└──────────────────────┴──────────────────────┴─────────────┘
                              │
┌─────────────────────────────▼─────────────────────────────┐
│                    Relational Database                    │
│             MySQL 8.0 / SQLite (Django ORM)               │
└───────────────────────────────────────────────────────────┘
```

### 💻 Technologies & Frameworks Used

#### **Frontend**
- **Framework**: [Next.js 14](https://nextjs.org/) (App Router, Server & Client Components, Route Handlers).
- **Language**: [TypeScript 5](https://www.typescriptlang.org/) for end-to-end type safety.
- **Styling**: [Tailwind CSS](https://tailwindcss.com/) with CSS variables supporting Light and Dark modes.
- **Typography & Icons**: Playfair Display (editorial headings), Manrope (clean body), Phosphor Icons, and Google Material Symbols.
- **State & Contexts**: React Context API (`AuthContext`, `CafeContext`, `LanguageContext`) with session storage synchronizers and body scroll locks for modals.

#### **Backend & APIs**
- **Framework**: [Django 5](https://www.djangoproject.com/) & [Django REST Framework (DRF)](https://www.django-rest-framework.org/).
- **Language**: Python 3.12.
- **Authentication**: `djangorestframework-simplejwt` issuing JSON Web Tokens over secure, `httpOnly`, `SameSite=Lax` cookies with automatic silent refresh.
- **API Documentation**: `drf-spectacular` generating OpenAPI 3.0 schema and interactive Swagger UI.
- **Background Tasks**: Multi-threaded scheduling loop and Django management commands for payment reconciliation and unpaid order expiration.

#### **Third-Party Integrations**
- **Payment Gateways**:
  - **Chapa**: Ethiopian Birr (`ETB`) online card and digital bank gateway with HMAC-SHA256 webhook signature verification.
  - **Manual Bank & Mobile Money**: Telebirr, CBE Birr / Commercial Bank of Ethiopia, Awash Birr, E-Birr, and M-Pesa with transaction reference verification and receipt upload.
- **SMS Gateway**: Live Ethiopian mobile verification via eSMS Africa, TextBee, and SMSEthiopia API with development debug OTP fallbacks.
- **AI Concierge**: Powered by Google Gemini (`gemini-2.5-flash`) for bilingual menu recommendation and customer assistance.

#### **Infrastructure & DevOps**
- **Containerization**: Docker & Docker Compose (`db`, `backend`, `frontend`).
- **Database**: MySQL 8.0 (Production container) or SQLite (Local zero-config dev).
- **Static & Media Storage**: Django file storage with receipt and menu image pipelines.

---

## 🌐 What the Website Does & How to Use It

The application provides dedicated workflows for both customers and restaurant staff:

### 1. 🛍️ Customer Experience

| Feature | Where to Access | Description & How to Use |
| :--- | :--- | :--- |
| **Interactive Menu** | [http://localhost:3000/](http://localhost:3000/) | Browse coffees (traditional jebena, pour-overs, espresso, specialty lattes), bakery pastries, and food. Filter by category, dietary tags (Vegan, Gluten-Free, Popular), and search in real-time. |
| **Drink Customization** | Click any item modal on `/` | Customize milk choice (Whole, Oat, Almond, Soy), temperature (Hot, Iced), sweetness, and special add-ons with dynamic price adjustments. |
| **Fulfillment Selection** | Slide-over cart drawer on `/` | Choose between **Store Pickup**, **Delivery** (select from Addis Ababa delivery zones with automatic fee calculation), or **Dine-In / Table Service**. |
| **Phone OTP Verification** | Click **"Pay to Order"** in Cart | Ensures authentic orders: Enter phone number (`+251 9...` or `+251 7...`) and name. Clicking Pay triggers a 6-digit SMS OTP code verification modal before proceeding to payment. |
| **Payment Methods** | Payment modal after OTP | Choose payment method: **Chapa Online** (Card/Bank), **Direct Bank Transfer / Mobile Money** (Telebirr, CBE, Awash with receipt upload or transaction code), or **Cash on Delivery / Pickup**. |
| **Live Order Tracking** | [http://localhost:3000/#track](http://localhost:3000/#track) | Enter any Order ID (`ORD-...`) or Table Reservation ID (`RES-...`) to see live preparation progress: `Placed` → `Confirmed` → `Preparing` → `Ready / Out for Delivery` → `Completed`. |
| **Customer Account** | [http://localhost:3000/account](http://localhost:3000/account) | View active orders, past order history, download digital receipts, retry pending payments, and view table reservations. |
| **Buna Bot AI Assistant** | Floating widget on all pages | AI coffee concierge that answers questions regarding coffee origins, flavor profiles, allergen info, and opening hours in English and Amharic. |
| **Bilingual Support** | Header toggle on all pages | Instant one-click toggle between **English** and **Amharic (አማርኛ)** across all menus, checkout forms, and receipts. |
| **Theme Customizer** | Header toggle on all pages | Instant switch between **Dark** and **Light** themes. |

---

### 2. 🧑‍💼 Manager & Staff Portal

Access the Management Dashboard at:  
👉 **[http://localhost:3000/manager](http://localhost:3000/manager)** *(Requires Manager or Admin login)*

Key management capabilities:
- **Live Kitchen & Dispatch Board**: Real-time incoming order pipeline with sound alerts; update order phases from received to kitchen prep and delivery dispatch.
- **Manual Payment Verification**: Review customer-submitted Telebirr, CBE Birr, and Awash transfers; inspect attached receipt images/PDFs and approve or reject payments with a click.
- **Table Reservation Management**: View and approve dine-in table bookings, check seat availability, and manage guest seatings.
- **Menu & Stock Availability**: Instantly toggle availability of drinks, food items, milk options, and add-ons if an ingredient runs out.
- **Sales Analytics & Financial Reports**: View total revenue, popular items, order volume by time of day, and generate exportable reports in PDF and Excel formats.
- **Promotions & Offers Engine**: Create discount promo codes and schedule promotional banner announcements.

---

### 3. ⚙️ Administrative & Developer Tools

| Tool | Link | Description |
| :--- | :--- | :--- |
| **Django Admin** | [http://localhost:8000/admin/](http://localhost:8000/admin/) | Full administration panel for database records, staff users, permissions, and settings. |
| **Swagger API Docs** | [http://localhost:8000/api/schema/swagger-ui/](http://localhost:8000/api/schema/swagger-ui/) | Interactive OpenAPI 3.0 documentation for testing backend endpoints. |
| **API Base URL** | [http://localhost:8000/api/v1/](http://localhost:8000/api/v1/) | JSON REST API root. |

---

## 🔑 Pre-Seeded Demo Accounts

When initial database migrations and seeding run, the following demo accounts are created:

| Role | Username / Email | Password | Access Level |
| :--- | :--- | :--- | :--- |
| **Admin** | `admin` *(or `admin@gmail.com`)* | `password` | Full system access, Django Admin, Manager Portal |
| **Manager** | `manager` *(or `manager@gmail.com`)* | `password` | Staff Portal, Kitchen Display, Payment Verifications |
| **Customer** | `customer` *(or `customer@gmail.com`)* | `password` | Standard patron account with pre-filled profile |

*(Guests can also check out without prior registration using phone number and SMS OTP).*

---

## 🚀 Getting Started

### Option A: Running with Docker Compose (Recommended)

1. **Clone the repository and prepare environment variables**:
   ```bash
   cd Coffee_House
   cp .env.example .env
   ```

2. **Generate a secure Django secret key** (optional for dev, required for prod):
   ```bash
   python3 -c "import secrets; print(secrets.token_urlsafe(64))"
   ```
   Add the generated key to your `.env` file under `SECRET_KEY`.

3. **Start the multi-container stack**:
   ```bash
   docker-compose up --build
   ```

4. **Open the application**:
   - **Customer Web App**: [http://localhost:3000](http://localhost:3000)
   - **Manager Dashboard**: [http://localhost:3000/manager](http://localhost:3000/manager)
   - **Swagger API Docs**: [http://localhost:8000/api/schema/swagger-ui/](http://localhost:8000/api/schema/swagger-ui/)
   - **Django Admin**: [http://localhost:8000/admin/](http://localhost:8000/admin/)

---

### Option B: Running Locally (Without Docker)

#### 1. Backend Setup (Django)
```bash
cd Coffee_House/backend

# Create and activate virtual environment
python3 -m venv venv
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Run database migrations
python manage.py migrate

# Seed initial categories, menu items, delivery zones, and accounts
python manage.py seed_data

# Start the Django development server
python manage.py runserver 0.0.0.0:8000
```

#### 2. Frontend Setup (Next.js)
```bash
cd Coffee_House/frontend

# Install node dependencies
npm install

# Start Next.js development server
npm run dev
```

Visit [http://localhost:3000](http://localhost:3000) in your browser.

---

## 🧪 Testing & Quality Assurance

### Running Backend Unit & Integration Tests
```bash
cd Coffee_House/backend
source venv/bin/activate
SECRET_KEY=dev-only python manage.py test apps api
```

### Running Frontend Production Build Check
```bash
cd Coffee_House/frontend
npm run build
```

---

## 🔁 Automated Maintenance Jobs

The application includes automated background commands for order and payment hygiene:

```bash
# Expire unpaid orders after the allowable checkout window (e.g. 30 minutes)
python manage.py expire_unpaid_orders

# Reconcile pending Chapa and bank payments that were left incomplete
python manage.py reconcile_payments
```

---

## 📄 License

Developed for **Buna Hub / Artisanal Reserve**. All rights reserved.
