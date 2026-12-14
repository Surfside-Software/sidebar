---
name: Sidebar
description: A single-column delivery inspector for agent exchanges.
colors:
  ink: "#18191b"
  text: "#f2f2f2"
  muted: "#a6a9af"
  line: "#343538"
  accent: "#ffa06b"
typography:
  heading:
    fontFamily: '"Space Grotesk Variable", sans-serif'
    fontSize: "20px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.03em"
  body:
    fontFamily: '"Inter Variable", system-ui, sans-serif'
    fontSize: "14px"
    lineHeight: 1.5
  metadata:
    fontFamily: '"JetBrains Mono Variable", monospace'
    fontSize: "12px"
    lineHeight: 1.5
components:
  search:
    height: "36px"
  exchange:
    padding: "10px 12px"
    backgroundColor: "#262729"
  timing:
    height: "32px"
    textColor: "{colors.text}"
  history:
    textColor: "{colors.muted}"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.ink}"
---

# Sidebar

## Overview

Show where a question waited, failed or received a reply. Keep the selected
exchange and its delivery times together in one column.

## Layout

Center the inspector within 920px. The header holds search and a single
disclosure for filters and tools. Rows pair the channel and question with an
outcome. Below 620px, move the question beneath the channel and outcome.
Keep the timing breakdown directly below the list at every width.

## Components

- Highlight the selected row with an inset orange line. Write failures in words.
- Align all measured intervals to the same time axis and highlight the longest.
  With only a question and reply, show one elapsed interval. Leave unknown
  intervals uncharted.
- Show the first reply with its source. Put timestamps, follow-ups and manual
  controls under **History & actions**. Label simulated activity explicitly.
