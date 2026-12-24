import { lazy, Suspense, useEffect, useState } from 'react';
import { Home } from './Home';
import { PollPage } from './PollPage';

// Few pages, so no router: '/' makes a poll, '/e/<id>' is one, and '/craft/…' is the two crafting pages, which load
// as chunks of their own (each page carries only the recipe data it uses), so a hub's first load doesn't carry any.
const GuildPage = lazy(() =>
  import('./crafting/GuildPage').then(
    (m) => ({ default: m.GuildPage }),
    // The chunk didn't arrive (offline, or a deploy replaced it): say so, rather than a blank page.
    () => ({ default: CraftingUnavailable }),
  ),
);
const EditPage = lazy(() =>
  import('./crafting/EditPage').then(
    (m) => ({ default: m.EditPage }),
    () => ({ default: CraftingUnavailable }),
  ),
);

// The raid logs page is a chunk of its own too: the nights and a comparison are read from the API, not bundled.
const Logs = lazy(() =>
  import('./logs/Logs').then(
    (m) => ({ default: m.Logs }),
    () => ({ default: LogsUnavailable }),
  ),
);

function LogsUnavailable(_: { guild: string; pageKey: string }) {
  return <CraftingUnavailable />;
}

function CraftingUnavailable() {
  return (
    <main className="page narrow">
      <Wordmark />
      <h1 className="title">Couldn’t load the page</h1>
      <p className="lede">Something went wrong. Try again in a moment.</p>
    </main>
  );
}

export function navigate(path: string): void {
  if (path === location.pathname) return;
  // Unload the analytics-enabled homepage before opening a private hub URL.
  if (location.pathname === '/') {
    location.assign(path);
    return;
  }
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}

function usePath(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return path;
}

export function App() {
  const path = usePath();
  const poll = /^\/e\/([a-z0-9]+)\/?$/.exec(path);
  if (poll) return <PollPage key={poll[1]} id={poll[1]} />;
  const craft = /^\/craft\/(edit\/)?(\d+)\/([a-z0-9]+)\/?$/.exec(path);
  if (craft) {
    return (
      <Suspense
        fallback={
          <main className="page">
            <Wordmark />
            <p className="loading">{craft[1] ? 'Loading your recipes…' : 'Loading the guild…'}</p>
          </main>
        }
      >
        {craft[1] ? (
          <EditPage key={path} id={craft[2]!} token={craft[3]!} />
        ) : (
          <GuildPage key={path} id={craft[2]!} pageKey={craft[3]!} />
        )}
      </Suspense>
    );
  }
  const logs = /^\/logs\/(\d+)\/([a-z0-9]{12})(\/[A-Za-z0-9]{8,24}\/\d{1,7}(?:\/\d{1,7})?)?\/?$/.exec(path);
  if (logs) {
    return (
      <Suspense
        fallback={
          <main className="page">
            <Wordmark />
          </main>
        }
      >
        <Logs key={`${logs[1]}/${logs[2]}`} guild={logs[1]!} pageKey={logs[2]!} />
      </Suspense>
    );
  }
  if (path === '/' || path === '') return <Home />;
  return (
    <main className="page narrow">
      <Wordmark />
      <h1 className="title">Nothing here</h1>
      <p className="lede">This address isn’t a guild hub. Check the link, or start a new hub.</p>
      <p>
        <a className="button primary" href="/" onClick={(e) => (e.preventDefault(), navigate('/'))}>
          start a guild hub
        </a>
      </p>
    </main>
  );
}

export function Wordmark() {
  return (
    <a className="wordmark" href="/" onClick={(e) => (e.preventDefault(), navigate('/'))} aria-label="muster home">
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="2" y="2" width="7" height="7" rx="1" className="pane dim" />
        <rect x="11" y="2" width="7" height="7" rx="1" className="pane lit" />
        <rect x="2" y="11" width="7" height="7" rx="1" className="pane lit" />
        <rect x="11" y="11" width="7" height="7" rx="1" className="pane half" />
      </svg>
      muster
    </a>
  );
}
