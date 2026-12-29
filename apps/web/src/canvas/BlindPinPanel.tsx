import type {
  BlindPinRoundState,
  CorrectionResolution,
  LocalBlindPinDraft,
  PageCorrectionSummary,
} from '@platform-lounge/ink';
import type { PeerInfo } from '@platform-lounge/protocol';
import { getPinColorForIndex } from './pinColors';

export interface BlindPinPanelProps {
  readonly isHost: boolean;
  readonly activePeerId: string;
  readonly peers: readonly PeerInfo[];
  readonly round: BlindPinRoundState | null;
  readonly localDraft: LocalBlindPinDraft;
  readonly summary: PageCorrectionSummary;
  readonly onStartRound: () => void;
  readonly onUpdateLocalDraft: (patch: Partial<Omit<LocalBlindPinDraft, 'lockedStatus'>>) => void;
  readonly onLockStatus: (status: 'ready' | 'pass') => void;
  readonly onReveal: (allowMissing: boolean) => void;
  readonly onEndRound: () => void;
  readonly onUpdateSummary: (next: PageCorrectionSummary) => void;
  readonly onOpenPdfPreview: () => void;
}

export function BlindPinPanel({
  isHost,
  activePeerId,
  peers,
  round,
  localDraft,
  summary,
  onStartRound,
  onUpdateLocalDraft,
  onLockStatus,
  onReveal,
  onEndRound,
  onUpdateSummary,
  onOpenPdfPreview,
}: BlindPinPanelProps) {
  const peerName = (peerId: string) => {
    const found = peers.find((p) => p.peerId === peerId);
    const base = found?.nickname ?? 'Student';
    return peerId === activePeerId ? `${base} (You)` : base;
  };

  const isParticipantInRound = round ? round.participants.includes(activePeerId) : false;
  const allReadyOrPass = round
    ? round.participants.every((pid) => {
        const st = round.peerStatuses[pid];
        return st === 'ready' || st === 'pass';
      })
    : false;
  const hasDisconnectedOrPending = round
    ? round.participants.some((pid) => {
        const st = round.peerStatuses[pid];
        return st !== 'ready' && st !== 'pass';
      })
    : false;

  const statusLabel = (st: string | undefined) => {
    switch (st) {
      case 'ready':
        return 'Ready';
      case 'pass':
        return 'Passed';
      case 'disconnected':
        return 'Disconnected';
      default:
        return 'Thinking';
    }
  };

  return (
    <section
      className="blind-pin-panel"
      aria-labelledby="blind-pin-heading"
      data-testid="blind-pin-panel"
    >
      <div className="panel-header">
        <h3 id="blind-pin-heading" className="section-title">
          Blind Pin &amp; Revision Notes
        </h3>
        <div className="canvas-meta-badges">
          {isHost && !round && (
            <button
              type="button"
              className="btn btn-secondary btn-compact"
              onClick={onStartRound}
              data-testid="start-blind-pin-button"
            >
              Start Blind Pin
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary btn-compact"
            onClick={onOpenPdfPreview}
            data-testid="open-pdf-preview-button"
          >
            Preview &amp; Save PDF
          </button>
        </div>
      </div>

      {/* Screen-reader polite announcement: silent about others' guesses until reveal */}
      <div className="sr-only" aria-live="polite" data-testid="blind-live-region">
        {round?.phase === 'revealed'
          ? `Blind Pin answers revealed for ${round.participants.length} participants.`
          : ''}
      </div>

      {round?.phase === 'collecting' && (
        <div className="blind-active-box" data-testid="blind-collecting-view">
          <div className="blind-banner" role="status" data-testid="blind-pin-banner">
            Blind Pin active — public ink paused. Tap the page or enter a line number privately.
          </div>

          {isParticipantInRound ? (
            <div className="blind-controls">
              <p className="muted-text" data-testid="blind-local-pin-status">
                {localDraft.pin
                  ? `Private pin placed locally (${Math.round(localDraft.pin.x * 100)}%, ${Math.round(localDraft.pin.y * 100)}%) — not sent until host reveals.`
                  : 'Tap anywhere on the page above to place your private pin, or type a line number below.'}
              </p>

              <div className="blind-input-row">
                <label htmlFor="blind-line-input" className="field-label">
                  Line number / short answer (optional, keyboard-accessible)
                </label>
                <input
                  id="blind-line-input"
                  type="text"
                  maxLength={120}
                  className="text-input"
                  placeholder="e.g., Line 3 — sign flip"
                  value={localDraft.lineText ?? ''}
                  disabled={localDraft.lockedStatus !== 'thinking'}
                  onChange={(e) => onUpdateLocalDraft({ lineText: e.target.value })}
                  data-testid="blind-line-input"
                />
              </div>

              <div className="action-row">
                <button
                  type="button"
                  className={`btn btn-compact ${localDraft.unsure ? 'btn-primary' : 'btn-secondary'}`}
                  disabled={localDraft.lockedStatus !== 'thinking'}
                  onClick={() => onUpdateLocalDraft({ unsure: !localDraft.unsure })}
                  data-testid="blind-unsure-button"
                >
                  {localDraft.unsure ? "I'm unsure ✓" : "I'm unsure"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  disabled={localDraft.lockedStatus !== 'thinking'}
                  onClick={() => onLockStatus('pass')}
                  data-testid="blind-pass-button"
                >
                  Pass
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-compact"
                  disabled={localDraft.lockedStatus !== 'thinking'}
                  onClick={() => onLockStatus('ready')}
                  data-testid="blind-ready-button"
                >
                  {localDraft.lockedStatus === 'ready' ? 'Locked ready ✓' : 'Lock ready'}
                </button>
              </div>
            </div>
          ) : (
            <p className="panel-note" data-testid="blind-late-joiner-note">
              A private Blind Pin round started before you joined. Wait for the host to reveal or
              end the round.
            </p>
          )}

          <div className="blind-status-list" data-testid="blind-peer-statuses">
            {round.participants.map((pid) => {
              const st = round.peerStatuses[pid] ?? 'thinking';
              return (
                <div key={pid} className="blind-status-row" data-testid={`blind-status-${pid}`}>
                  <span>{peerName(pid)}</span>
                  <span
                    className={`badge ${
                      st === 'ready'
                        ? 'badge-success'
                        : st === 'disconnected'
                          ? 'badge-warning'
                          : 'badge-neutral'
                    }`}
                  >
                    {statusLabel(st)}
                  </span>
                </div>
              );
            })}
          </div>

          {isHost && (
            <div className="action-row" style={{ marginTop: '0.65rem' }}>
              <button
                type="button"
                className="btn btn-primary btn-compact"
                disabled={!allReadyOrPass}
                onClick={() => onReveal(false)}
                data-testid="blind-reveal-button"
              >
                Reveal all answers
              </button>
              {hasDisconnectedOrPending && (
                <button
                  type="button"
                  className="btn btn-secondary btn-compact"
                  onClick={() => onReveal(true)}
                  data-testid="blind-reveal-override-button"
                >
                  Reveal without pending/disconnected peer
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={onEndRound}
                data-testid="blind-end-button"
              >
                End round / Return to live ink
              </button>
            </div>
          )}
        </div>
      )}

      {round?.phase === 'revealed' && (
        <div className="blind-revealed-box" data-testid="blind-revealed-view">
          <div className="panel-header">
            <strong className="sub-heading">
              Revealed answers (for group discussion — no majority grading)
            </strong>
            {isHost && (
              <button
                type="button"
                className="btn btn-secondary btn-compact"
                onClick={onEndRound}
                data-testid="blind-end-button"
              >
                End round / Return to live ink
              </button>
            )}
          </div>

          <div className="blind-revealed-list" data-testid="blind-revealed-list">
            {round.participants.map((pid, idx) => {
              const ans = round.revealedAnswers[pid];
              const color = getPinColorForIndex(idx);
              return (
                <div
                  key={pid}
                  className="blind-revealed-card"
                  data-testid={`blind-revealed-item-${pid}`}
                >
                  <div className="blind-revealed-header">
                    <span className="pin-badge" style={{ backgroundColor: color }}>
                      #{idx + 1}
                    </span>
                    <strong>{peerName(pid)}</strong>
                  </div>
                  {!ans || ans.state === 'missing' ? (
                    <span className="badge badge-warning" data-testid="blind-missing-answer">
                      Missing answer
                    </span>
                  ) : ans.state === 'passed' ? (
                    <span className="badge badge-neutral">Passed</span>
                  ) : (
                    <div className="blind-revealed-detail">
                      {ans.pin && (
                        <span className="muted-text">
                          Pin: ({Math.round(ans.pin.x * 100)}%, {Math.round(ans.pin.y * 100)}%)
                        </span>
                      )}
                      {ans.lineText && (
                        <span className="blind-line-value" data-testid="blind-revealed-line-text">
                          {ans.lineText}
                        </span>
                      )}
                      {ans.unsure && <span className="badge badge-neutral">Unsure</span>}
                      {!ans.pin && !ans.lineText && (
                        <span className="muted-text">Ready (no pin or text)</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Agreed Correction & Reason card (included in local offline PDF; raw guesses excluded) */}
      <div className="correction-card" data-testid="correction-summary-card">
        <div className="panel-header">
          <strong className="sub-heading">Agreed Correction &amp; Reason (for PDF export)</strong>
          <div className="canvas-tool-group" role="group" aria-label="Resolution status">
            {(['group-answer', 'unresolved'] as readonly CorrectionResolution[]).map((res) => (
              <button
                key={res}
                type="button"
                className={`btn btn-compact ${
                  summary.resolution === res ? 'btn-primary' : 'btn-secondary'
                }`}
                onClick={() => onUpdateSummary({ ...summary, resolution: res })}
                data-testid={`resolution-${res}`}
              >
                {res === 'group-answer' ? 'Group answer' : 'Unresolved'}
              </button>
            ))}
          </div>
        </div>

        <div className="correction-grid">
          <label className="field-label">
            Agreed correction
            <input
              type="text"
              maxLength={500}
              className="text-input"
              placeholder="What is the corrected step or answer?"
              value={summary.correction}
              onChange={(e) => onUpdateSummary({ ...summary, correction: e.target.value })}
              data-testid="correction-text-input"
            />
          </label>

          <label className="field-label">
            Why (one-sentence explanation)
            <input
              type="text"
              maxLength={500}
              className="text-input"
              placeholder="One-sentence reason why the fix works"
              value={summary.explanation}
              onChange={(e) => onUpdateSummary({ ...summary, explanation: e.target.value })}
              data-testid="explanation-text-input"
            />
          </label>

          <label className="field-label">
            Optional follow-up check problem (adds Page 2 to PDF)
            <input
              type="text"
              maxLength={500}
              className="text-input"
              placeholder="Optional quick check question for later review"
              value={summary.followUpQuestion}
              onChange={(e) => onUpdateSummary({ ...summary, followUpQuestion: e.target.value })}
              data-testid="followup-question-input"
            />
          </label>

          {summary.followUpQuestion.trim().length > 0 && (
            <label className="field-label">
              Hidden check answer (placed separately on Page 2)
              <input
                type="text"
                maxLength={500}
                className="text-input"
                placeholder="Answer to the follow-up check problem"
                value={summary.followUpAnswer}
                onChange={(e) => onUpdateSummary({ ...summary, followUpAnswer: e.target.value })}
                data-testid="followup-answer-input"
              />
            </label>
          )}
        </div>
      </div>
    </section>
  );
}
