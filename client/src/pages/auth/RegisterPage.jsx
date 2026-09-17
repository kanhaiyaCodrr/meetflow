import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { AuthLayout } from '../../components/auth/AuthLayout';
import { FormField } from '../../components/auth/FormField';
import { PasswordField } from '../../components/auth/PasswordField';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useAuth } from '../../hooks/useAuth';
import { authErrorToFieldErrors } from '../../utils/apiErrors';
import { evaluatePassword } from '../../utils/passwordRules';

/**
 * Create an account. Registration signs the visitor in on purpose: making
 * someone create a password and then type it again a second later is friction
 * with no security value, since the server just minted the session.
 */
export function RegisterPage() {
  const { signUp, isAuthenticated } = useAuth();
  const navigate = useNavigate();

  const [values, setValues] = useState({ name: '', email: '', password: '', confirmPassword: '' });
  const [touched, setTouched] = useState({});
  const [serverErrors, setServerErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // Mirrors server/src/validation/auth.schemas.js. Computed (not stored) so the
  // form cannot show a stale verdict after an edit.
  const clientErrors = useMemo(() => {
    const errors = {};
    const name = values.name.trim();
    if (name.length < 2) errors.name = 'Enter your full name';
    else if (name.length > 80) errors.name = 'Use 80 characters or fewer';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(values.email.trim())) errors.email = 'Enter a valid email address';

    if (!evaluatePassword(values.password).allMet) errors.password = 'Use 10+ characters with a letter and a number';

    if (values.confirmPassword && values.confirmPassword !== values.password) {
      errors.confirmPassword = 'Passwords do not match';
    }
    return errors;
  }, [values]);

  const errorsShown = { ...serverErrors };
  for (const key of Object.keys(clientErrors)) {
    if (!serverErrors[key] && touched[key]) errorsShown[key] = clientErrors[key];
  }

  useEffect(() => {
    if (isAuthenticated) navigate('/dashboard', { replace: true });
  }, [isAuthenticated, navigate]);

  const setValue = (key) => (value) => {
    setValues((current) => ({ ...current, [key]: value }));
    setServerErrors((current) => (current[key] ? { ...current, [key]: undefined } : current));
  };

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting) return;

    setTouched({ name: true, email: true, password: true, confirmPassword: true });
    setServerErrors({});
    setFormError(null);

    if (Object.keys(clientErrors).length > 0) return;

    setSubmitting(true);
    try {
      await signUp({ name: values.name.trim(), email: values.email.trim(), password: values.password });
      navigate('/dashboard', { replace: true });
    } catch (error) {
      const mapped = authErrorToFieldErrors(error);
      setServerErrors(mapped);
      if (error?.code === 'EMAIL_ALREADY_REGISTERED') {
        setFormError('That email already has an account.');
      } else if (error?.code === 'RATE_LIMITED') {
        setFormError('Too many attempts from this address. Please wait a minute.');
      } else if (!Object.keys(mapped).length) {
        setFormError(error?.message ?? 'We could not create the account. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      eyebrow="Get started"
      title="Create your MeetFlow account"
      subtitle="Your name appears to other participants; the email is only used to sign in."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-accent underline-offset-4 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {formError ? (
          <Alert tone="error">
            {formError}{' '}
            <Link to="/login" className="font-medium underline underline-offset-2">
              Sign in instead
            </Link>
          </Alert>
        ) : null}

        <FormField
          label="Full name"
          value={values.name}
          onChange={setValue('name')}
          onBlur={() => setTouched((t) => ({ ...t, name: true }))}
          error={errorsShown.name}
          autoComplete="name"
          disabled={submitting}
          placeholder="Ada Lovelace"
          required
        />

        <FormField
          label="Email"
          type="email"
          value={values.email}
          onChange={setValue('email')}
          onBlur={() => setTouched((t) => ({ ...t, email: true }))}
          error={errorsShown.email}
          autoComplete="email"
          inputMode="email"
          disabled={submitting}
          placeholder="you@company.com"
          required
        />

        <PasswordField
          label="Password"
          value={values.password}
          onChange={setValue('password')}
          onBlur={() => setTouched((t) => ({ ...t, password: true }))}
          error={errorsShown.password}
          autoComplete="new-password"
          showStrength
          disabled={submitting}
        />

        <FormField
          label="Confirm password"
          type="password"
          value={values.confirmPassword}
          onChange={setValue('confirmPassword')}
          onBlur={() => setTouched((t) => ({ ...t, confirmPassword: true }))}
          error={errorsShown.confirmPassword}
          autoComplete="new-password"
          disabled={submitting}
          required
        />

        <Button type="submit" size="lg" loading={submitting} className="w-full">
          {submitting ? 'Creating account' : 'Create account'}
        </Button>

        <p className="text-center text-[12px] leading-relaxed text-ink-faint">
          Passwords are hashed with bcrypt before they are stored; the plain value never reaches MySQL or the API
          response.
        </p>
      </form>
    </AuthLayout>
  );
}
