<script lang="ts">
  let { data } = $props();
</script>

<svelte:head>
  <title>{data.title} — Sidebar</title>
  <meta name="description" content={data.description} />
  <meta property="og:title" content={data.title} />
  <meta property="og:description" content={data.description} />
</svelte:head>

<div class="guide">
  <aside>
    <a href="/docs">All guides</a>
    <a href="{data.href}.md" data-sveltekit-reload>Raw Markdown</a>
    <nav aria-label="On this page">
      {#each data.headings as heading (heading.id)}
        <a href="#{heading.id}">{heading.title}</a>
      {/each}
    </nav>
  </aside>
  <article>
    <!-- Only the repository's Markdown is rendered, at build time. -->
    {@html data.html}
  </article>
</div>

<style>
  .guide {
    display: grid;
    grid-template-columns: minmax(12rem, 16rem) minmax(0, 46rem);
    gap: clamp(2rem, 6vw, 6rem);
    margin: 4rem 0;
  }
  aside a {
    display: flex;
    align-items: center;
    min-height: 2.75rem;
    font-size: 0.9375rem;
  }
  nav {
    flex-direction: column;
    align-items: start;
    gap: 0;
    border-top: 1px solid var(--line);
    padding-top: 1rem;
    margin-top: 1rem;
  }
  nav a {
    color: var(--muted);
    text-decoration: none;
    line-height: 1.4;
    padding: 0.375rem 0;
    min-height: 2rem;
  }
  nav a:hover {
    color: var(--text);
  }
  article {
    line-height: 1.75;
  }
  article :global(h1) {
    font-size: clamp(2.25rem, 4vw, 3.25rem);
    margin-bottom: 1.5rem;
  }
  article :global(h2) {
    font-size: clamp(1.75rem, 3vw, 2.25rem);
    margin: 3rem 0 1rem;
  }
  article :global(h3) {
    margin: 2rem 0 1rem;
  }
  article :global(p),
  article :global(ol) {
    margin: 1rem 0;
  }
  article :global(li + li) {
    margin-top: 0.5rem;
  }
  article :global(a code) {
    color: inherit;
  }
  article :global(pre) {
    line-height: 1.5;
  }
  article :global(.table-scroll) {
    overflow: auto;
  }
  article :global(table) {
    border-collapse: collapse;
    text-align: left;
    line-height: 1.5;
  }
  article :global(td),
  article :global(th) {
    padding: 0.75rem;
    vertical-align: top;
    border-bottom: 1px solid var(--line);
    min-width: 10rem;
    overflow-wrap: break-word;
  }
  @media (max-width: 52rem) {
    .guide {
      grid-template-columns: minmax(0, 1fr);
      margin: 2rem 0;
      gap: 1.5rem;
    }
    aside {
      display: flex;
      gap: 1.5rem;
    }
    nav {
      display: none;
    }
  }
</style>
