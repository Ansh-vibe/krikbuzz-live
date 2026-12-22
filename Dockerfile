# syntax=docker/dockerfile:1

# ---- Build stage: install all deps, compile server + client ----
FROM node:24-slim AS build
WORKDIR /app

# Prisma engines need OpenSSL
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# prisma generate + tsc (server -> dist/) + vite build (client -> dist-client/)
RUN npm run build

# ---- Runtime stage: only what's needed to run ----
FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update -y && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-client ./dist-client
COPY --from=build /app/prisma ./prisma

EXPOSE 3000

# Apply migrations on boot, then start the server.
# Requires DATABASE_URL (and JWT_SECRET) in the environment.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/server.js"]
