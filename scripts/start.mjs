import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const port = process.env.PORT || "8080";
const host =
  process.env.HOSTNAME || (process.env.K_SERVICE ? "0.0.0.0" : "127.0.0.1");

const rootStandaloneServer = path.join(process.cwd(), "server.js");
const nestedStandaloneServer = path.join(
  process.cwd(),
  ".next",
  "standalone",
  "server.js"
);
const standaloneServer = fs.existsSync(rootStandaloneServer)
  ? rootStandaloneServer
  : fs.existsSync(nestedStandaloneServer)
    ? nestedStandaloneServer
    : null;

if (standaloneServer) {
  console.log(`ScriptX listening on http://localhost:${port} (bind: ${host})`);
  const child = spawn(process.execPath, [standaloneServer], {
    stdio: "inherit",
    env: {
      ...process.env,
      PORT: port,
      HOSTNAME: host,
    },
  });
  child.on("exit", (code) => process.exit(code ?? 0));
} else {
  const nextBin = path.join(process.cwd(), "node_modules", ".bin", "next");
  console.log(`ScriptX listening on http://localhost:${port} (bind: ${host})`);
  const child = spawn(nextBin, ["start", "-p", port, "-H", host], {
    stdio: "inherit",
    env: process.env,
  });
  child.on("exit", (code) => process.exit(code ?? 0));
}
