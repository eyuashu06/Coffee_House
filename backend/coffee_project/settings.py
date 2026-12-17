import os
import re
import logging
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

#: The .env files consulted below, in order. The first one that defines a key wins,
#: which is what lets a developer keep their own backend/.env without fighting the
#: project-wide one.
ENV_FILES = (BASE_DIR / '.env', BASE_DIR.parent / '.env')

# Load the local .env file if present. A value already in the environment wins, except
# when it is blank: an empty `SECRET_KEY=` (an unset shell variable left in place, a
# compose interpolation of a missing variable) is not a key, and treating it as one
# would shadow the real value in the file and stop the app from booting.
_loaded_keys = set()
for _env_file in ENV_FILES:
    if _env_file.is_file():
        try:
            with open(_env_file) as _f:
                for _line in _f:
                    _line = _line.strip()
                    if _line and not _line.startswith('#') and '=' in _line:
                        _k, _v = _line.split('=', 1)
                        _k, _v = _k.strip(), _v.strip().strip("'\"")
                        if _k not in _loaded_keys:
                            if _k not in os.environ or not os.environ[_k].strip():
                                os.environ[_k] = _v
                            _loaded_keys.add(_k)
        except OSError:
            pass


def _env_flag(name, default='false'):
    return os.environ.get(name, default).strip().lower() in ('1', 'true', 'yes', 'on')


# Read DEBUG from environment or .env; defaults to true for local development.
# In production, set DEBUG=0 or DEBUG=false to disable and enforce SECRET_KEY.
DEBUG = _env_flag('DEBUG', 'false')

#: The site is behind HTTPS end to end.
IS_PRODUCTION_RENDER = bool(
    os.environ.get('RENDER')
    or os.environ.get('RENDER_EXTERNAL_HOSTNAME')
    or os.environ.get('RENDER_EXTERNAL_URL')
    or os.environ.get('RENDER_SERVICE_ID')
    or os.environ.get('RENDER_INSTANCE_ID')
    or os.environ.get('PORT') == '10000'
)
SECURE_SSL = _env_flag('SECURE_SSL')
SECURE_CONTENT_TYPE_NOSNIFF = True

if SECURE_SSL:
    SECURE_SSL_REDIRECT = True
    SECURE_HSTS_SECONDS = int(os.environ.get('SECURE_HSTS_SECONDS', '31536000'))
    SECURE_HSTS_INCLUDE_SUBDOMAINS = True
    SECURE_HSTS_PRELOAD = True
else:
    SECURE_SSL_REDIRECT = False

# Signed cookies (session, CSRF, JWT) may only travel over HTTPS when in production.
COOKIE_SECURE = SECURE_SSL or IS_PRODUCTION_RENDER
SESSION_COOKIE_SECURE = COOKIE_SECURE
SESSION_COOKIE_HTTPONLY = True
CSRF_COOKIE_SECURE = COOKIE_SECURE
SIMPLEJWT_COOKIE_SECURE = COOKIE_SECURE
SESSION_COOKIE_SAMESITE = 'None' if COOKIE_SECURE else 'Lax'
CSRF_COOKIE_SAMESITE = 'None' if COOKIE_SECURE else 'Lax'

SECRET_KEY = os.environ.get('SECRET_KEY', '').strip()

if not SECRET_KEY:
    if DEBUG:
        # Nothing in settings.py is a secret worth stealing, and a dev server is not
        # reachable from outside. Generated per process rather than hardcoded so the
        # key that reaches production can never be the one in this file.
        import secrets as _secrets

        SECRET_KEY = _secrets.token_urlsafe(64)
    else:
        # Refusing to boot is the point. A deployment that ships the sample key has
        # every session, reset token and JWT signed with a value that is public.
        raise RuntimeError(
            'SECRET_KEY is empty and DEBUG is off, so there is nothing to sign '
            'sessions, reset tokens and JWTs with. Set it in the environment or in '
            f'one of: {", ".join(str(p) for p in ENV_FILES)} - for a local dev server '
            'DEBUG=1 generates a throwaway one instead. Generate a real key with: '
            'python -c "import secrets; print(secrets.token_urlsafe(64))"'
        )

