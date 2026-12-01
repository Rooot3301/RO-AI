// Paramètres › Sauvegardes : état, réglages de la sauvegarde automatique, liste des archives, sauvegarde immédiate.
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { BackupItem, BackupReport } from '../../api/types';
import { Banner, Button, LoadError, Led, Panel, Skeleton, Tag } from '../../components/ui/primitives';
import { Field, Switch } from '../../components/ui/forms';
import { ConfirmDialog } from '../../components/ui/Modal';
import { Rel } from '../../components/ui/Time';
import { formatBytes, formatDateTime } from '../../lib/format';
import { useEventListener } from '../../store/LiveProvider';
import { useToast } from '../../store/toast';

const PART_FR: Record<string, string> = { base: 'Base', configuration: 'Configuration', agents: 'Dossiers des agents', scripts: 'Scripts' };

export function BackupSection() {
  const toast = useToast();
  const [rep, setRep] = useState<BackupReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<{ enabled: boolean; hour: number; keep: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [del, setDel] = useState<BackupItem | null>(null);
  const load = useCallback(() => {
    api.backups().then((r) => { setRep(r); setErr(null); setForm((f) => f ?? r.settings); }, (e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!rep?.running) return; const t = setTimeout(load, 1500); return () => clearTimeout(t); }, [rep, load]);
  useEventListener((e) => { if (e.type.startsWith('backup.')) load(); });

  if (err && !rep) return <LoadError message={err} onRetry={load} />;
  if (!rep || !form) return <div className="panel"><Skeleton rows={6} /></div>;
  const dirty = form.enabled !== rep.settings.enabled || form.hour !== rep.settings.hour || form.keep !== rep.settings.keep;
  const last = rep.last;
  const stale = !!last && Date.now() - Date.parse(last.at) > 36 * 3600_000;
  const tone = !last ? 'warn' : !last.ok ? 'err' : stale && rep.settings.enabled ? 'warn' : 'ok';

  const save = async () => {
    setSaving(true);
    try { const r = await api.backupSettings(form); setRep(r); setForm(r.settings); toast.push('ok', 'Réglages des sauvegardes enregistrés.'); }
    catch (e) { toast.push('err', e instanceof Error ? e.message : 'Enregistrement impossible.'); }
    finally { setSaving(false); }
  };
  const now = async () => {
    try { await api.backupNow(); setRep({ ...rep, running: true }); toast.push('ok', 'Sauvegarde lancée.'); }
    catch (e) { toast.push('err', e instanceof Error ? e.message : 'Lancement impossible.'); }
  };
  const remove = async () => {
    if (!del) return;
    try { await api.deleteBackup(del.name); toast.push('ok', 'Sauvegarde supprimée.'); setDel(null); load(); }
    catch (e) { toast.push('err', e instanceof Error ? e.message : 'Suppression impossible.'); setDel(null); }
  };

  return (
    <div className="settings__grid">
      <div className="settings__main">
        <Panel title="État">
          <div className="dstate">
            <span className="dstate__main"><Led tone={tone} busy={rep.running} />
              {rep.running ? 'Sauvegarde en cours…' : !last ? 'Aucune sauvegarde pour l’instant' : last.ok ? <>Dernière sauvegarde réussie <Rel iso={last.at} /></> : <>Dernière sauvegarde en échec <Rel iso={last.at} /></>}
            </span>
            <Button variant="primary" onClick={() => void now()} busy={rep.running} disabled={rep.running}>Sauvegarder maintenant</Button>
          </div>
          {last && !last.ok && last.error && <div style={{ marginTop: 12 }}><Banner tone="err" title="Échec"><span className="untrusted">{last.error}</span></Banner></div>}
          {stale && last?.ok && rep.settings.enabled && <div style={{ marginTop: 12 }}><Banner tone="warn">La dernière sauvegarde date de plus de 36 heures.</Banner></div>}
          <dl className="kv backup-kv">
            <dt>Prochaine automatique</dt><dd>{rep.next_at ? formatDateTime(rep.next_at, 'Europe/Paris') : 'désactivée'}</dd>
            <dt>Archives</dt><dd>{rep.backups.length} · {formatBytes(rep.total_bytes)}</dd>
            <dt>Espace libre</dt><dd>{formatBytes(rep.disk.free)} sur {formatBytes(rep.disk.total)}</dd>
            <dt>Emplacement</dt><dd className="mono">{rep.location}</dd>
          </dl>
        </Panel>

        <Panel title="Archives" flush>
          {rep.backups.length === 0 ? <p className="dim" style={{ padding: 16 }}>Aucune archive. Lance une première sauvegarde avec le bouton ci-dessus.</p> : (
            <div className="tbl-scroll">
              <table className="tbl">
                <thead><tr><th>Date</th><th>Type</th><th>Taille</th><th>Vérification</th><th>Contenu</th><th className="col-act"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {rep.backups.map((b) => (
                    <tr key={b.name}>
                      <td><span title={b.name}>{formatDateTime(b.created_at, 'Europe/Paris')}</span><div className="faint"><Rel iso={b.created_at} /></div></td>
                      <td>{b.manual ? <Tag tone="info">Manuelle</Tag> : <Tag>Automatique</Tag>}</td>
                      <td className="num">{formatBytes(b.bytes)}</td>
                      <td>{b.integrity === 'ok' ? <Tag tone="ok">Base intègre</Tag> : b.integrity ? <Tag tone="err">{b.integrity}</Tag> : <span className="faint">—</span>}</td>
                      <td className="faint">{Object.entries(b.contents).map(([k, v]) => `${PART_FR[k] ?? k} ${formatBytes(v)}`).join(' · ')}{b.skipped.length ? ` · ${b.skipped.length} fichier(s) ignoré(s)` : ''}</td>
                      <td className="col-act"><Button size="sm" variant="danger" onClick={() => setDel(b)} aria-label={`Supprimer ${b.name}`}>Supprimer</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      <div className="settings__side">
        <Panel title="Sauvegarde automatique">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Switch checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })}>Une sauvegarde chaque jour</Switch>
            <Field label="Heure (Paris)" hint="Choisis une heure calme, sans mission planifiée.">
              <select className="select" value={form.hour} disabled={!form.enabled} onChange={(e) => setForm({ ...form, hour: Number(e.target.value) })}>
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')} h 00</option>)}
              </select>
            </Field>
            <Field label="Conservation" hint="Nombre d’archives automatiques gardées ; les plus anciennes sont supprimées. Les 5 dernières manuelles sont gardées en plus.">
              <select className="select" value={form.keep} onChange={(e) => setForm({ ...form, keep: Number(e.target.value) })}>
                {[3, 7, 14, 30, 60, 90].map((n) => <option key={n} value={n}>{n} sauvegardes</option>)}
              </select>
            </Field>
            <div className="savebar"><Button variant="primary" onClick={() => void save()} busy={saving} disabled={!dirty}>Enregistrer</Button></div>
          </div>
        </Panel>
        <Panel title="Ce qui est sauvegardé">
          <ul className="about">
            {rep.includes.map((x) => <li key={x}>{x}</li>)}
            <li><strong>Jamais :</strong> {rep.excludes.join(', ')}.</li>
          </ul>
        </Panel>
        <div className="guide__sec" style={{ margin: 0 }}>
          <strong>Important :</strong> ces archives restent sur le serveur. Elles protègent d’une erreur ou d’une base abîmée, pas de la perte du conteneur. Pour cela, ajoute une sauvegarde Proxmox du conteneur (vzdump) ou copie régulièrement <code>{rep.location}</code> ailleurs. Les archives contiennent la configuration de RO·AI (jeton du bot Discord, webhooks) : garde-les en lieu sûr.
        </div>
      </div>
      {del && <ConfirmDialog title="Supprimer la sauvegarde" danger confirmLabel="Supprimer définitivement" onCancel={() => setDel(null)} onConfirm={() => void remove()}>
        Supprimer l’archive du <strong>{formatDateTime(del.created_at, 'Europe/Paris')}</strong> ({formatBytes(del.bytes)}) ? Elle ne pourra pas être récupérée.
      </ConfirmDialog>}
    </div>
  );
}
