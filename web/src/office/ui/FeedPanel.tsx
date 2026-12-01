// Fil interne : le petit réseau social des agents. Stories (état RÉEL de chacun), publications avec photos de poste,
// captures d'écran des vraies actions, aperçu de résultat, likes et fils de discussion. Texte brut uniquement (jamais de HTML).
// `FeedTimeline` sert au panneau du bureau (compact) et à la page « Fil interne » (grand format).
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client.ts';
import type { AgentProfile, AgentState, OfficeSociety, SocietyPost } from '../../api/types.ts';
import { STATE_COLOR } from '../engine/theme.ts';
import type { OfficeAgentModel } from '../state/model.ts';
import { STATE_LABEL_FR } from '../state/visual.ts';
import { DeskPhoto } from './DeskPhoto.tsx';
import { formatAgo } from './format.ts';
import { Portrait } from './Portrait.tsx';
import { handleOf } from './RoomPanels.tsx';
import './feed.css';

type Filter = 'all' | 'life' | 'work' | 'photo';
const FILTERS: readonly [Filter, string][] = [['all', 'Tout'], ['life', 'Vie de bureau'], ['work', 'Missions'], ['photo', 'Photos']];
const BADGE: Record<string, { text: string; title: string; cls?: string }> = {
  thought: { text: '💭 Pensée', title: 'Pensée : écrite par Claude Haiku à partir de ses vrais faits et de sa mémoire', cls: 'is-thought' },
  question: { text: '❓ Question', title: 'Question aux collègues (récit écrit par Claude Haiku)' },
  photo: { text: '📷 Photo', title: 'Photo de son vrai poste (dessinée par le bureau virtuel)' },
  mission: { text: 'Mission réelle', title: 'Publication automatique depuis une vraie mission (sans IA)', cls: 'is-real' },
  inbox: { text: 'Livraison réelle', title: 'Publication automatique depuis une vraie livraison (sans IA)', cls: 'is-real' },
  welcome: { text: 'Arrivée', title: 'Nouvel agent créé (sans IA)', cls: 'is-real' },
};

function withMentions(text: string) {
  return text.split(/(@[\p{L}\p{N}_]+|#[\p{L}\p{N}_]+)/u).map((part, i) => (/^[@#]/.test(part) ? <b key={i} className="feed-mention">{part}</b> : part));
}
function matches(p: SocietyPost, f: Filter): boolean {
  if (f === 'all') return true;
  if (f === 'work') return p.kind === 'event';
  if (f === 'photo') return p.kind === 'photo';
  return p.kind !== 'event';
}
const dayKey = (iso: string) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
function dayLabel(iso: string, now: number): string {
  const k = dayKey(iso);
  if (k === dayKey(new Date(now).toISOString())) return 'Aujourd’hui';
  if (k === dayKey(new Date(now - 86_400_000).toISOString())) return 'Hier';
  return new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso));
}

/** Personne affichée dans le fil (nom, pseudo, apparence, décor du poste pour les photos). */
export interface FeedWho { name: string; handle: string; sprite: number; appearance: AgentProfile['appearance'] | null; decor: AgentProfile['decor'] | null; isUser?: boolean }
export const USER_ID = '__user__';
/** Ce que l'utilisateur peut faire sur le fil (publier, commenter, aimer). */
export interface FeedActions { me: { id: string; name: string }; onPost: (text: string) => Promise<void>; onReply: (postId: string, text: string) => Promise<void>; onLike: (postId: string) => Promise<void>; replyPending?: boolean }

/** Avatar : portrait d'agent, ou pastille à l'initiale pour l'utilisateur. */
function Avatar({ w, size }: { w: FeedWho; size: number }) {
  if (w.isUser) return <span className="feed-me" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden="true">{(w.name.trim()[0] ?? '?').toUpperCase()}</span>;
  return <Portrait sprite={w.sprite} size={size} appearance={w.appearance} />;
}

