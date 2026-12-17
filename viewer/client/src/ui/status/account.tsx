import type { AccountStandingView, AccountStandingWord } from '@shared/account-standing.js';
import { describeWord, type StatusView } from '@shared/status-model.js';
import { DotWord } from './dot-word';
import type { Chrome, WordOf } from './view';

/**
 * Each standing's glyph on the lead badge (steady-console phase 28, the signed
 * design's §2): the words, the state and the group are `standingOf`'s.
 */
const STANDING_ICONS: Readonly<Record<AccountStandingWord, string>> = {
  'in-use': 'circle-play',
  ready: 'badge-check',
  'has-room': 'badge-check',
  'at-limit': 'clock',
  'cap-reached': 'clock',
  'set-aside': 'clock',
  'signed-out': 'hand',
  'login-ending': 'hand',
  'same-login': 'hand',
  'signing-in': 'hand',
  retired: 'badge-x',
  paused: 'circle-pause',
  'not-used': 'circle-slash',
};

/** `standingOf`'s answer as the family draws a status: its words whole, amber only in *Needs you*. */
function standingView(standing: AccountStandingView): StatusView {
  return {
    vocab: 'account-standing',
    word: standing.standing,
    known: true,
    label: standing.words,
    icon: STANDING_ICONS[standing.standing],
    paint: standing.state,
    tense: standing.standing === 'in-use' ? 'live' : 'standing',
    attention: standing.group === 'needs-you' ? 'needs-you' : 'none',
    meaning: standing.why ?? 'Where this account stands now.',
    next: `${standing.door.label}.`,
  };
}

/**
 * An account — whether its login can start a session (`auth`), where its
 * credential stands with the organisation that pays for it (`entitlement`), or
 * where the whole registration stands (`standing`, `shared/account-standing.js`
 * — the word the Accounts page's strip leads with). The amber ones are the
 * states only a person can mend.
 */
export type AccountStatusProps = (
  | { auth: WordOf<'auth'> | null | undefined; entitlement?: never; standing?: never }
  | { entitlement: WordOf<'entitlement'> | null | undefined; auth?: never; standing?: never }
  | { standing: AccountStandingView; auth?: never; entitlement?: never }
) &
  Chrome;

export function AccountStatus({ auth, entitlement, standing, ...chrome }: AccountStatusProps) {
  const view =
    standing !== undefined
      ? standingView(standing)
      : entitlement !== undefined
        ? describeWord('entitlement', entitlement)
        : describeWord('auth', auth);
  return <DotWord view={view} {...chrome} />;
}

