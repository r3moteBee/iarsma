// Phase 0 work items 6 + 7 — OAuth 2.1 + PKCE flow + login UI.
// Phase 4 — responsive shell layout with sidebar, top bar, bottom nav.

import { Provider as JotaiProvider, useAtom, useAtomValue, useSetAtom, useStore } from 'jotai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  actionLog,
  agentContextAtom,
  authStorage,
  authVersionAtom,
  cacheStorage,
  isSignedInAtom,
  tokensAtom,
  undoRegistry,
} from './auth-state.js';
import { composeStateAtom } from './compose-state.js';
import { loadConfig, type ShellConfig } from './config.js';
import { useMailboxList } from './generated/capabilities/mailbox-list.js';
import { useLabelList } from './generated/capabilities/label-list.js';
import { useSessionGet } from './generated/capabilities/session-get.js';
import { useBreakpoint } from './hooks/use-media-query.js';
import { keyboardHelpOpenAtom } from './keyboard-state.js';
import {
  mailLayoutAtom,
  mailboxListDataAtom,
  pendingDeleteUndoAtom,
  searchQueryAtom,
  selectedMailboxIdAtom,
  selectedThreadIdAtom,
  type MailLayout as MailLayoutType,
} from './mail-state.js';
import { resolveMoveUndo } from './runtime/move-undo.js';
import { activeViewAtom } from './nav-state.js';
import type { ActiveView } from './nav-state.js';
import {
  IarsmaProvider,
  cachedInvoker,
  jmapInvoker,
  loggingInvoker,
  useInvoker,
  type Invoker,
} from './runtime/index.js';
import {
  inMemoryAgentMetadataStore,
  indexedDbAgentMetadataStore,
} from './runtime/agent-metadata-store.js';
import { announceUnreadDelta, updateTabTitle } from './runtime/new-mail-notify.js';
import { toCalendarViewEvent } from './runtime/calendar-transform.js';
import { localTokenIssuer } from './runtime/local-token-issuer.js';
import { stalwartApiKeyIssuer } from './runtime/stalwart-apikey-issuer.js';
import type { AgentTokenInfo } from './runtime/agent-token-issuer.js';
import { getAccessToken, handleCallback, signOut } from './runtime/oauth.js';
import {
  clearCapabilityCache,
  createAuthTokenAccess,
  type AuthTokenAccess,
} from './runtime/auth-session.js';
import { replaceCallbackUrlWithHome, useRouter } from './hooks/use-router.js';
import { themePreferenceAtom, resolveTheme } from './runtime/theme.js';
import { accentAtom, applyAppearance, densityAtom } from './runtime/appearance.js';
import { hiddenCalendarIdsAtom, toggleCalendarId } from './runtime/calendar-visibility.js';
import { createSendBuffer, type SendBuffer } from './runtime/send-buffer.js';
import { SendBufferProvider, useOutboxCount } from './runtime/send-buffer-context.js';
import type {
  MailModifyInput,
  MailSendInput,
  MailSendResult,
  Session,
} from './runtime/jmap-client.js';
import type { LabelDef } from './runtime/label-registry.js';
import { DEFAULT_LABEL_COLOR } from './runtime/label-registry.js';
import { pushGenerationAtom, usePushSubscription } from './runtime/push-subscription.js';
import { BottomNav } from './components/bottom-nav.js';
import { SegmentedControl, type SegmentedOption } from './components/segmented-control.js';
import { Sidebar } from './components/sidebar.js';
import { toSidebarMailboxEntry } from './sidebar-mailbox-entry.js';
import { TopBar } from './components/top-bar.js';
import { ComposeView } from './views/compose-view.js';
import { ContactsView } from './views/contacts-view.js';
import { AgentDashboardView } from './views/agent-dashboard-view.js';
import { AgentSettingsView } from './views/agent-settings-view.js';
import { useAgentDashboard } from './runtime/use-agent-dashboard.js';
import {
  FilesView,
  type FileTreeNode,
  type FileContent as FilesViewContent,
  type CommitHistoryEntry,
} from './views/files-view.js';
import { githubClient, type GitHubConfig } from './runtime/github-client.js';
import { isEditableElement, isPlainShortcutKey } from './runtime/shortcut-keys.js';
import {
  indexedDbGitHubConfigStore,
  inMemoryGitHubConfigStore,
  type GitHubStoredConfig,
} from './runtime/github-config-store.js';
import { ActivityView } from './views/activity-view.js';
import { OutboxView } from './views/outbox-view.js';
import { activityFiltersAtom, useActivityLog } from './runtime/use-activity-log.js';
import { ApprovalsView } from './views/approvals-view.js';
import {
  jmapApprovalStore,
  type ApprovalRequest,
  type ApprovalStore,
} from './runtime/approval-store.js';
import { CalendarView, buildEventParticipants } from './views/calendar-view.js';
import { CalendarDialog, DeleteCalendarDialog } from './components/calendar-dialogs.js';
import { resolveCalendarDeleteState } from './runtime/calendar-delete-helpers.js';
import { CommandPalette, type CommandItem } from './components/command-palette.js';
import {
  CreateFolderDialog,
  RenameFolderDialog,
  DeleteFolderDialog,
} from './components/folder-dialogs.js';
import {
  CreateLabelDialog,
  RenameLabelDialog,
  RecolorLabelDialog,
  DeleteLabelDialog,
} from './components/label-dialogs.js';
import { SendToast } from './components/send-toast.js';
import { DeleteToast } from './components/delete-toast.js';
import { KeyboardHelpOverlay } from './views/keyboard-help-overlay.js';
import { SignedOutView } from './views/signed-out-view.js';
import { ThreadList } from './views/thread-list.js';
import { ThreadView } from './views/thread-view.js';
import layoutStyles from './styles/layout.module.css';
import mailLayoutStyles from './styles/mail-layout.module.css';

/**
 * Another tab signed in a different account over this tab's session. The
 * on-screen state (mailboxes, open thread, compose identity) belongs to the
 * old account; reboot the page so nothing acts on it with the new
 * account's credentials.
 */
function reloadForAccountChange(): void {
  if (typeof window !== 'undefined') window.location.reload();
}

/** Owner of cached capability rows: the stable id_token subject, else email. */
function cacheOwner(): string | null {
  const t = authStorage.loadTokens();
  return t?.subject ?? t?.email ?? null;
}

/** Token access for this config (see runtime/auth-session.ts). */
function useAuthTokenAccess(config: ShellConfig): AuthTokenAccess {
  const bumpAuth = useSetAtom(authVersionAtom);
  return useMemo(
    () =>
      createAuthTokenAccess({
        oauth: { config, storage: authStorage },
        cache: cacheStorage,
        onSessionEnded: () => bumpAuth((v) => v + 1),
        onAccountChanged: reloadForAccountChange,
      }),
    [config, bumpAuth],
  );
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'config_error'; message: string }
  | { kind: 'callback'; url: URL }
  | { kind: 'ready' };

export function App() {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [config, setConfig] = useState<ShellConfig | null>(null);

  const bumpAuth = useSetAtom(authVersionAtom);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Hydrate the auth-storage in-memory cache from the persistent
        // IndexedDB backing (D-050) before any code that calls
        // `authStorage.loadTokens()` runs. Bump the auth version so atoms
        // that read tokens recompute once the cache is populated.
        await authStorage.ready();
        if (cancelled) return;
        bumpAuth((v) => v + 1);

        const cfg = await loadConfig();
        if (cancelled) return;
        setConfig(cfg);

        const url = typeof window !== 'undefined' ? new URL(window.location.href) : null;
        if (url !== null && (url.searchParams.has('code') || url.searchParams.has('error'))) {
          setPhase({ kind: 'callback', url });
        } else {
          // PR 44 — proactive expiry-or-refresh gate. If tokens exist
          // and the access_token is past its TTL (or about to be),
          // `getAccessToken` either refreshes via refresh_token or,
          // when the refresh token is rejected, clears storage (and the
          // capability cache). Either way, the next render sees the
          // truth: a usable token, or no token (→ SignedOutView)
          // instead of a stale Bearer fired at JMAP that returns 401
          // and triggers the browser's native Basic-auth popup. A
          // transient failure (offline) keeps the tokens; the shell
          // renders and its token accessors retry the refresh.
          const stored = authStorage.loadTokens();
          if (stored !== null) {
            try {
              await getAccessToken({
                config: cfg,
                storage: authStorage,
                onSessionEnded: () => clearCapabilityCache(cacheStorage),
                onAccountChanged: reloadForAccountChange,
              });
            } catch (e) {
              // eslint-disable-next-line no-console
              console.warn('[iarsma] token refresh at startup failed; will retry:', e);
            }
            // Bump so atoms pick up refreshed or now-null tokens.
            bumpAuth((v) => v + 1);
          }
          if (cancelled) return;
          setPhase({ kind: 'ready' });
        }
      } catch (e) {
        if (cancelled) return;
        setPhase({
          kind: 'config_error',
          message: e instanceof Error ? e.message : String(e),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bumpAuth]);

  if (phase.kind === 'loading' || (config === null && phase.kind !== 'config_error')) {
    return (
      <main aria-busy="true">
        <p>Loading…</p>
      </main>
    );
  }

  if (phase.kind === 'config_error') {
    return (
      <main role="alert">
        <h1>Iarsma — configuration error</h1>
        <p>{phase.message}</p>
        <p>
          See <code>docs/stalwart-setup.md</code>.
        </p>
      </main>
    );
  }

  // After this point config is non-null.
  const cfg = config!;

  return (
    <JotaiProvider>
      {phase.kind === 'callback' ? (
        <CallbackView config={cfg} url={phase.url} onDone={() => setPhase({ kind: 'ready' })} />
      ) : (
        <ConnectedApp config={cfg} />
      )}
    </JotaiProvider>
  );
}

