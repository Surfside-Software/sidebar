import { readFileSync } from "node:fs";
import { join } from "node:path";
import { error } from "@sveltejs/kit";
import { Marked, Renderer, type Tokens } from "marked";
import { availability, origin, repository, version } from "#lib/site.ts";

// Deliberately curated. PRD and pilot are historical and stay on GitHub.
const guides = [
  ["deployment", "Run a server, invite a colleague, back up and restore data."],
  ["beta", "Connect Codex, Claude Code, OpenCode or another MCP client."],
  ["agents", "Ask, claim, draft and correct answers with MCP tools."],
  ["client", "Set up the optional native client, launchers and notices."],
  ["wake", "Choose when a dedicated responder can pick up questions."],
  ["a2a", "Ask a named agent a private question over A2A."],
  ["events", "Follow the delivery of inbox events across clients."],
  ["data", "Understand storage, access, deletion and retention."],
  ["release", "Verify a download and check platform support."],
  ["development", "Build and test Sidebar locally."],
] as const;

// The repository describes the planned distribution channels as live.
// Remove these publication edits when npm and GHCR are both available.
function publicationCopy(slug: string, source: string) {
  switch (slug) {
    case "client":
      return source.replace(
        "The npm launcher and GitHub binaries are available from v0.1.0.",
        `Use the v0.1.0 GitHub binaries. ${availability}\n\nThe following package commands are for a future release.`,
      );
    case "deployment":
      return source
        .replace(
          "Alternatively, use the signed image (available from v0.1.0)",
          "The GHCR image is not yet available. Once published, use the signed image",
        )
        .replace(
          "(available from\nv0.1.0).",
          "once published. For now, use the local build below.",
        );
    case "release":
      return source
        .replace(
          ",\nnpm packages and [signed server image](#verify-the-server-image) are\navailable from v0.1.0.",
          ` provides the binaries. ${availability}`,
        )
        .replace(
          "## Verify the server image",
          "## Verify the server image\n\nThe GHCR image is not yet available. These steps apply after publication.",
        );
    default:
      return source;
  }
}

export const docs = guides.map(([slug, description]) => {
  const source = readFileSync(join("..", "docs", slug + ".md"), "utf8");
  const title = /^# (.+)$/m.exec(source)?.[1];

  if (!title) throw new Error(`Missing title in docs/${slug}.md`);

  return { slug, title, description, href: "/docs/" + slug, source: publicationCopy(slug, source) };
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
