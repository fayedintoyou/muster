import { useEffect, useState } from 'react';
import { api } from './api';
import { Wordmark, navigate } from './App';
import { Panes } from './Panes';
import { DEFAULT_SETTINGS, PollForm } from './PollForm';
import { DiscordAccountBar, discordMessage, discordReturn } from './SignIn';
import { store } from './store';

export function Home() {
  const [recent, setRecent] = useState(() => store.recent());
  const [fromDiscord] = useState(discordReturn);
  const [discordNote, setDiscordNote] = useState(() => (fromDiscord ? discordMessage(fromDiscord) : ''));
  const [appDiscord, setAppDiscord] = useState<{ id: string; name: string } | null>(null);
  const [discordReady, setDiscordReady] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .authMe()
      .then((res) => {
        if (!live) return;
        setAppDiscord(res.user);
        setDiscordReady(res.ready);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="home">
      <header className="topbar">
        <Wordmark />
        <div className="topbar-right">
          <DiscordAccountBar
            user={appDiscord}
            ready={discordReady}
            returnTo="/"
            onSignedOut={() => {
              setAppDiscord(null);
              setDiscordNote('');
            }}
          />
          <a className="corner-link" href="https://fayelore.com">
            fayelore.com
          </a>
        </div>
      </header>

      <main className="page">
        {discordNote && (
          <p className="notice" role="status">
            {discordNote}{' '}
            <button type="button" className="text-button" onClick={() => setDiscordNote('')}>
              ok
            </button>
          </p>
        )}
        <section className="hero">
          <Panes />
          <div className="hero-text">
            <h1 className="display">Raids, rosters, and availability.</h1>
            <p className="lede">
              One living raid hub for your guild. Track everyone’s hours in their own time zone, organize teams, and run raid sign-ups in Discord.
            </p>
          </div>
        </section>

        <div className="home-body">
        <section className="make" aria-labelledby="make-title">
          <h2 id="make-title" className="section-title">
            Start an availability chart
          </h2>
          <PollForm
            initial={DEFAULT_SETTINGS}
            submitLabel="start the chart"
            busyLabel="starting it…"
            onSubmit={async (settings) => {
              const { id, admin } = await api.create(settings);
              store.setMembership(id, { admin });
              store.remember({ id, title: settings.title }, true);
              sessionStorage.setItem('muster:made', id);
              navigate(`/e/${id}`);
            }}
          />
        </section>

        {recent.length > 0 && (
          <section className="recent" aria-labelledby="recent-title">
            <h2 id="recent-title" className="section-title">
              Your charts
            </h2>
            <ul className="recent-list">
              {recent.map((p) => (
                <li key={p.id}>
                  <a
                    href={`/e/${p.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      navigate(`/e/${p.id}`);
                    }}
                  >
                    {p.title}
                  </a>
                  <span className="muted">{p.admin ? 'yours' : 'answered'}</span>
                  <button
                    type="button"
                    className="text-button"
                    aria-label={`Forget ${p.title}`}
                    onClick={() => {
                      store.forget(p.id);
                      setRecent(store.recent());
                    }}
                  >
                    forget
                  </button>
                </li>
              ))}
            </ul>
            <p className="hint">Only this browser remembers these.</p>
          </section>
        )}
        </div>
      </main>

      <footer className="footer">
        <span>
          muster is a small thing made at <a href="https://fayelore.com">fayelore.com</a>.
        </span>
      </footer>
    </div>
  );
}