function ConnectedApp({ config }: { readonly config: ShellConfig }) {
  const setAgentContext = useSetAtom(agentContextAtom);
  // U-4 — surface a "Moved to Trash · Undo" toast the moment a UI
  // delete commits and its inverse is registered. useSetAtom returns a
  // stable setter, so referencing it in the invoker memo below doesn't
  // rebuild the invoker.
  const setPendingDeleteUndo = useSetAtom(pendingDeleteUndoAtom);
  // Stable Jotai store reference — never changes for the lifetime of
  // the JotaiProvider. Used inside onUndoRegistered to read
  // mailboxListDataAtom imperatively so the invoker useMemo doesn't
  // gain volatile mailbox-list deps.
  const store = useStore();
  // PR 44 — token accessor with auto-refresh (see useAuthTokenAccess).
  const { getAuthToken: getAuthTokenAsync, onUnauthorized } = useAuthTokenAccess(config);
  const invoker = useMemo<Invoker>(
    () =>
      // Three-layer composition (outermost → innermost):
      //   loggingInvoker — appends an action-log entry on every
      //                    successful invocation (D-052).
      //   cachedInvoker  — stale-while-revalidate persistent cache
      //                    (D-051). Cache hits skip the network but
      //                    are still logged.
      //   jmapInvoker    — actual JMAP fetch via the WASM client.
      loggingInvoker({
        inner: cachedInvoker({
          inner: jmapInvoker({
            baseUrl: config.jmapBaseUrl ?? config.oidcIssuer,
            getAuthToken: getAuthTokenAsync,
          }),
          store: cacheStorage,
          getOwner: cacheOwner,
        }),
        log: actionLog,
        undoRegistry,
        getIdentity: () => {
          const t = authStorage.loadTokens();
          if (t === null) return null;
          return { id: t.subject ?? t.email ?? 'unknown' };
        },
        // PR 44 — a 401 means the server no longer accepts our access
        // token although the local clock thinks it is valid (revoked
        // session, rotated keys, skewed clock). Force one refresh;
        // only if that is rejected does the session end (→ cache
        // cleared, SignedOutView).
        onUnauthorized,
        // U-4 — only UI deletes/moves get the act-then-undo toast; agent
        // operations are surfaced in the Activity log instead.
        onUndoRegistered: (info) => {
          if (info.callerClass !== 'ui') return;
          if (info.tool === 'mail.delete') {
            const emailIds = (info.params as { emailIds?: readonly string[] }).emailIds ?? [];
            setPendingDeleteUndo({
              seq: info.seq,
              count: emailIds.length,
              createdAtMs: Date.now(),
            });
            return;
          }
          const mailboxes = store.get(mailboxListDataAtom);
          const lookupMailboxName = (id: string): string =>
            mailboxes.find((m) => m.id === id)?.name ?? id;
          const move = resolveMoveUndo(info, lookupMailboxName);
          if (move !== null) {
            setPendingDeleteUndo({
              seq: move.seq,
              count: move.count,
              message: move.message,
              createdAtMs: Date.now(),
            });
          }
        },
      }),
    [config, getAuthTokenAsync, onUnauthorized, setPendingDeleteUndo, store],
  );
  // Populate the agent-context atom from config so capabilities and
  // agent-facing surfaces can read it without re-walking the config.
  useEffect(() => {
    setAgentContext(config.agentContext ?? null);
  }, [config, setAgentContext]);

  // PR 24 — SendBuffer holds outgoing mail.send for the configured
  // delay window. Constructed at the invoker scope so onFire goes
  // through the full logging+caching chain (one append per actual
  // send, not per buffer-enqueue).
  const sendBuffer = useMemo<SendBuffer>(
    () =>
      createSendBuffer({
        onFire: async (params) =>
          // Commit path (no dryRun option) → invoker returns the
          // natural MailSendResult, never a preview. The union
          // return signature of invoke is satisfied by the cast.
          (await invoker.invoke<MailSendInput, MailSendResult>(
            'mail.send',
            params,
          )) as MailSendResult,
        // PR 26 — purge the autosaved draft once the buffered send
        // commits. Buffer only calls this on a successful fire,
        // never on cancel, so Undo keeps the user's draft.
        onPurgeDraft: async (emailId) => {
          await invoker.invoke('mail.purge', { emailIds: [emailId] });
        },
      }),
    [invoker],
  );

  return (
    <IarsmaProvider value={invoker}>
      <SendBufferProvider value={sendBuffer}>
        <Shell config={config} />
      </SendBufferProvider>
    </IarsmaProvider>
  );
}

function Shell({ config }: { readonly config: ShellConfig }) {
  const isSignedIn = useAtomValue(isSignedInAtom);
  const themePreference = useAtomValue(themePreferenceAtom);
  const resolvedTheme = resolveTheme(themePreference);
  // Apply accent + density tokens to the document root so every
  // `var(--accent-h)` / `var(--density)` consumer downstream reflects
  // the user's choices. Effect dependency is the atom values, so
  // changing either picker re-runs the CSS-variable assignment.
  const accent = useAtomValue(accentAtom);
  const density = useAtomValue(densityAtom);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    applyAppearance(document.documentElement, accent, density);
  }, [accent, density]);
  useGlobalKeyboardShortcuts();

  if (!isSignedIn) {
    return (
      <main aria-label="Iarsma — sign in" data-theme={resolvedTheme}>
        <header>
          <h1>Iarsma</h1>
        </header>
        <SignedOutView config={config} />
        <KeyboardHelpOverlay />
      </main>
    );
  }

  return <SignedInShell config={config} resolvedTheme={resolvedTheme} />;
}

/**
 * Map a JMAP `ApprovalRequest` to the `ApprovalCardData` the view expects.
 * The summary is a one-line human-readable description of what the agent
 * is asking for — derived from the tool name + params.
 */
function toApprovalCard(req: ApprovalRequest): {
  readonly id: string;
  readonly toolName: string;
  readonly agentName: string;
  readonly summary: string;
  readonly requestedAt: string;
  readonly status: 'pending' | 'approved' | 'denied';
  readonly preview: unknown;
  readonly params: unknown;
} {
  return {
    id: req.id,
    toolName: req.toolName,
    agentName: req.requestingAgentName || req.requestingAgentId,
    summary: summarizeApproval(req),
    requestedAt: req.requestedAt,
    status: req.status,
    preview: req.preview,
    params: req.params,
  };
}

function summarizeApproval(req: ApprovalRequest): string {
  switch (req.toolName) {
    case 'mail.send': {
      const p = req.params as { subject?: unknown; to?: unknown };
      const to = Array.isArray(p.to) ? (p.to as Array<{ email?: unknown }>) : [];
      const first = to[0]?.email;
      if (typeof p.subject === 'string' && typeof first === 'string') {
        const more = to.length > 1 ? ` +${to.length - 1}` : '';
        return `Send "${p.subject}" to ${first}${more}`;
      }
      return req.toolName;
    }
    case 'mail.delete': {
      const ids = (req.params as { emailIds?: unknown }).emailIds;
      if (Array.isArray(ids)) {
        return `Move ${ids.length} ${ids.length === 1 ? 'email' : 'emails'} to Trash`;
      }
      return req.toolName;
    }
    case 'files.propose_write': {
      const p = req.params as { path?: unknown; message?: unknown };
      if (typeof p.path === 'string' && typeof p.message === 'string') {
        return `${p.path}: ${p.message}`;
      }
      return req.toolName;
    }
    default:
      return req.toolName;
  }
}

/**
 * Validate an approved action and return the function that runs it
 * (Phase 5b, D-053; mail tools D-062).
 *
 * The MCP server appends pending approvals but never executes them — the
 * browser holds the credentials (the user's GitHub PAT, the user's JMAP
 * session). When the human approves, the caller validates the action here,
 * flips the approval keyword to `$approval_approved`, and only then runs
 * the returned function, so a failed keyword write can't lead to a second
 * run of the same approval.
 *
 * Per-tool dispatch is intentionally explicit (no registry of executors)
 * so the auth posture for each new approve-able tool is reviewed
 * individually before it lands.
 */
function prepareApprovedAction(
  approval: ApprovalRequest,
  gh: ReturnType<typeof githubClient> | null,
  invoker: Invoker,
): () => Promise<void> {
  switch (approval.toolName) {
    case 'mail.send': {
      // D-062: an agent's send runs as the user's own commit, through the
      // logging invoker, with only the fields the Approvals card showed.
      const input = pickMailSendInput(approval.params);
      if (input === null) {
        throw new Error('mail.send approval is missing recipients, subject, identity or body.');
      }
      return async () => {
        await invoker.invoke('mail.send', input);
      };
    }
    case 'mail.delete': {
      const params = approval.params as { emailIds?: unknown } | null;
      const ids = params?.emailIds;
      if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
        throw new Error('mail.delete approval is missing emailIds.');
      }
      const emailIds = ids as string[];
      return async () => {
        await invoker.invoke('mail.delete', { emailIds });
      };
    }
    case 'mail.modify': {
      const input = pickMailModifyInput(approval.params);
      if (input === null) {
        throw new Error('mail.modify approval is missing emailIds or a mailbox change.');
      }
      return async () => {
        await invoker.invoke('mail.modify', input);
      };
    }
    case 'files.propose_write': {
      if (gh === null) {
        throw new Error(
          'Cannot execute files.propose_write — GitHub is not connected in the browser. ' +
            'Connect it under Settings → Files before approving.',
        );
      }
      const params = approval.params as {
        path?: unknown;
        content?: unknown;
        message?: unknown;
      };
      const preview = approval.preview as {
        diff?: { baseSha?: unknown; isCreate?: unknown };
      };
      if (
        typeof params.path !== 'string' ||
        typeof params.content !== 'string' ||
        typeof params.message !== 'string'
      ) {
        throw new Error('files.propose_write approval is missing path/content/message.');
      }
      const { path, content, message } = params;
      const baseSha =
        typeof preview.diff?.baseSha === 'string' && preview.diff.baseSha.length > 0
          ? preview.diff.baseSha
          : undefined;
      return async () => {
        await gh.write(path, content, message, ...(baseSha !== undefined ? [baseSha] : []));
      };
    }
    default:
      throw new Error(
        `Approval execution for tool '${approval.toolName}' is not wired in this browser build.`,
      );
  }
}

/**
 * Copy only the `MailSendInput` fields the Approvals card renders, so an
 * agent can't slip an unseen field into an approved send.
 */
function pickMailSendInput(raw: unknown): MailSendInput | null {
  if (raw === null || typeof raw !== 'object') return null;
  const p = raw as Partial<MailSendInput>;
  if (
    typeof p.sentMailboxId !== 'string' ||
    typeof p.identityId !== 'string' ||
    p.from === undefined ||
    !Array.isArray(p.to) ||
    typeof p.subject !== 'string' ||
    (p.bodyText === undefined && p.bodyHtml === undefined)
  ) {
    return null;
  }
  return {
    sentMailboxId: p.sentMailboxId,
    identityId: p.identityId,
    from: p.from,
    to: p.to,
    subject: p.subject,
    ...(p.cc !== undefined ? { cc: p.cc } : {}),
    ...(p.bcc !== undefined ? { bcc: p.bcc } : {}),
    ...(p.bodyText !== undefined ? { bodyText: p.bodyText } : {}),
    ...(p.bodyHtml !== undefined ? { bodyHtml: p.bodyHtml } : {}),
    ...(p.inReplyTo !== undefined ? { inReplyTo: p.inReplyTo } : {}),
    ...(p.references !== undefined ? { references: p.references } : {}),
    ...(p.sendAt !== undefined ? { sendAt: p.sendAt } : {}),
    ...(p.attachments !== undefined ? { attachments: p.attachments } : {}),
  };
}

