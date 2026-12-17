/**
 * Gate delegations (steady-console phase 26, #564, N-23) — Settings ▸
 * Permissions' list, and the two presses on it: a grant (a person's press,
 * priced high — the owner's key touched inside five minutes on a console with
 * one) and its end (any door: ending a grant only takes authority away).
 */

import { useQuery } from '@tanstack/react-query';
import { plansApi, type DelegationGrantBody, type DelegationOutcome } from './api/plans';
import { press, type Pressed } from './press';

/** The list's one query key. */
export const DELEGATIONS_QUERY_KEY = ['delegations'] as const;

/** Every plan's grants, as the engine reads them now. */
export function useDelegations(enabled = true) {
  return useQuery({
    queryKey: DELEGATIONS_QUERY_KEY,
    queryFn: () => plansApi.delegations(),
    enabled,
    retry: false,
    refetchOnMount: 'always',
  });
}

/** Grant a delegation of one plan's manual gates — through the owner's door when this console has a key. */
export function grantDelegation(
  slug: string,
  body: DelegationGrantBody,
): Promise<Pressed<DelegationOutcome>> {
  return press(() => plansApi.grantDelegation(slug, body));
}

/** End one — from any door. */
export function revokeDelegation(slug: string, id: string): Promise<Pressed<DelegationOutcome>> {
  return press(() => plansApi.revokeDelegation(slug, id));
}
