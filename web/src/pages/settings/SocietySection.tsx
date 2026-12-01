// Paramètres › Vie du bureau : éditions du fil interne (Claude Haiku), consommation du jour et garde-fous.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { OfficeSociety } from '../../api/types';
import { Banner, LoadError, Panel, Skeleton } from '../../components/ui/primitives';
import { Switch } from '../../components/ui/forms';
import { Rel } from '../../components/ui/Time';
import { useToast } from '../../store/toast';

export function SocietySection() {
  const toast = useToast();
  const [s, setS] = useState<OfficeSociety | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => { api.officeSociety().then((x) => { setS(x); setErr(null); }, (e) => setErr(e instanceof Error ? e.message : String(e))); }, []);
  useEffect(() => { load(); }, [load]);
  if (err && !s) return <LoadError message={err} onRetry={load} />;
  if (!s) return <div className="panel"><Skeleton rows={4} /></div>;
  const toggle = async (v: boolean) => {
    try { setS(await api.officeSocietySettings(v)); toast.push('ok', v ? 'Éditions automatiques activées.' : 'Éditions automatiques coupées.'); }
    catch (e) { toast.push('err', e instanceof Error ? e.message : 'Réglage impossible.'); }
  };
  const u = s.usage;
  const saveName = async (name: string) => {
    try { setS(await api.officeSocietyUserName(name)); toast.push('ok', 'Nom enregistré.'); }
    catch (e) { toast.push('err', e instanceof Error ? e.message : 'Enregistrement impossible.'); }
  };
  return (
    <div className="settings__grid">
      <div className="settings__main">
        <Panel title="Fil interne et vie intérieure">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Switch checked={s.settings.enabled} onChange={(v) => void toggle(v)}>Éditions automatiques (matin, et après-midi s’il s’est passé quelque chose)</Switch>
            <p className="dim" style={{ margin: 0, fontSize: 13.5 }}>Claude Haiku écrit les publications, pensées et journaux des agents à partir de leurs faits réels. Les publications « Fait réel » et les réactions toutes faites ne consomment aucun jeton et restent actives même éditions coupées.</p>
            {s.blocked && <Banner tone="info">Pas d’édition possible pour l’instant : {s.blocked}.</Banner>}
            {s.last_error && <Banner tone="err" title="Dernière édition en échec"><span className="untrusted">{s.last_error.message}</span> (<Rel iso={s.last_error.at} />)</Banner>}
            <dl className="kv backup-kv">
              <dt>Aujourd’hui</dt><dd>{u.calls} / {u.cap} appels · {(u.input_tokens + u.output_tokens).toLocaleString('fr-FR')} jetons</dd>
              <dt>Éditions du jour</dt><dd>{s.editions.length ? s.editions.map((e) => (e === 'morning' ? 'matin' : 'après-midi')).join(', ') : 'aucune'}</dd>
              <dt>Dernière</dt><dd>{s.generated_at ? <Rel iso={s.generated_at} /> : '—'}{s.model ? ` · ${s.model}` : ''}</dd>
            </dl>
          </div>
        </Panel>
      </div>
      <div className="settings__side">
        <Panel title="Toi sur le fil">
          <NameField initial={s.user?.name ?? 'Le fondateur'} onSave={(n) => void saveName(n)} />
          <p className="dim" style={{ margin: '8px 0 0', fontSize: 12.5 }}>Nom affiché sur le fil, pour toi seul : les agents (et Claude) ne voient que « le fondateur ».</p>
        </Panel>
        <Panel title="Garde-fous">
          <ul className="about">
            <li>{u.cap} appels Claude Haiku par jour au plus, éditions manuelles comprises.</li>
            <li>Aucun appel si une limite d’usage Claude dépasse 60 %, à l’arrêt d’urgence ou si Claude n’est pas connecté.</li>
            <li>Le contenu des conversations privées n’est jamais transmis.</li>
          </ul>
          <p style={{ marginTop: 10 }}><Link to="/office">Ouvrir le bureau</Link> puis le bouton <strong>Fil</strong> pour lire le fil.</p>
        </Panel>
      </div>
    </div>
  );
}

function NameField({ initial, onSave }: { initial: string; onSave: (n: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <div style={{ display: 'flex', gap: 8 }}>
      <input className="input" value={v} maxLength={30} onChange={(e) => setV(e.target.value)} aria-label="Ton nom sur le fil" />
      <button type="button" className="btn" disabled={!v.trim() || v === initial} onClick={() => onSave(v.trim())}>Enregistrer</button>
    </div>
  );
}
