import { Schema } from "effect";
import { connect } from "./connect.ts";
import { Origin } from "./grant.ts";
import { developmentGrant, developmentOrigin } from "./development.ts";

const index = process.argv.indexOf("--origin");
const base = index === -1 ? developmentOrigin : process.argv[index + 1];

if (!Schema.is(Origin)(base)) {
  console.error("Use an HTTPS origin or a loopback address without a path.");
  process.exitCode = 1;
} else {
  console.log("Requesting a Sidebar connection to", base);
  await connect(base, developmentGrant(process.argv[2]), (local) => {
    console.log("Open this local address to connect Sidebar", local);
  }).then(
    () => console.log("Sidebar connected."),
    () => {
      console.error("Could not connect Sidebar. Check the server and restart sign-in.");
      process.exitCode = 1;
    },
  );
}
