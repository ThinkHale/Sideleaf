import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { authClient } from '../api';
import { Brand } from './Brand';

function tokenFromAddress() {
  return new URLSearchParams(window.location.hash.slice(1)).get('token');
}

// Reached two ways: from "Forgot your password?", and from the emailed link,
// which carries its token in the address fragment.
export function ResetPassword() {
  const [token, setToken] = useState(tokenFromAddress),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [done, setDone] = useState('');

  async function submit(form: FormData) {
    if (!token) {
      const result = await authClient.requestPasswordReset({ email: String(form.get('email')) });
      if (result.error) return setError(result.error.message || 'The link could not be requested.');
      return setDone(
        'If that address has a Sideleaf account, a link to choose a new password is on its way. It works for one hour.',
      );
    }
    const newPassword = String(form.get('password'));
    if (newPassword !== String(form.get('confirmation')))
      return setError('The two passwords are different.');
    const result = await authClient.resetPassword({ newPassword, token });
    if (result.error?.code === 'INVALID_TOKEN') {
      window.history.replaceState(null, '', window.location.pathname);
      setToken(null);
      return setError('That link has expired or was already used. Request a new one below.');
    }
    if (result.error) return setError(result.error.message || 'The password was not changed.');
    window.history.replaceState(null, '', window.location.pathname);
    setDone('Your password is changed. Sign in with it here or in the Sideleaf app.');
  }

  return (
    <main className="auth-layout">
      <div className="auth-aside">
        <Brand variant="tagline" className="auth-brand" />
      </div>
      <section className="auth-form">
        <div className="auth-content">
          <Brand className="mobile-brand" />
          <h2>{token ? 'Choose a new password' : 'Reset your password'}</h2>
          {done ? (
            <p role="status">{done}</p>
          ) : (
            <form
              key={token ? 'choose' : 'request'}
              aria-busy={busy}
              onSubmit={async (event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                setBusy(true);
                setError('');
                try {
                  await submit(form);
                } catch {
                  setError('Sideleaf could not be reached. Try again in a moment.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              <fieldset className="auth-fields" disabled={busy}>
                {token ? (
                  <>
                    <label>
                      New password
                      <input
                        name="password"
                        type="password"
                        autoComplete="new-password"
                        required
                        minLength={10}
                      />
                      <small>At least 10 characters</small>
                    </label>
                    <label>
                      Repeat new password
                      <input
                        name="confirmation"
                        type="password"
                        autoComplete="new-password"
                        required
                        minLength={10}
                      />
                    </label>
                  </>
                ) : (
                  <label>
                    Email
                    <input name="email" type="email" autoComplete="email" required />
                  </label>
                )}
              </fieldset>
              <button className="primary" disabled={busy}>
                {busy ? 'Please wait…' : token ? 'Save new password' : 'Email me a link'}
                <ArrowRight size={17} />
              </button>
            </form>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <a className="auth-forgot" href="/">
            Return to sign in
          </a>
        </div>
      </section>
    </main>
  );
}
