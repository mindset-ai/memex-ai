// spec-629: Set up your workspace. One screen after email verification: the person's name,
// their organization and their Memex, created together by the server. An organization they
// can already join through their email domain is offered first.

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { useAuth } from '../components/AuthContext';
import { Logo } from '../components/Logo';
import { ThemeSwitch } from '../components/ThemeSwitch';
import {
  WorkspaceSetupApiError,
  createWorkspaceApi,
  getWorkspaceSetupOptionsApi,
  joinOfferedOrgApi,
  previewWorkspaceAddressApi,
  type WorkspaceAddressPreview,
  type WorkspaceField,
  type WorkspaceSetupOffer,
} from '../api/client';
import { provisionPersonalMemex } from '../api/provision';
import { localDestination } from '../utils/destination';
import { trackAnonymous } from '../hooks/useTelemetry';

const PREVIEW_DELAY_MS = 250;

type FieldErrors = Partial<Record<WorkspaceField, string>>;

function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block">
        <span className="block text-sm text-secondary mb-1">{label}</span>
        {children}
      </label>
      {hint && !error && <span className="block text-xs text-muted mt-1">{hint}</span>}
      {error && (
        <span role="alert" className="block text-xs text-status-danger-text mt-1">
          {error}
        </span>
      )}
    </div>
  );
}

