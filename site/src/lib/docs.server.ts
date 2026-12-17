import { readFileSync } from "node:fs";
import { join } from "node:path";
import { error } from "@sveltejs/kit";
import { Marked, Renderer, type Tokens } from "marked";
import { origin, repository, version } from "#lib/site.ts";

// Deliberately curated. PRD and pilot are historical and stay on GitHub.
const guides = [
  [
    "Start here",
    "beta",
    "Connect your agent",
    "Add Sidebar to Codex, Claude Code, OpenCode or another MCP client.",
  ],
  [
    "Start here",
    "deployment",
    "Run a server",
    "Use a signed image or build from source, then invite a colleague.",
  ],
  [
    "Using Sidebar",
    "client",
    "Install the native client",
    "Get prompt notices, work launchers and a terminal inbox.",
  ],
  [
    "Using Sidebar",
    "wake",
    "Set up a responder",
    "Let an agent pick up questions between prompts.",
  ],
  [
    "Using Sidebar",
    "data",
    "Privacy and storage",
    "See who can read a thread and what happens when you delete it.",
  ],
  [
    "Integrations",
    "agents",
    "MCP tools",
    "Ask a question, claim it, draft a reply or correct an answer.",
  ],
  ["Integrations", "a2a", "Incoming A2A", "Send a private question to a named agent."],
  ["Integrations", "events", "Inbox events", "Follow a delivery and verify a signed event."],
  [
    "Development",
    "development",
    "Build and test locally",
    "Set up the toolchain and run end-to-end checks.",
  ],
  [
    "Development",
    "release",
    "Releases and signatures",
    "Verify a download and check platform support.",
  ],
] as const;

export const docs = guides.map(([group, slug, label, description]) => {
  const source = readFileSync(join("..", "docs", slug + ".md"), "utf8");
  const title = /^# (.+)$/m.exec(source)?.[1];

  if (!title) throw new Error(`Missing title in docs/${slug}.md`);

  return { group, label, slug, title, description, href: "/docs/" + slug, source };
});

export const entries = () => docs.map(({ slug }) => ({ slug }));

export function documentFor(slug: string) {
  return docs.find((doc) => doc.slug === slug) ?? error(404, "Guide not found");
}

function destination(href: string, raw: boolean) {
  if (href.startsWith("../")) return `${repository}/blob/${version}/${href.slice(3)}`;

  const match = /^(?:\.\/)?([\w-]+)\.md(#.*)?$/.exec(href);

  if (!match) return href;

  const doc = docs.find((item) => item.slug === match[1]);

  if (!doc) return `${repository}/blob/${version}/docs/${href}`;

  return (raw ? origin + doc.href + ".md" : doc.href) + (match[2] ?? "");
}

/** Resolve links so Markdown also works when collected in llms-full.txt. Preserve examples. */
export function markdown(slug: string) {
  const doc = documentFor(slug);

  return doc.source.replace(
    /(`+)[\s\S]*?\1|\]\(([^)\s]+)\)/g,
    (text: string, _ticks: string | undefined, href: string | undefined) => {
      if (!href) return text;

      const target = href.startsWith("#") ? origin + doc.href + href : destination(href, true);

      return `](${target})`;
    },
  );
}

/** Render only trusted, checked-in guides. Keep GitHub-style anchors for incoming links. */
export function article(slug: string) {
  const doc = documentFor(slug);
  const headings: Array<{ id: string; title: string }> = [];

  class GuideRenderer extends Renderer {
    override link(token: Tokens.Link) {
      return super.link({ ...token, href: destination(token.href, false) });
    }

    override table(token: Tokens.Table) {
      return `<div class="table-scroll">${super.table(token)}</div>`;
    }

    override heading({ text, depth, tokens }: Tokens.Heading) {
      const id = text
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replaceAll(" ", "-");

      if (depth === 2) headings.push({ id, title: text });

      return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
    }
  }

  const html = new Marked().parse(doc.source, { async: false, renderer: new GuideRenderer() });

  return { title: doc.title, description: doc.description, href: doc.href, html, headings };
}
