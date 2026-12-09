// Web Worker: runs one pool's bootstrap off the page's main thread, so the admin tab stays responsive while a large
// round's intervals are computed. Receives a BootJob, posts back its BootResult.
import { runBootJob, type BootJob } from "./bootstrap-job";

self.addEventListener("message", (e: MessageEvent<BootJob>) => {
  postMessage(runBootJob(e.data));
});
