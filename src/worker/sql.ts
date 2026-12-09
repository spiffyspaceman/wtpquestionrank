// SQL conditions several routes share, so each rule is written once. Each takes the parameter or column names the
// calling statement uses.

/**
 * The round is open and the voter is not revoked. Every write a voter makes carries it, so a write that races a close
 * or a revoke is refused inside its own transaction.
 */
export const roundOpenVoterLive = (round: string, voter: string): string =>
  `EXISTS (SELECT 1 FROM rounds WHERE id = ${round} AND state = 'open') AND EXISTS (SELECT 1 FROM voters WHERE id = ${voter} AND revoked_at IS NULL)`;

/** This issued pair (by its batch_pairs row) has a vote or a skip. */
export const pairAnswered = (bp = "bp"): string =>
  `(EXISTS (SELECT 1 FROM votes v WHERE v.batch_pair_id = ${bp}.id) OR EXISTS (SELECT 1 FROM skips s WHERE s.batch_pair_id = ${bp}.id))`;

/**
 * The voter has answered the same two questions, as first presentation or as repeat like this pair, in the round, in
 * any batch: a vote or a skip. Pairs are matched by their questions, not by the batch row, because a pair set aside
 * when a batch ended may be issued again.
 */
export const itemPairAnswered = (round: string, voter: string, bp = "bp"): string => {
  const same = (t: string) =>
    `${t}.round_id = ${round} AND ${t}.voter_id = ${voter} AND ${t}.item_lo = MIN(${bp}.left_q, ${bp}.right_q) AND ${t}.item_hi = MAX(${bp}.left_q, ${bp}.right_q) AND ${t}.is_repeat = ${bp}.is_repeat`;
  return `(EXISTS (SELECT 1 FROM votes v WHERE ${same("v")}) OR EXISTS (SELECT 1 FROM skips s WHERE ${same("s")}))`;
};
