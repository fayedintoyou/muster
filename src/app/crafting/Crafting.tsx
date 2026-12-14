import { GuildPage } from './GuildPage';
import { EditPage } from './EditPage';
import './crafting.css';

// The crafting pages, loaded as one chunk (App.tsx's lazy import) so the recipe data stays out of a hub's first
// load. '/craft/<server>/<key>' is a guild's page; '/craft/edit/<server>/<token>' is someone's private recipe
// checklist from /craft recipe edit.

export function Crafting({ edit, id, token }: { edit: boolean; id: string; token: string }) {
  return edit ? <EditPage id={id} token={token} /> : <GuildPage id={id} pageKey={token} />;
}