ALLOWED_HOSTS = [
    host.strip()
    for host in os.environ.get('ALLOWED_HOSTS', 'localhost,127.0.0.1,backend').split(',')
    if host.strip()
]
_render_host = os.environ.get('RENDER_EXTERNAL_HOSTNAME', '').strip()
if _render_host and _render_host not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append(_render_host)
if '.onrender.com' not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append('.onrender.com')
if '.bunahub.pro.et' not in ALLOWED_HOSTS:
    ALLOWED_HOSTS.append('.bunahub.pro.et')


AUTH_USER_MODEL = 'accounts.User'

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    # Third-party packages
    'rest_framework',
    'rest_framework_simplejwt',
    'rest_framework_simplejwt.token_blacklist',
    'corsheaders',
    'drf_spectacular',
    # Local Apps
    'apps.accounts',
    'apps.menu',
    'apps.cart',
    'apps.orders',
    'apps.payments',
    'apps.assistant',
    # No models: reporting is read-only aggregation over the orders tables.
    'apps.reports',
    # Cross-cutting helpers (rate limiting) that belong to no single app.
    'apps.core',
    'api',
]

# ── AI Assistant ──────────────────────────────────────────────────────────
# The assistant is grounded in the database and works with no API key at all: the
# deterministic engine answers from the menu, venue settings and reservations.
# When a key is present the language model can drive the conversation, calling
# read-only tools for every fact. Its answers are verified against those tool
# results and discarded if anything is unaccounted for, so a bad model reply can
# never invent a price or claim a booking that was not made.
GEMINI_API_KEY = os.environ.get('GEMINI_API_KEY', os.environ.get('GOOGLE_API_KEY', ''))
ASSISTANT_USE_LLM = os.environ.get('ASSISTANT_USE_LLM', 'False').lower() in ('1', 'true', 'yes')
ASSISTANT_MODEL = os.environ.get('ASSISTANT_MODEL', 'gemini-2.5-flash')
#: Requests to the model are capped so a slow provider cannot hold a chat open.
ASSISTANT_LLM_TIMEOUT = int(os.environ.get('ASSISTANT_LLM_TIMEOUT', '20'))
#: Absolute cap on a single assistant request, so a slow or overloaded provider
#: cannot hold a chat open indefinitely. The frontend wrapper is longer (45 s) so
#: this acts as the backend deadline; when it is hit the assistant falls back to the
#: deterministic engine rather than stalling the conversation.
ASSISTANT_REQUEST_TIMEOUT_S = int(os.environ.get('ASSISTANT_REQUEST_TIMEOUT_S', '30'))

# Reservation rules used by the assistant's availability check
ASSISTANT_RESERVATION_TABLES = int(os.environ.get('ASSISTANT_RESERVATION_TABLES', '4'))
ASSISTANT_RESERVATION_MAX_GUESTS = int(os.environ.get('ASSISTANT_RESERVATION_MAX_GUESTS', '10'))
ASSISTANT_RESERVATION_SLOT_MINUTES = int(os.environ.get('ASSISTANT_RESERVATION_SLOT_MINUTES', '90'))
ASSISTANT_RESERVATION_MAX_ADVANCE_DAYS = int(os.environ.get('ASSISTANT_RESERVATION_MAX_ADVANCE_DAYS', '28'))

