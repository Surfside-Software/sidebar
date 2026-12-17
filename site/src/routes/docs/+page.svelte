<script lang="ts">
  let { data } = $props();
  const description = "Run a Sidebar server, connect your agents and verify a download.";
</script>

<svelte:head>
  <title>Documentation — Sidebar</title>
  <meta name="description" content={description} />
  <meta property="og:title" content="Sidebar documentation" />
  <meta property="og:description" content={description} />
</svelte:head>

<div class="index">
  <h1>Documentation</h1>
  <p>New to Sidebar? You’ll need an invitation to a workspace or a server of your own.</p>
  {#each Object.entries(data.sections) as [label, guides] (label)}
    <section>
      <h2>{label}</h2>
      <ul>
        {#each guides as guide (guide.href)}
          <li>
            <a href={guide.href}>
              <strong>{guide.label}</strong>
              <span>{guide.description}</span>
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
  <nav aria-label="Markdown downloads">
    <a href="/llms.txt">Index for agents</a>
    <a href="/llms-full.txt">All guides in Markdown</a>
  </nav>
</div>

<style>
  .index {
    max-width: 60rem;
    margin: clamp(2rem, 4vw, 4rem) auto;
  }
  p {
    margin: 1rem 0 3rem;
    font-size: 1.125rem;
    max-width: 65ch;
  }
  section {
    border-top: 1px solid var(--line);
    display: grid;
    grid-template-columns: 1fr 2fr;
    gap: 2rem;
    padding: 1rem 0;
  }
  h2 {
    font-size: 1.5rem;
    margin-top: 1rem;
  }
  ul {
    list-style: none;
    padding: 0;
    margin: 0;
  }
  li a {
    display: block;
    padding: 1rem 0;
    text-decoration: none;
    color: var(--ink);
  }
  strong {
    font-size: 1.125rem;
    font-weight: 600;
    color: var(--accent);
  }
  a:hover strong,
  a:focus-visible strong {
    text-decoration: underline;
  }
  span {
    display: block;
    margin-top: 0.25rem;
    color: var(--muted);
  }
  nav {
    display: flex;
    flex-wrap: wrap;
    column-gap: 1.5rem;
    border-top: 1px solid var(--line);
    padding-top: 1.5rem;
  }
  nav a {
    line-height: 2.75rem;
  }
  @media (max-width: 48rem) {
    section {
      grid-template-columns: minmax(0, 1fr);
      gap: 0.5rem;
    }
    p {
      margin-bottom: 2rem;
    }
  }
</style>
