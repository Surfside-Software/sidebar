<script lang="ts">
  let { data } = $props();
</script>

<svelte:head>
  <title>{data.title} — Sidebar</title>
  <meta name="description" content={data.description} />
  <meta property="og:title" content={data.title} />
  <meta property="og:description" content={data.description} />
</svelte:head>

{#snippet outline()}
  <nav aria-label="On this page">
    {#each data.headings as heading (heading.id)}
      <a href="#{heading.id}">{heading.title}</a>
    {/each}
  </nav>
{/snippet}

<div class="guide">
  <aside>
    <a href="/docs">All guides</a>
    <details>
      <summary>On this page</summary>
      {@render outline()}
    </details>
    <div class="desktop">
      <strong>On this page</strong>
      {@render outline()}
    </div>
    <a href="{data.href}.md" data-sveltekit-reload>Raw Markdown</a>
  </aside>
  <article>
    <!-- Only the repository's Markdown is rendered, at build time. -->
    {@html data.html}
  </article>
</div>

<style>
  .guide {
    display: grid;
    grid-template-columns: minmax(12rem, 16rem) minmax(0, 65ch);
    gap: clamp(2rem, 6vw, 6rem);
    max-width: 66rem;
    margin: clamp(2rem, 4vw, 4rem) auto;
    align-items: start;
  }
  aside {
    position: sticky;
    top: 1.5rem;
    max-height: calc(100dvh - 3rem);
    overflow: auto;
    padding: 0.5rem;
    margin: -0.5rem;
    font-size: 0.9375rem;
  }
  aside a,
  summary {
    min-height: 2.75rem;
    line-height: 1.45;
    padding: 0.75rem 0;
  }
  aside a {
    display: block;
  }
  details {
    display: none;
  }
  .desktop {
    border-block: 1px solid var(--line);
    padding: 1.5rem 0;
    margin: 0.5rem 0;
  }
  strong {
    display: block;
    margin-bottom: 0.5rem;
    font-weight: 600;
  }
  nav a {
    color: var(--muted);
    text-decoration: none;
    padding: 0.5rem 0;
    min-height: 2rem;
  }
  nav a:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  article {
    line-height: 1.7;
  }
  article :global(h1) {
    font-size: clamp(2rem, 3.5vw, 2.75rem);
    margin-bottom: 1.5rem;
  }
  article :global(h2) {
    font-size: clamp(1.5rem, 2.5vw, 2rem);
    margin: 3rem 0 1rem;
  }
  article :global(h3) {
    margin: 2rem 0 1rem;
  }
  article :global(p),
  article :global(ol),
  article :global(ul) {
    margin: 1rem 0;
  }
  article :global(ol),
  article :global(ul) {
    padding-left: 1.5rem;
  }
  article :global(li + li) {
    margin-top: 0.5rem;
  }
  article :global(:target) {
    text-decoration: underline var(--accent) 2px;
    text-underline-offset: 0.2em;
  }
  article :global(:not(pre) > code) {
    background: var(--wash);
    padding: 0.125rem 0.25rem;
  }
  article :global(.table-scroll) {
    overflow: auto;
  }
  article :global(table) {
    border-collapse: collapse;
    text-align: left;
    line-height: 1.5;
    font-size: 0.9375rem;
    width: 100%;
  }
  article :global(td),
  article :global(th) {
    padding: 0.75rem;
    vertical-align: top;
    border-bottom: 1px solid var(--line);
    min-width: 9rem;
    overflow-wrap: break-word;
  }
  article :global(th) {
    background: var(--wash);
    font-weight: 600;
  }
  @media (max-width: 52rem) {
    .guide {
      /* A font-dependent max-width can cancel scroll anchoring when the web font loads. */
      grid-template-columns: minmax(0, 65ch);
      margin: 1rem auto 3rem;
      max-width: max-content;
      gap: 2rem;
    }
    aside {
      display: grid;
      grid-template-columns: auto auto;
      justify-content: space-between;
      position: static;
      max-height: none;
      border-block: 1px solid var(--line);
      margin: 0;
      padding: 0;
      overflow: visible;
    }
    details {
      display: block;
      grid-row: 2;
      grid-column: 1 / -1;
    }
    summary {
      color: var(--ink);
      font-weight: 600;
    }
    .desktop {
      display: none;
    }
    nav a {
      padding: 0.75rem 0;
    }
  }
  @media print {
    .guide {
      display: block;
    }
    aside {
      display: none;
    }
  }
  @media print and (max-width: 52rem) {
    .guide {
      max-width: 65ch;
    }
  }
</style>