MIDDLEWARE = [
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

try:
    import whitenoise  # noqa: F401
    MIDDLEWARE.insert(
        MIDDLEWARE.index('django.middleware.security.SecurityMiddleware') + 1,
        'whitenoise.middleware.WhiteNoiseMiddleware',
    )
except ImportError:
    pass

ROOT_URLCONF = 'coffee_project.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'coffee_project.wsgi.application'

# ----------------------------------------------------
# Database Configuration (DATABASE_URL / MySQL / SQLite + Read Replicas)
# ----------------------------------------------------
# Supports:
# 1. USE_SQLITE=true to force SQLite for lightweight local dev/testing.
# 2. DATABASE_URL with postgres/postgresql scheme (e.g., Neon / Render deployment).
# 3. Optional DATABASE_REPLICA_URL or comma-separated DATABASE_REPLICA_URLS for
#    read/write database load balancing via ReadReplicaRouter.
# 4. MySQL via DATABASE_URL (mysql://...) or individual MYSQL_* environment variables.
#    In local environments (non-production or DEBUG=1), if MySQL is unreachable, it
#    gracefully falls back to SQLite (`db.sqlite3`).
def _build_postgres_db_config(db_url, is_migration_cmd=False):
    """Build a Django PostgreSQL DATABASES entry from a postgres:// URL."""
    from urllib.parse import urlparse, unquote

    parsed = urlparse(db_url)
    if parsed.scheme not in ('postgres', 'postgresql'):
        return None

    db_name = parsed.path.lstrip('/')
    if '?' in db_name:
        db_name = db_name.split('?')[0]

    pg_host = parsed.hostname or ''
    # Neon's PgBouncer (-pooler) drops DDL / advisory-lock sessions during
    # migrations with "SSL SYSCALL error: EOF detected". Use Neon's direct
    # endpoint for schema migrations when targeting a neon.tech pooler.
    if is_migration_cmd and pg_host.endswith('.neon.tech') and '-pooler.' in pg_host:
        pg_host = pg_host.replace('-pooler.', '.', 1)

    is_remote_pg = bool(pg_host and pg_host not in ('localhost', '127.0.0.1'))
    options = {
        'connect_timeout': 15,
        'keepalives': 1,
        'keepalives_idle': 30,
        'keepalives_interval': 10,
        'keepalives_count': 5,
    }
    if is_remote_pg:
        options['sslmode'] = 'require'

    return {
        'ENGINE': 'django.db.backends.postgresql',
        'NAME': db_name,
        'USER': unquote(parsed.username or ''),
        'PASSWORD': unquote(parsed.password or ''),
        'HOST': pg_host,
        'PORT': str(parsed.port or 5432),
        'CONN_MAX_AGE': int(os.environ.get('DB_CONN_MAX_AGE', '0')),
        'DISABLE_SERVER_SIDE_CURSORS': '-pooler' in pg_host,
        'OPTIONS': options,
    }


DATABASE_URL = os.environ.get('DATABASE_URL', '').strip()

use_sqlite_forced = os.environ.get('USE_SQLITE', 'false').lower() == 'true'

if use_sqlite_forced:
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.sqlite3',
            'NAME': BASE_DIR / 'db.sqlite3',
            'OPTIONS': {
                'timeout': 30,
            },
        }
    }
else:
    import sys as _sys
    from urllib.parse import urlparse, unquote

    _is_migration_cmd = len(_sys.argv) > 1 and _sys.argv[1] in ('migrate', 'makemigrations', 'showmigrations')
    _is_postgres = False
    if DATABASE_URL:
        _pg_cfg = _build_postgres_db_config(DATABASE_URL, is_migration_cmd=_is_migration_cmd)
        if _pg_cfg:
            _is_postgres = True
            DATABASES = {'default': _pg_cfg}
        else:
            _parsed = urlparse(DATABASE_URL)
            if _parsed.scheme and _parsed.scheme not in ('mysql', 'mysql2'):
                raise RuntimeError(
                    f"Unsupported DATABASE_URL scheme '{_parsed.scheme}'. "
                    "Use postgres://, postgresql://, or mysql://, or set USE_SQLITE=true."
                )
            _db_name = _parsed.path.lstrip('/')
            _db_user = unquote(_parsed.username or '')
            _db_password = unquote(_parsed.password or '')
            _db_host = _parsed.hostname or 'localhost'
            _db_port = str(_parsed.port or 3306)
    else:
        _db_name = os.environ.get('MYSQL_DATABASE', 'coffee_reserve_db')
        _db_user = os.environ.get('MYSQL_USER', 'root')
        _db_password = os.environ.get('MYSQL_PASSWORD', 'root')
        _db_host = os.environ.get('MYSQL_HOST', 'localhost')
        _db_port = os.environ.get('MYSQL_PORT', '3306')

    if not _is_postgres:
        use_sqlite = False
        try:
            import pymysql
            conn = pymysql.connect(
                host=_db_host,
                user=_db_user,
                password=_db_password,
                port=int(_db_port),
                connect_timeout=2
            )
            conn.close()
        except Exception as _e:
            if IS_PRODUCTION_RENDER and not DEBUG:
                raise RuntimeError(
                    f"Production database unreachable (MySQL {_db_host}:{_db_port} failed: {_e}) "
                    "and no PostgreSQL DATABASE_URL is configured. Set DATABASE_URL or USE_SQLITE=true."
                ) from _e
            print(
                f"[settings.py] Warning: Could not connect to MySQL at {_db_host}:{_db_port} ({_e}). "
                "Falling back to SQLite.",
                file=_sys.stderr,
            )
            use_sqlite = True

        if use_sqlite:
            data_dir = os.environ.get('DATA_DIR', '').strip()
            if data_dir and os.path.isdir(data_dir):
                _sqlite_path = Path(data_dir) / 'db.sqlite3'
            else:
                _sqlite_path = BASE_DIR / 'db.sqlite3'

            DATABASES = {
                'default': {
                    'ENGINE': 'django.db.backends.sqlite3',
                    'NAME': _sqlite_path,
                    'OPTIONS': {
                        'timeout': 30,
                    },
                }
            }
        elif not _is_postgres:
            DATABASES = {
                'default': {
                    'ENGINE': 'django.db.backends.mysql',
                    'NAME': _db_name,
                    'USER': _db_user,
                    'PASSWORD': _db_password,
                    'HOST': _db_host,
                    'PORT': _db_port,
                    'CONN_MAX_AGE': int(os.environ.get('DB_CONN_MAX_AGE', '60')),
                    'OPTIONS': {
                        'charset': 'utf8mb4',
                        'init_command': "SET sql_mode='STRICT_TRANS_TABLES'",
                    }
                }
            }

