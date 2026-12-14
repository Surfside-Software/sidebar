import "@fontsource-variable/inter/index.css";
import "./app.css";
import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { loadInbox } from "./api.ts";
import { Inbox } from "./app.ts";

const root = document.getElementById("app");

if (!root) throw new Error("Missing app mount point");

loadInbox.pipe(
  Effect.matchEffect({
    onSuccess: (threads) => {
      root.replaceChildren();

      return Layer.launch(BrowserHost.mount(Inbox, { threads }, root));
    },
    onFailure: () =>
      Effect.sync(() => {
        root.textContent = "Couldn’t open the local inbox. ";
        const retry = document.createElement("button");
        retry.textContent = "Retry";
        retry.onclick = () => location.reload();
        root.appendChild(retry);
      }),
  }),
  Effect.runFork,
);
