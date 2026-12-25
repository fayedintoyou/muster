import { after, watch } from './runtime';
import * as Effect from 'effect/Effect';
import { moveChoice } from './moveChoice';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Mark, Marks, Person, PollState } from '../core/types';
import { buildGrid } from '../core/grid';
import { sharedSlots, tallySlots } from '../core/best';
import { absenceRange, formatDuration, serverTime, zonePlace } from '../core/format';
import { classLabel } from '../core/classes';
import { currentAbsences } from '../core/absence';
import { MINUTE, today } from '../core/time';
import { nextOccurrence } from '../core/occurrence';
import { LIMITS } from '../core/validate';
import { ApiError, api } from './api';
import { Wordmark, navigate } from './App';
import { Mark as HubMark } from './Mark';
import { BestTimes } from './BestTimes';
import { Roster } from './Roster';
import { Toasts } from './Toast';
import './shell.css';
import { EventsPanel } from './EventsPanel';
import { DiscordAccountBar, MySignIn, discordMessage, discordReturn } from './SignIn';
import { AbsenceEditor, AbsencesContext, useAbsences } from './Absences';
import { ANSWER_TOUR, Tour, tourSeen } from './Tour';
import { slotLabel } from './GridFrame';
import { HeatGlance, HeatGrid } from './HeatGrid';
import { JoinForm } from './JoinForm';
import { PaintGrid } from './PaintGrid';
import { People } from './People';
import { Organizer } from './Organizer';
import { ZonePicker } from './ZonePicker';
import { ClassPicker } from './ClassPicker';
import { Alts } from './Alts';
import { Composition } from './Composition';
import { RoleIcon } from './icons';
import { useCopied } from './copy';
import { Fold } from './Sheet';
import { GLOW_GRADIENT } from './glow';
import { type Membership, detectedZone, store } from './store';
import { type Saved, withSaved } from './savedPerson';

type Tab = 'raids' | 'availability' | 'teams' | 'organizer';
type AvailView = 'mine' | 'group' | 'best';
type SaveState = 'idle' | 'waiting' | 'saving' | 'saved' | 'error';

function requestedView() {
  const params = new URLSearchParams(location.search);
  // Shorter names people might type; the links already out in Discord keep the ones they have.
  const named = params.get('view');
  const view = named === 'roster' ? 'teams' : named === 'guild' ? 'organizer' : named === 'you' ? 'availability' : named;
  const chart = params.get('chart');
  const owner = params.get('raid');
  const tab: Tab | null = owner ? 'raids' :
    view === 'teams' || view === 'raids' || view === 'organizer' || view === 'availability' ? view : null;
  const avail: AvailView = chart === 'group' || chart === 'best' ? chart : 'mine';
  return { tab, avail, team: params.get('team') ?? undefined, focus: owner ? { owner, night: params.get('night') ?? undefined } : null };
}

const REFRESH_MS = 15_000;
/** After this long without a touch, click or key, refresh every fourth tick instead. */
const IDLE_MS = 5 * 60_000;

const LINE_NAME: Record<string, string> = { level60: 'level' };