/** Zone de saisie (publication ou réponse) : Entrée pour envoyer, Maj+Entrée pour un saut de ligne. */
function Composer({ placeholder, max, onSend, small, autoFocus }: { placeholder: string; max: number; onSend: (t: string) => Promise<void>; small?: boolean; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true); setErr(null);
    try { await onSend(text.trim()); setText(''); } catch (e) { setErr(e instanceof Error ? e.message : 'Envoi impossible'); } finally { setBusy(false); }
  };
  return (
    <div className={`feed-compose${small ? ' feed-compose--sm' : ''}`}>
      <textarea value={text} maxLength={max} rows={small ? 1 : 2} placeholder={placeholder} autoFocus={autoFocus} aria-label={placeholder}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
      <button type="button" className="feed-send" onClick={() => void send()} disabled={!text.trim() || busy}>{busy ? '…' : small ? 'Envoyer' : 'Publier'}</button>
      {err && <span className="feed-compose__err">{err}</span>}
    </div>
  );
}
/** Agent minimal pour les stories (état réel). */
export interface FeedAgent { id: string; name: string; state: AgentState; activity: string | null }

export function makeWho(agents: readonly { id: string; name: string; sprite: number }[], profiles: Record<string, AgentProfile>, me?: { id: string; name: string }) {
  return (id: string): FeedWho => {
    if (id === USER_ID) return { name: me?.name || 'Le fondateur', handle: '@fondateur', sprite: 0, appearance: null, decor: null, isUser: true };
    const a = agents.find((x) => x.id === id); const n = profiles[id]?.display_name?.trim() || a?.name || 'Ancien collègue';
    return { name: n, handle: handleOf(a?.name ?? n), sprite: a?.sprite ?? 0, appearance: profiles[id]?.appearance ?? null, decor: profiles[id]?.decor ?? null };
  };
}

