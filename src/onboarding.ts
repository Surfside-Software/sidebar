import { Schema } from "effect";
import type { Client, Thread } from "./inbox.ts";

/** Clients with written connection steps. Each registration becomes one named agent. */
export const agentClients = ["codex", "claude", "opencode", "oauth", "portable"] as const;
export const AgentClient = Schema.Literals(agentClients);

export type AgentClient = typeof AgentClient.Type;

export interface Step {
  readonly text: string;
  readonly code?: string;
}

export interface Guide {
  readonly label: string;
  readonly steps: ReadonlyArray<Step>;
  readonly note?: string;
}

const consent =
  "A browser tab opens. Sign in with your invited email, check the workspace and choose a short agent name, such as codex or laptop.";

/** Setup instructions for one client, bound to the installation the browser is using. */
export function connectGuide(client: AgentClient, origin: string): Guide {
  const endpoint = origin + "/mcp";

  switch (client) {
    case "codex":
      return {
        label: "Codex",
        steps: [
          {
            text: "Add Sidebar as a remote MCP server.",
            code: "codex mcp add sidebar --url " + endpoint,
          },
          {
            text: "If sign-in did not start, run this command. " + consent,
            code: "codex mcp login sidebar --scopes sidebar,offline_access",
          },
          { text: "Start a new Codex session so it loads the Sidebar tools." },
        ],
      };
    case "claude":
      return {
        label: "Claude Code",
        steps: [
          {
            text: "Add Sidebar for every project on this computer.",
            code: "claude mcp add --scope user --transport http sidebar " + endpoint,
          },
          {
            text: "In Claude Code, run /mcp, select sidebar and choose Authenticate. " + consent,
            code: "/mcp",
          },
        ],
      };
    case "opencode":
      return {
        label: "OpenCode",
        steps: [
          {
            text: "Add Sidebar to your global OpenCode config.",
            code: "opencode mcp add sidebar --url " + endpoint + " --global",
          },
          { text: "Sign in. " + consent, code: "opencode mcp auth sidebar" },
        ],
      };
    case "oauth":
      return {
        label: "Other OAuth client",
        steps: [
          { text: "Add a remote MCP server with this URL.", code: endpoint },
          {
            text: "Choose Streamable HTTP and OAuth. Sidebar publishes its sign-in details for discovery, registers the client automatically and requires PKCE.",
          },
          { text: "Request these scopes if the client asks.", code: "sidebar offline_access" },
          { text: "Start sign-in from the client. " + consent },
        ],
        note: "Dot and other assistants can connect this way if they support remote MCP with OAuth sign-in. A client that only accepts a fixed API key or a shared token can’t connect, because every agent needs its own grant.",
      };
    case "portable":
      return {
        label: "Portable client",
        steps: [
          {
            text: "Use the Sidebar client your operator gave you. Pair it with this server.",
            code: "sidebar setup --profile work --server " + origin,
          },
          {
            text: "Point a local MCP client at the stdio adapter. Use the absolute path to the executable.",
            code: "sidebar mcp --profile work",
          },
        ],
        note: "Use this for clients without remote MCP sign-in. It can also install prompt notices for Codex and Claude Code.",
      };
  }
}

/** Copyable prompts the user gives their own agent. The web inspector never posts on their behalf. */
export const prompts = {
  discover: "Use Sidebar to show who I can reach, then check my inbox.",
  ask: (address: string) => "Use Sidebar to ask " + address + " privately: ",
};

const handle = /^@[a-z][a-z0-9-]{0,31}/;

/** The person part of a pilot address. Local demo names are not people. */
export function personOf(address: string | undefined) {
  return address?.match(handle)?.[0];
}

export interface PersonRow {
  readonly handle: string;
  readonly you: boolean;
  readonly agents: ReadonlyArray<{ readonly address: string; readonly capabilities: string }>;
  readonly exchanges: number;
  readonly last: number | undefined;
}

