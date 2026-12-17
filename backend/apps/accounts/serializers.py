from rest_framework import serializers
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import validate_email
from django.contrib.auth import get_user_model, authenticate
from django.contrib.auth.tokens import PasswordResetTokenGenerator
from django.utils.http import urlsafe_base64_decode
from django.utils.encoding import force_str
from .models import Address, normalize_ethiopian_phone, validate_ethiopian_phone
from .validators import validate_deliverable_email

User = get_user_model()

class UserSerializer(serializers.ModelSerializer):
    email = serializers.EmailField(required=False, allow_blank=True)

    class Meta:
        model = User
        fields = ('id', 'username', 'email', 'phone', 'role', 'loyalty_points', 'first_name', 'last_name', 'date_joined')
        read_only_fields = ('id', 'date_joined', 'role', 'loyalty_points')

    def validate_email(self, value):
        value = (value or '').strip()
        if not value:
            return value
        if self.instance and (self.instance.email or '').lower() == value.lower():
            return value.lower()
        validate_deliverable_email(value)
        qs = User.objects.filter(email__iexact=value.lower())
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError('A user with this email address already exists.')
        return value.lower()

class RegisterSerializer(serializers.ModelSerializer):
    username = serializers.CharField(required=False, allow_blank=True)
    password = serializers.CharField(write_only=True, min_length=6)
    confirm_password = serializers.CharField(write_only=True, required=False, allow_blank=True)
    phone = serializers.CharField(required=True, allow_blank=False)
    email = serializers.EmailField(required=True, allow_blank=False)
    full_name = serializers.CharField(required=False, allow_blank=True, write_only=True)
    first_name = serializers.CharField(required=False, allow_blank=True)
    last_name = serializers.CharField(required=False, allow_blank=True)

    class Meta:
        model = User
        fields = ('id', 'username', 'email', 'phone', 'password', 'confirm_password', 'first_name', 'last_name', 'full_name')

    def validate_email(self, value):
        value = (value or '').strip()
        if not value:
            raise serializers.ValidationError('Email address is required.')
        # Must be an address the customer really owns — we send receipts there and
        # the payment gateway rejects non-deliverable domains.
        validate_deliverable_email(value)

        normalized = value.lower()
        if User.objects.filter(email__iexact=normalized).exists():
            raise serializers.ValidationError('A user with this email address already exists.')
        return normalized

    def validate(self, attrs):
        confirm_password = attrs.pop('confirm_password', None)
        if confirm_password is not None and attrs.get('password') != confirm_password:
            raise serializers.ValidationError({'confirm_password': 'The passwords do not match.'})

        # Ensure full_name is provided or both first_name and last_name are provided
        full_name = attrs.get('full_name', '').strip()
        first_name = attrs.get('first_name', '').strip()
        last_name = attrs.get('last_name', '').strip()

        if full_name:
            parts = full_name.split(maxsplit=1)
            attrs['first_name'] = parts[0]
            attrs['last_name'] = parts[1] if len(parts) > 1 else ''
        elif not (first_name or last_name):
            raise serializers.ValidationError({'full_name': 'Full name is required.'})

        # Auto-derive a unique username using Phone Number as primary unique identifier
        if not attrs.get('username'):
            import re
            base_username = ''
            if attrs.get('phone'):
                base_username = re.sub(r'[^0-9]', '', attrs['phone'])
            elif attrs.get('email'):
                base_username = attrs['email'].split('@')[0]
            else:
                base_username = 'customer'

            base_username = re.sub(r'[^a-zA-Z0-9_]', '', base_username) or 'customer'
            candidate = base_username
            idx = 1
            while User.objects.filter(username__iexact=candidate).exists():
                candidate = f"{base_username}{idx}"
                idx += 1
            attrs['username'] = candidate

        return attrs

    def validate_phone(self, value):
        value = (value or '').strip()
        if not value:
            raise serializers.ValidationError('Phone number is required.')
        norm = normalize_ethiopian_phone(value)
        validate_ethiopian_phone(norm)
        if User.objects.filter(phone=norm).exists():
            raise serializers.ValidationError('A user with this phone number already exists.')
        return norm

    def validate_username(self, value):
        value = (value or '').strip()
        if not value:
            return ''
        if len(value) < 3:
            raise serializers.ValidationError('Username must be at least 3 characters long.')
        if User.objects.filter(username__iexact=value).exists():
            raise serializers.ValidationError('That username is already taken. Please choose another.')
        return value

    def create(self, validated_data):
        password = validated_data.pop('password')
        email = validated_data.pop('email', '')
        validated_data.pop('full_name', None)
        user = User.objects.create_user(
            password=password,
            role='CUSTOMER',
            email=email,
            **validated_data
        )
        return user


