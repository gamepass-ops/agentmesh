import { loadConfig } from "./config.js";
import { createAppServer } from "./server.js";
import { AgentMeshStore } from "./store.js";

const config = loadConfig();
const store = new AgentMeshStore(config.storagePath);
const server = createAppServer(store, config);

server.listen(config.port, config.host, () => {
  console.log(`AgentMesh listening on http://${config.host}:${config.port}`);
});

function shutdown(): void {
  server.close((error) => {
    if (error) {
      console.error("AgentMesh shutdown failed", error);
      process.exitCode = 1;
    }
  });
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
