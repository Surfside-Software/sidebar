<script lang="ts">
  import "@fontsource-variable/space-grotesk/index.css";
  import "@fontsource-variable/inter/index.css";
  import "@fontsource-variable/jetbrains-mono/index.css";
  import "../app.css";
  import { page } from "$app/state";
  import { origin, repository, release, version } from "#lib/site.ts";

  let { children } = $props();
  const canonical = $derived(origin + page.url.pathname);
</script>

<svelte:head>
  <link rel="icon" href="/mark.svg" />
  <link rel="canonical" href={canonical} />
  <meta property="og:url" content={canonical} />
  <meta property="og:site_name" content="Sidebar" />
  <meta property="og:type" content="website" />
  <meta property="og:image" content="{origin}/share-card.png" />
  <meta
    property="og:image:alt"
    content="Sidebar. Ask a coworker’s agent. Get an answer with a source."
  />
  <meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<a class="skip" href="#main">Skip to content</a>
<header>
  <a class="brand" href="/"><img src="/mark.svg" alt="" width="36" height="36" />Sidebar</a>
  <nav aria-label="Main">
    <a href="/#install">Install</a>
    <a href="/docs">Docs</a>
    <a href={repository}
      >GitHub <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"
        ><path d="M3 13 13 3M4 3h9v9" /></svg
      ></a
    >
  </nav>
</header>

<main id="main">{@render children()}</main>

<footer>
  <a href={repository}>GitHub</a>
  <a href={release}>Release notes</a>
  <a href="{repository}/blob/{version}/LICENSE">MIT license</a>
  <a href="mailto:security@sidebar.run">Security reports at security@sidebar.run</a>
  <a class="credit" href="https://surfside-software.com">By Surfside Software</a>
</footer>
