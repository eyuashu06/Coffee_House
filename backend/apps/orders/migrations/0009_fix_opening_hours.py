from django.db import migrations, models

NEW_OPENING_HOURS = (
    'Mon - Thu: 7:00 AM – 9:00 PM, Fri - Sat: 7:00 AM – 10:00 PM, Sun: 8:00 AM – 9:00 PM'
)


def fix_legacy_opening_hours(apps, schema_editor):
    RestaurantSettings = apps.get_model('orders', 'RestaurantSettings')
    for obj in RestaurantSettings.objects.all():
        hours = (obj.opening_hours or '').strip()
        if '11:00 PM' in hours.upper() or not hours:
            obj.opening_hours = NEW_OPENING_HOURS
            obj.save(update_fields=['opening_hours'])


class Migration(migrations.Migration):

    dependencies = [
        ('orders', '0008_order_discount_fields'),
    ]

    operations = [
        migrations.AlterField(
            model_name='restaurantsettings',
            name='opening_hours',
            field=models.CharField(default=NEW_OPENING_HOURS, max_length=200),
        ),
        migrations.RunPython(fix_legacy_opening_hours, migrations.RunPython.noop),
    ]
