FROM node:26-slim

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.25.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/shield-machine/package.json packages/shield-machine/package.json
COPY packages/shield-machine/src packages/shield-machine/src
COPY packages/shield-machine/gen packages/shield-machine/gen
COPY apps/api/package.json apps/api/package.json
COPY apps/api/src apps/api/src
COPY apps/api/assets apps/api/assets

RUN pnpm install --frozen-lockfile --prod --ignore-scripts

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV SQLITE_PATH=/data/exit0.sqlite

EXPOSE 8787

CMD ["node", "apps/api/src/server.ts"]