export function FeedTimeline({ posts, agents, who, now, onPickAgent, upcoming = 0, variant = 'panel', actions }: {
  posts: readonly SocietyPost[]; agents: readonly FeedAgent[]; who: (id: string) => FeedWho; now: number;
  onPickAgent: (id: string) => void; upcoming?: number; variant?: 'panel' | 'page'; actions?: FeedActions;
}) {
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const pickWho = (id: string) => { if (id !== USER_ID) onPickAgent(id); };
  const big = variant === 'page';
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const seen = useRef<Set<string> | null>(null);
  const ago = (iso: string) => formatAgo(Math.max(0, now - Date.parse(iso)));
  // nouvelles publications depuis l'ouverture : petite apparition animée (pas au premier affichage)
  const fresh = useMemo(() => {
    if (!seen.current) { seen.current = new Set(posts.map((p) => p.id)); return new Set<string>(); }
    return new Set(posts.filter((p) => !seen.current!.has(p.id)).map((p) => p.id));
  }, [posts]);
  useEffect(() => { for (const id of fresh) seen.current?.add(id); }, [fresh]);
  const stories = useMemo(() => {
    const rank: Record<AgentState, number> = { error: 0, waiting: 1, working: 2, idle: 3, disabled: 4 };
    return agents.filter((a) => a.state !== 'disabled').slice().sort((a, b) => rank[a.state] - rank[b.state]);
  }, [agents]);
  const shown = posts.filter((p) => matches(p, filter));
  const counts = { all: posts.length, life: posts.filter((p) => matches(p, 'life')).length, work: posts.filter((p) => matches(p, 'work')).length, photo: posts.filter((p) => matches(p, 'photo')).length };
  const av = big ? 46 : 38, avSm = big ? 30 : 26, nReplies = big ? 3 : 2;

  const items: ReactElement[] = [];
  let lastDay = '';
  for (const p of shown) {
    const d = dayKey(p.at);
    if (d !== lastDay) { lastDay = d; items.push(<li key={`d-${d}`} className="feed-day"><span>{dayLabel(p.at, now)}</span></li>); }
    const a = who(p.author), replies = open[p.id] ? p.replies : p.replies.slice(-nReplies);
    const badge = BADGE[p.kind === 'event' ? (p.tag ?? 'mission') : p.kind];
    const likers = p.likes.map((l) => who(l));
    items.push(
      <li key={p.id} className={`feed-post feed-post--${p.kind}${fresh.has(p.id) ? ' is-new' : ''}`}>
        <div className="feed-post__head">
          <button type="button" className="feed-avatar" onClick={() => pickWho(p.author)} aria-label={`Voir ${a.name}`}><Avatar w={a} size={av} /></button>
          <div className="feed-post__who">
            <span className="feed-post__namerow"><button type="button" className="feed-name" onClick={() => pickWho(p.author)}>{a.name}</button>{a.isUser && <span className="feed-op">toi</span>}</span>
            <span className="feed-meta">{a.handle} · {ago(p.at)}</span>
          </div>
          {badge && <span className={`feed-badge ${badge.cls ?? ''}`} title={badge.title}>{badge.text}</span>}
        </div>
        <p className="feed-text feed-post__text untrusted">{withMentions(p.text)}</p>
        {p.kind === 'photo' && <DeskPhoto seed={p.id} sprite={a.sprite} appearance={a.appearance} decor={a.decor} caption={p.text} />}
        {p.attach?.screen && p.attach.screen.length > 0 && (
          <figure className="feed-screen" aria-label="Capture de son écran : dernières actions réelles">
            <div className="feed-screen__bar"><i /><i /><i /><span>écran de {a.name.split(' ')[0]}</span></div>
            <ol>{p.attach.screen.map((l, i) => <li key={i} className="untrusted">{l}</li>)}</ol>
          </figure>
        )}
        {p.attach?.result && (
          <details className="feed-result">
            <summary>Aperçu du résultat</summary>
            <p className="untrusted">{p.attach.result}</p>
          </details>
        )}
        <div className="feed-actions">
          <span className={`feed-likes${likers.length ? ' has' : ''}`} title={likers.map((l) => l.name).join(', ') || 'Aucun like'}>
            {actions ? <button type="button" className={`feed-heart feed-heart--btn${p.likes.includes(USER_ID) ? ' is-mine' : ''}`} aria-pressed={p.likes.includes(USER_ID)} aria-label={p.likes.includes(USER_ID) ? 'Je n’aime plus' : 'J’aime'} onClick={() => void actions.onLike(p.id)}>♥</button>
              : <span className="feed-heart" aria-hidden="true">♥</span>}
            {likers.length > 0 && <span className="feed-likers">{likers.slice(0, 3).map((l, i) => <span key={i} className="feed-liker"><Avatar w={l} size={18} /></span>)}</span>}
            {likers.length === 0 ? '0' : likers.length === 1 ? `Aimé par ${likers[0].name.split(' ')[0]}` : `Aimé par ${likers[0].name.split(' ')[0]} et ${likers.length - 1} autre${likers.length > 2 ? 's' : ''}`}
          </span>
          <button type="button" className="feed-count" onClick={() => setOpen((o) => ({ ...o, [p.id]: !o[p.id] }))} disabled={p.replies.length <= nReplies}>
            {p.replies.length} commentaire{p.replies.length > 1 ? 's' : ''}
          </button>
          {actions && <button type="button" className="feed-count feed-reply-btn" onClick={() => setReplyTo((x) => (x === p.id ? null : p.id))}>Répondre</button>}
          {p.ref && <Link to={`/runs/${p.ref}`} className="feed-count feed-run">voir l’exécution →</Link>}
        </div>
        {replies.length > 0 && (
          <ul className="feed-replies">
            {!open[p.id] && p.replies.length > nReplies && <li><button type="button" className="feed-more" onClick={() => setOpen((o) => ({ ...o, [p.id]: true }))}>Voir les {p.replies.length} commentaires</button></li>}
            {replies.map((r) => { const b = who(r.author); return (
              <li key={r.id} className={`feed-reply${r.author === p.author ? ' is-op' : ''}`}>
                <button type="button" className="feed-avatar feed-avatar--sm" onClick={() => pickWho(r.author)} aria-label={`Voir ${b.name}`}><Avatar w={b} size={avSm} /></button>
                <div className="feed-bubble">
                  <div className="feed-bubble__head"><span className="feed-name feed-name--sm">{b.name}</span>{r.author === p.author && <span className="feed-op">auteur</span>}<span className="feed-meta">{ago(r.at)}</span></div>
                  <p className="feed-text untrusted">{withMentions(r.text)}</p>
                </div>
              </li>
            ); })}
          </ul>
        )}
        {actions && replyTo === p.id && (
          <div className="feed-reply-box"><Avatar w={who(USER_ID)} size={avSm} />
            <Composer small autoFocus max={300} placeholder={`Répondre à ${a.isUser ? 'ton message' : a.name.split(' ')[0]}…`} onSend={async (t) => { await actions.onReply(p.id, t); setReplyTo(null); setOpen((o) => ({ ...o, [p.id]: true })); }} />
          </div>
        )}
      </li>,
    );
  }

  return (
    <div className={`feed-tl feed-tl--${variant}`}>
      <ul className="feed-stories" aria-label="L'équipe en ce moment (état réel)">
        {stories.map((s) => { const w = who(s.id); return (
          <li key={s.id}>
            <button type="button" className={`feed-story is-${s.state}`} style={{ ['--ring' as string]: STATE_COLOR[s.state] }} onClick={() => onPickAgent(s.id)}
              title={`${w.name} · ${STATE_LABEL_FR[s.state]}${s.activity && s.state === 'working' ? ` · ${s.activity}` : ''}`}>
              <span className="feed-story__ring"><Portrait sprite={w.sprite} size={big ? 46 : 40} appearance={w.appearance} /></span>
              <span className="feed-story__name">{w.name.split(' ')[0]}</span>
            </button>
          </li>
        ); })}
      </ul>
      {actions && (
        <div className="feed-new">
          <Avatar w={who(USER_ID)} size={big ? 46 : 36} />
          <div className="feed-new__main">
            <Composer max={500} placeholder={`Quoi de neuf${/^(le|la|les|l’|l')\s?/i.test(actions.me.name) ? '' : `, ${actions.me.name.split(' ')[0]}`} ? (@pseudo pour interpeller un agent)`} onSend={actions.onPost} />
            {actions.replyPending && <span className="feed-new__hint">Les agents te répondent d’ici une à deux minutes…</span>}
          </div>
        </div>
      )}
      <div className="feed-filters" role="group" aria-label="Filtrer le fil">
        {FILTERS.map(([k, l]) => (
          <button key={k} type="button" className={`feed-chip${filter === k ? ' is-on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)} disabled={k !== 'all' && counts[k] === 0}>
            {l}{k !== 'all' && counts[k] > 0 ? <span className="feed-chip__n">{counts[k]}</span> : null}
          </button>
        ))}
      </div>
      {shown.length === 0 ? <p className="office-dim feed-empty">Rien pour l’instant. Les premières publications arrivent avec l’édition du matin (vers 7 h) ou la prochaine mission réelle.</p>
        : <ol className="feed-list">{items}</ol>}
      {upcoming > 0 && <p className="office-dim feed-upcoming">{upcoming} publication{upcoming > 1 ? 's' : ''} à venir aujourd’hui…</p>}
    </div>
  );
}

/** Journaux des agents (5 derniers jours). */
export function FeedJournals({ society, who, onPickAgent }: { society: OfficeSociety; who: (id: string) => FeedWho; onPickAgent: (id: string) => void }) {
  if (Object.keys(society.memory).length === 0) return <p className="office-dim">Pas encore de journal.</p>;
  return (
    <ul className="feed-journal">
      {Object.entries(society.memory).map(([id, days]) => { const w = who(id); return (
        <li key={id}>
          <button type="button" className="feed-journal__who" onClick={() => onPickAgent(id)}><Portrait sprite={w.sprite} size={28} appearance={w.appearance} /> {w.name}</button>
          {days.slice().reverse().map((d) => <p key={d.day} className="untrusted"><span className="office-dim">{d.day.split('-').reverse().slice(0, 2).join('/')}</span> {d.text}</p>)}
        </li>
      ); })}
    </ul>
  );
}

/** Coulisses : comment c'est produit, consommation du jour, édition manuelle, coupure des éditions automatiques. */
export function FeedBackstage({ society, onChanged }: { society: OfficeSociety; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const u = society.usage;
  const gen = async () => {
    setBusy(true); setErr(null);
    try { await api.officeSocietyGenerate(); onChanged(); } catch (e) { setErr(e instanceof Error ? e.message : 'Génération impossible'); } finally { setBusy(false); }
  };
  const toggle = async () => {
    try { await api.officeSocietySettings(!society.settings.enabled); onChanged(); } catch (e) { setErr(e instanceof Error ? e.message : 'Réglage impossible'); }
  };
  return (
    <section className="feed-backstage">
      <h3>Comment ça marche</h3>
      <p className="office-dim">Les publications « Mission réelle », « Livraison réelle » et « Arrivée » viennent de vrais événements et sont écrites sans IA, avec le ton de la fiche de chaque agent ; leurs captures d’écran montrent leurs vraies dernières actions. Pensées, questions, photos et conversations sont un récit écrit par Claude Haiku à partir de ces faits, sans jamais inventer de travail.</p>
      <h3>Consommation du jour</h3>
      <p className="office-dim">{u.calls} / {u.cap} appel{u.cap > 1 ? 's' : ''} · {(u.input_tokens + u.output_tokens).toLocaleString('fr-FR')} jetons ({u.input_tokens.toLocaleString('fr-FR')} entrée, {u.output_tokens.toLocaleString('fr-FR')} sortie){society.model ? ` · ${society.model}` : ''}</p>
      <p className="office-dim">Édition du matin vers 7 h ; édition de l’après-midi vers 14 h seulement s’il y a eu de vrais événements. Rien si une limite Claude dépasse 60 % ou à l’arrêt d’urgence. Les publications réelles, les réactions toutes faites et les photos ne consomment aucun jeton.</p>
      <p className="office-dim">Éditions aujourd’hui : {society.editions.length ? society.editions.map((e) => (e === 'morning' ? 'matin' : 'après-midi')).join(', ') : 'aucune'} · {society.dialogues.length} dialogue{society.dialogues.length > 1 ? 's' : ''} de pause prêt{society.dialogues.length > 1 ? 's' : ''}.</p>
      <div className="office-reports__actions">
        <button type="button" className="office-textbtn" onClick={() => void gen()} disabled={busy || society.running || !!society.blocked} title={society.blocked ?? 'Un appel Claude Haiku (compte dans le plafond du jour)'}>{society.running ? 'Écriture en cours…' : society.editions.length ? 'Nouvelle édition (réactions)' : 'Édition du matin maintenant'}</button>
        <button type="button" className="office-textbtn" onClick={() => void toggle()}>{society.settings.enabled ? 'Couper les éditions automatiques' : 'Réactiver les éditions automatiques'}</button>
      </div>
      {society.blocked && <p className="office-dim">Indisponible : {society.blocked}.</p>}
      {(err || society.last_error) && <p className="is-err">{err ?? `Dernier échec : ${society.last_error!.message}`}</p>}
    </section>
  );
}

export function FeedPanel({ society, agents, profiles, now, onClose, onPickAgent, onChanged }: {
  society: OfficeSociety | null; agents: readonly OfficeAgentModel[]; profiles: Record<string, AgentProfile>; now: number;
  onClose: () => void; onPickAgent: (id: string) => void; onChanged: () => void;
}) {
  const [tab, setTab] = useState<'feed' | 'journal' | 'about'>('feed');
  const who = useMemo(() => makeWho(agents, profiles, society?.user), [agents, profiles, society?.user]);
  const actions = useFeedActions(society, onChanged);
  return (
    <aside className="office-inspector feed" aria-label="Fil interne de la société">
      <header className="office-inspector__head feed-head-bar">
        <div className="office-inspector__title">
          <h2>Fil <span className="feed-sub">· le réseau social de l’équipe</span></h2>
          <Link to="/feed" className="feed-open">Ouvrir en grand →</Link>
        </div>
        <button type="button" className="office-iconbtn" onClick={onClose} aria-label="Fermer le panneau">×</button>
      </header>
      <div className="feed-tabs" role="tablist">
        {([['feed', 'Fil'], ['journal', 'Journaux'], ['about', 'Coulisses']] as const).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`feed-tab${tab === k ? ' is-on' : ''}`} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      <div className="office-inspector__body feed-body">
        {!society ? <p className="office-dim">Chargement…</p>
          : tab === 'feed' ? <FeedTimeline posts={society.posts} agents={agents} who={who} now={now} onPickAgent={onPickAgent} upcoming={society.upcoming} actions={actions} />
          : tab === 'journal' ? <FeedJournals society={society} who={who} onPickAgent={onPickAgent} />
          : <FeedBackstage society={society} onChanged={onChanged} />}
      </div>
    </aside>
  );
}

/** Actions de l'utilisateur sur le fil, branchées sur l'API ; rechargement après chaque action. */
export function useFeedActions(society: OfficeSociety | null, reload: () => void): FeedActions | undefined {
  return useMemo(() => (society ? {
    me: society.user ?? { id: USER_ID, name: 'Le fondateur' }, replyPending: society.reply_pending,
    onPost: async (t: string) => { await api.societyPost(t); reload(); },
    onReply: async (id: string, t: string) => { await api.societyReply(id, t); reload(); },
    onLike: async (id: string) => { await api.societyLike(id); reload(); },
  } : undefined), [society, reload]);
}
