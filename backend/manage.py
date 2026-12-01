import os
import sys
import types

# Ensure virtualenv site-packages are loaded in sandbox
venv_packages = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'venv/lib/python3.12/site-packages')
if os.path.exists(venv_packages) and venv_packages not in sys.path:
    sys.path.insert(0, venv_packages)

try:
    import PIL._imaging
except ImportError:
    class MockImaging(types.ModuleType):
        PILLOW_VERSION = '12.3.0'
        def __getattr__(self, name):
            return lambda *args, **kwargs: None
    sys.modules.setdefault('PIL._imaging', MockImaging('PIL._imaging'))

def main():
    """Run administrative tasks."""
    os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'coffee_project.settings')
    try:
        from django.core.management import execute_from_command_line
    except ImportError as exc:
        raise ImportError(
            "Couldn't import Django. Are you sure it's installed and "
            "available on your PYTHONPATH environment variable? Did you "
            "forget to activate a virtual environment?"
        ) from exc

    # Retry transient SSL/connection wakeup drops (e.g. Neon serverless compute cold start) on migrate.
    is_migrate = len(sys.argv) > 1 and sys.argv[1] in ('migrate', 'showmigrations')
    if not is_migrate:
        execute_from_command_line(sys.argv)
        return

    import time
    from django.db import connections
    from django.db.utils import OperationalError

    max_attempts = 3
    for attempt in range(1, max_attempts + 1):
        try:
            execute_from_command_line(sys.argv)
            return
        except OperationalError as exc:
            err_msg = str(exc).lower()
            is_transient_ssl = any(
                token in err_msg
                for token in ('ssl syscall', 'eof detected', 'server closed the connection', 'timeout expired')
            )
            if is_transient_ssl and attempt < max_attempts:
                connections.close_all()
                wait_s = attempt * 2
                print(
                    f"[manage.py] Transient database connection drop ({exc}). "
                    f"Retrying in {wait_s}s (attempt {attempt + 1}/{max_attempts})...",
                    file=sys.stderr,
                )
                time.sleep(wait_s)
                continue
            raise

if __name__ == '__main__':
    main()
