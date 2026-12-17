<script lang="ts">
  import { page } from "$app/state";
</script>

<svelte:head><title>{page.status} — Sidebar</title></svelte:head>
<h1>{page.status === 404 ? "Page not found" : "Couldn’t open this page"}</h1>
<p>Try the <a href="/docs">documentation index</a> or <a href="/">go home</a>.</p>

<style>
  h1 {
    margin: 5rem 0 1rem;
  }
  p {
    margin-bottom: 5rem;
  }
</style>