# Optional Read Replicas for DB Load Balancing (Neon Read Replicas or ProxySQL).
# Accepts DATABASE_REPLICA_URL (single) or DATABASE_REPLICA_URLS (comma-separated).
if not use_sqlite_forced and DATABASES['default']['ENGINE'] == 'django.db.backends.postgresql':
    _replica_raw = os.environ.get('DATABASE_REPLICA_URLS') or os.environ.get('DATABASE_REPLICA_URL', '')
    _replica_urls = [u.strip() for u in _replica_raw.split(',') if u.strip()]
    for _idx, _rep_url in enumerate(_replica_urls, start=1):
        _alias = 'replica' if len(_replica_urls) == 1 else f'replica_{_idx}'
        _rep_cfg = _build_postgres_db_config(_rep_url, is_migration_cmd=False)
        if _rep_cfg:
            DATABASES[_alias] = _rep_cfg

DATABASE_ROUTERS = ['coffee_project.db_router.ReadReplicaRouter']

# Optimize SQLite concurrency with WAL mode and busy timeout when SQLite is used
from django.db.backends.signals import connection_created
from django.dispatch import receiver

@receiver(connection_created)
def _configure_sqlite_wal(sender, connection, **kwargs):
    if connection.vendor == 'sqlite':
        try:
            with connection.cursor() as cursor:
                cursor.execute('PRAGMA journal_mode = WAL;')
                cursor.execute('PRAGMA synchronous = NORMAL;')
                cursor.execute('PRAGMA busy_timeout = 30000;')
        except Exception:
            pass

# Distributed Redis cache when REDIS_URL is configured (required for horizontal
# scaling across multiple backend nodes so catalog cache and ScopedThrottle state
# are shared). Falls back to LocMemCache in single-node dev and test runs.
import sys as _sys_cache
_TESTING_EARLY = (
    'test' in _sys_cache.argv
    or 'pytest' in _sys_cache.modules
    or any(os.path.basename(arg) == 'pytest' for arg in _sys_cache.argv)
)
REDIS_URL = os.environ.get('REDIS_URL', '').strip()

if REDIS_URL and not _TESTING_EARLY:
    CACHES = {
        'default': {
            'BACKEND': 'django.core.cache.backends.redis.RedisCache',
            'LOCATION': REDIS_URL,
            'TIMEOUT': 300,
            'KEY_PREFIX': os.environ.get('CACHE_KEY_PREFIX', 'buna_hub'),
            'OPTIONS': {
                'socket_connect_timeout': 5,
                'socket_timeout': 5,
                'retry_on_timeout': True,
            },
        }
    }
