import { fileURLToPath } from "node:url";
import { profileFile } from "./grant.ts";

// Only source launchers have a demo workspace or a default origin.
const test = process.argv.includes("--test-workspace");
export const developmentOrigin = test ? "http://127.0.0.1:4173" : "http://127.0.0.1:5173";

const directory = fileURLToPath(
  new URL(test ? "../.local/test-grants/" : "../.local/grants/", import.meta.url),
);

export const developmentGrant = (name: string | undefined) => profileFile(directory, name);
