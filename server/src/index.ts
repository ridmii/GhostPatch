import { buildServer } from "./app.js";
import { Store } from "./store.js";

const port = Number(process.env.PORT ?? 3000);
const store = new Store(process.env.GHOSTPATCH_DB ?? "ghostpatch.sqlite");

await buildServer(store).listen({ port, host: "0.0.0.0" });
console.log(`ghostpatch server listening on http://localhost:${port}`);