else:
    CACHES = {
        'default': {
            'BACKEND': 'django.core.cache.backends.locmem.LocMemCache',
            'LOCATION': 'buna-hub-cache',
            'TIMEOUT': 300,
            'OPTIONS': {
                'MAX_ENTRIES': 2000,
            }
        }
    }

AUTH_PASSWORD_VALIDATORS = [
    {'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator'},
    {'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator'},
    {'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator'},
    {'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator'},
]

LANGUAGE_CODE = 'en-us'
TIME_ZONE = 'Africa/Addis_Ababa'
USE_I18N = True
USE_TZ = True

def _build_s3_storage_config(bucket_name):
    """Build S3-compatible STORAGES['default'] config when a bucket is configured."""
    try:
        import storages.backends.s3  # noqa: F401
    except ImportError as exc:
        raise RuntimeError(
            'S3_BUCKET_NAME is set but django-storages[s3] is not installed.'
        ) from exc
    return {
        'BACKEND': 'storages.backends.s3.S3Storage',
        'OPTIONS': {
            'bucket_name': bucket_name,
            'endpoint_url': os.environ.get('S3_ENDPOINT_URL', '').strip() or None,
            'region_name': os.environ.get('S3_REGION_NAME', 'us-east-1').strip() or None,
            'custom_domain': os.environ.get('S3_CUSTOM_DOMAIN', '').strip() or None,
            'default_acl': None,
            'querystring_auth': _env_flag('S3_QUERYSTRING_AUTH', 'false'),
            'file_overwrite': False,
        },
    }


STATIC_URL = '/static/'
STATIC_ROOT = BASE_DIR / 'staticfiles'
S3_BUCKET_NAME = (os.environ.get('S3_BUCKET_NAME') or os.environ.get('AWS_STORAGE_BUCKET_NAME') or '').strip()
if not _TESTING_EARLY:
    if S3_BUCKET_NAME:
        _default_storage = _build_s3_storage_config(S3_BUCKET_NAME)
    else:
        _default_storage = {
            'BACKEND': 'django.core.files.storage.FileSystemStorage',
        }
    try:
        import whitenoise  # noqa: F401
        _staticfiles_storage = {
            'BACKEND': 'whitenoise.storage.CompressedManifestStaticFilesStorage',
        }
    except ImportError:
        _staticfiles_storage = {
            'BACKEND': 'django.contrib.staticfiles.storage.StaticFilesStorage',
        }
    STORAGES = {
        'default': _default_storage,
        'staticfiles': _staticfiles_storage,
    }
MEDIA_URL = '/media/'
MEDIA_ROOT = BASE_DIR / 'media'

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# Disable automatic trailing slash redirects to prevent proxy loop (ERR_TOO_MANY_REDIRECTS)
APPEND_SLASH = False

# Secure proxy SSL header for reverse proxies like Render / Heroku
SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')

FRONTEND_URL = os.environ.get('FRONTEND_URL', 'http://localhost:3000').strip().rstrip('/')

# Chapa Payment Gateway Credentials. They live only in .env (git-ignored) - never
# as literals here, so a checkout of this repo cannot leak a live merchant key.
CHAPA_SECRET_KEY = os.environ.get('CHAPA_SECRET_KEY', '').strip()
CHAPA_PUBLIC_KEY = os.environ.get('CHAPA_PUBLIC_KEY', '').strip()
CHAPA_ENCRYPTION_KEY = os.environ.get('CHAPA_ENCRYPTION_KEY', '').strip()
CHAPA_API_URL = os.environ.get('CHAPA_API_URL', 'https://api.chapa.co/v1')
# Chapa signs webhooks with the webhook secret. Unsigned webhooks are rejected:
# the endpoint is public, so accepting them would let anyone POST a fake
# "payment.success" and mark any order paid.
CHAPA_WEBHOOK_SECRET = os.environ.get('CHAPA_WEBHOOK_SECRET', '').strip()
# Where Chapa sends its server-to-server callback. This must be the API host, not
# the frontend: the request never carries the customer's cookie, and on localhost
# the frontend origin cannot be reached from the internet at all.
_render_url = os.environ.get('RENDER_EXTERNAL_URL', '').strip().rstrip('/')
if not _render_url and os.environ.get('RENDER_EXTERNAL_HOSTNAME'):
    _render_url = f"https://{os.environ.get('RENDER_EXTERNAL_HOSTNAME').strip()}"