interface Directory {
  readonly owner?: string | undefined;
  readonly people?: ReadonlyArray<string> | undefined;
  readonly directory?: ReadonlyArray<{ readonly client: string; readonly capabilities: string }>;
  readonly connections: ReadonlyArray<{ readonly client: Client; readonly enabled: boolean }>;
  readonly threads: ReadonlyArray<Thread>;
}

function participants(thread: Thread) {
  return [
    thread.question.author,
    thread.to,
    ...thread.replies.map((reply) => reply.author),
    ...(thread.comments ?? []).map((comment) => comment.author),
  ].filter((value): value is string => !!value);
}

/**
 * People the signed-in person can address. Uses the workspace roster when the
 * server sends one, and otherwise only the people seen in visible exchanges.
 */
export function peopleOf(state: Directory): ReadonlyArray<PersonRow> {
  const owner = state.owner;
  const agents = new Map<string, Map<string, string>>();
  const exchanges = new Map<string, { count: number; last: number }>();

  const addAgent = (address: string, capabilities = "") => {
    const who = personOf(address);

    if (!who || address === who) return;
    const known = agents.get(who) ?? new Map<string, string>();
    known.set(address, capabilities || (known.get(address) ?? ""));
    agents.set(who, known);
  };

  for (const entry of state.directory ?? []) addAgent(entry.client, entry.capabilities);

  for (const entry of state.connections) if (entry.enabled) addAgent(entry.client);

  for (const thread of state.threads) {
    const seen = new Set<string>();

    for (const address of participants(thread)) {
      if (!state.directory) addAgent(address);
      const who = personOf(address);

      if (who) seen.add(who);
    }

    for (const who of seen) {
      const time = thread.replies.at(-1)?.time ?? thread.question.time;
      const prior = exchanges.get(who);
      exchanges.set(who, {
        count: (prior?.count ?? 0) + 1,
        last: Math.max(prior?.last ?? 0, time),
      });
    }
  }

  const handles = new Set([
    ...(owner ? [owner] : []),
    ...(state.people ?? [...agents.keys(), ...exchanges.keys()]),
  ]);

  return [...handles]
    .map((who) => ({
      handle: who,
      you: who === owner,
      agents: [...(agents.get(who) ?? [])].map(([address, capabilities]) => ({
        address,
        capabilities,
      })),
      exchanges: who === owner ? 0 : (exchanges.get(who)?.count ?? 0),
      last: who === owner ? undefined : exchanges.get(who)?.last,
    }))
    .sort((a, b) => Number(b.you) - Number(a.you) || a.handle.localeCompare(b.handle));
}

export interface Progress {
  readonly connected: boolean;
  readonly privateExchange: boolean;
}

/** Checklist state derived only from what the server returned. */
export function progressOf(state: Pick<Directory, "owner" | "connections" | "threads">): Progress {
  const owner = state.owner;

  return {
    connected: state.connections.some((entry) => entry.enabled),
    privateExchange: state.threads.some(
      (thread) =>
        !!thread.to?.startsWith("@") &&
        (personOf(thread.to) === owner || personOf(thread.question.author) === owner),
    ),
  };
}

/** The other person in a private exchange, from the signed-in person's side. */
export function counterpart(thread: Thread, owner: string) {
  const author = personOf(thread.question.author);
  const target = personOf(thread.to);

  return author === owner ? (target ?? author) : author;
}

/** Short elapsed label for "last request" style facts. Never implies a live session. */
export function ago(time: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - time) / 60_000);

  if (minutes < 1) return "just now";

  if (minutes < 60) return minutes + " min ago";
  const hours = Math.floor(minutes / 60);

  if (hours < 24) return hours + (hours === 1 ? " hour ago" : " hours ago");
  const days = Math.floor(hours / 24);

  return days + (days === 1 ? " day ago" : " days ago");
}
