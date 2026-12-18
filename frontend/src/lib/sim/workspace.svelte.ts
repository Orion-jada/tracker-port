/** The Simulation workspace's single open document, created on first use. */
import { workspace } from "../state/store.svelte";
import { getSimHost } from "./host";
import { getCatalog, setCatalog } from "./models";
import { SimDocument } from "./simDoc.svelte";

let doc: SimDocument | null = null;

export function getSimDoc(): SimDocument {
  if (!doc) {
    doc = new SimDocument((kind, text) => workspace.notify(kind, text));
    void doc.loadCatalog();
  }
  return doc;
}

let catalogLoad: Promise<void> | null = null;

/** Load the model catalog once (Compare needs it without opening the Simulation workspace). */
export function ensureCatalog(): Promise<void> {
  if (getCatalog()) return Promise.resolve();
  catalogLoad ??= getSimHost()
    .invoke("sim_catalog", {})
    .then((c) => setCatalog(c))
    .catch(() => {
      catalogLoad = null;
    });
  return catalogLoad;
}
