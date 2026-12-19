import { after, read, watch } from './runtime';
import * as Effect from 'effect/Effect';
import { GuildLights } from './GuildLights';
import { moveChoice } from './moveChoice';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Mark, Marks, Person, PollState } from '../core/types';
import { buildGrid } from '../core/grid';
import { sharedSlots, tallySlots } from '../core/best';
import { formatDuration, formatRange, plural, serverTime, zonePlace } from '../core/format';
import { DAY_MINUTES, MINUTE, windowLength } from '../core/time';
import { nextOccurrence } from '../core/occurrence';
import { LIMITS } from '../core/validate';
import type { HubCrafting } from '../core/crafting/hub';
import { ApiError, api } from './api';
import { Wordmark, navigate } from './App';
import { BestTimes } from './BestTimes';
import { TeamsPanel } from './TeamsPanel';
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
import { GLOW_GRADIENT } from './glow';
import { type Membership, detectedZone, store } from './store';

type Tab = 'raids' | 'availability' | 'teams' | 'organizer';
type AvailView = 'mine' | 'group' | 'best';
type SaveState = 'idle' | 'waiting' | 'saving' | 'saved' | 'error';

function requestedView() {
  const params = new URLSearchParams(location.search);
  const view = params.get('view');
  const chart = params.get('chart');
  const owner = params.get('raid');
  const tab: Tab | null = owner ? 'raids' :
    view === 'teams' || view === 'raids' || view === 'organizer' || view === 'availability' ? view : null;
  const avail: AvailView = chart === 'group' || chart === 'best' ? chart : 'mine';
  return { tab, avail, focus: owner ? { owner, night: params.get('night') ?? undefined } : null };
}

