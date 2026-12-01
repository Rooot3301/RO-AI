// Page « Bibliothèque » : les rapports réels des agents, rangés par rayon (département) → agent → série, avec recherche
// plein texte et lecture en Markdown. Chaque rapport est aussi copié en fichier .md sur le serveur (/srv/ai/library).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import type { LibraryDoc, LibraryItem, LibraryList, LibraryTreeDept } from '../api/types';
import { Markdown } from '../components/Markdown';
import { CopyButton } from '../components/ui/domain';
import { Empty, LoadError, Skeleton } from '../components/ui/primitives';
import { useDocumentTitle } from '../hooks/useNow';
import { useEventListener } from '../store/LiveProvider';
import './Chat.css';
import './Library.css';

const PAGE = 50;
const dateLong = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
const dateShort = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'Europe/Paris' });
const dateYear = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Paris' });

function shortDate(iso: string): string {
  const d = new Date(iso);
  return (d.getFullYear() === new Date().getFullYear() ? dateShort : dateYear).format(d);
}
function size(chars: number): string {
  return chars < 1000 ? `${chars} caractères` : `${(chars / 1000).toFixed(chars < 10_000 ? 1 : 0).replace('.', ',')} k caractères`;
}
function seriesLabel(it: Pick<LibraryItem, 'series'>): string {
  return `${it.series.name} · n°${it.series.n}`;
}

