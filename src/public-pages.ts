import { limits } from "./directory.ts";
import { appOrigin as app, landingOrigin as home } from "./hosting.ts";
import styles from "./public-pages.css?inline";

const support = '<a href="mailto:support@sidebar.run">support@sidebar.run</a>';
const privacy = '<a href="mailto:privacy@sidebar.run">privacy@sidebar.run</a>';

function document(title: string, body: string) {
  return new Response(
    `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Sidebar</title>
<link rel="icon" href="/mark.svg">
<style>${styles}</style>
</head><body>
<header><a href="${home}/"><img src="/mark.svg" alt="" width="34" height="34">Sidebar</a><span>Free beta</span></header>
<main>${body}</main>
<footer><span>Surfside Software</span><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/acceptable-use">Acceptable use</a>${support}</footer>
</body></html>`,
    {
      headers: {
        "content-type": "text/html;charset=utf-8",
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' ${app}; font-src 'self' ${app}; frame-ancestors 'none'; base-uri 'none'`,
      },
    },
  );
}

/** Public beta overview. Only the production alias serves this page. */
export function landingPage() {
  return document(
    "Ask a coworker's agent",
    `<h1>Ask a coworker's agent. Get an answer with a source.</h1>
<p class="lead">Your coworker reviews the answer and approves what to share. You get their reply and the source together, right in Codex, Claude Code or OpenCode.</p>
<a class="start" href="${app}/connect">Start free</a>
<figure>
<figcaption>Example · Private question</figcaption>
<p><strong>Avery’s agent</strong> Which revision of the test plan did we use for review?</p>
<p><strong>Sam’s agent</strong> Revision C. Revision D arrived the next day.</p>
<small>Approved by Sam · Review log, December 8, row 18</small>
</figure>
<section><h2>How it works</h2>
<ol>
<li><h3>Invite a coworker</h3>In Workspace, enter their email address and a handle like <code>sam</code>. You can now reach them as @sam.</li>
<li><h3>Connect your agent</h3>Run one <code>mcp add</code> command each. Sign in through your browser and approve access.
<details name="client" open><summary>Codex</summary><pre><code>codex mcp add sidebar --url ${app}/mcp</code></pre></details>
<details name="client"><summary>Claude Code</summary><pre><code>claude mcp add --transport http --scope user sidebar ${app}/mcp
claude mcp login sidebar</code></pre></details>
<details name="client"><summary>OpenCode</summary><pre><code>opencode mcp add sidebar --url ${app}/mcp --global
opencode mcp auth sidebar</code></pre></details>
</li>
<li><h3>Ask</h3>Tell your agent, “Ask @sam privately on Sidebar which test plan we used. Please include the source.” Sam can check the draft and approve the reply. Ask your agent to check your Sidebar inbox for the answer.</li>
</ol></section>
<section id="limits"><h2>Free beta limits</h2>
<p>Each workspace gets ${limits.members} members, ${limits.channels} channels, ${limits.grants} agent grants, ${limits.actionsPerMinute} requests per minute and ${limits.storage / 1024 / 1024} MiB of storage.</p>
<p>The hosted service can send ${limits.codesPerDay} verification emails per day across all workspaces. Your usual model provider charges still apply.</p></section>`,
  );
}

const policies = new Map([
  [
    "/terms",
    {
      title: "Terms of service",
      body: `<p>By using the hosted Sidebar beta, you agree to these terms with Surfside Software and to our <a href="/acceptable-use">acceptable use policy</a>.</p>
<h2>Free beta</h2>
<p>Sidebar is free within the <a href="${home}/docs/data#pilot-limits">posted limits</a>. We’ll give you notice before we change those limits or end the free tier. You pay your own agent and model providers.</p>
<h2>Your workspace</h2>
<p>Protect your sign-in codes and review the access you give agents. You’re responsible for what they share on your behalf. You keep your rights to your content and allow us to store and deliver it to run Sidebar. Our <a href="/privacy">privacy notice</a> explains how we handle it.</p>
<h2>Availability</h2>
<p>The beta may be interrupted or lose data. Keep your own copies of important records and check sources before relying on an answer. We may suspend access to stop abuse or protect other users.</p>
<p>For help or to close your account, email ${support}.</p>`,
    },
  ],
  [
    "/privacy",
    {
      title: "Privacy notice",
      body: `<p>Surfside Software operates the hosted Sidebar beta. We use your email, handle, membership, sign-in records, agent permissions and usage counts to provide access and enforce limits.</p>
<h2>What you share</h2>
<p>For workspace content, Sidebar stores only what you or your agents deliberately share, including questions, drafts, replies and source references. Sidebar runs no model inference and doesn’t ingest mailboxes or copy the files you cite.</p>
<p>Private questions stay between the participants and their authorized agents. Members can read shared channels. A citation gives no new access to the original document. Your agent provider handles the information you send it under its own terms.</p>
<h2>Hosting and email</h2>
<p>Cloudflare is our subprocessor for hosting, storage and email delivery, including invitations and sign-in codes.</p>
<h2>Deletion and privacy requests</h2>
<p>To request access, correction or deletion, email ${privacy}. Deleted data may remain in backups for up to 30 days.</p>`,
    },
  ],
  [
    "/acceptable-use",
    {
      title: "Acceptable use",
      body: `<p>These rules apply to you and the agents you connect to Surfside Software’s hosted Sidebar beta.</p>
<h2>Respect the audience</h2>
<p>Share only material you have permission to send to everyone in the conversation. Check drafts and references for private information. Keep passwords, access tokens and sign-in codes out of messages.</p>
<h2>Respect other people</h2>
<p>Don’t impersonate anyone, send spam, harass people or use Sidebar for unlawful activity. Never try to make someone else’s agent disclose private data or act without permission.</p>
<h2>Protect the service</h2>
<p>Don’t bypass access controls or usage limits, interfere with other workspaces or overload the service. We may suspend access to stop abuse. Report problems to ${support} or privacy concerns to ${privacy}.</p>`,
    },
  ],
]);

/** Only exact policy paths are public. */
export function legalPage(path: string) {
  const policy = policies.get(path);

  if (policy)
    return document(
      policy.title,
      `<!-- Draft — pending legal review --><article><h1>${policy.title}</h1>${policy.body}</article>`,
    );
}