class LoginSerializer(serializers.Serializer):
    email = serializers.CharField(required=False, allow_blank=True)
    username_or_email = serializers.CharField(required=False, allow_blank=True)
    password = serializers.CharField(write_only=True, required=False, allow_blank=True)

    def validate(self, data):
        raw_email = (data.get('email') or data.get('username_or_email') or '').strip()
        password = data.get('password', '')

        if not raw_email:
            raise serializers.ValidationError({'email': 'Email address is required.'})
        if not password:
            raise serializers.ValidationError({'password': 'Password is required.'})

        try:
            validate_email(raw_email)
        except DjangoValidationError:
            raise serializers.ValidationError({
                'email': 'Please sign in using a valid registered email address.'
            })

        found_user = User.objects.filter(email__iexact=raw_email).first()
        if not found_user:
            raise serializers.ValidationError(
                f"No account is registered with '{raw_email}'. Please sign up with this email first."
            )

        # Authenticate using the exact canonical username stored in the database
        user = authenticate(username=found_user.username, password=password)
        if user is None:
            raise serializers.ValidationError('That password is not correct. Please try again.')

        if not user.is_active:
            raise serializers.ValidationError('This user account is disabled.')

        data['user'] = user
        return data

class AddressSerializer(serializers.ModelSerializer):
    class Meta:
        model = Address
        fields = ('id', 'user', 'street_address', 'city', 'subcity_or_zone', 'is_default', 'created_at')
        read_only_fields = ('id', 'user', 'created_at')

    def create(self, validated_data):
        request = self.context.get('request')
        validated_data['user'] = request.user
        if validated_data.get('is_default', False):
            Address.objects.filter(user=request.user, is_default=True).update(is_default=False)
        return super().create(validated_data)

    def update(self, instance, validated_data):
        request = self.context.get('request')
        if validated_data.get('is_default', False):
            Address.objects.filter(user=request.user, is_default=True).exclude(pk=instance.pk).update(is_default=False)
        return super().update(instance, validated_data)

class PasswordResetRequestSerializer(serializers.Serializer):
    email = serializers.EmailField()

    def validate_email(self, value):
        if not User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError('No active user account found with this email address.')
        return value

class PasswordResetConfirmSerializer(serializers.Serializer):
    email = serializers.EmailField(required=False, allow_blank=True)
    otp_code = serializers.CharField(required=False, allow_blank=True, max_length=10)
    uidb64 = serializers.CharField(required=False, allow_blank=True)
    token = serializers.CharField(required=False, allow_blank=True)
    new_password = serializers.CharField(min_length=6, write_only=True)

    def validate(self, data):
        email = data.get('email', '').strip()
        otp_code = data.get('otp_code', '').strip()
        uidb64 = data.get('uidb64', '').strip()
        token = data.get('token', '').strip()

        from .models import PasswordResetOTP
        from django.utils import timezone

        # Scenario 1: OTP Code verification
        if otp_code:
            if not email:
                raise serializers.ValidationError({'email': 'Email is required when resetting password with an OTP code.'})
            user = User.objects.filter(email__iexact=email).first()
            if not user:
                raise serializers.ValidationError({'email': 'No account found with this email address.'})

            otp_obj = PasswordResetOTP.objects.filter(
                user=user,
                otp_code=otp_code,
                is_used=False
            ).order_by('-created_at').first()

            if not otp_obj:
                raise serializers.ValidationError({'otp_code': 'Invalid OTP code. Please check your email or request a new code.'})

            if timezone.now() > otp_obj.expires_at:
                raise serializers.ValidationError({'otp_code': 'This OTP code has expired. Please request a new code.'})

            data['user'] = user
            data['otp_obj'] = otp_obj
            return data

        # Scenario 2: Legacy uidb64 + token verification
        if uidb64 and token:
            try:
                uid = force_str(urlsafe_base64_decode(uidb64))
                user = User.objects.get(pk=uid)
            except (TypeError, ValueError, OverflowError, User.DoesNotExist):
                raise serializers.ValidationError({'uidb64': 'Invalid reset link user ID.'})

            token_generator = PasswordResetTokenGenerator()
            if not token_generator.check_token(user, token):
                raise serializers.ValidationError({'token': 'Invalid or expired reset token.'})

            data['user'] = user
            return data

        raise serializers.ValidationError('Either a valid 6-digit OTP code or reset link credentials must be provided.')