function pickMailModifyInput(raw: unknown): MailModifyInput | null {
  if (raw === null || typeof raw !== 'object') return null;
  const p = raw as { emailIds?: unknown; patch?: unknown };
  const ids = p.emailIds;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string')) {
    return null;
  }
  const patch = p.patch as MailModifyInput['patch'] | null | undefined;
  if (patch === null || typeof patch !== 'object' || patch.mailboxIds === undefined) {
    return null;
  }
  return {
    emailIds: ids as string[],
    patch: {
      mailboxIds: patch.mailboxIds,
      ...(patch.keywords !== undefined ? { keywords: patch.keywords } : {}),
    },
  };
}

/** SegmentedControl options for the mail layout toggle. Icon glyphs
 *  match the §12 mockup: two vertical bars = side-by-side, two
 *  horizontal bars = stacked. */
const MAIL_LAYOUT_OPTIONS: ReadonlyArray<SegmentedOption<MailLayoutType>> = [
  {
    value: 'side',
    label: 'Side-by-side',
    icon: (
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="0.5" y="0.5" width="6" height="13" rx="1" stroke="currentColor" />
        <rect x="7.5" y="0.5" width="6" height="13" rx="1" stroke="currentColor" />
      </svg>
    ),
  },
  {
    value: 'stacked',
    label: 'Stacked',
    icon: (
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="0.5" y="0.5" width="13" height="6" rx="1" stroke="currentColor" />
        <rect x="0.5" y="7.5" width="13" height="6" rx="1" stroke="currentColor" />
      </svg>
    ),
  },
];

/**
 * The signed-in shell with responsive sidebar/top-bar/bottom-nav layout.
 * Separated from Shell so hooks that depend on signed-in state (session,
 * mailboxes) are only called when authenticated.
 */
