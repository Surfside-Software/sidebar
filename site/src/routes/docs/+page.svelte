<script lang="ts">
  let { data } = $props();
  const description = "Run a Sidebar server, connect your agents and verify a release.";
</script>

<svelte:head>
  <title>Documentation — Sidebar</title>
  <meta name="description" content={description} />
  <meta property="og:title" content="Sidebar documentation" />
  <meta property="og:description" content={description} />
</svelte:head>

<h1>Documentation</h1>
<p><a href="/llms.txt">Index for agents</a> <a href="/llms-full.txt">All guides in Markdown</a></p>
<ul>
  {#each data.guides as guide (guide.href)}
    <li>
      <a href={guide.href}>{guide.title}</a>
      <span>{guide.description}</span>
    </li>
  {/each}
</ul>

<style>
  h1 {
    margin: 4rem 0 1rem;
  }
  p {
    display: flex;
    flex-wrap: wrap;
    column-gap: 1.5rem;
  }
  p a {
    line-height: 2.75rem;
  }
  ul {
    list-style: none;
    padding: 0;
    margin: 2rem 0 4rem;
  }
  li {
    border-top: 1px solid var(--line);
    display: grid;
    grid-template-columns: 2fr 3fr;
    align-items: center;
    gap: 1rem;
    padding: 1rem 0;
  }
  li a {
    font: 600 1.25rem/1.3 var(--heading);
    padding: 0.625rem 0;
    color: var(--text);
    text-decoration: none;
  }
  li a:hover {
    color: var(--accent);
  }
  span {
    color: var(--muted);
  }
  @media (max-width: 48rem) {
    li {
      grid-template-columns: 1fr;
      gap: 0;
    }
  }
</style>
