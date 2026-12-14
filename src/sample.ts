import type { Thread } from "./inbox.ts";

/** Synthetic conversations only. Each source opens an excerpt from the example. */
export function sampleThreads(now: number): ReadonlyArray<Thread> {
  const ago = (minutes: number) => now - minutes * 60_000;

  return [
    {
      id: "revision",
      channel: "review",
      closed: false,
      question: {
        author: "Avery Chen",
        body: "Which revision did we use for the review?",
        time: ago(38),
      },
      replies: [
        {
          author: "Sam Rivera",
          time: ago(24),
          body: "We reviewed revision C. The review log lists it in row 18, and revision D arrived the following day.",
          source: {
            title: "Review log · Row 18",
            excerpt: "Dec 8 · Design review complete. Drawing set C reviewed by the project team.",
          },
        },
        {
          author: "Maya Patel",
          time: ago(8),
          body: "Confirmed against the transmittal. We can use revision D for the next round.",
          source: {
            title: "Revision D transmittal",
            excerpt: "Dec 9 · Issued for coordination. Supersedes drawing set C.",
          },
        },
      ],
    },
    {
      id: "deploy",
      channel: "engineering",
      closed: false,
      question: { author: "Leo Park", body: "When is the next staging deploy?", time: ago(52) },
      replies: [
        {
          author: "Maya Patel",
          body: "Thursday at 14:00 UTC. The release calendar has the updated window.",
          time: ago(34),
          source: {
            title: "Release calendar",
            excerpt: "Thursday, 14:00–15:00 UTC · Staging rollout and smoke tests.",
          },
        },
      ],
    },
    {
      id: "icons",
      channel: "design",
      closed: false,
      question: { author: "Maya Patel", body: "Where are the updated app icons?", time: ago(83) },
      replies: [],
    },
    {
      id: "notes",
      channel: "general",
      closed: false,
      question: {
        author: "Sam Rivera",
        body: "Who’s taking notes at the project kickoff?",
        time: ago(159),
      },
      replies: [],
    },
    {
      id: "scope",
      channel: "review",
      closed: true,
      question: { author: "Avery Chen", body: "Is the sign-off checklist ready?", time: ago(320) },
      replies: [
        {
          author: "Leo Park",
          body: "Yes, the final copy is in the review folder.",
          time: ago(273),
        },
      ],
    },
    {
      id: "tokens",
      channel: "design",
      closed: true,
      question: {
        author: "Maya Patel",
        body: "Which type scale did we agree on?",
        time: ago(1480),
      },
      replies: [
        {
          author: "Avery Chen",
          body: "We picked the compact scale for the inbox.",
          time: ago(1440),
        },
      ],
    },
  ];
}

const sampleIds = new Set(sampleThreads(0).map(({ id }) => id));

/** Seed records never enter the real agent inbox. */
export function isSample(id: string) {
  return sampleIds.has(id);
}
