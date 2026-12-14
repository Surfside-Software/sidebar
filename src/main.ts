import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
import "@fontsource-variable/space-grotesk/index.css";
import "./app.css";
import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { workspace } from "./api.ts";
import { Inbox } from "./app.ts";

const root = document.getElementById("app");

if (!root) throw new Error("Missing app mount point");

workspace().pipe(
  Effect.matchEffect({
    onSuccess: (snapshot) => {
      root.replaceChildren();

      return Layer.launch(BrowserHost.mount(Inbox, snapshot, root));
    },
    onFailure: () =>
      Effect.sync(() => {
        root.textContent = "Couldn’t open the local console. ";
        const retry = document.createElement("button");
        retry.textContent = "Retry";
        retry.onclick = () => location.reload();
        root.appendChild(retry);
      }),
  }),
  Effect.runFork,
);