BACKEND_PUBLIC_URL = os.environ.get(
    'BACKEND_PUBLIC_URL', os.environ.get('API_URL', _render_url or 'http://localhost:8000')
).rstrip('/')
# Seconds to wait on the gateway when verifying a transaction.
CHAPA_VERIFY_TIMEOUT = int(os.environ.get('CHAPA_VERIFY_TIMEOUT', '15'))
# Receipt address used only when the customer's own email domain has no mail
# infrastructure (Chapa refuses to initialize hosted checkout for those).
CHAPA_FALLBACK_EMAIL = os.environ.get('CHAPA_FALLBACK_EMAIL', 'customer@gmail.com')
# Reject signups whose email domain cannot receive mail (sendgrid/chapa need it).
REQUIRE_EMAIL_MX = os.environ.get('REQUIRE_EMAIL_MX', 'True').lower() in ('1', 'true', 'yes')

# links.et Ethiopian Bank & Mobile Money Verifier API
LINKS_ET_API_KEY = os.environ.get('LINKS_ET_API_KEY', '').strip()

# TextBee (https://textbee.dev/) Android SMS Gateway
TEXTBEE_API_KEY = (
    os.environ.get('TEXTBEE_API_KEY')
    or os.environ.get('APPTESTBEE_API_KEY')
    or ''
).strip()
TEXTBEE_API_URL = os.environ.get('TEXTBEE_API_URL', 'https://api.textbee.dev/api/v1/gateway/send-sms').strip()

# SMSEthiopia (https://smsethiopia.com/) for Phone OTP Verification (Primary)
SMSETHIOPIA_API_KEY = (
    os.environ.get('SMSETHIOPIA_API_KEY')
    or os.environ.get('SMS_ETHIOPIA_API_KEY')
    or ''
).strip()
SMSETHIOPIA_API_URL = os.environ.get('SMSETHIOPIA_API_URL', 'https://smsethiopia.com/api/sms/send').strip()

# eSMS Africa SMS Gateway (https://sms.esmsafrica.io/) (Fallback)
ESMS_API_KEY = os.environ.get('ESMS_API_KEY', '').strip()
ESMS_API_URL = os.environ.get('ESMS_API_URL', 'https://sms.esmsafrica.io/api/messages/send').strip()
ESMS_SENDER_ID = os.environ.get('ESMS_SENDER_ID', 'BunaHub').strip()
LINKS_ET_API_URL = os.environ.get('LINKS_ET_API_URL', 'https://links.et').rstrip('/')
LINKS_ET_TIMEOUT = int(os.environ.get('LINKS_ET_TIMEOUT', '25'))

# How long an unpaid order stays alive before the expiry job closes it (FR-P7).
# Measured from when the order was created. Kept comfortably above the gateway's own
# settlement time so a customer who pays at the last moment is not closed out on top
# of their money.
ORDER_PAYMENT_WINDOW_MINUTES = int(os.environ.get('ORDER_PAYMENT_WINDOW_MINUTES', '30'))

# CORS & REST Framework
# Note: CORS_ALLOW_ALL_ORIGINS=True is incompatible with CORS_ALLOW_CREDENTIALS=True
# Must use explicit list when credentials (cookies/JWT) are needed
CORS_ALLOW_ALL_ORIGINS = False
CORS_ALLOWED_ORIGINS = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:3001',
]
_frontend_url = os.environ.get('FRONTEND_URL', '').strip()
if _frontend_url and _frontend_url not in CORS_ALLOWED_ORIGINS:
    CORS_ALLOWED_ORIGINS.append(_frontend_url)

# Validate any extra origins supplied via CORS_ALLOWED_ORIGINS.
_origin_pattern = r'^https?://[\w.-]+(?::\d+)?$'
_extra_cors = [o.strip() for o in os.environ.get('CORS_ALLOWED_ORIGINS', '').split(',') if o.strip()]
for _origin in _extra_cors:
    if not re.match(_origin_pattern, _origin):
        logging.warning(f"CORS origin '{_origin}' is malformed and will be ignored.")
        continue
    if not IS_PRODUCTION_RENDER:
        # Allow extensions in dev only.
        if _origin not in CORS_ALLOWED_ORIGINS:
            CORS_ALLOWED_ORIGINS.append(_origin)
    else:
        logging.info(f"Production mode: ignoring env CORS origin '{_origin}'.")


