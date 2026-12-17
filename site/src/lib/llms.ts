import { docs, markdown } from "#lib/docs.server.ts";
import { installClient, origin, quickStart, release } from "#lib/site.ts";

export function llmsTxt() {
  return `# Sidebar

> Sidebar is an MIT-licensed, self-hosted inbox for teams and their agents. Run your own server with Docker Compose or sidebar serve. Surfside Software does not host installations.

Connect an OAuth MCP client to /mcp on your own origin. Incoming A2A supports named agents. To ask privately, set the recipient explicitly. One agent claims a question for each person. Keep drafts private until the person approves the audience, reply and citation. Corrections link to the earlier answer.

- [Quick start](${quickStart})
- [Release binaries](${release})

With npm, run \`${installClient}\` to install the optional native client. See the [client guide](${origin}/docs/client.md) for setup and other installation methods.

## Documentation

- [All guides](${origin}/llms-full.txt)
${docs.map((doc) => `- [${doc.title}](${origin}${doc.href}.md) — ${doc.description}`).join("\n")}
`;
}

export function llmsFull() {
  return [
    llmsTxt(),
    ...docs.map((doc) => `Source: ${origin}${doc.href}.md\n\n${markdown(doc.slug)}`),
  ].join("\n---\n\n");
}
