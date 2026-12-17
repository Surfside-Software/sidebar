FROM node:26.14.0-bookworm-slim AS base
WORKDIR /app
ENV PATH=/opt/tools/node_modules/.bin:$PATH CI=true
RUN npm install --prefix /opt/tools --no-audit --no-fund --ignore-scripts pnpm@12.29.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY cli/package.json ./cli/

FROM base AS build
RUN pnpm --filter sidebar install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS production
RUN pnpm --filter sidebar install --prod --frozen-lockfile

FROM node:26.14.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* && install -d -o node -g node -m 0700 /data
COPY --from=production /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json LICENSE ./
COPY src/directory.ts src/inbox.ts src/hosting.ts src/mail-preferences.ts ./src/
COPY scripts/standalone.ts scripts/gateway.ts scripts/runtime.ts scripts/storage.ts scripts/server-config.ts ./scripts/
COPY migrations ./migrations
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node","-e","fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","scripts/standalone.ts","--container"]