CORS_ALLOWED_ORIGIN_REGEXES = [
    r"^https://.*\.vercel\.app$",
    r"^https://.*\.onrender\.com$",
    r"^https://([a-z0-9-]+\.)?bunahub\.pro\.et$",
]
CORS_ALLOW_CREDENTIALS = True
CORS_EXPOSE_HEADERS = ['Content-Type', 'Set-Cookie']

# Cookie & CSRF settings – required for httpOnly JWT cookies through Next.js proxy
CSRF_TRUSTED_ORIGINS = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'https://*.vercel.app',
    'https://*.onrender.com',
    'https://bunahub.pro.et',
    'https://www.bunahub.pro.et',
]
if _frontend_url and _frontend_url not in CSRF_TRUSTED_ORIGINS:
    CSRF_TRUSTED_ORIGINS.append(_frontend_url)

# Validate any extra origins supplied via CSRF_TRUSTED_ORIGINS.
_origin_pattern = r'^https?://[\w.-]+(?::\d+)?$'
_extra_csrf = [o.strip() for o in os.environ.get('CSRF_TRUSTED_ORIGINS', '').split(',') if o.strip()]
for _origin in _extra_csrf:
    if not re.match(_origin_pattern, _origin):
        logging.warning(f"CSRF origin '{_origin}' is malformed and will be ignored.")
        continue
    if not IS_PRODUCTION_RENDER:
        if _origin not in CSRF_TRUSTED_ORIGINS:
            CSRF_TRUSTED_ORIGINS.append(_origin)
    else:
        logging.info(f"Production mode: ignoring env CSRF origin '{_origin}'.")
# SIMPLEJWT_COOKIE_SECURE and SESSION_COOKIE_SAMESITE are set from COOKIE_SECURE
# near the top of this file, so all cookies follow one switch.

# Whether the password-reset endpoint may hand back a working reset token in its
# response body. That convenience makes every registered account takeable by anyone
# who can call the endpoint, so it is off unless someone deliberately turns it on.
EXPOSE_PASSWORD_RESET_TOKEN = False

from datetime import timedelta

SIMPLE_JWT = {
    'ACCESS_TOKEN_LIFETIME': timedelta(minutes=60),
    'REFRESH_TOKEN_LIFETIME': timedelta(days=7),
    'ROTATE_REFRESH_TOKENS': True,
    'BLACKLIST_AFTER_ROTATING': True,
    'AUTH_HEADER_TYPES': ('Bearer',),
}

REST_FRAMEWORK = {
    'EXCEPTION_HANDLER': 'coffee_project.exceptions.custom_exception_handler',
    'DEFAULT_AUTHENTICATION_CLASSES': (
        'apps.accounts.authentication.JWTCookieAuthentication',
        'rest_framework_simplejwt.authentication.JWTAuthentication',
    ),
    'DEFAULT_PERMISSION_CLASSES': (
        'rest_framework.permissions.IsAuthenticatedOrReadOnly',
    ),
    'DEFAULT_SCHEMA_CLASS': 'drf_spectacular.openapi.AutoSchema',
    'DEFAULT_PAGINATION_CLASS': 'api.pagination.StandardPagination',
    'PAGE_SIZE': 12,
    # No global throttle. The dashboard polls orders, analytics and reservations every
    # five seconds from one tablet, and a blanket per-IP limit would take the live
    # board offline mid-shift. Endpoints opt in with `throttle_scope` instead - see
    # apps/core/throttling.py for which ones and why those.
    'DEFAULT_THROTTLE_RATES': {
        # Sign-in. 20/minute is far above any human and far below a guessing script.
        'auth_login': '20/min',
        'auth_register': '5/hour',
        # Each attempt mails somebody. Rare by nature, so the limit is tight.
        'auth_password_reset': '5/hour',
        'order_create': '15/min',
        'payment_init': '15/min',
        # The account page re-checks a settling payment every 5 seconds (12/min),
        # so this has to sit comfortably above that to avoid breaking a normal flow.
        'payment_verify': '60/min',
    },
}