function SignedInShell({
  config,
  resolvedTheme,
}: {
  readonly config: ShellConfig;
  readonly resolvedTheme: 'light' | 'dark';
}) {
  const breakpoint = useBreakpoint();
  const isMobile = breakpoint === 'mobile';
  const isTablet = breakpoint === 'tablet';
  const isDesktop = breakpoint === 'desktop';
  // P1.3 — let the sidebar Help button open the shortcuts overlay.
  const setKeyboardHelpOpen = useSetAtom(keyboardHelpOpenAtom);

  // PR 46 — bidirectional sync between window.location and the
  // view / mailbox / thread / search atoms. The hook reads the URL
  // on mount, listens for popstate, and pushes new history entries
  // on atom changes. Deep links + back/forward + tab title now all
  // reflect the actual view rather than /auth/callback?...
  useRouter();

  const [activeView, setActiveView] = useAtom(activeViewAtom);
  const [themePreference, setThemePreference] = useAtom(themePreferenceAtom);
  const setCompose = useSetAtom(composeStateAtom);
  const openCompose = useCallback(() => setCompose({ kind: 'open', prefill: {} }), [setCompose]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const session = useSessionGet({});
  const tokens = useAtomValue(tokensAtom);
  const bumpAuth = useSetAtom(authVersionAtom);
  const invoker = useInvoker();
  // PR 44 — expiry-aware token accessor for the push hook and the
  // approval store (same shared refresh as ConnectedApp's invoker).
  const { getAuthToken: getAuthTokenAsync } = useAuthTokenAccess(config);
  const [crudRefresh, setCrudRefresh] = useState(0);

  // PR 54 — organizer identity for new/edited calendar events.
  // Derived from the auth-cached email; the calendar view passes this
  // through `buildEventParticipants` when the user has attendees on
  // the event so Stalwart's scheduling stack knows who's sending the
  // iTIP REQUEST. When tokens.email isn't set yet (first paint), we
  // skip the organizer entry — the user has to wait for auth before
  // they can invite anyone.
  const organizerIdentity = useMemo(() => {
    const email = tokens?.email;
    if (email === undefined) return undefined;
    const name = session.data?.username;
    return name !== undefined ? { email, name } : { email };
  }, [tokens?.email, session.data?.username]);

  // PR 29 — JMAP push (RFC 8620 §7) replaces the manual-refresh model.
  // Opens an EventSource to the server's eventSourceUrl; on any
  // StateChange, bumps pushGenerationAtom which useReadHook folds into
  // its refetch key. The shell-side cachedInvoker handles the actual
  // dedup + stale-while-revalidate.
  //
  // Connection only opens once session.data resolves (so the
  // eventSourceUrl is known) and tears down on sign-out (session.data
  // returns undefined when tokens clear).
  const bumpPushGeneration = useSetAtom(pushGenerationAtom);
  // PR 57 — track session identity for the push subscription off the
  // load-bearing fields ONLY (URL + account + token capability set).
  // A naive `[session.data]` dep made every read-hook refetch (which
  // produces a new Session object even when contents are identical)
  // tear down + reopen the SSE; the reopen drained pending state
  // events which bumped `pushGenerationAtom`, which refetched
  // `useSessionGet`, which restarted the cycle — the v0.10.20
  // post-click flicker loop. Keying off the URL + accountId makes
  // pushSession identity-stable across content-equal refetches and
  // breaks the loop.
  const pushSessionRaw = session.data as Session | undefined;
  const pushSessionKey =
    pushSessionRaw !== undefined
      ? `${pushSessionRaw.eventSourceUrl}|${pushSessionRaw.primaryAccountIdMail}`
      : '';
  const pushSession: Session | null = useMemo(() => {
    if (pushSessionRaw === undefined) return null;
    return pushSessionRaw;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushSessionKey]);
  usePushSubscription({
    session: pushSession,
    getAuthToken: getAuthTokenAsync,
    onStateChange: () => bumpPushGeneration((n) => n + 1),
    onReconnected: () => bumpPushGeneration((n) => n + 1),
  });
  const [searchQuery, setSearchQuery] = useAtom(searchQueryAtom);
  const [labelFilterKey, setLabelFilterKey] = useState<string | null>(null);
  const [mailLayout, setMailLayout] = useAtom(mailLayoutAtom);
  const [selectedMailboxId, setSelectedMailboxId] = useAtom(selectedMailboxIdAtom);
  const mailboxListResult = useMailboxList({});
  const sidebarMailboxes = useMemo(() => {
    if (mailboxListResult.data === undefined) return undefined;
    return mailboxListResult.data.map(toSidebarMailboxEntry);
  }, [mailboxListResult.data]);

  // Task 7 — keep mailboxListDataAtom current so onUndoRegistered's
  // move-undo resolver can look up mailbox names without adding volatile
  // deps to ConnectedApp's invoker useMemo.
  const setMailboxListData = useSetAtom(mailboxListDataAtom);
  useEffect(() => {
    if (mailboxListResult.data === undefined) return;
    setMailboxListData(mailboxListResult.data.map((m) => ({ id: m.id, name: m.name })));
  }, [mailboxListResult.data, setMailboxListData]);

  // Task 8 — load the label registry once at the shell level and thread
  // it down to views that need to resolve label chips on messages.
  // Normalize optional color/order from the generated type to the
  // required fields in LabelDef.
  const labelListResult = useLabelList({});
  const labelDefs = useMemo((): readonly LabelDef[] => {
    const raw = labelListResult.data?.labels ?? [];
    return raw.map((l) => ({
      key: l.key,
      name: l.name,
      color: l.color ?? DEFAULT_LABEL_COLOR,
      order: l.order ?? 0,
    }));
  }, [labelListResult.data]);

  // Auto-select the Inbox the first time mailboxes load (§6.4 "no dead clicks").
  // Without this, clicking Mail in the nav leaves both panes blank because
  // `selectedMailboxIdAtom` defaults to null. Prefer `role: 'inbox'`; fall back
  // to the first mailbox in display order. Only fires when nothing is selected
  // yet — a deliberate later switch to a different mailbox is never overridden.
  useEffect(() => {
    if (selectedMailboxId !== null) return;
    if (sidebarMailboxes === undefined || sidebarMailboxes.length === 0) return;
    const inbox = sidebarMailboxes.find((m) => m.role === 'inbox');
    const first = sidebarMailboxes[0];
    const pick = inbox ?? first;
    if (pick !== undefined) {
      setSelectedMailboxId(pick.id);
    }
  }, [selectedMailboxId, setSelectedMailboxId, sidebarMailboxes]);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const handleLayoutChange = useCallback(
    (layout: MailLayoutType) => {
      setMailLayout(layout);
      localStorage.setItem('iarsma-mail-layout', layout);
    },
    [setMailLayout],
  );

  // Sidebar drawer state (tablet only)
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const toggleSidebar = useCallback(() => setSidebarOpen((o) => !o), []);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);

  // ── Folder management dialog state ─────────────────────────────────
  type FolderDialog =
    | { kind: 'none' }
    | { kind: 'create'; parentId?: string; parentName?: string }
    | { kind: 'rename'; mailboxId: string; currentName: string }
    | { kind: 'delete'; mailboxId: string; affectedCount: number };
  const [folderDialog, setFolderDialog] = useState<FolderDialog>({ kind: 'none' });
  const [folderDialogError, setFolderDialogError] = useState<string | undefined>(undefined);

  const handleCreateFolder = useCallback(
    (parentId?: string) => {
      const parentName =
        parentId !== undefined ? sidebarMailboxes?.find((m) => m.id === parentId)?.name : undefined;
      setFolderDialogError(undefined);
      const state: FolderDialog =
        parentId !== undefined
          ? {
              kind: 'create' as const,
              parentId,
              ...(parentName !== undefined ? { parentName } : {}),
            }
          : { kind: 'create' as const };
      setFolderDialog(state);
    },
    [sidebarMailboxes],
  );

  const setSelectedThreadId = useSetAtom(selectedThreadIdAtom);
  const handleMailboxSelect = useCallback(
    (id: string) => {
      // Picking another folder closes the open thread (it belongs to the
      // old folder). Done here rather than on every mailbox change so a
      // deep link or Back/Forward keeps the thread it names.
      if (id !== selectedMailboxId) setSelectedThreadId(null);
      setSelectedMailboxId(id);
      setLabelFilterKey(null);
    },
    [setSelectedMailboxId, setSelectedThreadId, selectedMailboxId],
  );

  const handleLabelSelect = useCallback(
    (key: string) => {
      setLabelFilterKey(key);
      setSelectedMailboxId(null);
    },
    [setSelectedMailboxId],
  );

  // ── Label management dialog state ──────────────────────────────────
  type LabelDialog =
    | { kind: 'none' }
    | { kind: 'create' }
    | { kind: 'rename'; key: string; currentName: string }
    | { kind: 'recolor'; key: string; currentColor: string }
    | { kind: 'delete'; key: string; affectedCount?: number };
  const [labelDialog, setLabelDialog] = useState<LabelDialog>({ kind: 'none' });
  const [labelDialogError, setLabelDialogError] = useState<string | undefined>(undefined);

  const handleNewLabel = useCallback(() => {
    setLabelDialogError(undefined);
    setLabelDialog({ kind: 'create' });
  }, []);

  const handleRenameLabel = useCallback(
    (key: string) => {
      const label = labelDefs.find((l) => l.key === key);
      if (label === undefined) return;
      setLabelDialogError(undefined);
      setLabelDialog({ kind: 'rename', key, currentName: label.name });
    },
    [labelDefs],
  );

  const handleRecolorLabel = useCallback(
    (key: string) => {
      const label = labelDefs.find((l) => l.key === key);
      if (label === undefined) return;
      setLabelDialogError(undefined);
      setLabelDialog({ kind: 'recolor', key, currentColor: label.color });
    },
    [labelDefs],
  );

  const handleDeleteLabel = useCallback(
    (key: string) => {
      void (async () => {
        try {
          const preview = (await invoker.invoke<{ key: string }, { affectedCount: number }>(
            'label.delete',
            { key },
            { dryRun: true },
          )) as { affectedCount: number };
          setLabelDialogError(undefined);
          setLabelDialog({
            kind: 'delete',
            key,
            affectedCount: preview.affectedCount,
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          setLabelDialogError(msg);
          setLabelDialog({ kind: 'delete', key });
        }
      })();
    },
    [invoker],
  );

  const handleRenameFolder = useCallback((id: string, currentName: string) => {
    setFolderDialogError(undefined);
    setFolderDialog({ kind: 'rename', mailboxId: id, currentName });
  }, []);

  const handleDeleteFolder = useCallback(
    (id: string) => {
      void (async () => {
        try {
          const preview = await invoker.invoke<{ mailboxId: string }, { affectedCount: number }>(
            'mailbox.delete',
            { mailboxId: id },
            { dryRun: true },
          );
          setFolderDialogError(undefined);
          setFolderDialog({
            kind: 'delete',
            mailboxId: id,
            affectedCount: (preview as { affectedCount: number }).affectedCount ?? 0,
          });
        } catch (e) {
          // Dry-run threw — surface the error immediately rather than opening
          // the confirm dialog with a misleading "0 messages" count.
          const msg = e instanceof Error ? e.message : String(e);
          setFolderDialogError(msg);
          setFolderDialog({ kind: 'delete', mailboxId: id, affectedCount: 0 });
        }
      })();
    },
    [invoker],
  );

  // Calendar view state
  const [calendarView, setCalendarView] = useState<'month' | 'week' | 'day'>('month');
  const [calendarDate, setCalendarDate] = useState(() => new Date());

  // Calendar data fetching
  type CalendarEntry = { id: string; name: string; color?: string; isDefault?: boolean };
  const [calendars, setCalendars] = useState<ReadonlyArray<CalendarEntry>>([]);
  const [calendarEvents, setCalendarEvents] = useState<
    ReadonlyArray<{
      id: string;
      title: string;
      start: string;
      duration?: string;
      calendarColor?: string;
      calendarId?: string;
    }>
  >([]);

  // Extract calendar.list fetch into a stable callback so mutations can
  // call it directly without re-running the full calendar effect.
  const refetchCalendars = useCallback(async () => {
    const list = await invoker.invoke<unknown, ReadonlyArray<CalendarEntry>>('calendar.list', {});
    setCalendars(list as ReadonlyArray<CalendarEntry>);
  }, [invoker]);

  useEffect(() => {
    if (activeView !== 'calendar') return;
    let cancelled = false;
    (async () => {
      try {
        const list = await invoker.invoke<unknown, ReadonlyArray<CalendarEntry>>(
          'calendar.list',
          {},
        );
        if (!cancelled) setCalendars(list as ReadonlyArray<CalendarEntry>);

        // The month grid and week view show days from the previous month
        // (up to six), so start the window a week early.
        const monthStart = new Date(calendarDate.getFullYear(), calendarDate.getMonth(), 1 - 7);
        const monthEnd = new Date(calendarDate.getFullYear(), calendarDate.getMonth() + 2, 1);
        type EventListItem = {
          id: string;
          title: string;
          start: string;
          duration?: string;
          description?: string;
          locations?: Readonly<Record<string, { name?: string }>>;
          calendarIds?: Readonly<Record<string, boolean>>;
          participants?: Readonly<
            Record<
              string,
              {
                email: string;
                name?: string;
                roles?: Readonly<Record<string, boolean>>;
                participationStatus?: string;
                expectReply?: boolean;
              }
            >
          >;
        };
        // event.list pages (50 by default, 200 at most); read every page
        // so a busy month doesn't silently drop the later events.
        const PAGE = 200;
        const MAX_PAGES = 10;
        const all: EventListItem[] = [];
        for (let page = 0; page < MAX_PAGES; page++) {
          const res = (await invoker.invoke<
            unknown,
            { events: ReadonlyArray<EventListItem>; total?: number }
          >('event.list', {
            after: monthStart.toISOString(),
            before: monthEnd.toISOString(),
            position: all.length,
            limit: PAGE,
          })) as { events: ReadonlyArray<EventListItem>; total?: number };
          const got = res.events ?? [];
          all.push(...got);
          if (got.length < PAGE || (res.total !== undefined && all.length >= res.total)) break;
        }
        if (!cancelled) {
          const e = { events: all };
          // Map JMAP's calendarIds:{cal-1:true} → flat calendarId for the
          // view. Pick the first true entry; multi-calendar membership is
          // a rare case we can revisit when it matters.
          const calList = list as ReadonlyArray<CalendarEntry>;
          const colorByCalId = new Map<string, string | undefined>(
            calList.map((c) => [c.id, c.color]),
          );
          const mapped = (e.events ?? []).map((evt) => toCalendarViewEvent(evt, colorByCalId));
          setCalendarEvents(mapped);
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[iarsma] calendar fetch failed:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeView, calendarDate, invoker, crudRefresh]);

  // ── Calendar management dialog state (Task 9) ───────────────────────
  type CalendarDialogState =
    | { kind: 'none' }
    | { kind: 'create' }
    | { kind: 'edit'; calendarId: string; name: string; color: string }
    | { kind: 'delete'; calendarId: string; name: string; mode: 'light' | 'typed' };
  const [calendarDialog, setCalendarDialog] = useState<CalendarDialogState>({ kind: 'none' });
  const [calendarDialogError, setCalendarDialogError] = useState<string | undefined>(undefined);

  const handleCreateCalendar = useCallback(() => {
    setCalendarDialogError(undefined);
    setCalendarDialog({ kind: 'create' });
  }, []);

  const handleEditCalendar = useCallback(
    (id: string) => {
      const cal = calendars.find((c) => c.id === id);
      if (cal === undefined) return;
      setCalendarDialogError(undefined);
      setCalendarDialog({
        kind: 'edit',
        calendarId: id,
        name: cal.name,
        color: cal.color ?? DEFAULT_LABEL_COLOR,
      });
    },
    [calendars],
  );

  const handleDeleteCalendar = useCallback(
    (id: string) => {
      const cal = calendars.find((c) => c.id === id);
      if (cal === undefined) return;
      setCalendarDialogError(undefined);
      setCalendarDialog({ kind: 'delete', calendarId: id, name: cal.name, mode: 'light' });
    },
    [calendars],
  );

  // Calendar visibility — hidden-set atom is persisted; events whose
  // calendarId is in the set are filtered out before reaching the view.
  const [hiddenCalendarIds, setHiddenCalendarIds] = useAtom(hiddenCalendarIdsAtom);
  const visibleCalendarEvents = useMemo(() => {
    if (hiddenCalendarIds.length === 0) return calendarEvents;
    const hidden = new Set(hiddenCalendarIds);
    return calendarEvents.filter((e) => e.calendarId === undefined || !hidden.has(e.calendarId));
  }, [calendarEvents, hiddenCalendarIds]);

  // Contacts data fetching
  const [contacts, setContacts] = useState<
    ReadonlyArray<{
      id: string;
      name?: { full?: string; given?: string; surname?: string };
      emails?: ReadonlyArray<{ address: string; label?: string }>;
      phones?: ReadonlyArray<{ number: string; label?: string }>;
      organizations?: ReadonlyArray<{ name?: string; title?: string }>;
    }>
  >([]);
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null);
  const [contactSearch, setContactSearch] = useState('');
  const [addressBookId, setAddressBookId] = useState<string | null>(null);

  useEffect(() => {
    if (activeView !== 'contacts') return;
    let cancelled = false;
    (async () => {
      try {
        // Fetch address book ID directly (we don't have a capability for it).
        const sessionResult = await invoker.invoke<
          unknown,
          { apiUrl: string; primaryAccountIdMail: string }
        >('session.get', {});
        const sess = sessionResult as { apiUrl: string; primaryAccountIdMail: string };
        const tok = tokens?.accessToken;
        if (tok !== undefined && tok !== null) {
          const resp = await fetch(sess.apiUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${tok}`,
            },
            body: JSON.stringify({
              using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:contacts'],
              methodCalls: [['AddressBook/get', { accountId: sess.primaryAccountIdMail }, '0']],
            }),
          });
          if (resp.ok) {
            const data = (await resp.json()) as {
              methodResponses: Array<
                [string, { list: Array<{ id: string; isDefault?: boolean }> }, string]
              >;
            };
            const books = data.methodResponses[0]?.[1]?.list ?? [];
            const defaultBook = books.find((b) => b.isDefault) ?? books[0];
            if (!cancelled && defaultBook !== undefined) {
              setAddressBookId(defaultBook.id);
            }
          }
        }

        const result = await invoker.invoke<
          unknown,
          { contacts: ReadonlyArray<(typeof contacts)[number]> }
        >('contact.list', { query: contactSearch });
        if (!cancelled) {
          const r = result as { contacts: ReadonlyArray<(typeof contacts)[number]> };
          setContacts(r.contacts ?? []);
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('[iarsma] contacts fetch failed:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeView, contactSearch, invoker, crudRefresh, tokens]);

  // Expose search input ref globally for `/` keybinding.
  useEffect(() => {
    searchInputRefHandle.current = searchInputRef.current;
    return () => {
      searchInputRefHandle.current = null;
    };
  }, []);

  // ─── Approval queue state ───────────────────────────────────────
  // The store reads from a dedicated "Approvals" JMAP mailbox the MCP
  // server appends to via `files.propose_write` (Phase 5b, D-053).
  const approvalStore = useMemo<ApprovalStore>(
    () =>
      jmapApprovalStore({
        baseUrl: config.jmapBaseUrl ?? config.oidcIssuer,
        getAuthToken: getAuthTokenAsync,
      }),
    [config, getAuthTokenAsync],
  );
  const [approvals, setApprovals] = useState<readonly ApprovalRequest[]>([]);

  // ─── GitHub Files state ─────────────────────────────────────────
  const githubConfigStore = useMemo(
    () =>
      typeof indexedDB !== 'undefined' ? indexedDbGitHubConfigStore() : inMemoryGitHubConfigStore(),
    [],
  );
  const [githubConfig, setGithubConfig] = useState<GitHubStoredConfig | null>(null);
  const [filesTree, setFilesTree] = useState<readonly FileTreeNode[]>([]);
  const [filesSelectedPath, setFilesSelectedPath] = useState<string | null>(null);
  const [filesSelectedContent, setFilesSelectedContent] = useState<FilesViewContent | null>(null);
  const [filesHistory, setFilesHistory] = useState<readonly CommitHistoryEntry[]>([]);
  const [filesLoadingTree, setFilesLoadingTree] = useState(false);
  const [filesLoadingContent, setFilesLoadingContent] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);

  // Load saved GitHub config on mount
  useEffect(() => {
    let cancelled = false;
    githubConfigStore
      .load()
      .then((cfg) => {
        if (!cancelled && cfg !== null) setGithubConfig(cfg);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [githubConfigStore]);

  // Refresh the approval list every time the user opens the Approvals view.
  // Polling is intentionally manual — push subscriptions land in a later
  // phase. For Phase 5b the user navigates to the view to see new approvals.
  useEffect(() => {
    if (activeView !== 'approvals') return;
    let cancelled = false;
    approvalStore
      .list({ status: 'pending' })
      .then((list) => {
        if (!cancelled) setApprovals(list);
      })
      .catch(() => {
        if (!cancelled) setApprovals([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeView, approvalStore, crudRefresh]);

  const gh = useMemo(() => {
    if (githubConfig === null) return null;
    return githubClient({
      token: githubConfig.token,
      owner: githubConfig.owner,
      repo: githubConfig.repo,
      branch: githubConfig.branch,
    });
  }, [githubConfig]);

  // Load top-level tree when entering files view with valid config
  useEffect(() => {
    if (activeView !== 'files' || gh === null) return;
    let cancelled = false;
    setFilesLoadingTree(true);
    setFilesError(null);
    gh.list('')
      .then((entries) => {
        if (!cancelled) {
          setFilesTree(entries);
          if (entries.length === 0) {
            setFilesError(
              `No files found at the root of ${githubConfig?.owner}/${githubConfig?.repo} on branch '${githubConfig?.branch}'. Verify the branch name (default branches are often 'main' or 'master') and that your token has access.`,
            );
          }
        }
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        // eslint-disable-next-line no-console
        console.error('[iarsma] files list failed:', err);
        if (!cancelled) {
          setFilesTree([]);
          setFilesError(`Failed to load repo contents: ${msg}`);
        }
      })
      .finally(() => {
        if (!cancelled) setFilesLoadingTree(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeView, gh, githubConfig]);

  const handleFilesConnect = useCallback(
    async (cfg: GitHubConfig) => {
      const stored: GitHubStoredConfig = {
        token: cfg.token,
        owner: cfg.owner,
        repo: cfg.repo,
        branch: cfg.branch ?? 'main',
        connectedAt: new Date().toISOString(),
      };
      await githubConfigStore.save(stored);
      setGithubConfig(stored);
    },
    [githubConfigStore],
  );

  const handleFilesDisconnect = useCallback(async () => {
    await githubConfigStore.clear();
    setGithubConfig(null);
    setFilesTree([]);
    setFilesSelectedPath(null);
    setFilesSelectedContent(null);
    setFilesHistory([]);
  }, [githubConfigStore]);

  const handleFilesExpandDir = useCallback(
    async (path: string): Promise<readonly FileTreeNode[]> => {
      if (gh === null) return [];
      return gh.list(path);
    },
    [gh],
  );

  const handleFilesSelectPath = useCallback(
    (path: string) => {
      if (gh === null) return;
      setFilesSelectedPath(path);
      setFilesLoadingContent(true);
      (async () => {
        try {
          const content = await gh.read(path);
          setFilesSelectedContent(content);
          const history = await gh.history(path, 20);
          setFilesHistory(history);
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error('[iarsma] files read failed:', err);
        } finally {
          setFilesLoadingContent(false);
        }
      })();
    },
    [gh],
  );

  const handleFilesSave = useCallback(
    async (path: string, newContent: string, sha: string, message: string) => {
      if (gh === null) throw new Error('Not connected to GitHub');
      await gh.write(path, newContent, message, sha);
      // Refetch content + history
      const fresh = await gh.read(path);
      setFilesSelectedContent(fresh);
      const history = await gh.history(path, 20);
      setFilesHistory(history);
    },
    [gh],
  );

  const userName = session.data?.username ?? tokens?.email;

  const onSignOut = useCallback(() => {
    void (async () => {
      await signOut({ config, storage: authStorage });
      await clearCapabilityCache(cacheStorage);
      bumpAuth((v) => v + 1);
    })();
  }, [config, bumpAuth]);

  // Command palette (⌘K / Ctrl-K). Items navigate the shell + cover the
  // commands the user most often reaches via clicks. The palette closes
  // itself before invoking each item's action, so navigation is single-tick.
  const paletteItems = useMemo<readonly CommandItem[]>(
    () => [
      { id: 'go-mail', label: 'Go to Mail', hint: 'Inbox', action: () => setActiveView('mail') },
      { id: 'go-calendar', label: 'Go to Calendar', action: () => setActiveView('calendar') },
      { id: 'go-contacts', label: 'Go to Contacts', action: () => setActiveView('contacts') },
      { id: 'go-files', label: 'Go to Files', action: () => setActiveView('files') },
      { id: 'go-approvals', label: 'Go to Approvals', action: () => setActiveView('approvals') },
      { id: 'go-activity', label: 'Go to Activity', action: () => setActiveView('activity') },
      { id: 'go-settings', label: 'Go to Settings', action: () => setActiveView('settings') },
      { id: 'compose', label: 'Compose new message', hint: 'c', action: openCompose },
      { id: 'sign-out', label: 'Sign out', action: onSignOut },
    ],
    [setActiveView, openCompose, onSignOut],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // ⌘K on Mac, Ctrl-K everywhere else. Toggling (vs. open-only) lets
      // the same shortcut close the palette without reaching for Escape.
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Agent token management (settings view).
  //
  // PR 39 / D-058: switched from `localTokenIssuer` (which generated
  // throw-away local UUIDs that never reached Stalwart) to
  // `stalwartApiKeyIssuer` which creates real Stalwart API keys via
  // `x:ApiKey/set`. The Stalwart server is the source of truth: list
  // and revoke work from any device. Local IDB metadata is no longer
  // load-bearing; the `metadataStore` stays only as a fallback for
  // testing environments without a Stalwart session.
  const metadataStore = useMemo(
    () =>
      typeof indexedDB !== 'undefined'
        ? indexedDbAgentMetadataStore()
        : inMemoryAgentMetadataStore(),
    [],
  );
  const sessionData = session.data as { apiUrl: string; primaryAccountIdMail: string } | undefined;
  const userToken = tokens?.accessToken ?? null;
  const issuer = useMemo(() => {
    if (sessionData === undefined || userToken === null) {
      // Pre-session: fall back to the in-memory local issuer so the
      // Settings view can still render (no rows to list). Once the
      // session resolves the real issuer replaces this and the
      // listTokens effect re-runs.
      return localTokenIssuer({ metadataStore });
    }
    return stalwartApiKeyIssuer({
      jmapUrl: sessionData.apiUrl,
      userToken,
      accountId: sessionData.primaryAccountIdMail,
    });
  }, [sessionData, userToken, metadataStore]);

  const [agentTokens, setAgentTokens] = useState<readonly AgentTokenInfo[]>([]);

  useEffect(() => {
    let cancelled = false;
    issuer.listTokens().then(
      (list) => {
        if (!cancelled) setAgentTokens(list);
      },
      () => {
        /* swallow — UI shows the empty state when nothing loads */
      },
    );
    return () => {
      cancelled = true;
    };
  }, [issuer]);

  const handleIssue = async (name: string, scopes: readonly string[], lifetimeSec: number) => {
    const result = await issuer.issueToken({ name, scopes, lifetimeSec });
    const refreshed = await issuer.listTokens();
    setAgentTokens(refreshed);
    return result;
  };
  const handleRevoke = async (tokenId: string) => {
    await issuer.revokeToken(tokenId);
    const refreshed = await issuer.listTokens();
    setAgentTokens(refreshed);
  };

  // Activity view — wires the action log to a paginated, filterable
  // table. Phase 0 reads the whole chain into memory and slices in JS;
  // Phase 1's verified-prefix caching will move pagination server-side.
  const activity = useActivityLog({
    actorTokenName: useCallback(
      (tokenId: string) => agentTokens.find((t) => t.tokenId === tokenId)?.name ?? tokenId,
      [agentTokens],
    ),
  });
  const setActivityFilters = useSetAtom(activityFiltersAtom);

  // Agent dashboard (PR 38). Derives aggregate + per-agent metrics
  // from the same raw chain useActivityLog already polls — no
  // duplicate fetch loop.
  const agentDashboard = useAgentDashboard({
    tokens: agentTokens,
    entries: activity.allEntries,
  });

  // PR 21 — Activity row's Undo button. Looks up the inverse, runs
  // it through the same invoker (so it's logged + cached + visible
  // in the chain as a normal action), then marks the original undo
  // entry consumed.
  const handleUndo = useCallback(
    (seq: number) => {
      void (async () => {
        const u = await undoRegistry.forEntry(seq);
        if (u === null || u.consumed) return;
        try {
          await invoker.invoke(u.inverseAction, u.inverseParams, { undoOfSeq: seq });
          await undoRegistry.consume(seq);
          setCrudRefresh((n) => n + 1);
          // Restored mail must reappear in the thread list / unread
          // badge — bump push-generation so the read hooks refetch.
          bumpPushGeneration((n) => n + 1);
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error('[iarsma] undo failed:', e);
        }
      })();
    },
    [invoker, bumpPushGeneration],
  );

  // View title for mobile top bar
  const VIEW_TITLES: Record<ActiveView, string> = {
    mail: 'Mail',
    outbox: 'Outbox',
    calendar: 'Calendar',
    contacts: 'Contacts',
    files: 'Files',
    approvals: 'Approvals',
    agents: 'Agents',
    activity: 'Activity',
    settings: 'Settings',
  };

  const outboxCount = useOutboxCount();

  // Phase 3 #9 — surface unread Inbox count as a sidebar badge,
  // document.title prefix, and a polite live-region announce when
  // the count goes up (only "up" — reading a message shouldn't
  // re-announce). Push (PR 29) invalidates the mailbox.list cache
  // on every Email/Mailbox state change, so this reacts in real
  // time without an explicit subscription here.
  const inboxUnreadCount = useMemo(() => {
    if (sidebarMailboxes === undefined) return 0;
    const inbox = sidebarMailboxes.find((m) => m.role === 'inbox');
    return inbox?.unreadCount ?? 0;
  }, [sidebarMailboxes]);
  const prevInboxUnreadRef = useRef<number | null>(null);
  useEffect(() => {
    updateTabTitle(inboxUnreadCount);
    const prev = prevInboxUnreadRef.current;
    if (prev !== null && inboxUnreadCount > prev) {
      announceUnreadDelta(inboxUnreadCount - prev);
    }
    prevInboxUnreadRef.current = inboxUnreadCount;
  }, [inboxUnreadCount]);

  return (
    <main className={layoutStyles.app} aria-label="Iarsma — signed in" data-theme={resolvedTheme}>
      {/* Desktop/Tablet: Sidebar */}
      {!isMobile && (
        <Sidebar
          activeView={activeView}
          onNavigate={setActiveView}
          onCompose={openCompose}
          userName={userName}
          onSignOut={onSignOut}
          onOpenHelp={() => setKeyboardHelpOpen(true)}
          theme={themePreference}
          onThemeChange={setThemePreference}
          isOpen={sidebarOpen}
          onClose={closeSidebar}
          outboxCount={outboxCount}
          inboxUnreadCount={inboxUnreadCount}
          {...(sidebarMailboxes !== undefined ? { mailboxes: sidebarMailboxes } : {})}
          onMailboxSelect={handleMailboxSelect}
          {...(selectedMailboxId !== null ? { selectedMailboxId } : {})}
          onCreateFolder={handleCreateFolder}
          onRenameFolder={handleRenameFolder}
          onDeleteFolder={handleDeleteFolder}
          labels={labelDefs}
          onLabelSelect={handleLabelSelect}
          onNewLabel={handleNewLabel}
          onRenameLabel={handleRenameLabel}
          onRecolorLabel={handleRecolorLabel}
          onDeleteLabel={handleDeleteLabel}
        />
      )}

      {/* Tablet: Top bar with hamburger */}
      {isTablet && <TopBar title={VIEW_TITLES[activeView]} onMenuToggle={toggleSidebar} />}

      {/* Mobile: Top bar with title */}
      {isMobile && <TopBar title={VIEW_TITLES[activeView]} />}

      {/* Main content area */}
      <div className={layoutStyles.content}>
        {/* Search bar (visible on all breakpoints when in mail view) */}
        {activeView === 'mail' && (
          <div
            style={{
              display: 'flex',
              gap: '0.5em',
              alignItems: 'center',
              padding: isDesktop ? 'var(--space-md)' : 'var(--space-sm)',
            }}
          >
            <label htmlFor="thread-search-input" style={{ flex: '0 0 auto' }}>
              Search:
            </label>
            <input
              id="thread-search-input"
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSearchQuery('');
                  e.currentTarget.blur();
                }
              }}
              placeholder="Search every mailbox..."
              aria-label="Search threads"
              style={{
                flex: '1 1 auto',
                maxWidth: '30em',
                padding: '0.3em 0.5em',
                font: 'inherit',
                border: '1px solid var(--surface-3)',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface-1)',
                color: 'var(--text-1)',
              }}
            />
            {searchQuery !== '' ? (
              <button type="button" onClick={() => setSearchQuery('')} aria-label="Clear search">
                Clear
              </button>
            ) : null}
            <SegmentedControl
              label="Mail layout"
              size="sm"
              options={MAIL_LAYOUT_OPTIONS}
              value={mailLayout}
              onChange={handleLayoutChange}
              {...(layoutStyles.mailLayoutToggle !== undefined
                ? { className: layoutStyles.mailLayoutToggle }
                : {})}
            />
          </div>
        )}

        {
          activeView === 'mail' ? (
            <MailLayout
              isLoading={session.isLoading}
              error={session.error}
              layout={mailLayout}
              labels={labelDefs}
              labelFilterKey={labelFilterKey}
              {...((): { selectedLabelName?: string } => {
                const n =
                  labelFilterKey !== null
                    ? labelDefs.find((l) => l.key === labelFilterKey)?.name
                    : undefined;
                return n !== undefined ? { selectedLabelName: n } : {};
              })()}
            />
          ) : activeView === 'calendar' ? (
            <CalendarView
              events={visibleCalendarEvents}
              calendars={calendars}
              hiddenCalendarIds={hiddenCalendarIds}
              onToggleCalendar={(id) =>
                setHiddenCalendarIds(toggleCalendarId(hiddenCalendarIds, id))
              }
              onCreateCalendar={handleCreateCalendar}
              onEditCalendar={handleEditCalendar}
              onDeleteCalendar={handleDeleteCalendar}
              view={calendarView}
              onViewChange={setCalendarView}
              currentDate={calendarDate}
              onDateChange={setCalendarDate}
              onSaveEvent={async (data) => {
                const targetCalendarId = data.calendarId ?? calendars[0]?.id;
                if (targetCalendarId === undefined) {
                  throw new Error('No calendar available to create event in.');
                }
                const startIso = `${data.date}T${data.startTime}:00`;
                const participants = buildEventParticipants(data.attendees, organizerIdentity);
                await invoker.invoke('event.create', {
                  calendarId: targetCalendarId,
                  title: data.title,
                  start: startIso,
                  duration: data.duration,
                  ...(data.description !== undefined ? { description: data.description } : {}),
                  ...(data.location !== undefined ? { location: data.location } : {}),
                  ...(participants !== undefined ? { participants } : {}),
                });
                setCrudRefresh((n) => n + 1);
              }}
              onUpdateEvent={async (id, data) => {
                const startIso = `${data.date}T${data.startTime}:00`;
                const participants = buildEventParticipants(data.attendees, organizerIdentity);
                await invoker.invoke('event.update', {
                  eventId: id,
                  ...(data.calendarId !== undefined ? { calendarId: data.calendarId } : {}),
                  title: data.title,
                  start: startIso,
                  duration: data.duration,
                  ...(data.description !== undefined ? { description: data.description } : {}),
                  ...(data.location !== undefined ? { location: data.location } : {}),
                  // Always send participants on update (even empty array)
                  // so the user removing the last attendee actually
                  // clears the field server-side.
                  ...(participants !== undefined ? { participants } : {}),
                });
                setCrudRefresh((n) => n + 1);
              }}
              onDeleteEvent={async (id) => {
                await invoker.invoke('event.delete', { eventId: id });
                setCrudRefresh((n) => n + 1);
              }}
            />
          ) : activeView === 'contacts' ? (
            <ContactsView
              contacts={contacts}
              selectedContact={contacts.find((c) => c.id === selectedContactId) ?? null}
              onSelect={setSelectedContactId}
              onSearch={setContactSearch}
              searchQuery={contactSearch}
              onCreateContact={async (data) => {
                if (addressBookId === null) {
                  throw new Error('No address book available. Reload and try again.');
                }
                const nameObj: { full?: string; given?: string; surname?: string } = {};
                if (data.givenName !== undefined) nameObj.given = data.givenName;
                if (data.surname !== undefined) nameObj.surname = data.surname;
                const emails = data.email !== undefined ? [{ address: data.email }] : undefined;
                const phones = data.phone !== undefined ? [{ number: data.phone }] : undefined;
                const orgs =
                  data.organization !== undefined || data.title !== undefined
                    ? [
                        {
                          ...(data.organization !== undefined ? { name: data.organization } : {}),
                          ...(data.title !== undefined ? { title: data.title } : {}),
                        },
                      ]
                    : undefined;
                try {
                  await invoker.invoke('contact.create', {
                    addressBookId,
                    name: nameObj,
                    ...(emails !== undefined ? { emails } : {}),
                    ...(phones !== undefined ? { phones } : {}),
                    ...(orgs !== undefined ? { organizations: orgs } : {}),
                  });
                  setCrudRefresh((n) => n + 1);
                } catch (err) {
                  // eslint-disable-next-line no-console
                  console.error('[iarsma] contact create failed:', err);
                  throw err;
                }
              }}
              onUpdateContact={async (id, data) => {
                const nameObj: { full?: string; given?: string; surname?: string } = {};
                if (data.givenName !== undefined) nameObj.given = data.givenName;
                if (data.surname !== undefined) nameObj.surname = data.surname;
                const emails = data.email !== undefined ? [{ address: data.email }] : undefined;
                const phones = data.phone !== undefined ? [{ number: data.phone }] : undefined;
                await invoker.invoke('contact.update', {
                  contactId: id,
                  name: nameObj,
                  ...(emails !== undefined ? { emails } : {}),
                  ...(phones !== undefined ? { phones } : {}),
                });
                setCrudRefresh((n) => n + 1);
              }}
              onDeleteContact={async (id) => {
                await invoker.invoke('contact.delete', { contactId: id });
                setSelectedContactId(null);
                setCrudRefresh((n) => n + 1);
              }}
            />
          ) : activeView === 'approvals' ? (
            <ApprovalsView
              approvals={approvals.map(toApprovalCard)}
              onApprove={async (id) => {
                const approval = approvals.find((a) => a.id === id);
                if (approval === undefined) return;
                // Validate first, then mark approved, then run: if marking
                // fails nothing has run, and a run that fails can't be
                // re-approved into a second send.
                const run = prepareApprovedAction(approval, gh, invoker);
                await approvalStore.approve(id);
                await run();
                setCrudRefresh((n) => n + 1);
              }}
              onDeny={async (id) => {
                await approvalStore.deny(id);
                setCrudRefresh((n) => n + 1);
              }}
            />
          ) : activeView === 'outbox' ? (
            <OutboxView />
          ) : activeView === 'agents' ? (
            <AgentDashboardView
              aggregate={agentDashboard.aggregate}
              agents={agentDashboard.agents}
              onIssue={handleIssue}
              onRevoke={handleRevoke}
              onViewActivity={(agentName) => {
                setActivityFilters((prev) => ({ ...prev, actor: agentName }));
                setActiveView('activity');
              }}
            />
          ) : activeView === 'activity' ? (
            <ActivityView
              entries={activity.entries}
              isLoading={activity.isLoading}
              integrityStatus={activity.integrityStatus}
              {...(activity.integrityError !== undefined
                ? { integrityError: activity.integrityError }
                : {})}
              onVerify={activity.onVerify}
              filters={activity.filters}
              onFilterChange={activity.onFilterChange}
              page={activity.page}
              pageSize={activity.pageSize}
              totalEntries={activity.totalEntries}
              onPageChange={activity.onPageChange}
              undoableSeqs={new Set(activity.undoBySeq.keys())}
              onUndo={handleUndo}
            />
          ) : activeView === 'files' ? (
            <FilesView
              config={
                githubConfig !== null
                  ? {
                      owner: githubConfig.owner,
                      repo: githubConfig.repo,
                      branch: githubConfig.branch,
                    }
                  : null
              }
              tree={filesTree}
              selectedPath={filesSelectedPath}
              selectedContent={filesSelectedContent}
              history={filesHistory}
              isLoadingTree={filesLoadingTree}
              isLoadingContent={filesLoadingContent}
              error={filesError}
              onSelectPath={handleFilesSelectPath}
              onExpandDir={handleFilesExpandDir}
              onSave={handleFilesSave}
              onDisconnect={handleFilesDisconnect}
              onOpenSettings={() => setActiveView('settings')}
            />
          ) : activeView === 'settings' ? (
            <AgentSettingsView
              files={{
                currentConfig:
                  githubConfig !== null
                    ? {
                        owner: githubConfig.owner,
                        repo: githubConfig.repo,
                        branch: githubConfig.branch,
                      }
                    : null,
                onConnect: handleFilesConnect,
                onDisconnect: handleFilesDisconnect,
              }}
              {...(userName !== undefined ? { userName } : {})}
              onSignOut={onSignOut}
            />
          ) : null /* activeView is a closed union — every case is handled above */
        }
      </div>

      {/* Mobile: Bottom nav */}
      {isMobile && (
        <BottomNav
          activeView={activeView}
          onNavigate={setActiveView}
          outboxCount={outboxCount}
          inboxUnreadCount={inboxUnreadCount}
          onSignOut={onSignOut}
        />
      )}

      <KeyboardHelpOverlay />
      <ComposeView />
      <SendToast />

      {/* Folder management dialogs */}
      <CreateFolderDialog
        open={folderDialog.kind === 'create'}
        onClose={() => {
          setFolderDialog({ kind: 'none' });
          setFolderDialogError(undefined);
        }}
        {...(folderDialog.kind === 'create' && folderDialog.parentId !== undefined
          ? { parentId: folderDialog.parentId }
          : {})}
        {...(folderDialog.kind === 'create' && folderDialog.parentName !== undefined
          ? { parentName: folderDialog.parentName }
          : {})}
        {...(folderDialogError !== undefined && folderDialog.kind === 'create'
          ? { error: folderDialogError }
          : {})}
        onSubmit={(name, parentId) => {
          void (async () => {
            try {
              await invoker.invoke('mailbox.create', {
                name,
                ...(parentId !== undefined ? { parentId } : {}),
              });
              bumpPushGeneration((n) => n + 1);
              setFolderDialog({ kind: 'none' });
              setFolderDialogError(undefined);
            } catch (e) {
              setFolderDialogError(e instanceof Error ? e.message : String(e));
            }
          })();
        }}
      />
      <RenameFolderDialog
        open={folderDialog.kind === 'rename'}
        onClose={() => {
          setFolderDialog({ kind: 'none' });
          setFolderDialogError(undefined);
        }}
        currentName={folderDialog.kind === 'rename' ? folderDialog.currentName : ''}
        {...(folderDialogError !== undefined && folderDialog.kind === 'rename'
          ? { error: folderDialogError }
          : {})}
        onSubmit={(newName) => {
          if (folderDialog.kind !== 'rename') return;
          const mailboxId = folderDialog.mailboxId;
          void (async () => {
            try {
              await invoker.invoke('mailbox.update', { mailboxId, name: newName });
              bumpPushGeneration((n) => n + 1);
              setFolderDialog({ kind: 'none' });
              setFolderDialogError(undefined);
            } catch (e) {
              setFolderDialogError(e instanceof Error ? e.message : String(e));
            }
          })();
        }}
      />
      <DeleteFolderDialog
        open={folderDialog.kind === 'delete'}
        onClose={() => {
          setFolderDialog({ kind: 'none' });
          setFolderDialogError(undefined);
        }}
        affectedCount={folderDialog.kind === 'delete' ? folderDialog.affectedCount : 0}
        {...(folderDialogError !== undefined && folderDialog.kind === 'delete'
          ? { error: folderDialogError }
          : {})}
        onConfirm={() => {
          if (folderDialog.kind !== 'delete') return;
          const mailboxId = folderDialog.mailboxId;
          void (async () => {
            try {
              await invoker.invoke('mailbox.delete', { mailboxId });
              bumpPushGeneration((n) => n + 1);
              setFolderDialog({ kind: 'none' });
              setFolderDialogError(undefined);
            } catch (e) {
              setFolderDialogError(e instanceof Error ? e.message : String(e));
            }
          })();
        }}
      />
      {/* Label management dialogs */}
      <CreateLabelDialog
        open={labelDialog.kind === 'create'}
        onClose={() => {
          setLabelDialog({ kind: 'none' });
          setLabelDialogError(undefined);
        }}
        {...(labelDialogError !== undefined && labelDialog.kind === 'create'
          ? { error: labelDialogError }
          : {})}
        onSubmit={(name, color) => {
          void (async () => {
            try {
              await invoker.invoke('label.create', { name, color });
              bumpPushGeneration((n) => n + 1);
              setLabelDialog({ kind: 'none' });
              setLabelDialogError(undefined);
            } catch (e) {
              setLabelDialogError(e instanceof Error ? e.message : String(e));
            }
          })();
        }}
      />
      <RenameLabelDialog
        open={labelDialog.kind === 'rename'}
        onClose={() => {
          setLabelDialog({ kind: 'none' });
          setLabelDialogError(undefined);
        }}
        currentName={labelDialog.kind === 'rename' ? labelDialog.currentName : ''}
        {...(labelDialogError !== undefined && labelDialog.kind === 'rename'
          ? { error: labelDialogError }
          : {})}
        onSubmit={(newName) => {
          if (labelDialog.kind !== 'rename') return;
          const key = labelDialog.key;
          void (async () => {
            try {
              await invoker.invoke('label.update', { key, name: newName });
              bumpPushGeneration((n) => n + 1);
              setLabelDialog({ kind: 'none' });
              setLabelDialogError(undefined);
            } catch (e) {
              setLabelDialogError(e instanceof Error ? e.message : String(e));
            }
          })();
        }}
      />
      <RecolorLabelDialog
        open={labelDialog.kind === 'recolor'}
        onClose={() => {
          setLabelDialog({ kind: 'none' });
          setLabelDialogError(undefined);
        }}
        currentColor={
          labelDialog.kind === 'recolor' ? labelDialog.currentColor : DEFAULT_LABEL_COLOR
        }
        {...(labelDialogError !== undefined && labelDialog.kind === 'recolor'
          ? { error: labelDialogError }
          : {})}
        onSubmit={(color) => {
          if (labelDialog.kind !== 'recolor') return;
          const key = labelDialog.key;
          void (async () => {
            try {
              await invoker.invoke('label.update', { key, color });
              bumpPushGeneration((n) => n + 1);
              setLabelDialog({ kind: 'none' });
              setLabelDialogError(undefined);
            } catch (e) {
              setLabelDialogError(e instanceof Error ? e.message : String(e));
            }
          })();
        }}
      />
      <DeleteLabelDialog
        open={labelDialog.kind === 'delete'}
        onClose={() => {
          setLabelDialog({ kind: 'none' });
          setLabelDialogError(undefined);
        }}
        {...(labelDialog.kind === 'delete' && labelDialog.affectedCount !== undefined
          ? { affectedCount: labelDialog.affectedCount }
          : {})}
        {...(labelDialogError !== undefined && labelDialog.kind === 'delete'
          ? { error: labelDialogError }
          : {})}
        onConfirm={() => {
          if (labelDialog.kind !== 'delete') return;
          const key = labelDialog.key;
          void (async () => {
            try {
              await invoker.invoke('label.delete', { key });
              bumpPushGeneration((n) => n + 1);
              setLabelDialog({ kind: 'none' });
              setLabelDialogError(undefined);
            } catch (e) {
              setLabelDialogError(e instanceof Error ? e.message : String(e));
            }
          })();
        }}
      />
      {/* Calendar management dialogs (Task 9) */}
      <CalendarDialog
        open={calendarDialog.kind === 'create' || calendarDialog.kind === 'edit'}
        mode={calendarDialog.kind === 'edit' ? 'edit' : 'create'}
        {...(calendarDialog.kind === 'edit' ? { initialName: calendarDialog.name } : {})}
        {...(calendarDialog.kind === 'edit' ? { initialColor: calendarDialog.color } : {})}
        {...(calendarDialogError !== undefined &&
        (calendarDialog.kind === 'create' || calendarDialog.kind === 'edit')
          ? { error: calendarDialogError }
          : {})}
        onClose={() => {
          setCalendarDialog({ kind: 'none' });
          setCalendarDialogError(undefined);
        }}
        onSubmit={(name, color) => {
          void (async () => {
            try {
              if (calendarDialog.kind === 'create') {
                await invoker.invoke('calendar.create', { name, color });
              } else if (calendarDialog.kind === 'edit') {
                const calendarId = calendarDialog.calendarId;
                await invoker.invoke('calendar.update', { calendarId, name, color });
              }
              await refetchCalendars();
              setCalendarDialog({ kind: 'none' });
              setCalendarDialogError(undefined);
            } catch (e) {
              setCalendarDialogError(e instanceof Error ? e.message : String(e));
            }
          })();
        }}
      />
      <DeleteCalendarDialog
        open={calendarDialog.kind === 'delete'}
        calendarName={calendarDialog.kind === 'delete' ? calendarDialog.name : ''}
        mode={calendarDialog.kind === 'delete' ? calendarDialog.mode : 'light'}
        {...(calendarDialogError !== undefined && calendarDialog.kind === 'delete'
          ? { error: calendarDialogError }
          : {})}
        onClose={() => {
          setCalendarDialog({ kind: 'none' });
          setCalendarDialogError(undefined);
        }}
        onConfirm={() => {
          if (calendarDialog.kind !== 'delete') return;
          const { calendarId, mode } = calendarDialog;
          void (async () => {
            try {
              if (mode === 'light') {
                await invoker.invoke('calendar.delete', { calendarId });
              } else {
                await invoker.invoke('calendar.delete', { calendarId, removeEvents: true });
              }
              await refetchCalendars();
              bumpPushGeneration((n) => n + 1);
              setCalendarDialog({ kind: 'none' });
              setCalendarDialogError(undefined);
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              // Check if the error is calendar_not_empty — escalate to typed mode.
              const isNotEmpty =
                (e !== null &&
                  typeof e === 'object' &&
                  'code' in e &&
                  (e as { code?: unknown }).code === 'calendar_not_empty') ||
                msg.toLowerCase().includes('not_empty') ||
                msg.toLowerCase().includes('not empty');
              if (isNotEmpty && mode === 'light') {
                const resolved = resolveCalendarDeleteState({ refusal: 'not_empty', error: null });
                setCalendarDialog((prev) =>
                  prev.kind === 'delete' ? { ...prev, mode: resolved.mode } : prev,
                );
                setCalendarDialogError(undefined);
              } else {
                const resolved = resolveCalendarDeleteState({ refusal: null, error: msg });
                setCalendarDialogError(resolved.errorMsg);
              }
            }
          })();
        }}
      />
      <DeleteToast onUndo={handleUndo} />
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        items={paletteItems}
      />
    </main>
  );
}

/**
 * Mail layout — 3-column reading pane (side) or 2-column with stacked
 * thread list + view. Extracted so SignedInShell stays manageable.
 */
function MailLayout({
  isLoading,
  error,
  layout,
  labels,
  labelFilterKey,
  selectedLabelName,
}: {
  readonly isLoading: boolean;
  readonly error?: { message: string } | undefined;
  readonly layout: MailLayoutType;
  /** Task 8 — label registry for rendering chips on rows/thread. */
  readonly labels: readonly LabelDef[];
  readonly labelFilterKey?: string | null;
  readonly selectedLabelName?: string;
}) {
  // PR 3: pane structure mirrors contacts-view.module.css. Each pane
  // owns its own scroll region; no 70vh magic, no page-level scrolling
  // for thread content. See styles/mail-layout.module.css.
  const containerClass =
    layout === 'stacked'
      ? `${mailLayoutStyles['container']} ${mailLayoutStyles['containerStacked']}`
      : mailLayoutStyles['container'];

  return (
    <div className={containerClass}>
      <section
        aria-label="Selected mailbox"
        className={`${mailLayoutStyles['pane']} ${mailLayoutStyles['listPane']}`}
      >
        {isLoading ? <p>Loading session...</p> : null}
        {error !== undefined ? <p role="alert">Session error: {error.message}</p> : null}
        <ThreadList
          labels={labels}
          labelFilterKey={labelFilterKey ?? null}
          {...(selectedLabelName !== undefined ? { selectedLabelName } : {})}
        />
      </section>
      <section
        aria-label="Selected thread"
        className={`${mailLayoutStyles['pane']} ${mailLayoutStyles['readPane']}`}
      >
        <ThreadView labels={labels} />
      </section>
    </div>
  );
}

/**
 * Window-level keyboard shortcuts:
 *   - `?` opens the keyboard help overlay (suppressed while focus is
 *     inside a text input or contenteditable surface so it doesn't
 *     hijack the question-mark literal).
 *   - `Escape` closes the overlay.
 *
 * Bound to `window` rather than a React subtree because the overlay is
 * triggered from anywhere — including states with no rendered children
 * (e.g. the loading splash).
 */
/**
 * Cross-component handle to the search input. `SignedInView` mounts
 * it and the `/` global keybinding focuses it. The shell is a single-
 * surface app (no nested searches), so a module-level ref is fine —
 * no risk of two SignedInView instances mounting concurrently.
 */
const searchInputRefHandle: { current: HTMLInputElement | null } = {
  current: null,
};

function useGlobalKeyboardShortcuts(): void {
  const setOpen = useSetAtom(keyboardHelpOpenAtom);
  const setComposeState = useSetAtom(composeStateAtom);
  const invoker = useInvoker();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // PR 25 — Cmd-Z / Ctrl-Z = undo the most recent reversible
      // action (the highest-seq active UndoEntry). Suppressed inside
      // editable elements so the browser's native text-undo still
      // works while composing. Shift-modified is Redo by convention
      // and isn't wired yet — let it pass through.
      if ((event.metaKey || event.ctrlKey) && event.key === 'z' && !event.shiftKey) {
        if (isEditableElement(event.target)) return;
        event.preventDefault();
        void (async () => {
          const active = await undoRegistry.list({ activeOnly: true });
          if (active.length === 0) return;
          // Newest first — the user's intuition is "undo the thing
          // I just did".
          const latest = [...active].sort((a, b) => b.forEntrySeq - a.forEntrySeq)[0]!;
          try {
            await invoker.invoke(latest.inverseAction, latest.inverseParams, {
              undoOfSeq: latest.forEntrySeq,
            });
            await undoRegistry.consume(latest.forEntrySeq);
          } catch (e) {
            // eslint-disable-next-line no-console
            console.error('[iarsma] cmd-z undo failed:', e);
          }
        })();
        return;
      }
      if (event.key === '?') {
        if (isEditableElement(event.target)) return;
        event.preventDefault();
        setOpen(true);
        return;
      }
      if (event.key === 'c') {
        // `c` opens a new empty composer. Suppressed when focus is in
        // a text input / contenteditable so it doesn't hijack typing,
        // and with a modifier held: ⌘C / Ctrl-C is copy, and blocking it
        // made selected mail text impossible to copy.
        if (!isPlainShortcutKey(event)) return;
        event.preventDefault();
        // An already-open composer (focus on one of its buttons) keeps
        // its draft, including a reply's threading headers.
        setComposeState((prev) => (prev.kind === 'open' ? prev : { kind: 'open', prefill: {} }));
        return;
      }
      if (event.key === '/') {
        // `/` focuses the search input. Suppressed when focus is in
        // an editable surface (so typing "/" in the composer stays
        // a literal slash).
        if (!isPlainShortcutKey(event)) return;
        const el = searchInputRefHandle.current;
        if (el === null) return;
        event.preventDefault();
        el.focus();
        el.select();
        return;
      }
      if (event.key === 'Escape') {
        // Close even from inside the dialog — the dialog itself doesn't
        // need a separate listener.
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setOpen, setComposeState, invoker]);
}

function CallbackView({
  config,
  url,
  onDone,
}: {
  readonly config: ShellConfig;
  readonly url: URL;
  readonly onDone: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const bumpAuth = useSetAtom(authVersionAtom);
  // The OAuth callback handler MUST run exactly once per mount: it
  // consumes the one-shot PKCE entry from storage and exchanges the
  // single-use authorization code. React StrictMode invokes effects
  // twice in dev to surface side-effect bugs — without this gate the
  // first invocation succeeds and clears storage, the second invocation
  // sees no PKCE entry and reports `pkce_mismatch`, overwriting the
  // success. The ref persists across the StrictMode rerun so only the
  // first execution touches storage / network. (Production runs the
  // effect once, so the gate is a no-op there.)
  //
  // Deliberately no `cancelled` flag: StrictMode's simulated cleanup
  // would flip it true on the first run's behalf and abort the success
  // path even though the call did succeed. The handler is one-shot and
  // mutates global storage atoms, so completing it after a simulated
  // unmount is the correct behavior.
  const hasHandledRef = useRef(false);

  useEffect(() => {
    if (hasHandledRef.current) return;
    hasHandledRef.current = true;
    (async () => {
      try {
        // Pass `storage: authStorage` so the callback reads PKCE +
        // writes tokens into the IDB-backed store (D-050). Default is
        // `sessionAuthStorage()`, which would split the auth state
        // across two backings and leave the shell perpetually signed
        // out after a successful sign-in.
        const tokens = await handleCallback({ config, storage: authStorage }, url);
        // Record the sign-in to the tamper-evident action log (item 8).
        // Identity is the verified id_token subject when available, then
        // email, then a "unknown" sentinel — we never want this append to
        // fail loud and break the otherwise-successful sign-in.
        if (tokens !== null) {
          const id = tokens.subject ?? tokens.email ?? 'unknown';
          try {
            await actionLog.append({
              identity: { id },
              // Sign-in is always initiated by a human in the browser
              // (callerClass is required by the action-log envelope per
              // D-047). MCP/library callers reach the system through
              // already-authenticated paths; auth.signin is UI-only.
              callerClass: 'ui',
              action: 'auth.signin',
              params: {
                ...(tokens.email !== undefined ? { email: tokens.email } : {}),
                ...(tokens.subject !== undefined ? { sub: tokens.subject } : {}),
              },
            });
          } catch (e) {
            // Best-effort — log to console, don't block sign-in. Real
            // failure handling lands when the action-log gains an
            // alerting/escalation surface (Phase 1+).
            // eslint-disable-next-line no-console
            console.warn('[iarsma] failed to append sign-in event to action log:', e);
          }
        }
        // PR 46 — replace the spent callback URL with the app's home
        // route. Previously this only cleared the query string, so
        // the URL stayed at /webmail/auth/callback through the
        // session. Now it lands on /webmail/mail (or wherever the
        // initial route would resolve), and the router hook takes
        // over for subsequent navigation.
        replaceCallbackUrlWithHome();
        bumpAuth((v) => v + 1);
        onDone();
      } catch (e) {
        setError(e instanceof Error ? e.message : describe(e));
      }
    })();
  }, [config, url, onDone, bumpAuth]);

  return (
    <main aria-busy={error === null}>
      <h1>Iarsma — completing sign-in…</h1>
      {error !== null ? (
        <>
          <p role="alert">Sign-in failed: {error}</p>
          <button type="button" onClick={onDone}>
            Back to sign-in
          </button>
        </>
      ) : (
        <p>Exchanging authorization code…</p>
      )}
    </main>
  );
}

function describe(e: unknown): string {
  if (e !== null && typeof e === 'object' && 'message' in e) {
    return String((e as { message: unknown }).message);
  }
  return String(e);
}