const REFRESH_MS = 15_000;
/** After this long without a touch, click or key, refresh every fourth tick instead. */
const IDLE_MS = 5 * 60_000;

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
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [titleBusy, setTitleBusy] = useState(false);
  // The guided tour, offered once to someone who hasn't answered yet.
  const [touring, setTouring] = useState(false);
  const tourOffered = useRef(false);

  const version = useRef<number | undefined>(undefined);
  const mine = useRef<{ id?: string; updated: number }>({ id: membership.personId, updated: 0 });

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

  // A fresh read never replaces your own answers with an older copy than the one you just saved.
  const applyState = useCallback((next: PollState) => {
    version.current = next.version;
    setState((prev) => {
      const me = prev?.people.find((p) => p.id === mine.current.id);
      if (!me) return next;
      return { ...next, people: next.people.map((p) => (p.id === me.id && p.updated < me.updated ? me : p)) };
    });
  }, []);

  useEffect(() => watch(() => {
    const first = version.current === undefined;
    return Effect.match(api.read(id, version.current), {
      onSuccess(next) {
        // A local save can finish during a read. Never move the roster backwards.
        if (!next || (version.current !== undefined && next.version < version.current)) return;
        applyState(next);
        if (first) store.remember(next.poll, Boolean(store.membership(id).admin));
      },
      onFailure(err) {
        if (version.current === undefined || err.status === 404) setFailure(err);
      },
    });
  }, { interval: REFRESH_MS, idle: IDLE_MS }), [id, applyState]);

  // The people's professions and the crafting page's link, matched on the Worker. Read when the hub opens and again
  // only when who is on it changes (their ids, names, alts, or being linked to Discord), never on a timer or on every
  // new version. Nothing shows until it answers, and a read that fails leaves what was there.
  const [crafting, setCrafting] = useState<HubCrafting | null>(null);
  const who = useMemo(
    () => (state ? JSON.stringify(state.people.map((p) => [p.id, p.name, p.discord, p.alts.map((a) => [a.id, a.name])])) : null),
    [state],
  );
  useEffect(() => (who === null ? undefined : read(api.crafting(id), setCrafting)), [id, who]);

  const poll = state?.poll;
  const me = state?.people.find((p) => p.id === membership.personId);
  const [absences, setAbsencesFor] = useAbsences(id, membership, state?.version);

  // Apply the browser's app-wide Discord session to this hub: sign in automatically, auto-link an existing
  // unlinked row on this hub, or pre-attach Discord for joining without a second OAuth redirect.
  useEffect(() => {
    if (!state || discordSynced.current) return;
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
          if (alive && fresh) applyState(fresh);
          setDiscordNote(`Linked to Discord as ${res.user.name}.`);
        } else if (res.outcome === 'none' && !membership.personId && res.as && res.ticket) {
          setDiscordJoin({ name: res.as, ticket: res.ticket });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [state, id, fromDiscord, membership, me?.discord, setMembership, applyState]);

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
      setAvailView(me && Object.keys(me.marks).length > 0 ? 'group' : 'mine');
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
    if (me && hasScheduled) {
      setTab('raids');
      setAvailView(hasMarks ? 'group' : 'mine');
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
    if (!state || me || tab !== 'availability' || availView !== 'mine' || tourOffered.current) return;
    tourOffered.current = true;
    if (!tourSeen()) setTouring(true);
  }, [state, me, tab, availView]);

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
        const { person } = await Effect.runPromise(api.save(id, who.personId, { token: who.token, admin: who.admin }, { marks }, keepalive));
        mine.current = { id: person.id, updated: person.updated };
        setState((prev) => prev && { ...prev, people: prev.people.map((p) => (p.id === person.id ? person : p)) });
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
    [id],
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
  const firstSlot = grid.columns[0]?.slots[0];
  const allDay = windowLength(poll.start, poll.end) === DAY_MINUTES;
  const nightEnd = firstSlot ? firstSlot.instant + grid.columns[0].slots.length * poll.slot * MINUTE : 0;
  const nightRange = allDay ? 'all 24 hours' : firstSlot ? formatRange(firstSlot.instant, nightEnd, zone) : '';
  const serverRange = !allDay && firstSlot ? serverTime(poll.realm, zone, firstSlot.instant, nightEnd) : null;
  const onServerTime = Boolean(!allDay && poll.realm && firstSlot && !serverRange);
  const when =
    poll.mode === 'weekly'
      ? `Every week, ${plural(poll.days.length, allDay ? 'day' : 'night')}`
      : `${plural(poll.days.length, 'date')}`;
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
    if (next !== activeTab || chart !== availView || raid || focusRaid) {
      history.pushState(null, '', `${location.pathname}?${params}`);
    }
    if (next !== activeTab && !raid) {
      document.getElementById(`tab-${next}`)?.focus({ preventScroll: true });
    }
    setFocusRaid(raid ?? null);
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

  const saveRoles = async (roles: string[]) => {
    if (!me) return;
    try {
      const { person } = await Effect.runPromise(api.save(id, me.id, { token: membership.token }, { roles }));
      mine.current = { id: person.id, updated: person.updated };
      store.setLastRoles(roles);
      setState((prev) => prev && { ...prev, people: prev.people.map((p) => (p.id === person.id ? { ...person, marks: p.marks } : p)) });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      setSaveState('error');
    }
  };

  const saveDetail = async (details: { cls?: string; specs?: string[]; spec?: string; note?: string; level60?: boolean }) => {
    if (!me) return;
    if (details.note !== undefined && details.cls === undefined && details.note.trim() === me.note) return;
    if (details.spec !== undefined && details.spec.trim() === me.spec) return;
    try {
      const { person } = await Effect.runPromise(api.save(id, me.id, { token: membership.token }, details));
      mine.current = { id: person.id, updated: person.updated };
      if (details.spec !== undefined) store.setLastSpec(person.spec);
      if (person.cls) {
        store.setLastClass(person.cls);
        store.setLastSpecs(person.specs);
      }
      setState((prev) => prev && { ...prev, people: prev.people.map((p) => (p.id === person.id ? { ...person, marks: p.marks } : p)) });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      setSaveState('error');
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
    <div className="poll-page">
      <button type="button" className="button primary visually-hidden guild-skip" onClick={() => {
        const panel = document.getElementById(`panel-${activeTab}`);
        panel?.focus({ preventScroll: true });
        panel?.scrollIntoView();
      }}>skip to content</button>
      <header className="topbar">
        <Wordmark />
        <a className="made-by" href="https://fayelore.com">
          by faye
        </a>
        <div className="topbar-right">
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
          <ZonePicker value={zone} onChange={setZone} detected={detectedZone()} label="Show times in" align="end" />
        </div>
      </header>

      <main className="page wide">
        <section className="poll-head">
          <GuildLights />
          {renaming && membership.admin ? (
            <form
              className="title-edit"
              onSubmit={async (e) => {
                e.preventDefault();
                const next = titleDraft.trim();
                if (!next || next === poll.title) {
                  setRenaming(false);
                  return;
                }
                setTitleBusy(true);
                try {
                  applyState(await Effect.runPromise(api.update(id, membership.admin!, { title: next })));
                  setRenaming(false);
                } finally {
                  setTitleBusy(false);
                }
              }}
            >
              <input
                aria-label="Guild or schedule name"
                value={titleDraft}
                maxLength={LIMITS.title}
                onChange={(e) => setTitleDraft(e.target.value)}
                autoFocus
              />
              <button type="submit" className="button small primary" disabled={titleBusy || !titleDraft.trim()}>
                save
              </button>
              <button type="button" className="text-button" onClick={() => setRenaming(false)}>
                cancel
              </button>
            </form>
          ) : (
            <div className="title-row">
              <h1 className="title">{poll.title}</h1>
              {membership.admin && (
                <button
                  type="button"
                  className="text-button title-rename"
                  onClick={() => {
                    setTitleDraft(poll.title);
                    setRenaming(true);
                  }}
                >
                  rename
                </button>
              )}
            </div>
          )}
          {poll.mode === 'weekly' && allDay ? (
            <p className="poll-when">
              {people.length === 0 ? 'No one on the roster yet' : plural(people.length, 'person', 'people')}
              {state.teams.length > 0 && <> · {plural(state.teams.length, 'team')}</>}
              <span className="muted">
                {' '}
                · {zonePlace(zone)} time
                {poll.realm && zonePlace(poll.realm) !== zonePlace(zone) ? ` (${zonePlace(poll.realm)} server)` : ''}
              </span>
            </p>
          ) : (
            <p className="poll-when">
              {when}, {nightRange} in {zonePlace(zone)} time
              {serverRange ? ` (${serverRange} server time)` : onServerTime ? ', the same as the server' : ''}.{' '}
              <span className="muted">
                {answeredCount === 0 ? 'No one on the chart yet.' : `${plural(answeredCount, 'person', 'people')} on the chart.`}
              </span>
            </p>
          )}
          {poll.notes && <p className="poll-notes">{poll.notes}</p>}
          {discordNote && (
            <p className="notice" role="status">
              {discordNote}{' '}
              <button type="button" className="text-button" onClick={() => setDiscordNote('')}>
                ok
              </button>
            </p>
          )}
          {justMade ? (
            <div className="share-panel" role="status">
              <p>
                Mark your own times first, then share the link with your guild.
              </p>
              <div className="share-row">
                <code className="share-link">{link}</code>
                <button type="button" className="button primary small" onClick={() => copy('link', link)}>
                  {copied === 'link' ? 'copied' : 'copy link'}
                </button>
              </div>
              <p className="hint">
                To manage this schedule from another device, copy the private link from the organizer tab.
              </p>
            </div>
          ) : (
            <div className="hub-actions">
              {crafting?.path && (
                <a className="button small" href={crafting.path} referrerPolicy="no-referrer">
                  crafting
                </a>
              )}
              {state.logsPath && (
                <a className="button small" href={state.logsPath} referrerPolicy="no-referrer">
                  raid logs
                </a>
              )}
              <button type="button" className="button small" onClick={share}>
                {copied === 'link' ? 'link copied' : canShare ? 'share link' : 'copy link'}
              </button>
            </div>
          )}
        </section>

        <div className="tabs" role="tablist" onKeyDown={moveChoice} aria-label="Schedule views">
          {(
            [
              ...(scheduledCount > 0 || membership.admin
                ? ([['raids', 'raids']] as const)
                : []),
              ['availability', 'availability'],
              ...(state.teams.length > 0 || membership.admin
                ? ([['teams', 'teams']] as const)
                : []),
              ...(membership.admin ? ([['organizer', 'organizer']] as const) : []),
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
              onClick={() => openView(key)}
            >
              {label}
              {key === 'raids' && scheduledCount > 0 && <span className="nav-count"> ({scheduledCount})</span>}
              {key === 'teams' && state.teams.length > 0 && <span className="nav-count"> ({state.teams.length})</span>}
            </button>
          ))}
        </div>

        {activeTab === 'availability' && (
          <div className="avail-section" id="panel-availability" role="tabpanel" tabIndex={-1} aria-labelledby="tab-availability">
            <div className="avail-bar">
              <div className="segmented avail-switch" role="tablist" onKeyDown={moveChoice} aria-label="Availability chart views">
                {(
                  [
                    ['mine', 'your times'],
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
                    </div>
                  )}
                  {!nothingMarked && (
                    <button type="button" className="text-button" onClick={() => paint({})}>
                      clear all my times
                    </button>
                  )}
                </div>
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
                    {me.cls && (
                      <Alts
                        me={me}
                        classes={poll.classes}
                        onSave={async (alts) => {
                          const { person } = await Effect.runPromise(api.save(id, me.id, { token: membership.token }, { alts }));
                          mine.current = { id: person.id, updated: person.updated };
                          setState((prev) => prev && { ...prev, people: prev.people.map((p) => (p.id === person.id ? { ...person, marks: p.marks } : p)) });
                        }}
                      />
                    )}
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
                <AbsenceEditor
                  poll={poll}
                  personId={me.id}
                  auth={{ token: membership.token }}
                  absences={absences[me.id] ?? []}
                  onSaved={(list) => setAbsencesFor(me.id, list)}
                  intro="Away for a while? Every raid night in those dates counts you out, for every team. Only organizers see this."
                />
                <MySignIn
                  pollId={id}
                  me={me}
                  token={membership.token}
                  discordOnly={poll.discordOnly}
                  appDiscord={appDiscord}
                  onPerson={(person) => {
                    mine.current = { id: person.id, updated: person.updated };
                    setState(
                      (prev) =>
                        prev && { ...prev, people: prev.people.map((p) => (p.id === person.id ? { ...person, marks: p.marks } : p)) },
                    );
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
              crafters={crafting?.people}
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
              onGo={(to) => {
                openView(to, to === 'availability' ? 'mine' : availView);
                document.querySelector('.tabs')?.scrollIntoView();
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
            <TeamsPanel
              poll={poll}
              state={{ ...state, people }}
              grid={grid}
              zone={zone}
              admin={membership.admin}
              meId={me?.id}
              nameOf={nameOf}
              onHours={() => {
                openView('availability', 'mine');
                document.getElementById('tab-availability')?.scrollIntoView({ block: 'start' });
              }}
              onOpenRaid={(owner, night) => {
                openView('raids', availView, { owner, night });
              }}
              onState={applyState}
              onPerson={(person) =>
                setState((prev) => prev && { ...prev, people: prev.people.map((p) => (p.id === person.id ? { ...person, marks: p.marks } : p)) })
              }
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
              meId={me?.id}
              onState={applyState}
              onPerson={(person) =>
                setState(
                  (prev) =>
                    prev && { ...prev, people: prev.people.map((p) => (p.id === person.id ? { ...person, marks: p.marks } : p)) },
                )
              }
              onRemove={removePerson}
              onAbsences={setAbsencesFor}
            />
          </section>
        )}
      </main>
      <footer className="footer">
        <span>
          muster is a small thing made at <a href="https://fayelore.com">fayelore.com</a>. <a href="/terms">terms</a> · <a href="/privacy">privacy</a>
        </span>
      </footer>
      {touring && <Tour steps={ANSWER_TOUR} onClose={() => setTouring(false)} />}
    </div>
    </AbsencesContext.Provider>
  );
}

/** Signing out keeps the maker's private link, but an organizer token that came from the sign-in goes with it. */
function signedOut(m: Membership): Membership {
  return m.officer || m.owner ? {} : { admin: m.admin };
}