export function SetupWorkspace() {
  const { token, session, updateSession } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const destination = localDestination(params.get('next'));
  const returning = session?.user.experience === 'returning'; // spec-633

  const [loaded, setLoaded] = useState(false);
  const [offers, setOffers] = useState<WorkspaceSetupOffer[]>([]);
  const [creatingInstead, setCreatingInstead] = useState(false);
  const [name, setName] = useState('');
  const [orgName, setOrgName] = useState('');
  const [memexName, setMemexName] = useState('Main');
  const [editingAddress, setEditingAddress] = useState(false);
  const [orgSlug, setOrgSlug] = useState('');
  const [memexSlug, setMemexSlug] = useState('');
  const [preview, setPreview] = useState<WorkspaceAddressPreview | null>(null);
  // The names `preview` was worked out from, so a stale address is never submitted.
  const [previewedNames, setPreviewedNames] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const previewRun = useRef(0);
  const viewRecorded = useRef(false);
  // The workspace exists before its request returns (default content is seeded after the
  // commit), and the session refresh that event triggers moves the person on from this screen.
  // By the time the request returns they may have clicked somewhere else, so a request that
  // finishes after this screen has gone must not navigate them again.
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  // spec-632: counted once the screen is showing. There is no tenant yet, so this goes to the
  // flat ingress, which still attributes it to the signed-in user.
  useEffect(() => {
    if (!loaded || viewRecorded.current) return;
    viewRecorded.current = true;
    trackAnonymous('setup.viewed');
  }, [loaded]);

  useEffect(() => {
    let active = true;
    getWorkspaceSetupOptionsApi(token)
      .then((options) => {
        if (!active) return;
        setName(options.name);
        setOrgName(options.orgName);
        setMemexName(options.memexName);
        setOffers(options.pendingOrgs);
      })
      .catch(() => {
        // The form still works without suggestions or offers.
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [token]);

  const currentNames = `${orgName}\n${memexName}`;
  useEffect(() => {
    if (!orgName.trim() || !memexName.trim()) {
      setPreview(null);
      return;
    }
    const run = ++previewRun.current;
    const timer = window.setTimeout(() => {
      previewWorkspaceAddressApi(token, {
        orgName,
        memexName,
        orgSlug: editingAddress ? orgSlug : undefined,
        memexSlug: editingAddress ? memexSlug : undefined,
      })
        .then((result) => {
          if (run !== previewRun.current) return;
          setPreview(result);
          setPreviewedNames(`${orgName}\n${memexName}`);
        })
        .catch(() => {
          // The server validates again on submit, so a missed preview costs nothing.
        });
    }, PREVIEW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [token, orgName, memexName, orgSlug, memexSlug, editingAddress]);

  function startEditingAddress(next?: { orgSlug?: string }) {
    setOrgSlug(next?.orgSlug ?? preview?.orgSlug ?? '');
    setMemexSlug(preview?.memexSlug ?? '');
    setEditingAddress(true);
  }

  function showError(err: unknown) {
    if (err instanceof WorkspaceSetupApiError && err.field) {
      setFieldErrors({ [err.field]: err.message });
      if (err.field === 'orgSlug' || err.field === 'memexSlug') {
        startEditingAddress(err.suggestion ? { orgSlug: err.suggestion } : undefined);
      }
      return;
    }
    setFormError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
  }

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    const previewIsCurrent = previewedNames === currentNames;
    setSubmitting(true);
    setFieldErrors({});
    setFormError(null);
    try {
      const result = await createWorkspaceApi(token, {
        name,
        orgName,
        memexName,
        // The address on screen is the address they get. If the names changed and the preview
        // has not caught up, the server derives the address from the names submitted.
        orgSlug: editingAddress ? orgSlug : previewIsCurrent ? preview?.orgSlug : undefined,
        memexSlug: editingAddress ? memexSlug : previewIsCurrent ? preview?.memexSlug : undefined,
      });
      // Default content is retried here if it did not finish; the Memex works either way.
      if (!result.provisioned) await provisionPersonalMemex().catch(() => undefined);
      updateSession(result.session);
      if (onScreen.current) navigate(destination ?? result.landing, { replace: true });
    } catch (err) {
      setSubmitting(false);
      showError(err);
    }
  }

  async function onJoin(offer: WorkspaceSetupOffer) {
    setSubmitting(true);
    setFieldErrors({});
    setFormError(null);
    try {
      const { session } = await joinOfferedOrgApi(token, { orgId: offer.orgId, name });
      updateSession(session);
      if (onScreen.current) navigate(destination ?? '/', { replace: true });
    } catch (err) {
      setSubmitting(false);
      showError(err);
    }
  }

  // spec-662 dec-6: the light/dark switch sits in the card, as its own labelled row, so a
  // newcomer can't miss it. It reads and writes ThemeContext like the sidebar button.
  const appearanceField = (
    <div role="group" aria-labelledby="setup-appearance-label">
      <span id="setup-appearance-label" className="block text-sm text-secondary mb-1">
        Appearance
      </span>
      <ThemeSwitch />
    </div>
  );

  const nameField = (
    <Field label="Your name" error={fieldErrors.name}>
      <Input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Your display name"
        maxLength={100}
      />
    </Field>
  );
  const showOffers = offers.length > 0 && !creatingInstead;
  const host = window.location.host;
  const addressProblem =
    preview?.orgSlugError === 'taken'
      ? 'That address is already taken'
      : preview?.orgSlugError === 'invalid' || preview?.memexSlugError === 'invalid'
        ? "That address can't be used"
        : undefined;

  return (
    <div className="min-h-screen bg-page flex items-center justify-center p-6">
      <div className="max-w-md w-full">
        <div className="text-center mb-8">
          <div className="text-2xl font-semibold text-heading mb-4 flex justify-center">
            <Logo className="h-7" />
          </div>
          <h1 className="text-xl font-semibold text-heading mb-1">Set up your workspace</h1>
          <p className="text-sm text-secondary">
            {showOffers
              ? 'People from your company are already using Memex.'
              : `${returning ? 'Welcome back. ' : ''}Your organization holds your team. Your Memex is where your Specs and Standards live.`}
          </p>
        </div>

        {!loaded ? null : showOffers ? (
          <div className="p-6 rounded-xl border border-edge bg-card space-y-4">
            {nameField}
            {appearanceField}
            {offers.map((offer) => (
              <div key={offer.orgId} className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-primary wrap-break-word">{offer.name}</div>
                  <div className="text-xs text-muted">Open to {offer.domain} email addresses</div>
                </div>
                <Button
                  type="button"
                  disabled={!name.trim() || submitting}
                  onClick={() => void onJoin(offer)}
                >
                  Join
                </Button>
              </div>
            ))}
            {formError && (
              <Alert variant="danger" size="md">
                {formError}
              </Alert>
            )}
            <button
              type="button"
              onClick={() => setCreatingInstead(true)}
              className="text-sm text-secondary hover:text-primary"
            >
              Create a new organization instead
            </button>
          </div>
        ) : (
          <form onSubmit={onCreate} className="p-6 rounded-xl border border-edge bg-card space-y-4">
            {nameField}
            <Field label="Organization name" error={fieldErrors.orgName}>
              <Input
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                placeholder="Your company name"
                maxLength={100}
              />
            </Field>
            <Field label="Memex name" error={fieldErrors.memexName}>
              <Input value={memexName} onChange={(e) => setMemexName(e.target.value)} maxLength={100} />
            </Field>

            {editingAddress ? (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Organization address" error={fieldErrors.orgSlug ?? addressProblem}>
                  <Input
                    value={orgSlug}
                    onChange={(e) => setOrgSlug(e.target.value.toLowerCase())}
                    maxLength={39}
                  />
                </Field>
                <Field label="Memex address" error={fieldErrors.memexSlug}>
                  <Input
                    value={memexSlug}
                    onChange={(e) => setMemexSlug(e.target.value.toLowerCase())}
                    maxLength={39}
                  />
                </Field>
              </div>
            ) : null}

            {preview && (
              <div className="text-xs text-muted flex items-center justify-between gap-2">
                <span data-testid="workspace-address" className="break-all">
                  {host}/{preview.path}
                </span>
                {!editingAddress && (
                  <button
                    type="button"
                    onClick={() => startEditingAddress()}
                    className="shrink-0 text-secondary hover:text-primary"
                  >
                    Change address
                  </button>
                )}
              </div>
            )}

            {appearanceField}

            {formError && (
              <Alert variant="danger" size="md">
                {formError}
              </Alert>
            )}

            <div className="flex justify-end">
              <Button
                type="submit"
                disabled={!name.trim() || !orgName.trim() || !memexName.trim() || submitting}
              >
                {submitting ? 'Creating…' : 'Create workspace'}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
