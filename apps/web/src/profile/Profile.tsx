import { MicOff, Trash2, VideoOff, X } from 'lucide-react';
import { IconButton, Row, RowGroup } from '../ui/kit';
import { useRef, useState } from 'react';
import { getStudyVault } from '../vault/db';
import type { ThemePreference } from '../theme/useTheme';
import { identity } from './settings';

export function Profile({ name, save, theme, choose, reset }: {
  name: string; save(name: string): void; theme: ThemePreference;
  choose(t: ThemePreference): void; reset(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');
  return <>
    <button className="avatar-key" aria-label="Profile Settings" data-testid="profile-button"
      onClick={() => { setDraft(name); setMessage(''); dialog.current?.showModal(); }}>
      {name.trim()[0]?.toUpperCase() || 'P'}
    </button>
    <dialog ref={dialog} className="settings" aria-labelledby="settings-title" data-testid="profile-settings">
      <div className="settings-head"><h2 id="settings-title">Settings</h2>
        <IconButton icon={X} size="sm" label="Close settings" onClick={() => dialog.current?.close()}/></div>
      <form onSubmit={e => { e.preventDefault(); save(identity(draft)); dialog.current?.close(); }}>
        <label className="field-label">Your name<input placeholder="Shown to people you call" className="text-input" maxLength={32} data-testid="profile-display-name"
          value={draft} onChange={e => setDraft(e.target.value)}/></label>
        <p className="field-label">Appearance</p>
        <div className="segments">{(['system','dark','light'] as const).map(t =>
          <button key={t} type="button" aria-pressed={theme === t} onClick={() => choose(t)}>{t[0]!.toUpperCase()+t.slice(1)}</button>)}</div>
        <p className="field-label">When you join a room</p>
        <RowGroup>
          <div className="row"><MicOff aria-hidden="true"/><span className="row-label">Microphone</span><span className="row-value">Always muted</span></div>
          <div className="row"><VideoOff aria-hidden="true"/><span className="row-label">Camera</span><span className="row-value">Always off</span></div>
        </RowGroup>
        <button className="btn btn-primary" data-testid="profile-save">Save</button>
      </form>
      <RowGroup><Row icon={Trash2} danger label="Delete all saved decks" aria-label="Wipe all local vault data" onClick={async () => {
        if (!window.confirm('Permanently delete all saved decks on this device?')) return;
        try { await getStudyVault().wipeAll(); reset(); setMessage('Local vault cleared.'); }
        catch { setMessage('Could not clear the vault. Try again.'); }
      }}/></RowGroup>
      <p role="status">{message}</p>
    </dialog>
  </>;
}

export function ModeIcon({path}: {path: string}) {
  return <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg>;
}
