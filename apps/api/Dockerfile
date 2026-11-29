# API image. Build context is the repository root:  docker build -f apps/api/Dockerfile .
FROM node:26-alpine
WORKDIR /app
# manifests first, so dependency installation is cached until they change (every workspace listed in the lockfile must be present)
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY e2e/package.json e2e/
COPY packages ./packages
RUN npm ci --workspace apps/api --include-workspace-root --ignore-scripts
COPY apps/api apps/api
RUN cd apps/api && npx prisma generate && npx nest build
WORKDIR /app/apps/api
ENV NODE_ENV=production
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD wget -qO- http://localhost:${PORT:-3000}/api/v1/health || exit 1
# Apply pending migrations, optionally load demo data (SEED_DEMO=1: development only, it creates public demo accounts), then start.
CMD ["sh", "-c", "npx prisma migrate deploy && { [ \"$SEED_DEMO\" != \"1\" ] || npx ts-node prisma/seed.ts; } && exec node dist/main"]