SPECTACULAR_SETTINGS = {
    'TITLE': 'Coffee House',
    'DESCRIPTION': 'Production REST API for menu, orders, cart, manager dashboard, and Chapa payments.',
    'VERSION': '1.0.0',
    'SERVE_INCLUDE_SCHEMA': False,
}

SILENCED_SYSTEM_CHECKS = [
    'drf_spectacular.W001',
    'drf_spectacular.W002',
]

# Python 3.14 compatibility fix for Django template Context copy
try:
    from django.template import context as _django_context
    _orig_context_copy = _django_context.Context.__copy__
    def _safe_context_copy(self):
        try:
            return _orig_context_copy(self)
        except AttributeError:
            dup = self.__class__()
            dup.dicts = self.dicts[:]
            return dup
    _django_context.Context.__copy__ = _safe_context_copy
except Exception:
    pass

import sys
TESTING = _TESTING_EARLY

# Email configuration for OTP & transactional delivery (Gmail SMTP when configured)
GMAIL_USER = os.environ.get('GMAIL_USER', '').strip()
GMAIL_APP_PASSWORD = os.environ.get('GMAIL_APP_PASSWORD', '').strip().replace(' ', '')

if TESTING:
    EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
elif GMAIL_USER and GMAIL_APP_PASSWORD:
    EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
    EMAIL_HOST = 'smtp.gmail.com'
    EMAIL_PORT = 587
    EMAIL_USE_TLS = True
    EMAIL_HOST_USER = GMAIL_USER
    EMAIL_HOST_PASSWORD = GMAIL_APP_PASSWORD
    EMAIL_TIMEOUT = 10
else:
    EMAIL_BACKEND = 'django.core.mail.backends.console.EmailBackend'

DEFAULT_FROM_EMAIL = os.environ.get(
    'DEFAULT_FROM_EMAIL',
    f"Coffee House <{GMAIL_USER or 'noreply@bunahub.local'}>",
)
SERVER_EMAIL = GMAIL_USER or 'noreply@bunahub.local'

# Optional Web Push VAPID keys for PWA push notifications (SRS FR-N3)
VAPID_PUBLIC_KEY = os.environ.get('VAPID_PUBLIC_KEY', '').strip()
VAPID_PRIVATE_KEY = os.environ.get('VAPID_PRIVATE_KEY', '').strip()
VAPID_CLAIMS_EMAIL = os.environ.get('VAPID_CLAIMS_EMAIL', 'mailto:selam@bunahub.et').strip()

# Structured logging (including buna_hub.audit JSON trail for SRS FR-D11 / NFR-11)
LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'formatters': {
        'standard': {
            'format': '%(asctime)s [%(levelname)s] %(name)s: %(message)s',
        },
        'audit_raw': {
            'format': '%(message)s',
        },
    },
    'handlers': {
        'console': {
            'class': 'logging.StreamHandler',
            'formatter': 'standard',
        },
        'audit_console': {
            'class': 'logging.StreamHandler',
            'formatter': 'audit_raw',
        },
    },
    'loggers': {
        'buna_hub.audit': {
            'handlers': ['audit_console'],
            'level': 'INFO',
            'propagate': False,
        },
    },
    'root': {
        'handlers': ['console'],
        'level': os.environ.get('LOG_LEVEL', 'INFO'),
    },
}

# Optional Sentry error & performance monitoring (SRS NFR-11)
SENTRY_DSN = os.environ.get('SENTRY_DSN', '').strip()
if SENTRY_DSN and not TESTING:
    try:
        import sentry_sdk
        from sentry_sdk.integrations.django import DjangoIntegration

        sentry_sdk.init(
            dsn=SENTRY_DSN,
            integrations=[DjangoIntegration()],
            traces_sample_rate=float(os.environ.get('SENTRY_TRACES_SAMPLE_RATE', '0.1')),
            send_default_pii=False,
            environment=os.environ.get('SENTRY_ENVIRONMENT', 'production' if not DEBUG else 'development'),
        )
    except ImportError:
        logging.getLogger(__name__).warning('SENTRY_DSN is set but sentry-sdk is not installed.')