export function PollPage({ id }: { id: string }) {
  const [state, setState] = useState<PollState | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);
  // Back from Discord: signed in, linked, or why not. Read once, before the hash is cleared.
  const [fromDiscord] = useState(discordReturn);
  const [discordNote, setDiscordNote] = useState(() => (fromDiscord ? discordMessage(fromDiscord) : ''));
  // Signed in with Discord, but not in this poll yet: answering links them.
  const [discordJoin, setDiscordJoin] = useState<{ name: string; ticket: string } | undefined>(() =>
    fromDiscord?.outcome === 'none' && fromDiscord.ticket ? { name: fromDiscord.as ?? '', ticket: fromDiscord.ticket } : undefined,
  );
  const [appDiscord, setAppDiscord] = useState<{ id: string; name: string } | null>(null);
  const [discordReady, setDiscordReady] = useState(false);
  const discordSynced = useRef(false);
  const [membership, setMembershipState] = useState<Membership>(() => {
    // The maker's private link, /e/<id>#admin=<token>, makes this browser able to change the poll too.
    const fromLink = /^#admin=([\w-]{16,})$/.exec(location.hash)?.[1];
    const saved = store.membership(id);
    if (fromDiscord?.outcome === 'signedin' && fromDiscord.person && fromDiscord.token) {
      const next = { ...saved, personId: fromDiscord.person, token: fromDiscord.token };
      store.setMembership(id, next);
      return next;
    }
    if (!fromLink) return saved;
    history.replaceState(null, '', location.pathname);
    // The link itself now, whatever sign-in token was here before.
    const next = { personId: saved.personId, token: saved.token, admin: fromLink };
    store.setMembership(id, next);
    return next;
  });
  const [zone, setZoneState] = useState(() => store.zone() ?? detectedZone());
  const [justMade] = useState(() => {
    const made = sessionStorage.getItem('muster:made') === id;
    if (made) sessionStorage.removeItem('muster:made');
    return made;
  });
  const [tab, setTab] = useState<Tab | null>(null);
  const [availView, setAvailView] = useState<AvailView>('mine');
  const [draftEvent, setDraftEvent] = useState<{ at: number; minutes: number } | null>(null);
  // Only a Discord return resumes a stored target. A fresh visit must not inherit an abandoned signup.
  const [joinTarget, setJoinTarget] = useState<{ owner: string; night: string } | null>(() => {
    if (!fromDiscord) return null;
    try {
      const saved = JSON.parse(sessionStorage.getItem(`muster:target:${id}`) ?? 'null');
      return typeof saved?.owner === 'string' && typeof saved.night === 'string' ? saved : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.removeItem(`muster:target:${id}`);
    } catch {
      // Private browsing can disable storage.
    }
  }, [id]);
  const [focusRaid, setFocusRaid] = useState<{ owner: string; night?: string } | null>(
    () => requestedView().focus ?? (fromDiscord?.outcome === 'signedin' ? joinTarget : null),
  );
  // Which roster is open: a team's id, or the guild. Left out, your own team.
  const [rosterAt, setRosterAt] = useState<string | undefined>(() => requestedView().team);
  // A class just switched to, waiting for its spec before it can save (a class needs one).
  const [classDraft, setClassDraft] = useState<{ cls: string; specs: string[] } | null>(null);
  const [tool, setTool] = useState<Mark>(2);
  const [draft, setDraft] = useState<Marks | null>(null);
  /** Times marked before saying who you are; they go along with the join. */
  // Kept for this tab, so a trip to Discord to sign in doesn't lose what you'd marked.
  const [unsaved, setUnsavedState] = useState<Marks>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(`muster:unsaved:${id}`) ?? '{}') as Marks;
    } catch {
      return {};
    }
  });
  const setUnsaved = useCallback(
    (marks: Marks) => {
      setUnsavedState(marks);
      try {
        if (Object.keys(marks).length) sessionStorage.setItem(`muster:unsaved:${id}`, JSON.stringify(marks));
        else sessionStorage.removeItem(`muster:unsaved:${id}`);
      } catch {
        // Private browsing: the marks just don't survive a reload.
      }
    },
    [id],
  );
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState('');
  /** What of your page (specs, note, roles) didn't save, by field, and how to send each again. */
  const [lineErrors, setLineErrors] = useState<Record<string, { text: string; again: () => void }>>({});
  // Whoever answers next on this browser must not see, or send again, the last person's.
  useEffect(() => setLineErrors({}), [membership.personId]);
  const lineSaved = (on: string) => setLineErrors(({ [on]: _, ...rest }) => rest);
  const lineLost = (on: string, err: unknown, again: () => void) => setLineErrors((all) => ({ ...all, [on]: { text: err instanceof Error ? err.message : String(err), again } }));
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [required, setRequired] = useState<ReadonlySet<string>>(new Set());
  const [length, setLength] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  // Traced on the everyone grid until let go: someone picked from the list, or your own times. One at a time.
  const [pinned, setPinned] = useState<string | null>(null);
  const [withMe, setWithMe] = useState(false);
  const heatRef = useRef<HTMLDivElement>(null);
  const [copied, copy] = useCopied();
  // The guided tour, offered once to someone who hasn't answered yet.
  const [touring, setTouring] = useState(false);
  const tourOffered = useRef(false);

  const version = useRef<number | undefined>(undefined);
  const mine = useRef<{ id?: string; updated: number }>({ id: membership.personId, updated: 0 });
  /** The hub's version at your last saved times: a read from then on has marks at least as new as the page's.
   *  Not reset with `mine`: organizer access can arrive while an older read is still on its way. */
  const timesAt = useRef(0);

  const setMembership = useCallback(
    (m: Membership) => {
      store.setMembership(id, m);
      setMembershipState(m);
      mine.current = { id: m.personId, updated: 0 };
    },
    [id],
  );

  const setZone = (tz: string) => {
    setZoneState(tz);
    store.setZone(tz === detectedZone() ? undefined : tz);
  };

  // A fresh read never replaces your own answers with an older copy than the one you just saved. A row kept
  // for a newer note can still hold older times than the read, so those are chosen by version.
  const applyState = useCallback((next: PollState) => {
    version.current = next.version;
    const newTimes = next.version >= timesAt.current;
    setState((prev) => {
      const me = prev?.people.find((p) => p.id === mine.current.id);
      if (!me) return next;
      return { ...next, people: next.people.map((p) => (p.id === me.id && p.updated < me.updated ? { ...me, marks: newTimes ? p.marks : me.marks } : p)) };
    });
  }, []);

  const applySaved = useCallback((saved: Saved, times = false) => {
    const seen = version.current;
    setState((prev) => prev && withSaved(prev, seen, saved, times));
  }, []);

  useEffect(() => watch(() => {
    const first = version.current === undefined;
    return Effect.match(api.read(id, version.current), {
      onSuccess(next) {
        // The hub answered, so an error from an earlier read no longer holds.
        setFailure(null);
        // A local save can finish during a read. Never move the roster backwards.
        if (!next || (version.current !== undefined && next.version < version.current)) return;
        applyState(next);
        if (first) store.remember(next.poll, Boolean(store.membership(id).admin));
      },
      onFailure(err) {
        if (version.current === undefined || err.status === 404) setFailure(err);
        return err.status !== 404;
      },
    });
  }, { interval: REFRESH_MS, idle: IDLE_MS }), [id, applyState]);

  const poll = state?.poll;
  const me = state?.people.find((p) => p.id === membership.personId);
  const [absences, setAbsencesFor] = useAbsences(id, membership, state?.version);
  const myAway = me && poll ? currentAbsences(absences[me.id], today(poll.tz)) : [];

  // Apply the browser's app-wide Discord session to this hub: sign in automatically, auto-link an existing
  // unlinked row on this hub, or pre-attach Discord for joining without a second OAuth redirect.
  // Asked once, so the answer must still count after the hub changes meanwhile: only a different hub or person drops it.
  const opened = Boolean(state);
  useEffect(() => {
    if (!opened || discordSynced.current) return;
    discordSynced.current = true;
    let alive = true;
    let unlinkedHere = false;
    try {
      if (fromDiscord?.outcome === 'linked') localStorage.removeItem(`muster:unlinked:${id}`);
      unlinkedHere = localStorage.getItem(`muster:unlinked:${id}`) === '1';
    } catch {
      // Ignore storage errors.
    }
    Effect.runPromise(api.discordSync(id, {
        person: membership.personId,
        token: membership.token,
        alreadyLinked: Boolean(me?.discord),
        autoLink: !unlinkedHere,
      }))
      .then(async (res) => {
        if (!alive) return;
        setDiscordReady(res.ready);
        setAppDiscord(res.user);
        if (!res.user || fromDiscord) return;
        if (res.outcome === 'signedin' && res.person && res.token && res.person !== membership.personId) {
          try {
            localStorage.removeItem(`muster:unlinked:${id}`);
          } catch {
            // Ignore storage errors.
          }
          setMembership({ ...membership, personId: res.person, token: res.token });
          if (!requestedView().tab && !focusRaid) setTab(null);
          setDiscordNote('Signed in with Discord.');
        } else if (res.outcome === 'linked' && !me?.discord) {
          const fresh = await Effect.runPromise(api.read(id));
          // As the timed reads do: never back to an older roster than the one shown.
          if (alive && fresh && fresh.version >= (version.current ?? 0)) applyState(fresh);
          setDiscordNote(`Linked to Discord as ${res.user.name}.`);
        } else if (res.outcome === 'none' && !membership.personId && res.as && res.ticket) {
          setDiscordJoin({ name: res.as, ticket: res.ticket });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [opened, id, fromDiscord, membership, setMembership, applyState]);

  // An owner or an officer organizes from their own Discord sign-in: an owner as the maker, an officer until
  // they're stood down. Whoever holds the private link and is signed in with Discord becomes an owner, so
  // their other devices need only the sign-in.
  const owner = Boolean(me && me.discord && (state?.owners ?? []).includes(me.id));
  const officer = Boolean(me && me.discord && state?.officers.includes(me.id));
  const organizing = useRef(false);
  // Asks the Worker refused, so a stale link or sign-in isn't asked about again on every refresh.
  const refused = useRef(new Set<string>());
  useEffect(() => {
    if (!state) return;
    const byLink = Boolean(membership.admin) && !membership.officer && !membership.owner;
    const busy = (ask: string, work: () => Promise<unknown>) => {
      const key = `${ask}:${membership.token}:${membership.admin ?? ''}`;
      if (refused.current.has(key)) return;
      organizing.current = true;
      work()
        // Only a refusal is remembered: a dropped connection is asked again on the next refresh.
        .catch((err) => {
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) refused.current.add(key);
        })
        .finally(() => {
          organizing.current = false;
        });
    };
    if ((membership.owner && !owner) || (membership.officer && !officer && !owner)) {
      setMembership({ personId: membership.personId, token: membership.token });
    } else if (organizing.current || !membership.token) {
      // Nothing to ask for, or an ask is out.
    } else if (byLink && me?.discord && !owner) {
      const { admin, token } = membership;
      busy('own', () => Effect.runPromise(api.own(id, admin!, token)).then(applyState));
    } else if ((owner && (!membership.admin || membership.officer)) || (officer && !membership.admin)) {
      const { token } = membership;
      busy(owner ? 'organize:owner' : 'organize', () =>
        Effect.runPromise(api.organize(id, token)).then(({ admin, maker }) =>
          setMembership({ ...store.membership(id), admin, officer: !maker, owner: maker }),
        ),
      );
    }
  }, [state, owner, officer, me?.discord, membership, id, setMembership, applyState]);

  useEffect(() => {
    const restore = () => {
      if (location.pathname.replace(/\/$/, '') !== `/e/${id}`) return;
      const view = requestedView();
      setFocusRaid(view.focus);
      setRosterAt(view.team);
      setTab(view.tab);
      setAvailView(view.avail);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [id]);

  // Removed from the poll (by its maker, or on another device): back to the join form.
  useEffect(() => {
    if (state && membership.personId && !me) setMembership(signedOut(membership));
  }, [state, me, membership, setMembership]);

  useEffect(() => {
    if (poll) document.title = `${poll.title} · muster`;
  }, [poll]);

  useEffect(() => {
    if (!state || tab) return;
    // Deep link from a Discord raid card (?raid=...) opens Raids straight away, even when signed out.
    if (focusRaid) {
      setTab('raids');
      setAvailView('mine');
      return;
    }
    // Back from linking Discord, you land where you started it.
    const linking = fromDiscord?.outcome === 'linked' || fromDiscord?.outcome === 'taken';
    if (linking) {
      setTab('availability');
      setAvailView('mine');
      return;
    }
    const requested = requestedView();
    if (requested.tab) {
      setTab(requested.tab);
      setAvailView(requested.avail);
      return;
    }
    const now = Date.now();
    const hasScheduled =
      Boolean(state.raid) ||
      state.teams.some((t) => Boolean(t.raid)) ||
      state.events.some((e) => e.repeat === 'weekly' || e.at + e.minutes * MINUTE >= now);
    const hasMarks = Boolean(me && Object.keys(me.marks).length > 0);
    if ((me || membership.admin) && hasScheduled) {
      setTab('raids');
      setAvailView('mine');
    } else if (!me && !fromDiscord && !membership.admin && !Object.keys(unsaved).length && state.teams.length > 0) {
      // Let visitors compare teams before asking for a character or availability.
      setTab('teams');
    } else if (hasMarks) {
      setTab('availability');
      setAvailView('group');
    } else {
      setTab('availability');
      setAvailView('mine');
    }
  }, [state, me, tab, fromDiscord, focusRaid, membership.admin, unsaved]);

  useEffect(() => {
    if (!state || me || membership.admin || tab !== 'availability' || availView !== 'mine' || tourOffered.current) return;
    tourOffered.current = true;
    if (!tourSeen()) setTouring(true);
  }, [state, me, membership.admin, tab, availView]);

  // Saving: answers save themselves half a second after the last change.
  const pending = useRef<Marks | null>(null);
  const saving = useRef(false);
  const saveTimer = useRef<(() => void) | undefined>(undefined);
  const auth = useRef(membership);
  auth.current = membership;

  const flush = useCallback(
    async (keepalive = false) => {
      const who = auth.current;
      if (saving.current || !pending.current || !who.personId) return;
      const marks = pending.current;
      pending.current = null;
      saving.current = true;
      setSaveState('saving');
      try {
        const saved = await Effect.runPromise(api.save(id, who.personId, { token: who.token, admin: who.admin }, { marks }, keepalive));
        mine.current = { id: saved.person.id, updated: saved.person.updated };
        timesAt.current = saved.version;
        applySaved(saved, true);
        // Nothing else changed in between, so the page is up to date and the next check needn't read the hub again.
        if (version.current !== undefined && saved.version === version.current + 1) version.current = saved.version;
        if (!pending.current) {
          setDraft(null);
          setSaveState('saved');
        }
      } catch (err) {
        pending.current = pending.current ?? marks;
        setSaveError(err instanceof Error ? err.message : String(err));
        setSaveState('error');
      } finally {
        saving.current = false;
        if (pending.current && !keepalive) saveTimer.current = after(300, () => void flush());
      }
    },
    [id, applySaved],
  );

  useEffect(() => {
    const onHide = () => {
      saveTimer.current?.();
      void flush(true);
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      onHide();
    };
  }, [flush]);

  const paint = (marks: Marks) => {
    setDraft(marks);
    pending.current = marks;
    setSaveState('waiting');
    saveTimer.current?.();
    saveTimer.current = after(500, () => void flush());
  };

  const myMarks = me ? (draft ?? me.marks) : unsaved;
  const nothingMarked = Object.keys(myMarks).length === 0;

  const people: Person[] = useMemo(
    () => (state ? state.people.map((p) => (p.id === me?.id && draft ? { ...p, marks: draft } : p)) : []),
    [state, me?.id, draft],
  );
  const counted = useMemo(
    () => people.filter((p) => !excluded.has(p.id) && Object.keys(p.marks).length > 0),
    [people, excluded],
  );
  // The people a "level 60 only" look leaves out: it unticks them, like unticking each by hand.
  const levelling = useMemo(() => people.filter((p) => p.level60 === false).map((p) => p.id), [people]);
  const only60 = levelling.length > 0 && levelling.every((pid) => excluded.has(pid));
  const countedRequired = useMemo(
    () => new Set([...required].filter((rid) => counted.some((p) => p.id === rid))),
    [required, counted],
  );

  const grid = useMemo(
    () => (poll ? buildGrid(poll, zone) : null),
    // Rebuild when the poll's shape or the zone changes, not on every refresh.
    [poll?.updated, poll?.id, zone],
  );
  const tallies = useMemo(() => (grid ? tallySlots(grid, counted) : new Map()), [grid, counted]);

  if (failure) {
    return (
      <div className="poll-page">
        <header className="topbar">
          <Wordmark />
        </header>
        <main className="page narrow">
          <h1 className="title">{failure.status === 404 ? 'No availability chart here' : 'Couldn’t open the chart'}</h1>
          <p className="lede">
            {failure.status === 404
              ? 'This availability chart doesn’t exist, or whoever made it deleted it. Check the link you were sent.'
              : failure.message}
          </p>
          <p>
            <a className="button primary" href="/" onClick={(e) => (e.preventDefault(), navigate('/'))}>
              start a new chart
            </a>
          </p>
        </main>
      </div>
    );
  }

  if (!state || !poll || !grid) {
    return (
      <div className="poll-page">
        <header className="topbar">
          <Wordmark />
        </header>
        <main className="page narrow">
          <p className="loading" role="status">
            Opening the chart…
          </p>
        </main>
      </div>
    );
  }

  const link = `${location.origin}/e/${id}`;
  const nameOf = (pid: string) => state.people.find((p) => p.id === pid)?.name ?? 'someone';
  const nowMs = Date.now();
  const comingEventCount = state.events.filter((e) => e.repeat === 'weekly' || e.at + e.minutes * MINUTE >= nowMs).length;
  const scheduledCount = (state.raid ? 1 : 0) + state.teams.filter((t) => Boolean(t.raid)).length + comingEventCount;
  const activeTab = (tab === 'organizer' && !membership.admin) ||
    (tab === 'teams' && !state.teams.length && !membership.admin) ||
    (tab === 'raids' && !scheduledCount && !membership.admin)
    ? 'availability' : tab ?? (focusRaid ? 'raids' : 'availability');

  function openView(next: Tab, chart = availView, raid?: { owner: string; night?: string }) {
    const params = new URLSearchParams({ view: next });
    if (next === 'availability') params.set('chart', chart);
    if (raid) {
      params.set('raid', raid.owner);
      if (raid.night) params.set('night', raid.night);
    }
    // The roster tab, pressed on one roster's page, goes back to where the roster opens.
    if (next !== activeTab || chart !== availView || raid || focusRaid || rosterAt !== undefined) {
      history.pushState(null, '', `${location.pathname}?${params}`);
    }
    if (next !== activeTab && !raid) {
      document.getElementById(`tab-${next}`)?.focus({ preventScroll: true });
    }
    setFocusRaid(raid ?? null);
    setRosterAt(undefined);
    setTab(next);
    setAvailView(chart);
  }
  const focusKey = hovered ?? selected;
  const focusSlot = focusKey ? grid.byKey.get(focusKey) : undefined;
  const focusTally = focusKey ? tallies.get(focusKey) : undefined;
  const answeredCount = people.filter((p) => Object.keys(p.marks).length > 0).length;
  const canShare = typeof navigator.share === 'function';
  const iAnswered = Boolean(me) && !nothingMarked;
  const traceId = highlight ?? pinned ?? (withMe && iAnswered ? me!.id : null);
  const tracePerson = traceId ? people.find((p) => p.id === traceId) : undefined;
  const withYou = iAnswered
    ? new Map(people.map((p) => [p.id, sharedSlots(grid, myMarks, p.marks) * poll.slot]))
    : undefined;
  const traceLine = !tracePerson
    ? undefined
    : tracePerson.id === me?.id
      ? 'Outlined: when you’re free.'
      : `Outlined: when ${tracePerson.name} is free${
          !withYou ? '' : withYou.get(tracePerson.id) ? `, ${formatDuration(withYou.get(tracePerson.id)!)} of it with you` : ', never when you are'
        }.`;

  const share = () => {
    // Only public destinations. Never echo a private fragment or an organizer URL.
    const url = activeTab === 'organizer' ? link : `${link}?view=${activeTab}`;
    const text = activeTab === 'teams' ? `Explore raid teams in ${poll.title}.`
      : activeTab === 'raids' ? `Upcoming raids in ${poll.title}.` : `When can you make ${poll.title}?`;
    if (canShare) {
      navigator.share({ title: poll.title, text, url }).catch(() => {});
    } else {
      copy('link', url);
    }
  };

  const lineFailed = (roles: boolean) => {
    const lost = Object.entries(lineErrors).filter(([on]) => (on === 'roles') === roles);
    return lost.length > 0 && (
      <div className="line-error" role="alert">
        {lost.map(([on, e]) => (
          <p key={on} className="error">
            Your {LINE_NAME[on] ?? on} didn’t save: {e.text}{' '}
            <button type="button" className="text-button" onClick={e.again}>
              try again
            </button>
          </p>
        ))}
      </div>
    );
  };
  const saveRoles = async (roles: string[]) => {
    if (!me) return;
    lineSaved('roles');
    try {
      const saved = await Effect.runPromise(api.save(id, me.id, { token: membership.token }, { roles }));
      const { person } = saved;
      mine.current = { id: person.id, updated: person.updated };
      store.setLastRoles(roles);
      applySaved(saved);
    } catch (err) {
      lineLost('roles', err, () => void saveRoles(roles));
    }
  };

  const saveDetail = async (details: { cls?: string; specs?: string[]; spec?: string; note?: string; level60?: boolean }) => {
    if (!me) return;
    const on = details.note !== undefined ? 'note' : details.level60 !== undefined ? 'level60' : 'specs';
    lineSaved(on);
    if (details.note !== undefined && details.cls === undefined && details.note.trim() === me.note) return;
    if (details.spec !== undefined && details.spec.trim() === me.spec) return;
    try {
      const saved = await Effect.runPromise(api.save(id, me.id, { token: membership.token }, details));
      const { person } = saved;
      mine.current = { id: person.id, updated: person.updated };
      if (details.spec !== undefined) store.setLastSpec(person.spec);
      if (person.cls) {
        store.setLastClass(person.cls);
        store.setLastSpecs(person.specs);
      }
      applySaved(saved);
    } catch (err) {
      lineLost(on, err, () => void saveDetail(details));
    }
  };

  const toolbar = (
    <div className="toolbar">
      <div className="segmented tool" role="radiogroup" onKeyDown={moveChoice} aria-label="Mark slots as">
        <button type="button" role="radio" tabIndex={tool === 2 ? 0 : -1} aria-checked={tool === 2} onClick={() => setTool(2)}>
          <span className="swatch yes" aria-hidden="true" />
          available
        </button>
        <button type="button" role="radio" tabIndex={tool === 1 ? 0 : -1} aria-checked={tool === 1} onClick={() => setTool(1)}>
          <span className="swatch maybe" aria-hidden="true" />
          if needed
        </button>
      </div>
      {me && (
        <span className={`save-state ${saveState}`} role="status">
          {saveState === 'waiting' || saveState === 'saving' ? 'saving…' : saveState === 'saved' ? 'saved' : ''}
        </span>
      )}
    </div>
  );
  const howTo = nothingMarked ? (
    <p className="hint how first">
      Press on a window and drag down to light up the hours you can play. Tap a night’s name to light the whole
      night. Use <em>if needed</em> for hours you could do at a push.{' '}
      {!me && (
        <button type="button" className="text-button" onClick={() => setTouring(true)}>
          show me how
        </button>
      )}
    </p>
  ) : (
    <p className="hint how">
      Drag to light more hours; start on a lit one to clear. Tap a night or a time for the whole column or row.
    </p>
  );

  const removePerson = async (pid: string) => {
    await Effect.runPromise(api.remove(id, pid, { token: pid === me?.id ? membership.token : undefined, admin: membership.admin }));
    if (pid === me?.id) {
      setMembership(signedOut(membership));
      setDraft(null);
    }
    const next = await Effect.runPromise(api.read(id));
    if (next) applyState(next);
  };

  return (
    <AbsencesContext.Provider value={absences}>
    <Toasts>
    <div className="poll-page">
      <button type="button" className="button primary visually-hidden guild-skip" onClick={() => {
        const panel = document.getElementById(`panel-${activeTab}`);
        panel?.focus({ preventScroll: true });
        panel?.scrollIntoView();
      }}>skip to content</button>
      <header className="topbar hub-bar">
        <a className="hub-name" href="/" onClick={(e) => (e.preventDefault(), navigate('/'))} aria-label={`${poll.title}, on muster`}>
          <HubMark />
          <span>{poll.title}</span>
        </a>
        <div className="hub-nav">
          <div className="hub-tabs" role="tablist" onKeyDown={moveChoice} aria-label="Guild pages">
            {(
              [
                ...(scheduledCount > 0 || membership.admin ? ([['raids', 'raids']] as const) : []),
                ...(state.teams.length > 0 || membership.admin ? ([['teams', 'roster']] as const) : []),
                ...(membership.admin ? ([['organizer', 'guild']] as const) : []),
                ['availability', 'you'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                id={`tab-${key}`}
                aria-controls={`panel-${key}`}
                aria-selected={activeTab === key}
                tabIndex={activeTab === key ? 0 : -1}
                onClick={() => {
                  // Raids is also the way back to the list from one raid.
                  openView(key, key === 'availability' ? 'mine' : availView);
                  window.scrollTo(0, 0);
                }}
              >
                {key === 'availability' && me ? (
                  <>
                    <span className="tab-me">{me.name}</span>
                    <span className="tab-you">you</span>
                  </>
                ) : (
                  label
                )}
              </button>
            ))}
          </div>
          {state.logsPath && (
            <a className="hub-logs" href={state.logsPath} referrerPolicy="no-referrer">
              logs
            </a>
          )}
        </div>
        <div className="topbar-right" data-me={me?.discord || undefined}>
          {!me?.discord && (
            <DiscordAccountBar
              user={appDiscord}
              ready={discordReady}
              returnTo={`/e/${id}`}
              link={me && !me.discord ? { person: me.id, token: membership.token } : undefined}
              onSignedOut={() => {
                setAppDiscord(null);
                setDiscordJoin(undefined);
              }}
            />
          )}
          <ZonePicker value={zone} onChange={setZone} detected={detectedZone()} label="Show times in" align="end" />
        </div>
      </header>

      <main className="page wide hub-page">
        {discordNote && (
          <p className="notice" role="status">
            {discordNote}{' '}
            <button type="button" className="text-button" onClick={() => setDiscordNote('')}>
              ok
            </button>
          </p>
        )}
        {justMade && (
          <div className="share-panel" role="status">
            <p>Mark your own times first, then share the link with your guild.</p>
            <div className="share-row">
              <code className="share-link">{link}</code>
              <button type="button" className="button primary small" onClick={() => copy('link', link)}>
                {copied === 'link' ? 'copied' : 'copy link'}
              </button>
            </div>
            <p className="hint">To manage this guild from another device, copy the private link from the guild tab.</p>
          </div>
        )}

        {activeTab === 'availability' && (
          <div className="avail-section" id="panel-availability" role="tabpanel" tabIndex={-1} aria-labelledby="tab-availability">
            <div className="page-head">
              <h1>{me ? me.name : 'Your hours'}</h1>
              <div className="page-tools">
                {me?.discord && (
                  <DiscordAccountBar
                    user={appDiscord}
                    ready={discordReady}
                    returnTo={`/e/${id}`}
                    onSignedOut={() => {
                      setAppDiscord(null);
                      setDiscordJoin(undefined);
                    }}
                  />
                )}
                <button type="button" className="button small" onClick={share}>
                  {copied === 'link' ? 'link copied' : canShare ? 'share the guild' : 'copy guild link'}
                </button>
              </div>
            </div>
            <div className="avail-bar">
              <div className="segmented avail-switch" role="tablist" onKeyDown={moveChoice} aria-label="Availability chart views">
                {(
                  [
                    ['mine', 'you'],
                    ['group', `everyone (${answeredCount})`],
                    ['best', 'best times'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    id={`tab-${key}`}
                    aria-controls={`panel-${key}`}
                    aria-selected={availView === key}
                    tabIndex={availView === key ? 0 : -1}
                    onClick={() => openView('availability', key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {availView !== 'mine' && me && (
                <button type="button" className="button small" onClick={() => openView('availability', 'mine')}>
                  edit your times
                </button>
              )}
            </div>

        {/* One view at a time, on every screen: your grid, everyone's, or the best times. */}
        <div className="panels" data-tab={availView}>
          <section className="panel panel-mine" id="panel-mine" role="tabpanel" tabIndex={-1} aria-labelledby="tab-mine">
            <h2 className="panel-heading">Your times</h2>
            {me ? (
              <>
                <div className="mine">
                <div className="folds mine-facts">
                  <Fold label="Class and specs" value={me.cls ? classLabel(me.cls, me.specs) : me.spec || 'not said yet'} open={!me.cls && !me.spec}>
                {poll.classes.length > 0 ? (
                  <div className="my-class">
                    <ClassPicker
                      classes={poll.classes}
                      cls={classDraft?.cls ?? me.cls}
                      specs={classDraft?.specs ?? me.specs}
                      idPrefix="mine"
                      missing={classDraft ? 'spec' : null}
                      onChange={(cls, specs) => {
                        if (specs.length === 0) {
                          setClassDraft({ cls, specs });
                          return;
                        }
                        setClassDraft(null);
                        void saveDetail({ cls, specs });
                      }}
                    />
                  </div>
                ) : (
                  <label className="my-spec">
                    <span className="muted">Class and spec</span>
                    <input
                      key={me.spec}
                      defaultValue={me.spec}
                      maxLength={LIMITS.spec}
                      placeholder="optional"
                      autoComplete="off"
                      onBlur={(e) => void saveDetail({ spec: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                    />
                  </label>
                )}
                <label className="check my-level">
                  <input
                    type="checkbox"
                    key={String(me.level60)}
                    defaultChecked={me.level60 === true}
                    onChange={(e) => void saveDetail({ level60: e.target.checked })}
                  />
                  <span>I’m level 60</span>
                </label>
                  </Fold>
                  {poll.classes.length > 0 && me.cls && (
                    <Fold label="Alts" value={me.alts.length ? me.alts.map((a) => a.name).join(', ') : 'none'}>
                    {me.cls && (
                      <Alts
                        me={me}
                        classes={poll.classes}
                        onSave={async (alts) => {
                          const saved = await Effect.runPromise(api.save(id, me.id, { token: membership.token }, { alts }));
                          mine.current = { id: saved.person.id, updated: saved.person.updated };
                          applySaved(saved);
                        }}
                      />
                    )}
                    </Fold>
                  )}
                  <Fold label="Dates away" value={myAway.length ? myAway.map(absenceRange).join(', ') : 'none'}>
                <AbsenceEditor
                  poll={poll}
                  personId={me.id}
                  auth={{ token: membership.token }}
                  absences={absences[me.id] ?? []}
                  onSaved={(list) => setAbsencesFor(me.id, list)}
                  intro="Away for a while? Every raid night in those dates counts you out, for every team. Only organizers see this."
                />
                  </Fold>
                  <Fold label="Note" value={me.note || 'none'}>
                <label className="my-note">
                  <span className="muted">A note visible to anyone with the guild link</span>
                  <textarea
                    key={me.note}
                    defaultValue={me.note}
                    maxLength={LIMITS.note}
                    rows={2}
                    placeholder="optional, like “Fridays I might be 30 minutes late”"
                    onBlur={(e) => void saveDetail({ note: e.target.value })}
                  />
                </label>
                  </Fold>
                  <Fold label="Sign-in" value={me.discord ? 'Discord' : me.hasPassword ? 'password' : <span className="lamp">not locked</span>}>
                <MySignIn
                  pollId={id}
                  me={me}
                  token={membership.token}
                  discordOnly={poll.discordOnly}
                  appDiscord={appDiscord}
                  onSaved={(saved) => {
                    mine.current = { id: saved.person.id, updated: saved.person.updated };
                    applySaved(saved);
                  }}
                  onLinked={async () => {
                    try {
                      localStorage.removeItem(`muster:unlinked:${id}`);
                    } catch {
                      // Ignore storage errors.
                    }
                    const fresh = await Effect.runPromise(api.read(id));
                    if (fresh) applyState(fresh);
                    if (appDiscord) setDiscordNote(`Linked to Discord as ${appDiscord.name}.`);
                  }}
                  onUnlinked={() => {
                    try {
                      localStorage.setItem(`muster:unlinked:${id}`, '1');
                    } catch {
                      // Ignore storage errors.
                    }
                  }}
                />
                <div className="me-line">
                  <span>
                    Answering as <strong>{me.name}</strong>
                  </span>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      void Effect.runPromise(api.authLogout()).catch(() => undefined);
                      setAppDiscord(null);
                      setDiscordJoin(undefined);
                      setMembership(signedOut(membership));
                      setDraft(null);
                    }}
                  >
                    not you?
                  </button>
                </div>
                  </Fold>
                  {lineFailed(false)}
                </div>
                <div className="mine-hours">
                <h2>Hours</h2>
                {toolbar}
                {howTo}
                <PaintGrid grid={grid} marks={myMarks} tool={tool} onChange={paint} />
                {saveState === 'error' && (
                  <p className="error" role="alert">
                    Not saved: {saveError}{' '}
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        pending.current = pending.current ?? draft;
                        void flush();
                      }}
                    >
                      try again
                    </button>
                  </p>
                )}
                <div className="mine-footer">
                  {poll.classes.length === 0 && poll.roles.length > 0 && (
                    <div className="my-roles">
                      <span className="muted">You play</span>
                      {poll.roles.map((role) => (
                        <button
                          type="button"
                          key={role}
                          className="chip small icon-chip"
                          aria-pressed={me.roles.includes(role)}
                          onClick={() =>
                            void saveRoles(me.roles.includes(role) ? me.roles.filter((r) => r !== role) : [...me.roles, role])
                          }
                        >
                          <RoleIcon role={role} />
                          {role}
                        </button>
                      ))}
                      {lineFailed(true)}
                    </div>
                  )}
                  {!nothingMarked && (
                    <button type="button" className="text-button" onClick={() => paint({})}>
                      clear all my times
                    </button>
                  )}
                </div>
                </div>
                </div>
                {!nothingMarked && (
                  <div className="next-step">
                    <button
                      type="button"
                      className="button small"
                      onClick={() => {
                        openView('availability', 'group');
                        window.scrollTo(0, 0);
                      }}
                    >
                      see who else is free
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <h3 className="panel-title">When can you play?</h3>
                <p className="first-steps">
                  Mark your hours in {zonePlace(zone)} time, then add your name.
                </p>
                {toolbar}
                {howTo}
                <PaintGrid grid={grid} marks={unsaved} tool={tool} onChange={setUnsaved} />
                <JoinForm
                  poll={poll}
                  marks={unsaved}
                  discord={discordJoin}
                  onJoined={(person, token, next) => {
                    setMembership({ ...membership, personId: person.id, token });
                    mine.current = { id: person.id, updated: person.updated };
                    version.current = next.version;
                    setState(next);
                    setUnsaved({});
                    setSaveState('saved');
                    if (joinTarget) {
                      openView('raids', 'mine', joinTarget);
                      setJoinTarget(null);
                      try {
                        sessionStorage.removeItem(`muster:target:${id}`);
                      } catch {
                        // Storage may be unavailable.
                      }
                    } else {
                      openView('availability', 'mine');
                    }
                    store.remember(next.poll, Boolean(membership.admin));
                  }}
                />
              </>
            )}
          </section>

          <section className="panel panel-group" id="panel-group" role="tabpanel" tabIndex={-1} aria-labelledby="tab-group">
            <h2 className="panel-heading">Everyone</h2>
            {counted.length === 0 ? (
              <p className="empty">
                No times marked yet.
              </p>
            ) : (
              <div className="group-main" ref={heatRef}>
              {/* Always one line, so pointing along the list doesn't nudge the grid. */}
              <p className="hint group-hint" data-tracing={tracePerson ? true : undefined}>
                {traceLine ?? <span className="hint-touch">Tap a window to see who’s free.</span>}
              </p>
              <div className="legend">
                <span aria-hidden="true">none free</span>
                <span className="legend-ramp" aria-hidden="true" style={{ background: GLOW_GRADIENT }} />
                <span aria-hidden="true">all {counted.length}</span>
                {iAnswered && (
                  <button
                    type="button"
                    className="toggle"
                    aria-pressed={withMe}
                    onClick={() => {
                      setPinned(null);
                      setWithMe(!withMe);
                    }}
                    title="Trace your times, to see who’s free when you are"
                  >
                    my times
                  </button>
                )}
              </div>
              <HeatGrid
                grid={grid}
                tallies={tallies}
                total={counted.length}
                selected={selected}
                onSelect={setSelected}
                onHover={setHovered}
                outline={tracePerson?.marks}
              />
              </div>
            )}
            <div className="group-side">
            {counted.length > 0 && (
              <HeatGlance
                grid={grid}
                tallies={tallies}
                total={counted.length}
                outline={tracePerson?.marks}
                label={traceLine ?? 'Everyone’s times.'}
                target={heatRef}
              />
            )}
            {counted.length > 0 && (
              <div className="slot-hold" data-picked={selected ? true : undefined}>
                <div className="slot-detail" aria-live="polite">
                  {focusSlot && focusTally && (
                    <>
                      <p className="slot-detail-head">
                        <strong>{slotLabel(grid, focusSlot, true)}</strong>{' '}
                        <span className="muted">
                          {focusTally.yes.length + focusTally.maybe.length} of {counted.length} free
                        </span>
                        {(() => {
                          const server = serverTime(poll.realm, zone, focusSlot.instant);
                          return server ? <span className="muted server-time">{server} server</span> : null;
                        })()}
                      </p>
                      {focusTally.yes.length > 0 && (
                        <p>
                          <span className="swatch yes" aria-hidden="true" /> {focusTally.yes.map(nameOf).join(', ')}
                        </p>
                      )}
                      {focusTally.maybe.length > 0 && (
                        <p>
                          <span className="swatch maybe" aria-hidden="true" /> if needed: {focusTally.maybe.map(nameOf).join(', ')}
                        </p>
                      )}
                      {(() => {
                        const away = counted.filter((p) => !focusTally.yes.includes(p.id) && !focusTally.maybe.includes(p.id));
                        return away.length > 0 ? <p className="muted">not free: {away.map((p) => p.name).join(', ')}</p> : null;
                      })()}
                    </>
                  )}
                </div>
              </div>
            )}
            <h3 className="sub-heading">People</h3>
            <Composition people={counted} classes={poll.classes} lead={`Of the ${counted.length}:`} />
            {levelling.length > 0 && (
              <p className="people-filter">
                <button
                  type="button"
                  className="toggle"
                  aria-pressed={only60}
                  onClick={() =>
                    setExcluded((s) => {
                      const next = new Set(s);
                      for (const pid of levelling) {
                        if (only60) next.delete(pid);
                        else next.add(pid);
                      }
                      return next;
                    })
                  }
                >
                  level 60 only
                </button>
                <span className="muted">{levelling.length} still levelling</span>
              </p>
            )}
            <People
              people={people}
              meId={me?.id}
              excluded={excluded}
              required={required}
              onExclude={(pid, out) =>
                setExcluded((s) => {
                  const next = new Set(s);
                  if (out) next.add(pid);
                  else next.delete(pid);
                  return next;
                })
              }
              onRequire={(pid, must) =>
                setRequired((s) => {
                  const next = new Set(s);
                  if (must) next.add(pid);
                  else next.delete(pid);
                  return next;
                })
              }
              onHighlight={setHighlight}
              pinned={pinned}
              onPin={(pid) => {
                setPinned(pid);
                setWithMe(false);
              }}
              withYou={withYou}
              canRemove={(pid) => Boolean(membership.admin) || pid === me?.id}
              onRemove={removePerson}
            />
            </div>
          </section>

          <section className="panel panel-best" id="panel-best" role="tabpanel" tabIndex={-1} aria-labelledby="tab-best">
            <h2 className="panel-heading">Best times</h2>
            <BestTimes
              poll={poll}
              grid={grid}
              people={counted}
              required={countedRequired}
              length={length ?? poll.length}
              onLength={setLength}
              nameOf={nameOf}
              zone={zone}
              raid={state.raid}
              onLock={
                membership.admin
                  ? async (start, minutes) => {
                      applyState(await Effect.runPromise(api.lockRaid(id, membership.admin!, { start, minutes, skips: [] })));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                  : undefined
              }
              onSchedule={
                membership.admin
                  ? (start, minutes) => {
                      const at = nextOccurrence(poll, start);
                      if (at === null) return;
                      setDraftEvent({ at, minutes });
                      openView('raids');
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                  : undefined
              }
            />
            {excluded.size > 0 && (
              <p className="hint">
                Leaving out {[...excluded].map(nameOf).join(', ')}.{' '}
                <button type="button" className="text-button" onClick={() => setExcluded(new Set())}>
                  count everyone
                </button>
              </p>
            )}
          </section>
        </div>
          </div>
        )}

        {activeTab === 'raids' && (
          <section className="panel panel-raids" id="panel-raids" role="tabpanel" tabIndex={-1} aria-labelledby="tab-raids">
            <EventsPanel
              poll={poll}
              state={state}
              zone={zone}
              admin={membership.admin}
              meId={me?.id}
              token={membership.token}
              focusRaid={focusRaid}
              grid={grid}
              onOpenRaid={(raid) => openView('raids', availView, raid)}
              onGo={(to) => {
                openView(to, to === 'availability' ? 'mine' : availView);
                window.scrollTo(0, 0);
              }}
              initialDraft={draftEvent}
              onDraftConsumed={() => setDraftEvent(null)}
              onSignIn={(owner, night) => {
                const target = { owner, night };
                setJoinTarget(target);
                try {
                  sessionStorage.setItem(`muster:target:${id}`, JSON.stringify(target));
                } catch {
                  // The in-page join still works without session storage.
                }
                openView('availability', 'mine');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onState={applyState}
            />
          </section>
        )}

        {activeTab === 'teams' && (
          <section className="panel panel-teams" id="panel-teams" role="tabpanel" tabIndex={-1} aria-labelledby="tab-teams">
            <Roster
              poll={poll}
              state={{ ...state, people }}
              grid={grid}
              zone={zone}
              admin={membership.admin}
              maker={!membership.officer}
              meId={me?.id}
              at={rosterAt}
              onAt={(to) => {
                history.pushState(null, '', `${location.pathname}?${new URLSearchParams({ view: 'teams', team: to })}`);
                setRosterAt(to);
                window.scrollTo(0, 0);
              }}
              onHours={() => {
                openView('availability', 'mine');
                window.scrollTo(0, 0);
              }}
              onOpenRaid={(owner, night) => {
                openView('raids', availView, { owner, night });
                window.scrollTo(0, 0);
              }}
              onState={applyState}
              onSaved={applySaved}
              onRemove={removePerson}
              onAbsences={setAbsencesFor}
            />
          </section>
        )}

        {activeTab === 'organizer' && membership.admin && (
          <section className="panel panel-organizer" id="panel-organizer" role="tabpanel" tabIndex={-1} aria-labelledby="tab-organizer">
            <Organizer
              state={state}
              admin={membership.admin}
              maker={!membership.officer}
              byLink={!membership.officer && !membership.owner}
              onState={applyState}
            />
          </section>
        )}
      </main>
      <footer className="footer">
        <span>
          muster is a small thing made at <a href="https://fayelore.com">fayelore.com</a>. <a href="/terms">terms</a> · <a href="/privacy">privacy</a>
        </span>
      </footer>
      {touring && activeTab === 'availability' && <Tour steps={ANSWER_TOUR} onClose={() => setTouring(false)} />}
    </div>
    </Toasts>
    </AbsencesContext.Provider>
  );
}

/** Signing out keeps the maker's private link, but an organizer token that came from the sign-in goes with it. */
function signedOut(m: Membership): Membership {
  return m.officer || m.owner ? {} : { admin: m.admin };
}
