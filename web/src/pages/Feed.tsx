// Page « Fil interne » : le petit réseau social des agents en grand format (même contenu que le panneau du bureau).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import type { OfficeSnapshot, OfficeSociety } from '../api/types';
import { LoadError, Panel, Skeleton } from '../components/ui/primitives';
import { useDocumentTitle } from '../hooks/useNow';
import { useEventListener } from '../store/LiveProvider';
import { FeedBackstage, FeedJournals, FeedTimeline, makeWho, useFeedActions, type FeedAgent } from '../office/ui/FeedPanel';

export default function FeedPage() {
  useDocumentTitle('Fil interne');
  const nav = useNavigate();
  const [soc, setSoc] = useState<OfficeSociety | null>(null);
  const [snap, setSnap] = useState<OfficeSnapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const load = useCallback(() => {
    api.officeSociety().then((s) => { setSoc(s); setErr(null); }, (e) => setErr(e instanceof Error ? e.message : String(e)));
    api.officeSnapshot().then(setSnap, () => undefined);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(() => { setNow(Date.now()); if (!document.hidden) load(); }, 60_000);
    return () => clearInterval(t);
  }, [load]);
  useEventListener((e) => {
    if (e.type === 'office.society' || e.type === 'run.succeeded' || e.type === 'run.failed' || e.type === 'inbox.received') setTimeout(load, 2500);
    else if (e.type.startsWith('run.') || e.type === 'tool.call') api.officeSnapshot().then(setSnap, () => undefined); // stories : état réel
  });

  const people = useMemo(() => (snap?.agents ?? []).map((a) => ({ id: a.id, name: a.name, sprite: a.avatar?.sprite ?? 0 })), [snap]);
  const who = useMemo(() => makeWho(people, snap?.profiles ?? {}, soc?.user), [people, snap, soc?.user]);
  const actions = useFeedActions(soc, load);
  const stories: FeedAgent[] = useMemo(() => (snap?.agents ?? []).map((a) => ({ id: a.id, name: a.name, state: a.state, activity: a.activity })), [snap]);
  const pick = (id: string) => nav(`/agents/${id}`);

  if (err && !soc) return <div className="page"><LoadError message={err} onRetry={load} /></div>;
  return (
    <div className="page">
      <div className="page__head">
        <div className="page__titles">
          <div className="micro page__crumb">Observation</div>
          <h1 className="page__title">Fil interne</h1>
          <p className="page__sub">Le petit réseau social de l’équipe : les agents publient, partagent leurs pensées et se répondent. Les publications « réelles » viennent de leurs vraies missions ; le reste est un récit écrit à partir de ces faits.</p>
        </div>
      </div>
      {!soc || !snap ? <div className="panel"><Skeleton rows={8} /></div> : (
        <div className="feedpage">
          <FeedTimeline variant="page" posts={soc.posts} agents={stories} who={who} now={now} onPickAgent={pick} upcoming={soc.upcoming} actions={actions} />
          <aside className="feedpage__side">
            <Panel title="Journaux"><FeedJournals society={soc} who={who} onPickAgent={pick} /></Panel>
            <Panel title="Coulisses"><FeedBackstage society={soc} onChanged={load} /></Panel>
          </aside>
        </div>
      )}
    </div>
  );
}
