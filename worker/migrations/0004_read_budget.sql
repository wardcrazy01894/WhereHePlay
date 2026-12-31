-- D1 bills rows READ, and the Workers Free plan allows 5,000,000 a day across
-- the whole Cloudflare account (every game's database shares it). Two reads
-- here grew with the data instead of with what was asked
-- (docs/OPERATIONS.md §D1 read budget):

-- 1. "This player's streaks" (/me on every page load, /player, a sign-in).
--    The primary key leads with the board, so it walked the WHOLE streaks
--    table each time. This index answers it from that player's rows alone,
--    already in board order.
CREATE INDEX IF NOT EXISTS streaks_player ON streaks (player_id, board);

-- 2. "How many played this board today, and how many beat this score?"
--    (/board on every leaderboard view, /score on every finished game) —
--    answered by counting the day's score rows, so a day's cost grew with
--    the SQUARE of its player count. A score is one of 21 values (0..500 in
--    steps of 25), so the same answers come from at most 21 rows here: how
--    many results stand at each score, per board and day.
CREATE TABLE IF NOT EXISTS score_counts (
  board TEXT    NOT NULL,
  date  TEXT    NOT NULL,             -- YYYY-MM-DD
  score INTEGER NOT NULL,
  n     INTEGER NOT NULL,             -- results at exactly this score
  PRIMARY KEY (board, date, score)
) WITHOUT ROWID;

-- Kept by triggers, so it is exact whoever changes `scores`: a submit, a
-- sign-in folding an anonymous player into an account, the retention prune,
-- an admin's hand edit. (An ignored INSERT OR IGNORE fires nothing. The one
-- thing that is not followed is a hand INSERT OR REPLACE over an existing
-- result, which the worker never does.)
--
-- Keep each trigger's two body keywords in upper case, the file's line
-- endings LF, and those keywords and semicolons out of comments: D1's
-- remote migration splitter breaks a trigger body otherwise
-- (cloudflare/workers-sdk #14991, #15314 — pinned in api-plans.test.mjs).
CREATE TRIGGER IF NOT EXISTS scores_count_insert AFTER INSERT ON scores
BEGIN
  INSERT INTO score_counts (board, date, score, n)
  VALUES (NEW.board, NEW.date, NEW.score, 1)
  ON CONFLICT (board, date, score) DO UPDATE SET n = n + 1;
END;

CREATE TRIGGER IF NOT EXISTS scores_count_delete AFTER DELETE ON scores
BEGIN
  UPDATE score_counts SET n = n - 1
  WHERE board = OLD.board AND date = OLD.date AND score = OLD.score;
  DELETE FROM score_counts
  WHERE board = OLD.board AND date = OLD.date AND score = OLD.score AND n <= 0;
END;

-- The worker never moves a result, but an admin fixing a row by hand might.
CREATE TRIGGER IF NOT EXISTS scores_count_update
AFTER UPDATE OF board, date, score ON scores
BEGIN
  UPDATE score_counts SET n = n - 1
  WHERE board = OLD.board AND date = OLD.date AND score = OLD.score;
  DELETE FROM score_counts
  WHERE board = OLD.board AND date = OLD.date AND score = OLD.score AND n <= 0;
  INSERT INTO score_counts (board, date, score, n)
  VALUES (NEW.board, NEW.date, NEW.score, 1)
  ON CONFLICT (board, date, score) DO UPDATE SET n = n + 1;
END;

-- Count what is already there. One statement, after the triggers exist, and
-- it REPLACES: whatever a trigger wrote for a result that arrived while this
-- migration ran is overwritten with the true count, never added to.
INSERT OR REPLACE INTO score_counts (board, date, score, n)
SELECT board, date, score, COUNT(*) FROM scores GROUP BY board, date, score;
