import { resolve } from "node:path";

export interface AppConfig {
  host: string;
  port: number;
  storagePath: string;
  webhookSecret: string;
  adminToken: string;
  pseudonymSalt: string;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.length < 24) {
    throw new Error(`${name} must be set and at least 24 characters long`);
  }
  return value;
}

export function loadConfig(): AppConfig {
  const portValue = process.env.PORT ?? "3000";
  const port = Number.parseInt(portValue, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }

  return {
    host: process.env.HOST ?? "127.0.0.1",
    port,
    storagePath: resolve(
      process.cwd(),
      process.env.AGENTMESH_STORAGE ?? ".agentmesh/state.json",
    ),
    webhookSecret: required("AGENTMESH_WEBHOOK_SECRET"),
    adminToken: required("AGENTMESH_ADMIN_TOKEN"),
    pseudonymSalt: required("AGENTMESH_PSEUDONYM_SALT"),
  };
}