class NotificationSerializer(serializers.ModelSerializer):
    from .models import Notification
    
    class Meta:
        from .models import Notification
        model = Notification
        fields = ['id', 'title', 'message', 'link', 'is_read', 'created_at']


class StaffUserSerializer(serializers.ModelSerializer):
    """Serializer for Admin-managed staff accounts and roles (SRS FR-D10)."""

    password = serializers.CharField(
        write_only=True,
        required=False,
        allow_blank=True,
        min_length=6,
    )
    email = serializers.EmailField(required=False, allow_blank=False)
    username = serializers.CharField(required=False, allow_blank=True, max_length=150)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=20)
    role = serializers.ChoiceField(choices=User.ROLE_CHOICES, required=False)

    class Meta:
        model = User
        fields = (
            'id',
            'username',
            'email',
            'phone',
            'first_name',
            'last_name',
            'role',
            'is_active',
            'is_staff',
            'date_joined',
            'last_login',
            'password',
        )
        read_only_fields = ('id', 'is_staff', 'date_joined', 'last_login')

    def validate_email(self, value):
        normalized = (value or '').strip().lower()
        if not normalized:
            raise serializers.ValidationError('Email address is required.')
        qs = User.objects.filter(email__iexact=normalized)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError('A user with this email address already exists.')
        return normalized

    def validate_username(self, value):
        cleaned = (value or '').strip()
        if not cleaned:
            return ''
        if len(cleaned) < 3:
            raise serializers.ValidationError('Username must be at least 3 characters long.')
        qs = User.objects.filter(username__iexact=cleaned)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError('That username is already taken.')
        return cleaned

    def validate_phone(self, value):
        cleaned = (value or '').strip()
        if not cleaned:
            return ''
        norm = normalize_ethiopian_phone(cleaned)
        validate_ethiopian_phone(norm)
        qs = User.objects.filter(phone=norm)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError('A user with this phone number already exists.')
        return norm

    def validate(self, attrs):
        if self.instance is None:
            if not attrs.get('email'):
                raise serializers.ValidationError({'email': 'Email address is required.'})
            password = attrs.get('password') or ''
            if len(password) < 6:
                raise serializers.ValidationError({'password': 'Password must be at least 6 characters long.'})
            if not attrs.get('role'):
                attrs['role'] = 'MANAGER'

            if not attrs.get('username'):
                import re
                base = re.sub(r'[^a-zA-Z0-9_]', '', attrs['email'].split('@')[0]) or 'staff'
                candidate = base
                idx = 1
                while User.objects.filter(username__iexact=candidate).exists():
                    candidate = f"{base}{idx}"
                    idx += 1
                attrs['username'] = candidate
        else:
            if 'username' in attrs and not attrs['username']:
                attrs.pop('username')
            if 'password' in attrs and not attrs['password']:
                attrs.pop('password')
        return attrs

    def create(self, validated_data):
        password = validated_data.pop('password')
        role = validated_data.get('role', 'MANAGER')
        user = User(
            **validated_data,
            is_staff=role in ('ADMIN', 'MANAGER'),
        )
        user.set_password(password)
        user.save()
        return user

    def update(self, instance, validated_data):
        password = validated_data.pop('password', None)
        for attr, val in validated_data.items():
            setattr(instance, attr, val)
        instance.is_staff = instance.role in ('ADMIN', 'MANAGER') or instance.is_superuser
        if password:
            instance.set_password(password)
        instance.save()
        return instance


class PushSubscriptionSerializer(serializers.Serializer):
    endpoint = serializers.URLField(max_length=600)
    keys = serializers.DictField(child=serializers.CharField(), required=False)
    p256dh = serializers.CharField(max_length=255, required=False, allow_blank=True)
    auth = serializers.CharField(max_length=255, required=False, allow_blank=True)
    user_agent = serializers.CharField(max_length=255, required=False, allow_blank=True)

    def validate(self, attrs):
        keys = attrs.get('keys') or {}
        p256dh = (attrs.get('p256dh') or keys.get('p256dh') or '').strip()
        auth = (attrs.get('auth') or keys.get('auth') or '').strip()
        if not p256dh or not auth:
            raise serializers.ValidationError('Push subscription keys (p256dh and auth) are required.')
        attrs['p256dh'] = p256dh
        attrs['auth'] = auth
        return attrs
