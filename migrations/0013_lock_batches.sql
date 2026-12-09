-- WTP Question Rank: the record of what was handed out is locked like the vote log (owner decision, 9 Dec 2026;
-- docs/AUDIT_2026-12-09.md, P4).
--   * batches: a row is never deleted, and of its columns only ended_at may change, once, from empty to a time (a
--     change of set ends the rest of a waiting batch; migration 0011). Its round, voter, seed, slice and time stay.
--   * batch_pairs: never changed or deleted. Votes and skips point at these rows, and the pairing can be replayed
--     from a batch's seed only if they stay as issued.
--   * round_in_play: a question joins a staged round's play only if it belongs to that round's item set.
-- Rows already stored are not checked; these apply to every write from now on.

CREATE TRIGGER batches_no_delete BEFORE DELETE ON batches BEGIN SELECT RAISE(ABORT, 'batches are append-only'); END;
CREATE TRIGGER batches_fixed BEFORE UPDATE OF id, round_id, voter_id, seed, created_at, slice_json ON batches
BEGIN SELECT RAISE(ABORT, 'a batch is fixed once issued; only ended_at may be set'); END;
CREATE TRIGGER batches_end_once BEFORE UPDATE OF ended_at ON batches
WHEN OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
BEGIN SELECT RAISE(ABORT, 'a batch ends once'); END;

CREATE TRIGGER batch_pairs_no_update BEFORE UPDATE ON batch_pairs BEGIN SELECT RAISE(ABORT, 'batch pairs are append-only'); END;
CREATE TRIGGER batch_pairs_no_delete BEFORE DELETE ON batch_pairs BEGIN SELECT RAISE(ABORT, 'batch pairs are append-only'); END;

CREATE TRIGGER round_in_play_in_set BEFORE INSERT ON round_in_play
WHEN NOT EXISTS (SELECT 1 FROM rounds r JOIN item_set_items i ON i.item_set_id = r.item_set_id
                  WHERE r.id = NEW.round_id AND i.question_id = NEW.question_id)
BEGIN SELECT RAISE(ABORT, 'a question in play must belong to the round''s item set'); END;
