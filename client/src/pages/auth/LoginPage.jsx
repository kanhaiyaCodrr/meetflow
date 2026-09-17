import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import { AuthLayout } from '../../components/auth/AuthLayout';
import { FormField } from '../../components/auth/FormField';
import { PasswordField } from '../../components/auth/PasswordField';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useAuth } from '../../hooks/useAuth';
import { authErrorToFieldErrors, genericAuthFailure } from '../../utils/apiErrors';
import { safeRedirect } from '../../utils/redirect';

/**
 * Sign in.
 *
 * The API answers every bad credential with the same generic message, so this
 * page must not try to be more specific than the server knows — it surfaces the
 * one sentence plus a retry, and only maps field-level details when the failure
 * is a validation error (VALIDATION_FAILED), which is the case where the server
 * genuinely does know which field is wrong.
 */
export function LoginPage() {
  const { signIn, isAuthenticated, notice, dismissNotice } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [values, setValues] = useState({ email: '', password: '' });
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // Where ProtectedRoute meant to send us. Only same-origin paths are honoured,
  // so a crafted ?next=https://evil.test cannot bounce a session elsewhere.
  const target = safeRedirect(location.state?.from);

  useEffect(() => {
    if (isAuthenticated) navigate(target, { replace: true });
  }, [isAuthenticated, navigate, target]);

  const setValue = (key) => (value) => {
    setValues((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => (current[key] ? { ...current, [key]: undefined } : current));
  };

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting) return;

    const missing = {};
    if (!values.email.trim()) missing.email = 'Enter your email';
    if (!values.password) missing.password = 'Enter your password';
    if (Object.keys(missing).length > 0) {
      setFieldErrors(missing);
      return;
    }

    setSubmitting(true);
    setFormError(null);
    dismissNotice?.();

    try {
      await signIn({ email: values.email.trim(), password: values.password });
      // Password is cleared before anything else: it stays in memory only as
      // long as the submit needs it.
      setValues({ email: values.email, password: '' });
      navigate(target, { replace: true });
    } catch (error) {
      const mapped = authErrorToFieldErrors(error);
      setFieldErrors(mapped);
      // A wrong password is not the user's fault to debug per-field, so it
      // reads as one sentence above the form rather than under the input.
      if (!mapped.password && !mapped.email) setFormError(genericAuthFailure(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      eyebrow="Welcome back"
      title="Sign in to MeetFlow"
      subtitle="Your account manages the meetings you host and the history they leave behind."
      footer={
        <>
          New here?{' '}
          <Link to="/register" className="font-medium text-accent underline-offset-4 hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {notice && !formError ? <Alert tone="info">{NOTICE_COPY[notice] ?? NOTICE_FALLBACK}</Alert> : null}
        {formError ? <Alert tone="error">{formError}</Alert> : null}

        <FormField
          label="Email"
          type="email"
          value={values.email}
          onChange={setValue('email')}
          error={fieldErrors.email}
          autoComplete="username"
          inputMode="email"
          disabled={submitting}
          placeholder="you@company.com"
        />

        <PasswordField
          value={values.password}
          onChange={setValue('password')}
          error={fieldErrors.password}
          autoComplete="current-password"
          disabled={submitting}
        />

        <Button type="submit" size="lg" loading={submitting} className="w-full">
          {submitting ? 'Signing in' : 'Sign in'}
        </Button>

        <p className="pt-1 text-center text-[12px] leading-relaxed text-ink-faint">
          Sessions use a short-lived access token held in memory and an httpOnly refresh cookie — never
          <code className="code-chip mx-1">localStorage</code>.
        </p>
      </form>
    </AuthLayout>
  );
}

const NOTICE_COPY = {
  expired: 'Your session expired. Sign in again to continue.',
  invalid: 'We could not trust your session token. Please sign in again.',
  offline: 'Cannot reach the server right now — your session is still saved for when it returns.',
};

const NOTICE_FALLBACK = 'Please sign in again.';
