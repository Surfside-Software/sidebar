FROM node:26.14.0-bookworm-slim AS build
WORKDIR /app
ENV PATH=/opt/tools/node_modules/.bin:$PATH CI=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --prefix /opt/tools --no-audit --no-fund --ignore-scripts pnpm@12.29.0 && pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod

FROM node:26.14.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* && install -d -o node -g node -m 0700 /data
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY src/directory.ts src/inbox.ts src/hosting.ts ./src/
COPY scripts/standalone.ts scripts/gateway.ts scripts/runtime.ts ./scripts/
COPY migrations ./migrations
USER node
EXPOSE 8787
CMD ["node","scripts/standalone.ts"]
