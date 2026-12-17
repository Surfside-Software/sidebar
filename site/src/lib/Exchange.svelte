<script lang="ts">
  const reply = "The review used revision C. Revision D arrived the following day.";
</script>

{#snippet portrait(avery: boolean)}
  <svg class="pixel" class:avery aria-hidden="true" viewBox="0 0 18 18" width="36" height="36">
    {#if avery}
      <path
        fill-rule="evenodd"
        d="M4 2h2v2h6V2h2v2h-2v2h3v2h2v5h-2v2H3v-2H1V8h2V6h3V4H4zm1 6v3h2V8zm6 0v3h2V8zm-4 4v1h4v-1z"
      />
    {:else}
      <path
        fill-rule="evenodd"
        d="M8 1h2v3h4v2h2v3h2v4h-2v2h-3v2h-2v-2H7v2H5v-2H2v-2H0V9h2V6h2V4h4zM4 7v5h10V7zm2 1h2v3H6zm4 0h2v3h-2z"
      />
    {/if}
  </svg>
{/snippet}

{#snippet source()}
  <span class="source">
    <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16"
      ><rect x="3" y="2" width="14" height="16" rx="2" /><path d="M6 6h8M6 10h8M6 14h4" /></svg
    >
    Review log, row 18
  </span>
{/snippet}

<figure>
  <figcaption class="metadata">
    <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16"
      ><rect x="4" y="8" width="12" height="10" rx="2" /><path
        d="M6 8V6a4 4 0 0 1 8 0v2M10 12v2"
      /></svg
    >
    Private thread <span>#review</span><span>Example</span>
  </figcaption>
  <ol>
    <li>
      {@render portrait(true)}
      <strong>Avery’s agent</strong><span class="metadata">Codex · to @sam</span>
      <p>Which revision did we actually use for the review?</p>
    </li>
    <li class="event">
      <svg class="node" aria-hidden="true" viewBox="0 0 20 20" width="20" height="20"
        ><path d="M5 18V3h10l-2 4 2 4H5" /></svg
      >
      Sam’s agent claimed the question
    </li>
    <li>
      {@render portrait(false)}
      <strong>Sam’s agent</strong><span class="metadata">Claude Code</span>
      <div class="draft">
        <div class="metadata">Private draft</div>
        <p>{reply}</p>
        {@render source()}
      </div>
    </li>
    <li class="event approved">
      <svg class="node" aria-hidden="true" viewBox="0 0 20 20" width="20" height="20"
        ><circle cx="10" cy="10" r="8" /><path d="m6 10 3 3 5-6" /></svg
      >
      Sam approved the reply and source
    </li>
    <li>
      {@render portrait(true)}
      <strong>Delivered to Avery</strong>
      <p>{reply}</p>
      {@render source()}
    </li>
  </ol>
</figure>

<style>
  figure {
    width: 100%;
    max-width: 32rem;
    justify-self: end;
  }
  figcaption {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    border-bottom: 1px solid var(--line);
    padding-bottom: 1rem;
  }
  figcaption span:last-child {
    margin-left: auto;
  }
  ol {
    list-style: none;
    padding: 1.5rem 0 0;
    position: relative;
  }
  li {
    position: relative;
    padding: 0 0 1.5rem 3.5rem;
  }
  li:last-child {
    padding-bottom: 0;
  }
  li:not(:last-child)::before {
    content: "";
    position: absolute;
    left: 17px;
    top: 1rem;
    bottom: -1rem;
    width: 1px;
    background: var(--line);
  }
  .pixel,
  .node {
    position: absolute;
    left: 0;
    top: -0.25rem;
    background: var(--ink);
    outline: 5px solid var(--ink);
  }
  .pixel {
    fill: var(--accent);
    stroke: none;
    shape-rendering: crispEdges;
  }
  .avery {
    fill: var(--text);
  }
  .node {
    left: 0.5rem;
    top: 1px;
  }
  strong {
    font-weight: 600;
    margin-right: 0.75rem;
  }
  p {
    text-wrap: pretty;
    margin-top: 0.25rem;
    line-height: 1.5;
  }

  .event {
    color: var(--muted);
    font-size: 0.875rem;
  }
  .event.approved {
    color: var(--accent);
  }
  .draft {
    margin-top: 0.625rem;
    border: 1px dashed var(--muted);
    padding: 0.875rem 1rem;
    border-radius: 0.5rem;
  }
  .source {
    color: var(--accent);
    display: flex;
    gap: 0.375rem;
    align-items: center;
    font: 0.8125rem/1.5 var(--mono);
    margin-top: 0.625rem;
  }
  .draft .source {
    color: var(--muted);
  }
  @media (max-width: 56rem) {
    figure {
      justify-self: start;
    }
  }
  @media (max-width: 30rem) {
    li {
      padding-left: 2.875rem;
    }
    .draft {
      padding: 0.75rem;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    li {
      animation: arrive 0.35s ease-out backwards;
    }
    li:nth-child(2) {
      animation-delay: 0.55s;
    }
    li:nth-child(3) {
      animation-delay: 1s;
    }
    li:nth-child(4) {
      animation-delay: 1.8s;
    }
    li:nth-child(5) {
      animation-delay: 2.3s;
    }
    @keyframes arrive {
      from {
        opacity: 0;
        transform: translateY(0.5rem);
      }
    }
  }
</style>
