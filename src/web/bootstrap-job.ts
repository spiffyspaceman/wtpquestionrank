// One pool's rater bootstrap for the admin page: the point fit and the 1,000-rep intervals, from the frozen rating
// module. Shared by the Web Worker (bootstrap-worker.ts) and by admin.ts, which falls back to running it itself when
// a worker cannot start. Same input, same code, same seed: the same numbers either way.
import { bootstrapBT, fitBT, type Vote } from "../rating/rating";

export interface BootJob {
  items: string[];
  votes: Vote[];
  reps: number;
  seed: number;
}
export interface BootResult {
  rating: number[];
  games: number[];
  ratingLo: number[];
  ratingHi: number[];
  rankLo: number[];
  rankHi: number[];
}

export function runBootJob(job: BootJob): BootResult {
  const fit = fitBT(job.items, job.votes);
  const boot = bootstrapBT(job.items, job.votes, { reps: job.reps, seed: job.seed, unit: "rater" });
  return { rating: fit.rating, games: fit.games, ratingLo: boot.ratingLo, ratingHi: boot.ratingHi, rankLo: boot.rankLo, rankHi: boot.rankHi };
}
