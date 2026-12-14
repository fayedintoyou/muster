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
            <h1 className="display">Find when your guild can raid.</h1>
            <p className="lede">
              Find a team that fits your hours, plan raid nights in your own time zone, and sign up here or in Discord.
            </p>
          </div>
        </section>

        <div className="home-body">
        {recent.length > 0 && (
          <section className="recent" aria-labelledby="recent-title">
            <h2 id="recent-title" className="section-title">
              Your guild hubs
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
                  <span className="muted">{store.membership(p.id).admin ? 'organizer' : store.membership(p.id).personId ? 'member' : 'visited'}</span>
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
        <section className="make" aria-labelledby="make-title">
          <h2 id="make-title" className="section-title">
            Start a guild hub
          </h2>
          <PollForm
            initial={DEFAULT_SETTINGS}
            submitLabel="start the hub"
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

        </div>
      </main>

      <footer className="footer">
        <span>
          muster is a small thing made at <a href="https://fayelore.com">fayelore.com</a>. <a href="/terms">terms</a> · <a href="/privacy">privacy</a>
        </span>
      </footer>
    </div>
  );
}
