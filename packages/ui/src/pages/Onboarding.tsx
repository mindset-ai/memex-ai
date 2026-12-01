import { useCallback, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Alert } from '../components/ui/Alert';
import { computeReturnLanding, useAuth } from '../components/AuthContext';
import { Logo } from '../components/Logo';
import { updateProfileApi } from '../api/client';
import { localDestination } from '../utils/destination';
import { SetupWorkspace } from './SetupWorkspace';

export function Onboarding() {
  const { session } = useAuth();
  // spec-629: new users set up their workspace here; everyone else only gives a name.
  if (session?.workspaceSetup === 'workspace') return <SetupWorkspace />;
  return <NameOnboarding />;
}

function NameOnboarding() {
  const { token, user, session, updateSession } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const destination = localDestination(params.get('next')) ?? '/';
  const [name, setName] = useState(user?.name ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = name.trim();
      if (!trimmed) return;
      setSubmitting(true);
      setError(null);
      try {
        const session = await updateProfileApi(token, trimmed);
        updateSession(session);
        navigate(destination);
      } catch (err) {
        setSubmitting(false);
        setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
      }
    },
    [name, token, updateSession, navigate, destination]
  );

  // Someone who already has a name is done here. Go straight to where they land rather
  // than via `/`: right after Create workspace this screen renders for a moment (the
  // session no longer needs setup), and a hop through `/` showed in the address bar
  // between two visits to Home.
  if (user?.name) {
    const explicit = localDestination(params.get('next'));
    const landing = explicit ?? (session ? computeReturnLanding(session) : null) ?? '/';
    return <Navigate to={landing} replace />;
  }

  return (
    <div className="min-h-screen bg-page flex items-center justify-center p-6">
      <div className="max-w-md w-full">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-semibold text-heading mb-2 flex justify-center">
            <Logo className="h-7" />
          </h1>
          <p className="text-sm text-secondary">Welcome! Let's set up your profile.</p>
        </div>

        <form onSubmit={onSubmit} className="p-6 rounded-xl border border-edge bg-card space-y-4">
          <label className="block">
            <span className="block text-sm text-secondary mb-1">What's your name?</span>
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your display name"
              maxLength={100}
            />
          </label>

          {error && (
            <Alert variant="danger" size="md">
              {error}
            </Alert>
          )}

          <div className="flex justify-end">
            <Button type="submit" disabled={!name.trim() || submitting}>
              {submitting ? 'Saving…' : 'Continue'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
