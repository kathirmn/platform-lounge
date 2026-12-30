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
      <div className="panel-header"><h2 id="settings-title">Profile Settings</h2>
        <button className="btn btn-secondary" aria-label="Close settings" onClick={() => dialog.current?.close()}>×</button></div>
      <form onSubmit={e => { e.preventDefault(); save(identity(draft)); dialog.current?.close(); }}>
        <label>Display name<input className="text-input" maxLength={32} data-testid="profile-display-name"
          value={draft} onChange={e => setDraft(e.target.value)}/></label>
        <p>Theme</p>
        <div className="segments">{(['system','dark','light'] as const).map(t =>
          <button key={t} type="button" aria-pressed={theme === t} onClick={() => choose(t)}>{t[0]!.toUpperCase()+t.slice(1)}</button>)}</div>
        <h3>Privacy defaults</h3>
        <p>✓ Always join muted</p><p>✓ Camera off on entry</p>
        <button className="btn btn-primary" data-testid="profile-save">Save changes</button>
      </form>
      <button className="btn erase" onClick={async () => {
        if (!window.confirm('Permanently delete all saved decks on this device?')) return;
        try { await getStudyVault().wipeAll(); reset(); setMessage('Local vault cleared.'); }
        catch { setMessage('Could not clear the vault. Try again.'); }
      }}>Wipe all local vault data</button>
      <p role="status">{message}</p>
    </dialog>
  </>;
}

export function ModeIcon({path}: {path: string}) {
  return <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg>;
}
