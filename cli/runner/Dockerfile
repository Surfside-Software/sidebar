# This optional image contains only public adapters. Mounts and networking are disabled at run time.
FROM node:26.14.0-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git procps libatomic1 \
    && rm -rf /var/lib/apt/lists/*

FROM base AS t3
ARG T3_VERSION=0.1.17-nightly.20261214.6214
RUN npm install --prefix /opt/bootstrap --ignore-scripts --no-audit --no-fund t3@"$T3_VERSION" \
    && T3CODE_HOME=/opt/t3 /opt/bootstrap/node_modules/.bin/t3 --version \
    && mv /opt/t3/runtime/versions/"$T3_VERSION" /opt/runtime

FROM base AS agents
RUN npm install --prefix /opt/agents --no-audit --no-fund --ignore-scripts \
    @agentclientprotocol/codex-acp@2.15.0 @agentclientprotocol/claude-agent-acp@0.117.1 \
    @openai/codex@0.177.4 opencode-ai@1.19.6 effect@4.2.1 \
    && cd /opt/agents/node_modules/opencode-ai && node ./postinstall.mjs

FROM base
COPY --from=t3 /opt/runtime /opt/runtime
COPY --from=agents /opt/agents /opt/sidebar
COPY driver.ts /opt/sidebar/driver.ts
USER node
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/node", "/opt/sidebar/driver.ts"]