export default function LibraryPage() {
  useDocumentTitle('Bibliothèque');
  const { runId } = useParams();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const q = sp.get('q') ?? '';
  const dept = sp.get('dept') ?? '';
  const agent = sp.get('agent') ?? '';
  const series = sp.get('series') ?? '';
  const [draft, setDraft] = useState(q);
  const [limit, setLimit] = useState(PAGE);
  const [list, setList] = useState<LibraryList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    api.library({ q, dept, agent, series, limit }).then((l) => { setList(l); setErr(null); }, (e) => setErr(e instanceof Error ? e.message : String(e))).finally(() => setLoading(false));
  }, [q, dept, agent, series, limit]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setDraft(q); }, [q]);
  useEffect(() => { setLimit(PAGE); }, [q, dept, agent, series]);
  // recherche : appliquée après une courte pause de frappe
  useEffect(() => {
    if (draft === q) return;
    const t = setTimeout(() => setFilter({ q: draft.trim() }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);
  useEventListener((e) => { if (e.type === 'run.succeeded') setTimeout(load, 2500); });

  const setFilter = (patch: Record<string, string>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    setSp(next, { replace: true });
  };
  const pickScope = (scope: { dept?: string; agent?: string; series?: string }) => setFilter({ dept: scope.dept ?? '', agent: scope.agent ?? '', series: scope.series ?? '' });
  const open = (id: string) => nav({ pathname: `/library/${id}`, search: sp.toString() ? `?${sp.toString()}` : '' });
  const closeDoc = () => nav({ pathname: '/library', search: sp.toString() ? `?${sp.toString()}` : '' });

  const scopeLabel = useMemo(() => {
    if (!list) return '';
    for (const d of list.tree) {
      for (const a of d.agents) {
        if (agent && a.id === agent) {
          const s = series ? a.series.find((x) => x.key === series) : null;
          return s ? `${a.name} › ${s.name}` : a.name;
        }
      }
    }
    return dept || 'Tous les rapports';
  }, [list, dept, agent, series]);

  if (err && !list) return <div className="page"><LoadError message={err} onRetry={load} /></div>;
  return (
    <div className="page lib-page">
      <div className="page__head">
        <div className="page__titles">
          <div className="micro page__crumb">Observation</div>
          <h1 className="page__title">Bibliothèque</h1>
          <p className="page__sub">Les rapports réels des agents (missions réussies, hors conversations), rangés par rayon, par agent et par série. Chacun est aussi copié en fichier Markdown sur le serveur{list ? <> dans <code>{list.dir}</code></> : null}.</p>
        </div>
      </div>
      {!list ? <div className="panel"><Skeleton rows={8} /></div> : (
        <div className={`lib${runId ? ' lib--reading' : ''}`}>
          <LibraryTree tree={list.tree} all={list.all} dept={dept} agent={agent} series={series} onPick={pickScope} />
          <section className="lib-list" aria-label="Rapports">
            <div className="lib-list__head">
              <input className="input lib-search" type="search" placeholder="Rechercher dans les rapports…" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Rechercher dans les rapports" />
              <div className="lib-list__scope">
                <span className="lib-list__scopename">{scopeLabel}</span>
                <span className="dim">{list.total} rapport{list.total > 1 ? 's' : ''}{q ? ` pour « ${q} »` : ''}{loading ? ' · …' : ''}</span>
              </div>
            </div>
            {list.items.length === 0 ? (
              <Empty title={q ? 'Aucun rapport ne correspond' : 'Rayon vide'}>{q ? 'Essaie un autre mot, ou élargis le rayon.' : 'Le premier rapport arrivera avec la prochaine mission réussie.'}</Empty>
            ) : (
              <ol className="lib-cards">
                {list.items.map((it) => (
                  <li key={it.run_id}>
                    <button type="button" className={`lib-card${it.run_id === runId ? ' is-active' : ''}`} onClick={() => open(it.run_id)} aria-current={it.run_id === runId ? 'true' : undefined}>
                      <span className="lib-card__meta"><b>{it.agent_name}</b><span>{seriesLabel(it)}</span><time dateTime={it.finished_at}>{shortDate(it.finished_at)}</time></span>
                      <span className="lib-card__title untrusted">{it.title}</span>
                      {it.excerpt && <span className="lib-card__excerpt untrusted">{it.excerpt}</span>}
                    </button>
                  </li>
                ))}
              </ol>
            )}
            {list.total > list.items.length && <button type="button" className="btn lib-more" onClick={() => setLimit((l) => l + PAGE)}>Voir {Math.min(PAGE, list.total - list.items.length)} de plus</button>}
          </section>
          {runId && <LibraryReader runId={runId} onClose={closeDoc} onOpen={open} onPickAgent={(id) => pickScope({ agent: id })} />}
        </div>
      )}
    </div>
  );
}

function LibraryTree({ tree, all, dept, agent, series, onPick }: { tree: LibraryTreeDept[]; all: number; dept: string; agent: string; series: string; onPick: (s: { dept?: string; agent?: string; series?: string }) => void }) {
  const none = !dept && !agent && !series;
  return (
    <nav className="lib-tree" aria-label="Rayons de la bibliothèque">
      <button type="button" className={`lib-tree__row lib-tree__row--all${none ? ' is-active' : ''}`} onClick={() => onPick({})}><span>Tous les rapports</span><span className="lib-tree__n">{all}</span></button>
      {tree.map((d) => (
        <div key={d.name} className="lib-tree__dept">
          <button type="button" className={`lib-tree__row lib-tree__row--dept${dept === d.name && !agent ? ' is-active' : ''}`} onClick={() => onPick({ dept: d.name })}><span>{d.name}</span><span className="lib-tree__n">{d.count}</span></button>
          {d.agents.map((a) => (
            <div key={a.id}>
              <button type="button" className={`lib-tree__row lib-tree__row--agent${agent === a.id && !series ? ' is-active' : ''}`} onClick={() => onPick({ agent: a.id })}><span>{a.name}</span><span className="lib-tree__n">{a.count}</span></button>
              {agent === a.id && a.series.length > 1 && a.series.map((s) => (
                <button key={s.key} type="button" className={`lib-tree__row lib-tree__row--series${series === s.key ? ' is-active' : ''}`} onClick={() => onPick({ agent: a.id, series: s.key })}><span>{s.name}</span><span className="lib-tree__n">{s.count}</span></button>
              ))}
            </div>
          ))}
        </div>
      ))}
    </nav>
  );
}

/** Corps du rapport sans sa première ligne quand c'est le titre déjà affiché en en-tête. */
function bodyOf(doc: LibraryDoc): string {
  const lines = doc.markdown.split('\n');
  const i = lines.findIndex((l) => l.trim() !== '');
  if (i < 0) return doc.markdown;
  const first = lines[i].replace(/^[#>\-*•\s]+|\*\*|__|`/g, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').trim().replace(/[\s:]+$/, '');
  return first === doc.title ? lines.slice(i + 1).join('\n').replace(/^\s+/, '') : doc.markdown;
}

function download(doc: LibraryDoc) {
  const name = (doc.file?.split('/').pop() ?? `${doc.agent_name} ${doc.series.name} n°${doc.series.n}.md`).replace(/[\\/:*?"<>|]+/g, ' ');
  const url = URL.createObjectURL(new Blob([doc.document], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name.endsWith('.md') ? name : `${name}.md`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function LibraryReader({ runId, onClose, onOpen, onPickAgent }: { runId: string; onClose: () => void; onOpen: (id: string) => void; onPickAgent: (id: string) => void }) {
  const [doc, setDoc] = useState<LibraryDoc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    let alive = true;
    setErr(null);
    api.libraryDoc(runId).then((d) => { if (alive) { setDoc(d); top.current?.scrollTo({ top: 0 }); } }, (e) => { if (alive) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [runId]);
  return (
    <article className="lib-reader" ref={top} aria-label="Lecture du rapport">
      <div className="lib-reader__bar">
        <button type="button" className="btn btn--sm lib-reader__back" onClick={onClose}>← Liste</button>
        {doc && (
          <div className="lib-reader__nav">
            <button type="button" className="btn btn--sm" disabled={!doc.prev} onClick={() => doc.prev && onOpen(doc.prev)} title="Rapport précédent de la série" aria-label="Rapport précédent de la série">←<span className="lib-hide-sm"> Précédent</span></button>
            <span className="dim">{doc.series.n} / {doc.series_total}</span>
            <button type="button" className="btn btn--sm" disabled={!doc.next} onClick={() => doc.next && onOpen(doc.next)} title="Rapport suivant de la série" aria-label="Rapport suivant de la série"><span className="lib-hide-sm">Suivant </span>→</button>
          </div>
        )}
        <button type="button" className="btn btn--sm lib-reader__close" onClick={onClose} aria-label="Fermer la lecture">×</button>
      </div>
      {err ? <LoadError message={err} /> : !doc || doc.run_id !== runId ? <Skeleton rows={10} /> : (
        <>
          <header className="lib-reader__head">
            <div className="micro lib-reader__crumb">{doc.department} › <button type="button" className="linklike" onClick={() => onPickAgent(doc.agent_id)}>{doc.agent_name}</button> › {seriesLabel(doc)}</div>
            <h2 className="lib-reader__title untrusted">{doc.title}</h2>
            <div className="lib-reader__meta dim">
              <time dateTime={doc.finished_at}>{dateLong.format(new Date(doc.finished_at))}</time>
              {doc.model && <span>{doc.model}</span>}
              <span>{size(doc.chars)}</span>
              {doc.tokens > 0 && <span>{doc.tokens.toLocaleString('fr-FR')} jetons</span>}
            </div>
            <div className="lib-reader__actions">
              <button type="button" className="btn btn--sm btn--primary" onClick={() => download(doc)}>Télécharger .md</button>
              <CopyButton text={doc.markdown} label="Copier le Markdown" />
              <Link className="btn btn--sm" to={`/runs/${doc.run_id}`}>Exécution d’origine</Link>
            </div>
          </header>
          <Markdown className="lib-reader__body" text={bodyOf(doc)} />
          {doc.file && <footer className="lib-reader__foot dim">Fichier sur le serveur : <code>{doc.file}</code></footer>}
        </>
      )}
    </article>
  );
}
