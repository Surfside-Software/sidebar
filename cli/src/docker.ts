import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Do not forward application data to a remote daemon selected by an ambient context. */
export const dockerSocket = () => {
  if (process.platform === "win32") return "npipe:////./pipe/docker_engine";
  const desktop = join(homedir(), ".docker", "run", "docker.sock");

  return (
    "unix://" +
    (process.platform === "darwin" && existsSync(desktop) ? desktop : "/var/run/docker.sock")
  );
};
