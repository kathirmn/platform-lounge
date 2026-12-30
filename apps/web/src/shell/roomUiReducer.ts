export type StudyStageSlot = 'deck' | 'screen' | 'live-desk';
export type StudyInspectorTab = 'phone' | 'people' | 'info';
export type HangoutDrawerTab = 'chat' | 'queue' | 'source';
export type RoomOverlayKind =
  | 'none'
  | 'shortcuts'
  | 'private-people'
  | 'private-info';

export interface RoomUiState {
  readonly studyStage: StudyStageSlot;
  readonly studyInspector: StudyInspectorTab | null;
  readonly timerPopoverOpen: boolean;
  readonly hangoutTab: HangoutDrawerTab;
  readonly hangoutDrawerOpen: boolean;
  readonly overlay: RoomOverlayKind;
}

export function createInitialRoomUiState(compact?: boolean): RoomUiState {
  const isCompact =
    compact ?? (typeof window !== 'undefined' ? window.innerWidth < 1040 : false);
  return {
    studyStage: 'deck',
    studyInspector: isCompact ? null : 'people',
    timerPopoverOpen: false,
    hangoutTab: 'chat',
    hangoutDrawerOpen: !isCompact,
    overlay: 'none',
  };
}

export const INITIAL_ROOM_UI_STATE: RoomUiState = {
  studyStage: 'deck',
  studyInspector: 'people',
  timerPopoverOpen: false,
  hangoutTab: 'chat',
  hangoutDrawerOpen: true,
  overlay: 'none',
};

export type RoomUiAction =
  | { readonly type: 'select-study-stage'; readonly stage: StudyStageSlot; readonly screenAvailable: boolean }
  | { readonly type: 'screen-share-changed'; readonly active: boolean }
  | { readonly type: 'live-desk-changed'; readonly active: boolean }
  | { readonly type: 'select-study-inspector'; readonly tab: StudyInspectorTab | null }
  | { readonly type: 'toggle-study-inspector'; readonly fallback?: StudyInspectorTab }
  | { readonly type: 'toggle-timer-popover'; readonly open?: boolean }
  | { readonly type: 'select-hangout-tab'; readonly tab: HangoutDrawerTab }
  | { readonly type: 'toggle-hangout-drawer'; readonly open?: boolean }
  | { readonly type: 'set-overlay'; readonly overlay: RoomOverlayKind }
  | { readonly type: 'mode-changed'; readonly mode: 'study' | 'hangout' | 'call' }
  | { readonly type: 'reset'; readonly compact?: boolean };

export function roomUiReducer(state: RoomUiState, action: RoomUiAction): RoomUiState {
  switch (action.type) {
    case 'select-study-stage': {
      if (action.stage === 'screen' && !action.screenAvailable) {
        return state;
      }
      if (state.studyStage === action.stage) return state;
      return { ...state, studyStage: action.stage };
    }
    case 'screen-share-changed': {
      if (action.active) {
        return { ...state, studyStage: 'screen' };
      }
      if (state.studyStage === 'screen') {
        return { ...state, studyStage: 'deck' };
      }
      return state;
    }
    case 'live-desk-changed': {
      if (action.active) {
        return { ...state, studyStage: 'live-desk' };
      }
      if (state.studyStage === 'live-desk') {
        return { ...state, studyStage: 'deck' };
      }
      return state;
    }
    case 'select-study-inspector': {
      if (state.studyInspector === action.tab) return state;
      return { ...state, studyInspector: action.tab };
    }
    case 'toggle-study-inspector': {
      if (state.studyInspector !== null) {
        return { ...state, studyInspector: null };
      }
      return { ...state, studyInspector: action.fallback ?? 'people' };
    }
    case 'toggle-timer-popover': {
      const next = action.open ?? !state.timerPopoverOpen;
      return next === state.timerPopoverOpen ? state : { ...state, timerPopoverOpen: next };
    }
    case 'select-hangout-tab': {
      return { ...state, hangoutTab: action.tab, hangoutDrawerOpen: true };
    }
    case 'toggle-hangout-drawer': {
      const next = action.open ?? !state.hangoutDrawerOpen;
      return next === state.hangoutDrawerOpen ? state : { ...state, hangoutDrawerOpen: next };
    }
    case 'set-overlay': {
      return state.overlay === action.overlay ? state : { ...state, overlay: action.overlay };
    }
    case 'mode-changed': {
      // Never leak Study timer popover or mode-specific overlays across scene transitions.
      return {
        ...state,
        timerPopoverOpen: false,
        overlay: 'none',
        studyStage: action.mode === 'study' ? state.studyStage : 'deck',
      };
    }
    case 'reset':
      return createInitialRoomUiState(action.compact);
  }
}
