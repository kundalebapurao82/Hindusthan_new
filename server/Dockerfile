# syntax=docker/dockerfile:1

FROM node:22-slim AS builder
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY client/package.json ./client/package.json

RUN npm ci --workspace=server && mkdir -p /app/server/node_modules

COPY server/prisma ./server/prisma
COPY server/tsconfig.json ./server/tsconfig.json
COPY server/src ./server/src

RUN npm run db:generate --workspace=server \
  && npm run build --workspace=server

FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NODE_OPTIONS=--max-old-space-size=384

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/package-lock.json ./package-lock.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/server/node_modules ./server/node_modules
COPY --from=builder /app/server/package.json ./server/package.json
COPY --from=builder /app/server/prisma ./server/prisma
COPY --from=builder /app/server/dist ./server/dist

RUN mkdir -p /app/server/uploads

WORKDIR /app/server
EXPOSE 4000

CMD ["sh", "-c", "attempt=1; until npx prisma migrate deploy; do if [ $attempt -ge 2 ]; then echo 'prisma migrate deploy did not succeed (e.g. pooler limit during rolling deploy); continuing startup'; break; fi; attempt=$((attempt+1)); sleep 3; done && exec node dist/index.js"]
